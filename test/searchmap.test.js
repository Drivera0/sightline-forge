import test from "node:test";
import assert from "node:assert/strict";
import {
  initialState,
  applyNegativeSearch,
  sectorOfCell,
  cellsInSector,
  sectorProbabilities,
  sectorCoverage,
  recordMissed,
  rankSectors,
  total,
} from "../src/lib/searchmap.js";
import mission from "../src/data/training-mission.js";

const grid = { rows: 4, cols: 4 };
const flat = () => ({ p: Array(16).fill(0.9 / 16), outside: 0.1 });
const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("a negative search keeps the map summing to 1", () => {
  const s = applyNegativeSearch(flat(), [[0, 0.8], [5, 0.3]]);
  close(total(s), 1);
});

test("a searched cell loses probability, every other cell and outside gain", () => {
  const before = flat();
  const after = applyNegativeSearch(before, [[3, 0.6]]);
  assert.ok(after.p[3] < before.p[3]);
  assert.ok(after.p[0] > before.p[0]);
  assert.ok(after.outside > before.outside);
});

test("matches Bayes' rule by hand", () => {
  // Two cells 0.5 / 0.5, search cell 0 with pod 0.5: P(miss) = 0.75, cell 0 -> 0.25/0.75 = 1/3.
  const s = applyNegativeSearch({ p: [0.5, 0.5], outside: 0 }, [[0, 0.5]]);
  close(s.p[0], 1 / 3);
  close(s.p[1], 2 / 3);
});

test("pod 0 changes nothing; a cell never reaches zero with pod < 1", () => {
  const s0 = applyNegativeSearch(flat(), [[2, 0]]);
  assert.deepEqual(s0.p, flat().p);
  let s = flat();
  for (let k = 0; k < 20; k++) s = applyNegativeSearch(s, [[2, 0.95]]);
  assert.ok(s.p[2] > 0);
});

test("searches commute", () => {
  const a = applyNegativeSearch(applyNegativeSearch(flat(), [[1, 0.4]]), [[9, 0.7]]);
  const b = applyNegativeSearch(applyNegativeSearch(flat(), [[9, 0.7]]), [[1, 0.4]]);
  a.p.forEach((v, i) => close(v, b.p[i]));
  close(a.outside, b.outside);
});

test("inputs are never mutated", () => {
  const s = flat();
  const copy = JSON.parse(JSON.stringify(s));
  applyNegativeSearch(s, [[0, 0.5]]);
  assert.deepEqual(s, copy);
});

test("bad input is rejected", () => {
  assert.throws(() => applyNegativeSearch(flat(), [[16, 0.5]]), /not on the map/);
  assert.throws(() => applyNegativeSearch(flat(), [[0, 1.2]]), /between 0 and 1/);
  assert.throws(() => applyNegativeSearch(flat(), [[0, 0.2], [0, 0.3]]), /twice/);
  assert.throws(() => applyNegativeSearch({ p: [1], outside: 0 }, [[0, 1]]), /cannot remove all/);
});

test("sectors split the grid into equal blocks, A1 north-west", () => {
  assert.equal(sectorOfCell(grid, 2, 0), "A1");
  assert.equal(sectorOfCell(grid, 2, 3), "A2");
  assert.equal(sectorOfCell(grid, 2, 12), "B1");
  assert.deepEqual(cellsInSector(grid, 2, "B2"), [10, 11, 14, 15]);
  assert.throws(() => cellsInSector(grid, 2, "C1"), /no sector/);
});

test("sector POA sums to 1 - outside", () => {
  const poa = sectorProbabilities(flat(), grid, 2);
  close(Object.values(poa).reduce((a, b) => a + b, 0), 0.9);
});

test("sector coverage is the prior-weighted POD so far", () => {
  const prior = flat().p;
  let missed = Array(16).fill(1);
  missed = recordMissed(missed, cellsInSector(grid, 2, "A1").map((i) => [i, 0.6]));
  const cov = sectorCoverage(missed, prior, grid, 2);
  close(cov.A1, 0.6);
  close(cov.B2, 0);
  missed = recordMissed(missed, cellsInSector(grid, 2, "A1").map((i) => [i, 0.5]));
  close(sectorCoverage(missed, prior, grid, 2).A1, 1 - 0.4 * 0.5);
});

