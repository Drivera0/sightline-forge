/**
 * The team debrief (the debrief half of the ICS 204) recorded with a team's result: completed or
 * incomplete, clues found, areas not covered or hazards. Optional; a plain POD records what it always did.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { handler } from "../src/resolvers/index.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const LIVE = { name: "Debrief test", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
let n = 0;
const fresh = () => install(`DB${String.fromCharCode(65 + (n++ % 26))}`);

async function setup() {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { site, P, sector, issueKey };
}

test("normalizeDebrief: defaults, trimming and validation", () => {
  assert.equal(mission.normalizeDebrief({}), null, "nothing given: no debrief");
  assert.equal(mission.normalizeDebrief({ completed: true, clues: "  ", notCovered: "" }), null, "the defaults alone store nothing");
  assert.deepEqual(mission.normalizeDebrief({ completed: false }), { completed: false });
  assert.deepEqual(mission.normalizeDebrief({ completed: "false" }), { completed: false });
  assert.deepEqual(mission.normalizeDebrief({ clues: "  red glove\n near   creek " }), { completed: true, clues: "red glove near creek" });
  assert.throws(() => mission.normalizeDebrief({ completed: "maybe" }), /completed must be true or false/);
  assert.throws(() => mission.normalizeDebrief({ clues: 42 }), /Clues found must be text/);
  assert.throws(() => mission.normalizeDebrief({ notCovered: "x".repeat(501) }), /at most 500 characters/);
  assert.deepEqual(mission.normalizeDebrief({ notCovered: "x".repeat(500) }).notCovered.length, 500);
  assert.equal(
    mission.debriefText({ completed: false, clues: "Glove at the creek", notCovered: "North gully, cliffs." }),
    "Incomplete search: the POD covers only the part searched. Clues found: Glove at the creek. Not covered or hazards: North gully, cliffs.",
  );
});

test("assignment description lists what the team reports on return", async () => {
  const { site, issueKey } = await setup();
  const text = site.text(issueKey);
  assert.match(text, /Team briefing \(ICS 204 fields\)/);
  assert.match(text, /Debrief \(on return\)/);
  assert.match(text, /Completed or incomplete/);
  assert.match(text, /POD 30, 50, 70 or 90%/);
  assert.match(text, /Report a sighting so it becomes its own issue/);
  assert.match(text, /Areas not covered or hazards/);
  assert.doesNotMatch(text, /\bclear(ed)?\b/i);
});

test("an incomplete search with clues: stored, counted at the team's POD, in the comment, log and report", async () => {
  const { site, P, sector, issueKey } = await setup();
  const view = await mission.completeAssignment(P, issueKey, 0.5, ME, undefined, {
    debrief: { completed: false, covered: 50, clues: " Red glove by the creek ", notCovered: "North gully not searched; loose rock" },
  });
  assert.equal(view.pod, 0.25, "half the sector at 50% POD is credited across the sector at 25%");
  assert.deepEqual(view.debrief, { completed: false, covered: 0.5, clues: "Red glove by the creek", notCovered: "North gully not searched; loose rock" });
  const m = await mission.getMission(P);
  assert.equal(m.sectors.find((s) => s.sector === sector).assignment.status, "searched");

  const comments = site.issues.get(issueKey).comments.join("\n");
  assert.match(comments, /searched at 25% POD \(50% on the 50% of the sector that was searched\)/);
  assert.match(comments, /Team debrief: /);
  assert.match(comments, /Incomplete search: about 50% of the sector was searched, and the map credits the sector in that proportion\. Clues found: Red glove by the creek\. Not covered or hazards: North gully not searched; loose rock\./);
  assert.match(comments, /Report each clue with Report a sighting/);
  assert.doesNotMatch(comments, /\bclear(ed)?\b/i);

  assert.ok(m.events.some((e) => /searched at 25% POD \(50% on the 50% of the sector that was searched\), nobody found\. Debrief: Incomplete search/.test(e.what)), "decision log carries the debrief");

  // A later round keeps the earlier debrief on the record.
  await mission.createAssignment(P, sector, ME);
  const m2 = await mission.getMission(P);
  assert.ok(m2.events.some((e) => /Debrief: .*Red glove by the creek/.test(e.what)));

  const text = site.text((await mission.createAfterActionReport(P, ME)).issueKey);
  assert.match(text, /Debrief: Incomplete search: about 50% of the sector was searched, and the map credits the sector in that proportion\. Clues found: Red glove by the creek\./);
  assert.doesNotMatch(text, /\bclear(ed)?\b/i);
});

test("a plain POD stores no debrief and posts the same comment as before", async () => {
  const { site, P, issueKey } = await setup();
  const view = await mission.completeAssignment(P, issueKey, 0.7, ME);
  assert.equal(view.debrief, undefined);
  const comments = site.issues.get(issueKey).comments.join("\n");
  assert.doesNotMatch(comments, /Team debrief/);
  const m = await mission.getMission(P);
  assert.ok(!m.events.some((e) => /Debrief:/.test(e.what)));
});

test("bad debrief input is refused before anything is recorded", async () => {
  const { site, P, sector, issueKey } = await setup();
  const before = site.issues.get(issueKey).comments.length;
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { debrief: { clues: "x".repeat(501) } }), /at most 500 characters/);
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { debrief: { completed: "sometimes" } }), /completed must be true or false/);
  const m = await mission.getMission(P);
  assert.notEqual(m.sectors.find((s) => s.sector === sector).assignment.status, "searched");
  assert.equal(site.issues.get(issueKey).comments.length, before, "no comment posted");
  // The claim was released: a valid result still records.
  const view = await mission.completeAssignment(P, issueKey, 0.7, ME);
  assert.equal(view.status, "searched");
});

test("resolvers pass the debrief from the mission page and the issue panel", async () => {
  const a = await setup();
  const r = await handler(
    { call: { functionKey: "completeFromPage", payload: { issueKey: a.issueKey, pod: 0.3, completed: false, covered: 75, notCovered: "East slope" } }, context: { extension: { project: { key: a.P } } } },
    { principal: { accountId: ME } },
  );
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.data.debrief, { completed: false, covered: 0.75, notCovered: "East slope" });
  assert.equal(r.data.pod, 0.225);

  const b = await setup();
  const r2 = await handler(
    { call: { functionKey: "completeAssignment", payload: { pod: 0.9, clues: "Footprints" } }, context: { extension: { project: { key: b.P }, issue: { key: b.issueKey } } } },
    { principal: { accountId: ME } },
  );
  assert.equal(r2.ok, true, r2.error);
  assert.deepEqual(r2.data.debrief, { completed: true, clues: "Footprints" });
});

test("Rovo record-search-result takes completed, clues and notCovered", async () => {
  const { site, P, sector, issueKey } = await setup();
  const r = await rovo.recordSearchResult({ projectKey: P, sector, pod: 70, completed: false, coveredPercent: 50, clues: "Wrapper on the trail" }, { accountId: ME });
  assert.equal(r.recorded, true, JSON.stringify(r));
  assert.deepEqual(r.debrief, { completed: false, covered: 0.5, clues: "Wrapper on the trail" });
  assert.match(r.message, /Debrief recorded: Incomplete search/);
  assert.match(site.issues.get(issueKey).comments.join("\n"), /Clues found: Wrapper on the trail\./);
});

test("an incomplete search without the share searched is refused, so no unsearched ground is credited", async () => {
  const { P, sector, issueKey } = await setup();
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { debrief: { completed: false } }), /needs the share of the sector that was searched/);
  let m = await mission.getMission(P);
  assert.notEqual(m.sectors.find((s) => s.sector === sector).assignment.status, "searched");
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { debrief: { completed: false, covered: 120 } }), /between 5 and 95 percent/);
  // The same search at 70% on three quarters of the sector moves the map less than a complete one would.
  const view = await mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { debrief: { completed: false, covered: 0.75 } });
  assert.equal(view.pod, 0.525);
});
