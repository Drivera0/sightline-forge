import test from "node:test";
import assert from "node:assert/strict";
import {
  buildScenario,
  validateMissionInput,
  cellAt,
  distanceM,
  bearing,
  sectorCentre,
  sectorAreaKm2,
} from "../src/lib/scenario.js";
import { sectorOfCell } from "../src/lib/searchmap.js";

const input = { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 300 };
const close = (a, b, eps) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("a new mission's prior holds 90% inside the map, peaking at the LKP", () => {
  const s = buildScenario(input);
  close(s.prior.reduce((a, b) => a + b, 0), 0.9, 1e-9);
  const lkpCell = cellAt(s.grid, input.lat - 1e-6, input.lon + 1e-6);
  const max = Math.max(...s.prior);
  close(s.prior[lkpCell], max, 1e-12);
  assert.ok(s.prior[0] < max / 10, "a corner is far less likely than the LKP");
});

test("the grid is centred on the LKP and 2 × radius wide", () => {
  const s = buildScenario(input);
  assert.equal(s.grid.rows * s.grid.cellM, 2000);
  close(distanceM(s.grid.originNW, input), Math.SQRT2 * 1000, 2);
  assert.equal(cellAt(s.grid, input.lat + 0.02, input.lon), -1, "a point 2 km north is off the map");
});

test("a wider travel distance spreads the prior out", () => {
  const tight = buildScenario({ ...input, priorScaleM: 100 });
  const wide = buildScenario({ ...input, priorScaleM: 2000 });
  assert.ok(Math.max(...tight.prior) > Math.max(...wide.prior));
});

test("bad mission input is rejected with a readable message", () => {
  assert.throws(() => validateMissionInput({ ...input, name: "x" }), /name/);
  assert.throws(() => validateMissionInput({ ...input, lat: "north" }), /Latitude/);
  assert.throws(() => validateMissionInput({ ...input, lon: 200 }), /Longitude/);
  assert.throws(() => validateMissionInput({ ...input, radiusM: 50 }), /radius/);
  assert.throws(() => validateMissionInput({ ...input, priorScaleM: 1e6 }), /travel/);
  assert.deepEqual(validateMissionInput({ ...input, lat: "49.37", name: "  Test search " }), input);
});

test("sector centres sit inside their own sector", () => {
  const s = buildScenario(input);
  for (const label of ["A1", "B3", "C3", "E5"]) {
    const c = sectorCentre(s.grid, s.sectorsPerSide, label);
    assert.equal(sectorOfCell(s.grid, s.sectorsPerSide, cellAt(s.grid, c.lat, c.lon)), label);
  }
  // 5 x 5 sectors on the 2 km square of a 1 km radius: 0.4 km a side.
  close(sectorAreaKm2(s.grid, s.sectorsPerSide), 0.16, 1e-9);
});

test("bearings name the right direction", () => {
  const o = { lat: 49, lon: -123 };
  assert.equal(bearing(o, { lat: 49.01, lon: -123 }).word, "N");
  assert.equal(bearing(o, { lat: 49, lon: -122.99 }).word, "E");
  assert.equal(bearing(o, { lat: 48.99, lon: -123.01 }).word, "SW");
});