test("ranking prefers unsearched high-probability sectors and skips open assignments", () => {
  const prior = flat().p;
  let s = flat();
  let missed = Array(16).fill(1);
  const a1 = cellsInSector(grid, 2, "A1").map((i) => [i, 0.8]);
  s = applyNegativeSearch(s, a1);
  missed = recordMissed(missed, a1);
  const ranked = rankSectors(s, missed, prior, grid, 2, { exclude: ["A2"] });
  assert.equal(ranked.at(-1).sector, "A1");
  assert.ok(!ranked.some((r) => r.sector === "A2"));
});

test("bundled training mission is consistent", () => {
  const n = mission.grid.rows * mission.grid.cols;
  assert.equal(mission.prior.length, n);
  close(total(initialState(mission)), 1, 1e-6);
  let s = initialState(mission);
  for (const w of mission.waves) {
    for (const [idx, pod] of w.cells) assert.ok(idx >= 0 && idx < n && pod > 0 && pod <= 1);
    s = applyNegativeSearch(s, w.cells);
  }
  close(total(s), 1, 1e-9);
  const ids = new Set(mission.detections.map((d) => d.id));
  assert.equal(ids.size, mission.detections.length);
  for (const w of mission.waves) for (const id of w.detections) assert.ok(ids.has(id));
  for (const d of mission.detections) {
    assert.match(d.sector, /^[A-D][1-4]$/);
    assert.ok(d.crop.length > 1000);
  }
});

test("training prior is a labelled scenario assumption, not a symmetric bullseye", () => {
  // Labelled as the scenario author's assumption, never as lost-person statistics.
  assert.match(mission.priorNote, /^Scenario assumption:/);
  assert.match(mission.priorNote, /not drawn from lost-person statistics/);
  assert.deepEqual(mission.scenarioFeatures.map((f) => f.kind), ["trail", "drainage"]);
  for (const f of mission.scenarioFeatures) {
    assert.match(f.label, /scenario/);
    assert.ok(f.points.length >= 2 && f.points.every(([lat, lon]) => Math.abs(lat - 49.37) < 0.01 && Math.abs(lon + 122.945) < 0.01));
  }
  // The cells still hold 1 - outside, and the outside share is unchanged.
  close(mission.prior.reduce((a, b) => a + b, 0), 1 - mission.params.outsidePrior, 1e-5);
  // The four sectors around the last known point differ by more than the 0.05-point tie margin.
  const poa = Object.entries(sectorProbabilities({ p: mission.prior, outside: mission.params.outsidePrior }, mission.grid, mission.sectorsPerSide));
  const centre = poa.filter(([s]) => ["B2", "B3", "C2", "C3"].includes(s)).map(([, v]) => v).sort((a, b) => a - b);
  for (let i = 1; i < centre.length; i++) assert.ok(centre[i] - centre[i - 1] > 0.0005, JSON.stringify(poa));
  // A mirror-image pair of corner sectors are no longer equal: A3, on the trail, holds more than A2.
  const at = Object.fromEntries(poa);
  assert.ok(at.A3 > at.A2 + 0.01);
});

test("POD from effort follows Koopman's 1 - exp(-W/S) and never records more than that", async () => {
  const { podFromEffort } = await import("../src/lib/searchmap.js");
  const a = podFromEffort({ spacingM: 20, sweepWidthM: 20 });
  assert.ok(Math.abs(a.pod - (1 - Math.exp(-1))) < 1e-12);
  assert.equal(a.recordAs, 0.5); // 63% rounds down to 50%
  assert.equal(podFromEffort({ spacingM: 10, sweepWidthM: 30 }).recordAs, 0.9); // 95%
  assert.equal(podFromEffort({ spacingM: 100, sweepWidthM: 20 }).recordAs, null); // 18%
  assert.throws(() => podFromEffort({ spacingM: 0, sweepWidthM: 20 }), /positive/);
});
