// What the team searches were worth against map order, the found story and the training radio call.
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { gridOrderChance, teamSearchChance, searchOutcome, foundStory, radioCall, RADIO_DELAY_MS } from "../src/lib/outcome.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("map order sends the same searches to A1, A2, ... and wraps round", () => {
  const prior = { A1: 0.1, A2: 0.2, B1: 0.3, B2: 0.4 };
  const labels = ["A1", "A2", "B1", "B2"];
  near(gridOrderChance(prior, labels, [0.5]), 0.05);
  near(gridOrderChance(prior, labels, [0.5, 0.7]), 0.05 + 0.14);
  // A fifth search comes back to A1: 1 - (1 - 0.5)(1 - 0.5) = 0.75 of it.
  near(gridOrderChance(prior, labels, [0.5, 0.5, 0.5, 0.5, 0.5]), 0.1 * 0.75 + 0.5 * (0.2 + 0.3 + 0.4));
  // The POD ceiling holds here as everywhere else.
  near(gridOrderChance(prior, labels, [0.9, 0, 0, 0, 0.9], 0.95), 0.1 * 0.95);
  assert.equal(gridOrderChance(prior, [], [0.5]), 0);
});

test("the recorded searches are scored cell by cell on the starting map", () => {
  const prior = [0.1, 0.2, 0.3, 0.4];
  near(teamSearchChance(prior, [[[3, 0.5]]]), 0.2);
  // Two looks at one cell multiply their misses; a GPS track credits cells at different PODs.
  near(teamSearchChance(prior, [[[3, 0.5]], [[3, 0.5], [2, 0.2]]]), 0.4 * 0.75 + 0.3 * 0.2);
});

test("searching the likeliest sector first beats map order; no searches gives no comparison", () => {
  const prior = [0.1, 0.2, 0.3, 0.4];
  const sectorPrior = { A1: 0.1, A2: 0.2, B1: 0.3, B2: 0.4 };
  const labels = ["A1", "A2", "B1", "B2"];
  assert.equal(searchOutcome({ prior, sectorPrior, labels, searches: [] }), null);
  const o = searchOutcome({ prior, sectorPrior, labels, searches: [{ sector: "B2", pod: 0.6, cells: [[3, 0.6]] }, { sector: "B1", pod: 0.6, cells: [[2, 0.6]] }] });
  near(o.teamChance, 0.42);
  near(o.gridChance, 0.18);
  assert.deepEqual(o.gridSectors, ["A1", "A2"]);
  assert.equal(o.searches, 2);
});

test("the found story: which team went to the sector, and which map order would have sent", () => {
  const labels = ["A1", "A2", "A3", "B1", "B2", "B3"];
  const dispatches = [
    { sector: "B2", at: "2026-12-19T10:20:00Z" },
    { sector: "B3", at: "2026-12-19T10:00:00Z" },
    { sector: "A1", at: "2026-12-19T12:00:00Z" }, // sent after the find: not counted
  ];
  assert.deepEqual(foundStory({ foundSector: "B2", foundAt: "2026-12-19T11:00:00Z", dispatches, labels }), { teamNumber: 2, gridNumber: 5, sectors: 6 });
  // Found from a report in a sector no team was sent to: nothing to say.
  assert.equal(foundStory({ foundSector: "A3", foundAt: "2026-12-19T11:00:00Z", dispatches, labels }), null);
});

test("training radio call: only for a team in a confirmed person's sector, after the wait", () => {
  const t0 = Date.parse("2026-12-19T10:00:00Z");
  const teams = [{ sector: "C3", sentAt: "2026-12-19T10:00:00Z" }];
  const confirmed = [{ id: "D-22", sector: "C3", decidedAt: "2026-12-19T09:59:00Z", issueKey: "TRN-9" }];
  assert.equal(radioCall({ teams, confirmed, now: t0 + RADIO_DELAY_MS - 1 }), null);
  assert.deepEqual(radioCall({ teams, confirmed, now: t0 + RADIO_DELAY_MS }), { sector: "C3", detectionId: "D-22", issueKey: "TRN-9", at: new Date(t0 + RADIO_DELAY_MS).toISOString() });
  // The wait runs from the later of the two: a person confirmed after the team left.
  const late = [{ ...confirmed[0], decidedAt: "2026-12-19T10:05:00Z" }];
  assert.equal(radioCall({ teams, confirmed: late, now: t0 + RADIO_DELAY_MS }), null);
  assert.ok(radioCall({ teams, confirmed: late, now: t0 + 5 * 60000 + RADIO_DELAY_MS }));
  // A team in another sector hears nothing.
  assert.equal(radioCall({ teams: [{ sector: "B2", sentAt: "2026-12-19T10:00:00Z" }], confirmed, now: t0 + 1e9 }), null);
});

