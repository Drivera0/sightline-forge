/**
 * Prototype: does ranking by chance of a find per team-hour (POA × POD / hours, with travel from the
 * LKP) beat ranking by POA when plans are scored against team-HOURS instead of team count?
 *
 * Costs per assignment (src/lib/strategy.js, sectorCosts): walk from the LKP to the sector centre and
 * back at walkKmh, plus sector area / searchKm2PerHour. One set of defaults, not tuned: POD 0.6,
 * walk 3 km/h, a team searches 0.2 km² an hour. Sensitivity: walk 2 and 4 km/h.
 *
 * Only what held when measured is asserted: every curve rises and stays under the ceiling, the
 * effort-aware plan is never behind static or sweep, and on these three scenarios it lands within
 * 0.01 percentage points of POA re-ranking (the prior falls off with distance from the LKP, so the
 * highest-POA sectors are already the nearest ones). The numbers are printed, not claimed as a win.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildScenario } from "../src/lib/scenario.js";
import { compareByHours, effortChooser, sectorCosts, HOUR_STRATEGY_NAMES } from "../src/lib/strategy.js";
import { initialState, cellsInSector, sectorProbabilities } from "../src/lib/searchmap.js";

const scenarios = [
  { name: "typical: 1 km radius, 400 m travel", radiusM: 1000, priorScaleM: 400 },
  { name: "wide: 2 km radius, 1500 m travel", radiusM: 2000, priorScaleM: 1500 },
  { name: "tight: 1 km radius, 150 m travel", radiusM: 1000, priorScaleM: 150 },
];
const HOURS = 24;
const pct = (x) => `${(x * 100).toFixed(1)}%`;
// Measured on a 4 x 4 grid of sectors (the layout real missions used until Dec 19, 2026). The prior does
// not depend on the sector layout, so pinning the layout reproduces the measurement exactly.
const build = (s) => ({ ...buildScenario({ name: s.name, lat: 49.37, lon: -122.945, radiusM: s.radiusM, priorScaleM: s.priorScaleM }), sectorsPerSide: 4 });

for (const s of scenarios) {
  test(`effort-aware vs POA re-ranking against team-hours (${s.name})`, (t) => {
    const scn = build(s);
    const res = compareByHours(scn, { hours: HOURS });
    assert.equal(res.walkKmh, 3);
    assert.equal(res.searchKm2PerHour, 0.2);
    for (const k of HOUR_STRATEGY_NAMES) {
      const c = res.curves[k];
      assert.equal(c.length, HOURS);
      for (let h = 0; h < HOURS; h++) {
        assert.ok(c[h] >= 0 && c[h] <= res.ceiling + 1e-12, `${k}: above the ceiling at hour ${h + 1}`);
        if (h) assert.ok(c[h] >= c[h - 1] - 1e-12, `${k} fell at hour ${h + 1}`);
      }
    }
    for (let h = 0; h < HOURS; h++) {
      assert.ok(res.curves.effort[h] >= res.curves.static[h] - 1e-12, `effort behind static at hour ${h + 1}`);
      assert.ok(res.curves.effort[h] >= res.curves.sweep[h] - 1e-12, `effort behind sweep at hour ${h + 1}`);
      assert.ok(Math.abs(res.curves.effort[h] - res.curves.sightline[h]) < 1e-4, `effort and POA re-ranking differ by 0.01 points or more at hour ${h + 1}`);
    }
    const c = Object.values(res.costs).map((x) => x.total);
    t.diagnostic(`hours per assignment: ${Math.min(...c).toFixed(2)} (inner) to ${Math.max(...c).toFixed(2)} (corner), of which search ${res.costs.A1.search.toFixed(2)}`);
    t.diagnostic(`first picks: POA ${res.order.sightline.slice(0, 6).join(",")}; effort ${res.order.effort.slice(0, 6).join(",")}`);
    for (const walkKmh of [3, 2, 4]) {
      const r = walkKmh === 3 ? res : compareByHours(scn, { hours: HOURS, walkKmh });
      const row = [4, 8, 16, 24]
        .map((h) => `${h} h: POA ${pct(r.after[h].sightline)}, static ${pct(r.after[h].static)}, sweep ${pct(r.after[h].sweep)}, effort ${pct(r.after[h].effort)}`)
        .join("; ");
      const gap = Math.max(...r.curves.effort.map((v, i) => Math.abs(v - r.curves.sightline[i])));
      t.diagnostic(`walk ${walkKmh} km/h: ${row}; largest effort-POA gap ${(gap * 100).toFixed(4)} points`);
    }
  });
}

test("effort-aware picks a near sector over a far one with slightly higher POA", () => {
  // Synthetic map on the typical grid: corner A1 holds 10.5%, inner B2 holds 10%, the rest is spread
  // evenly. POA alone picks A1; per team-hour, B2 (1.49 h) beats A1 (1.96 h).
  const scn = build(scenarios[0]);
  const { grid, sectorsPerSide } = scn;
  const a1 = new Set(cellsInSector(grid, sectorsPerSide, "A1"));
  const b2 = new Set(cellsInSector(grid, sectorsPerSide, "B2"));
  const restCount = scn.prior.length - a1.size - b2.size;
  const prior = scn.prior.map((_, i) => (a1.has(i) ? 0.105 / a1.size : b2.has(i) ? 0.1 / b2.size : 0.695 / restCount));
  const syn = { ...scn, prior };
  const poa = sectorProbabilities(initialState(syn), grid, sectorsPerSide);
  assert.ok(poa.A1 > poa.B2);
  const costs = sectorCosts(syn);
  assert.ok(costs.A1.total > costs.B2.total);
  assert.equal(effortChooser(syn)(initialState(syn)), "B2");
  assert.equal(compareByHours(syn, { hours: 4 }).order.sightline[0], "A1");
});
