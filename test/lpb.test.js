// Published lost-person-behaviour rings (src/lib/lpb.js): the cited figures, the conversion to metres,
// and a starting map that counts the share of subjects beyond the map as outside it.
import test from "node:test";
import assert from "node:assert/strict";
import { LPB_CATEGORIES, lpbRingsM, lpbName, MILE_M } from "../src/lib/lpb.js";
import { buildScenario, validateMissionInput, validateRings } from "../src/lib/scenario.js";
import { initialState, sectorProbabilities } from "../src/lib/searchmap.js";

const FORM = { name: "Ring test", lat: 49.37, lon: -122.945, radiusM: 5000, priorScaleM: 400 };
const onMap = (scn) => Object.values(sectorProbabilities(initialState(scn), scn.grid, 4)).reduce((a, b) => a + b, 0);

test("the hiker row matches Sava et al. 2016 Table 1 and Koester's km figures", () => {
  const hiker = LPB_CATEGORIES.find((c) => c.id === "hiker");
  assert.deepEqual(hiker.miles, [0.7, 1.9, 3.6, 11.3]);
  // Koester's Instructor Guide prints 1.1 / 3.1 / 5.8 / 18.3 km for the same row.
  assert.deepEqual(lpbRingsM("hiker").map((m) => Math.round(m / 100) / 10), [1.1, 3.1, 5.8, 18.2]);
  assert.equal(lpbName("hiker"), "Hiker, temperate mountainous");
  assert.equal(MILE_M, 1609.344);
});

test("every category increases, has a source, and converts to whole metres", () => {
  for (const c of LPB_CATEGORIES) {
    const m = lpbRingsM(c.id);
    assert.equal(m.length, 4);
    for (let i = 1; i < 4; i++) assert.ok(m[i] > m[i - 1], c.id);
    assert.ok(m.every(Number.isInteger), c.id);
    assert.ok(c.source && c.terrain, c.id);
  }
  assert.equal(lpbRingsM("nope"), null);
});

test("a category fills the rings, replaces typed ones, and is remembered as the source", () => {
  const geo = validateMissionInput({ ...FORM, category: "child-4-6", rings: [1, 2, 3, 4] });
  assert.deepEqual(geo.rings, lpbRingsM("child-4-6"));
  assert.equal(geo.ringSource, "child-4-6");
  const scn = buildScenario(geo);
  assert.equal(scn.params.ringSource, "child-4-6");
  assert.throws(() => validateMissionInput({ ...FORM, category: "unicorn" }), /subject category/);
});

test("rings that fit the map keep 90% on the map, as before", () => {
  // Child 4-6: 95% ring 3.7 km inside a 5 km radius.
  const scn = buildScenario(validateMissionInput({ ...FORM, category: "child-4-6" }));
  assert.ok(Math.abs(onMap(scn) - 0.9) < 1e-9);
});

test("rings past the map: only the part on the map counts, the rest is outside", () => {
  // Hiker: 95% ring 18.2 km, the largest grid map is 10 km across (a segment map, 20 km). About three quarters of hikers are found
  // within it by these figures; never more than the usual 90%.
  const scn = buildScenario(validateMissionInput({ ...FORM, category: "hiker" }));
  const m = onMap(scn);
  assert.ok(m > 0.6 && m < 0.85, String(m));
  // Inner rings are wholly on the map, so their share is intact: 25% within 1.1 km, 50% within 3.1 km.
  // A smaller map holds less.
  const small = buildScenario(validateMissionInput({ ...FORM, radiusM: 2000, category: "hiker" }));
  assert.ok(onMap(small) < m);
  assert.ok(onMap(small) > 0.25);
});

test("typed rings must still fit the search radius; category rings may not", () => {
  assert.throws(() => validateRings([100, 200, 300, 6000], 5000), /must fit inside the search radius/);
  assert.deepEqual(validateRings([100, 200, 300, 6000], 5000, { beyondMap: true }), [100, 200, 300, 6000]);
});

test("the receipt names the published source without nested brackets", async () => {
  const { lpbBasis } = await import("../src/lib/lpb.js");
  assert.equal(lpbBasis("dementia"), "distance rings for a person with dementia in temperate mountainous terrain, from Koester's published ISRID data");
  assert.equal(lpbBasis("nope"), null);
});
