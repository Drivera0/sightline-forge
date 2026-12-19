/**
 * The multi-team plan, the POD ceiling, and the once-per-photo review credit. Pure functions only.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildScenario } from "../src/lib/scenario.js";
import {
  initialState,
  applyNegativeSearch,
  recordMissed,
  cellsInSector,
  sectorLabels,
  sectorCoverage,
  rankSectors,
  planTeams,
  sectorPos,
  capLook,
  reviewLooks,
  total,
} from "../src/lib/searchmap.js";

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const scn = buildScenario({ name: "Plan test", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
const fresh = () => ({ state: initialState(scn), missed: scn.prior.map(() => 1) });
const plan = (opts, { state, missed } = fresh()) => planTeams(state, missed, scn.prior, scn.grid, scn.sectorsPerSide, opts);

test("a plan sends each team to a different sector", () => {
  const p = plan({ teams: 6 });
  assert.equal(p.length, 6);
  assert.equal(new Set(p.map((x) => x.sector)).size, 6);
});

test("the first pick is the current top recommendation, with the same numbers", () => {
  const { state, missed } = fresh();
  const top = rankSectors(state, missed, scn.prior, scn.grid, scn.sectorsPerSide, { teamPod: 0.6 })[0];
  const [first] = plan({ teams: 3, teamPod: 0.6 });
  assert.equal(first.sector, top.sector);
  close(first.poa, top.poa);
  close(first.pos, top.pos);
  close(first.cumulativePos, top.pos);
});

test("the running chance of a find never falls and never passes 1 or the mapped share", () => {
  const p = plan({ teams: 16, teamPod: 0.9 });
  assert.equal(p.length, 16);
  let last = 0;
  for (const x of p) {
    assert.ok(x.cumulativePos >= last - 1e-12, `fell at ${x.sector}`);
    assert.ok(x.cumulativePos <= 1);
    last = x.cumulativePos;
  }
  // Every sector searched once at 0.9 finds at most 0.9 of the 90% that is on the map.
  close(last, 0.9 * 0.9, 1e-9);
});

test("the running chance equals the exact chance of a find for those searches", () => {
  const p = plan({ teams: 5, teamPod: 0.6 });
  let missed = scn.prior.map(() => 1);
  for (const x of p) {
    missed = recordMissed(missed, cellsInSector(scn.grid, scn.sectorsPerSide, x.sector).map((i) => [i, 0.6]));
    close(x.cumulativePos, scn.prior.reduce((a, v, i) => a + v * (1 - missed[i]), 0), 1e-9);
  }
});

test("the plan is the current ranking; assuming earlier misses changes its numbers, not its order", () => {
  const { state, missed } = fresh();
  const now = rankSectors(state, missed, scn.prior, scn.grid, scn.sectorsPerSide, { teamPod: 0.6 });
  assert.deepEqual(plan({ teams: 6, teamPod: 0.6 }).map((x) => x.sector), now.slice(0, 6).map((r) => r.sector));
});

test("each later pick is a top sector once the earlier teams have found nobody (up to exact ties)", () => {
  let { state, missed } = fresh();
  for (const x of plan({ teams: 4, teamPod: 0.6 })) {
    const ranked = rankSectors(state, missed, scn.prior, scn.grid, scn.sectorsPerSide, { teamPod: 0.6 });
    const top = ranked[0];
    const mine = ranked.find((r) => r.sector === x.sector);
    close(mine.pos, top.pos, 1e-12); // a miss elsewhere scales every sector alike, so the order holds
    close(x.poa, mine.poa);
    close(x.pos, mine.pos);
    const cells = cellsInSector(scn.grid, scn.sectorsPerSide, x.sector).map((i) => [i, 0.6]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
  }
});

test("a plan respects exclude, takes `first` sectors first, and stops when sectors run out", () => {
  const top = plan({ teams: 1 })[0].sector;
  const p = plan({ teams: 3, exclude: [top] });
  assert.ok(!p.some((x) => x.sector === top));
  const lead = plan({ teams: 3, first: ["D4", "ZZ"] });
  assert.equal(lead[0].sector, "D4");
  assert.ok(["B2", "B3", "C2", "C3"].includes(lead[1].sector), "after the lead, back to the most likely sectors around the LKP");
  assert.equal(new Set(lead.map((x) => x.sector)).size, 3);
  assert.ok(!plan({ teams: 2, first: ["D4"], exclude: ["D4"] }).some((x) => x.sector === "D4"));
  const all = sectorLabels(scn.sectorsPerSide);
  assert.equal(plan({ teams: 6, exclude: all.slice(2) }).length, 2);
  assert.deepEqual(plan({ teams: 0 }), []);
});

test("planning changes neither the map nor the coverage it was given", () => {
  const { state, missed } = fresh();
  const before = JSON.stringify({ state, missed });
  plan({ teams: 6 }, { state, missed });
  assert.equal(JSON.stringify({ state, missed }), before);
});

test("independent looks at a cell combine as 1 - product of misses, up to the POD ceiling", () => {
  const cap = 0.95;
  const prior = [0.45, 0.45];
  let state = { p: prior.slice(), outside: 0.1 };
  let missed = [1, 1];
  const looks = [0.3, 0.5, 0.2, 0.9, 0.9, 0.7];
  let product = 1;
  for (const pod of looks) {
    const credited = capLook(missed, [[0, pod]], cap);
    state = applyNegativeSearch(state, credited);
    missed = recordMissed(missed, credited);
    product *= 1 - pod;
    const cumulative = 1 - missed[0];
    assert.ok(cumulative <= cap + 1e-12, `cumulative POD ${cumulative} passed the ceiling`);
    close(cumulative, Math.min(cap, 1 - product));
    close(total(state), 1);
    // The map always equals Bayes' rule applied to the credited coverage.
    const denom = prior[0] * missed[0] + prior[1] * missed[1] + 0.1;
    close(state.p[0], (prior[0] * missed[0]) / denom);
  }
  close(1 - missed[0], cap); // these looks would be 99.97% without the ceiling
  assert.equal(missed[1], 1);
});

test("under the ceiling, capLook leaves a look exactly as it is", () => {
  assert.deepEqual(capLook([1, 0.5], [[0, 0.6], [1, 0.5]], 0.95), [[0, 0.6], [1, 0.5]]);
  assert.deepEqual(capLook([1], [[0, 0.99]], 1), [[0, 0.99]]);
});

test("a sector searched again and again never shows more than the ceiling", () => {
  let missed = scn.prior.map(() => 1);
  const cells = cellsInSector(scn.grid, scn.sectorsPerSide, "B2").map((i) => [i, 0.9]);
  for (let k = 0; k < 5; k++) missed = recordMissed(missed, capLook(missed, cells, scn.params.podCap));
  close(sectorCoverage(missed, scn.prior, scn.grid, scn.sectorsPerSide).B2, scn.params.podCap, 1e-9);
});

test("dismissed detections from one photo credit a shared cell once; different photos are separate looks", () => {
  const dismissed = [
    { id: "D-01", frame: "f1", cells: [5, 6] },
    { id: "D-02", frame: "f1", cells: [6, 7] },
    { id: "D-03", frame: "f2", cells: [6] },
  ];
  const looks = reviewLooks(dismissed, 0.9);
  assert.deepEqual(looks, [[[5, 0.9], [6, 0.9], [7, 0.9]], [[6, 0.9]]]);
  let missed = Array(10).fill(1);
  for (const look of looks) missed = recordMissed(missed, look); // would throw in applyNegativeSearch if a cell repeated
  close(missed[5], 0.1);
  close(missed[7], 0.1);
  close(missed[6], 0.1 * 0.1); // two photos, two looks; not three
  assert.deepEqual(reviewLooks([], 0.9), []);
});

// A 2 x 2 map with one cell per sector: A1, A2 on top, B1, B2 below.
const tiny = { rows: 2, cols: 2 };

test("chance of a find respects the POD ceiling: a sector searched to 90% ranks below an unsearched one with the same POA", () => {
  const state = { p: [0.3, 0.3, 0.2, 0.1], outside: 0.1 };
  const missed = [0.1, 1, 1, 1]; // A1 searched to 90% POD, the rest not at all
  const pos = sectorPos(state, missed, tiny, 2, { teamPod: 0.6, podCap: 0.95 });
  // A1: the cell can only go from 10% missed to the 5% floor, so a 60% team is credited
  // 1 - 0.05 / 0.10 = 50%, not 60%: POS = 0.3 x 0.5. A2: 0.3 x 0.6.
  close(pos.A1, 0.15);
  close(pos.A2, 0.18);
  close(pos.B1, 0.12);
  // Same number as the credit capLook gives the look when the team reports back.
  close(pos.A1, state.p[0] * capLook(missed, [[0, 0.6]], 0.95)[0][1]);
  const ranked = rankSectors(state, missed, [0.25, 0.25, 0.25, 0.25], tiny, 2, { teamPod: 0.6, podCap: 0.95 });
  assert.deepEqual(ranked.map((r) => r.sector), ["A2", "A1", "B1", "B2"]);
  // At the ceiling a new team adds nothing; with no ceiling POS is POA x POD.
  close(sectorPos(state, [0.05, 1, 1, 1], tiny, 2, { teamPod: 0.6, podCap: 0.95 }).A1, 0);
  close(sectorPos(state, missed, tiny, 2, { teamPod: 0.6 }).A1, 0.3 * 0.6);
  // The plan uses the same capped credit, for its first pick and for the assumed misses.
  const p = planTeams(state, missed, [0.25, 0.25, 0.25, 0.25], tiny, 2, { teams: 2, teamPod: 0.6, podCap: 0.95 });
  assert.deepEqual(p.map((x) => x.sector), ["A2", "A1"]);
  close(p[0].pos, 0.18);
  close(p[1].pos, (0.3 * 0.5) / (1 - 0.18));
  close(p[1].cumulativePos, 1 - (1 - 0.18) * (1 - p[1].pos));
});

test("ties within 0.05 points of chance go to the sector nearer the last known point, then by name, and say how many tie", () => {
  const state = { p: [0.2, 0.2002, 0.2004, 0.3], outside: 0.0994 };
  const missed = [1, 1, 1, 1];
  const prior = state.p;
  // POS at 60%: A1 12.00%, A2 12.01%, B1 12.02% (a tie), B2 18% (alone).
  const distance = { A1: 100, A2: 300, B1: 304, B2: 500 };
  const ranked = rankSectors(state, missed, prior, tiny, 2, { teamPod: 0.6, distance });
  assert.deepEqual(ranked.map((r) => [r.sector, r.tiedWith]), [["B2", 0], ["A1", 2], ["A2", 2], ["B1", 2]]);
  // A2 and B1 are the same distance to the nearest 10 m, so A2 comes first by name.
  assert.deepEqual(ranked.slice(1).map((r) => r.tieGroup), ["A1", "A1", "A1"]);
  // Without distances the order is plain chance of a find; the tie count is the same.
  const plain = rankSectors(state, missed, prior, tiny, 2, { teamPod: 0.6 });
  assert.deepEqual(plain.map((r) => [r.sector, r.tiedWith]), [["B2", 0], ["B1", 2], ["A2", 2], ["A1", 2]]);
  // A gap wider than 0.05 points is not a tie.
  const apart = rankSectors({ p: [0.2, 0.2009, 0.3, 0.2], outside: 0.0991 }, missed, prior, tiny, 2, { teamPod: 0.6, distance });
  assert.equal(apart.find((r) => r.sector === "A2").tiedWith, 0);
  // The plan follows the same order.
  assert.deepEqual(planTeams(state, missed, prior, tiny, 2, { teams: 4, teamPod: 0.6, distance }).map((x) => x.sector), ["B2", "A1", "A2", "B1"]);
});

test("the agent prompt says what the plan does: order by chance of a find, numbers assume earlier misses", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  const prompt = text.split("prompt: |")[1].split("conversationStarters:")[0].replace(/\s+/g, " ");
  assert.ok(!/which is why a later pick can have a lower chance now than a sector left out/.test(prompt));
  assert.match(prompt, /does not change the order/);
  assert.match(prompt, /already been searched close to the POD ceiling, or when a confirmed lead is sent first/);
  assert.ok(!/every few hours/.test(prompt));
  assert.match(prompt, /checks every hour/);
});