test("a real mission reports what its first search was worth, and the found story", async () => {
  install("OUT");
  await mission.startLive("OUT", "u1", { name: "Outcome check", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  let m = await mission.getMission("OUT");
  assert.equal(m.outcome, null);
  assert.equal(m.radio, null);
  const first = m.recommendations[0].sector;
  const a = await mission.createAssignment("OUT", first, "u1");
  await mission.completeAssignment("OUT", a.issueKey, 0.7, "u1");
  m = await mission.getMission("OUT");
  assert.equal(m.outcome.searches, 1);
  assert.deepEqual(m.outcome.gridSectors, ["A1"]);
  // The pick holds the last known point; A1 is a far corner.
  assert.ok(m.outcome.teamChance > 3 * m.outcome.gridChance, JSON.stringify(m.outcome));
  // The figure is the sector's starting chance times the POD recorded.
  assert.ok(m.outcome.teamChance > 0.05 && m.outcome.teamChance < 0.7);
  await mission.markFound("OUT", { sector: first }, "u1");
  m = await mission.getMission("OUT");
  assert.equal(m.found.story.teamNumber, 1);
  assert.equal(m.found.story.gridNumber, 13); // C3 in a 5 x 5 layout
  assert.equal(m.found.story.sectors, 25);
});

test("a radio call never asks for a nobody-found result from that team, and never replaces the guide's own step", async () => {
  const { briefCopy, outcomeWords, ordinal } = await import("../ui/src/format.js");
  const data = {
    queueIds: [],
    detections: [{ id: "D-22", source: "drone", decision: "confirmed" }],
    recommendations: [],
    sectors: [{ sector: "C3", assignment: { issueKey: "T-1", status: "open" } }],
    radio: { sector: "C3", detectionId: "D-22" },
    found: null,
  };
  // The radio call has its own banner (Mark person found). The guide points at it and offers the next
  // assignment, so a walkthrough can go on; it never asks that team for a "nobody found" result.
  const c = briefCopy(data, { go: "pod" });
  assert.match(c.context, /The team in C3 has radioed in/);
  assert.equal(c.cta.act, "assign");
  assert.doesNotMatch(c.job, /record how thoroughly/);
  // Another team out is still asked for its result; other steps keep their own button.
  const two = { ...data, sectors: [{ sector: "B3", assignment: { issueKey: "T-2", status: "open" } }, ...data.sectors] };
  assert.deepEqual(briefCopy(two, { go: "pod" }).cta, { label: "Record B3's result", act: "pod", sector: "B3" });
  assert.equal(briefCopy(data, { go: "plan" }).cta.act, "plan");
  // Without a radio call the same step asks for the result as before.
  assert.equal(briefCopy({ ...data, radio: null }, { go: "pod" }).cta.act, "pod");
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd"]);
  assert.equal(outcomeWords(null), null);
  assert.equal(outcomeWords({ searches: 1, teamChance: 0.09, gridChance: 0.008, gridSectors: ["A1"] }).verdict, "11 times the chance for the same effort");
  assert.equal(outcomeWords({ searches: 2, teamChance: 0.1, gridChance: 0.1, gridSectors: ["A1", "A2"] }).verdict, "level with map order so far");
});

test("topOrderChance: each search goes where it adds the most, and it is never below map order", async () => {
  const { topOrderChance, gridOrderChance } = await import("../src/lib/outcome.js");
  const prior = { A1: 0.05, A2: 0.5, B1: 0.3, B2: 0.15 };
  const labels = ["A1", "A2", "B1", "B2"];
  // One search at 60%: the highest-chance sector.
  assert.ok(Math.abs(topOrderChance(prior, labels, [0.6]) - 0.3) < 1e-9);
  // Two at 60%: A2 (0.30), then B1 (0.18) beats a second look at A2 (0.5 x 0.4 x 0.6 = 0.12).
  assert.ok(Math.abs(topOrderChance(prior, labels, [0.6, 0.6]) - 0.48) < 1e-9);
  // Three at 90% with one dominant sector: a second look there (0.9 x 0.1 x 0.9 = 0.081) beats B2 only if larger.
  const p2 = { A1: 0.9, A2: 0.05, B1: 0.03, B2: 0.02 };
  assert.ok(Math.abs(topOrderChance(p2, labels, [0.9, 0.9]) - (0.81 + 0.081)) < 1e-9);
  for (const pods of [[0.3], [0.5, 0.7], [0.9, 0.3, 0.5, 0.7, 0.6]]) {
    assert.ok(topOrderChance(prior, labels, pods) >= gridOrderChance(prior, labels, pods) - 1e-12);
  }
  assert.equal(topOrderChance(prior, [], [0.5]), 0);
});

test("the high yardstick is never below the teams' own score (weak search first, strong search second)", async () => {
  const { searchOutcome, topOrderChance } = await import("../src/lib/outcome.js");
  const sectorPrior = { A1: 0.5, A2: 0.4 };
  const labels = ["A1", "A2"];
  // Order of the PODs does not matter: the strongest goes to the best sector.
  assert.ok(Math.abs(topOrderChance(sectorPrior, labels, [0.3, 0.9], 0.95) - (0.45 + 0.12)) < 1e-9);
  assert.equal(topOrderChance(sectorPrior, labels, [0.3, 0.9], 0.95), topOrderChance(sectorPrior, labels, [0.9, 0.3], 0.95));
  const prior = Float64Array.from([0.5, 0.4]);
  const o = searchOutcome({ prior, sectorPrior, labels, podCap: 0.95, searches: [{ sector: "A2", pod: 0.3, cells: [[1, 0.3]] }, { sector: "A1", pod: 0.9, cells: [[0, 0.9]] }] });
  assert.ok(o.topChance >= o.teamChance - 1e-12, `${o.topChance} < ${o.teamChance}`);
  assert.ok(o.topChance >= o.gridChance - 1e-12);
});
