/**
 * The multi-team plan, the POD ceiling, and the once-per-photo review credit. Pure functions only.
 */
import test from "node:test";
import assert from "node:assert/strict";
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

test("each later pick is the top sector once the earlier teams have found nobody", () => {
  let { state, missed } = fresh();
  for (const x of plan({ teams: 4, teamPod: 0.6 })) {
    const top = rankSectors(state, missed, scn.prior, scn.grid, scn.sectorsPerSide, { teamPod: 0.6 })[0];
    assert.equal(x.sector, top.sector);
    close(x.poa, top.poa);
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
