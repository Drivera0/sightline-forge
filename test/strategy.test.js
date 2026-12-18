/**
 * Does the ranking Sightline shows actually help? This compares three ways to send search teams,
 * one sector per team, each team searching at POD 0.6:
 *
 *   - Sightline: before every team, re-rank sectors on the updated map (what the app recommends).
 *   - Static: rank sectors once by their starting probability and work down the list.
 *   - Sweep: work through the sectors in grid order, A1, A2, ... D4.
 *
 * The chance the person has been found after n teams is computed exactly, not sampled:
 *   P(found by n) = sum over cells of prior[i] * (1 - missed[i])
 * where missed[i] is the product of (1 - pod) over every search that covered cell i.
 * The person may be outside the map (10% here); no plan can find them there.
 *
 * The runs themselves live in src/lib/strategy.js, which the app also uses for its
 * "Does re-ranking help?" card.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildScenario } from "../src/lib/scenario.js";
import { compareStrategies, diffuse } from "../src/lib/strategy.js";

const TEAM_POD = 0.6;

const scenarios = [
  { name: "typical: 1 km radius, 400 m travel", radiusM: 1000, priorScaleM: 400 },
  { name: "wide: 2 km radius, 1500 m travel", radiusM: 2000, priorScaleM: 1500 },
  { name: "tight: 1 km radius, 150 m travel", radiusM: 1000, priorScaleM: 150 },
];

for (const s of scenarios) {
  test(`re-ranking finds the person sooner than a fixed plan (${s.name})`, (t) => {
    const scn = buildScenario({ name: s.name, lat: 49.37, lon: -122.945, radiusM: s.radiusM, priorScaleM: s.priorScaleM });
    const teams = 24;
    const { curves: res } = compareStrategies(scn, { teams, teamPod: TEAM_POD });
    for (let n = 0; n < teams; n++) {
      // Greedy POS is optimal for equal-cost searches with this detection model (Stone, Theory of
      // Optimal Search), so it can never fall behind either fixed plan.
      assert.ok(res.sightline[n] >= res.static[n] - 1e-12, `behind static after ${n + 1} teams`);
      assert.ok(res.sightline[n] >= res.sweep[n] - 1e-12, `behind sweep after ${n + 1} teams`);
      assert.ok(res.sightline[n] <= 0.9 + 1e-12, "cannot find a person who is outside the map");
      // With equal sectors and one team POD, POS is POA times POD, so ranking by POS is the same as
      // re-ranking by the updated POA. The gain over the fixed plans comes from keeping the map
      // updated after every search, which is the bookkeeping Sightline does, not from the formula.
      assert.ok(Math.abs(res.sightline[n] - res.rerankPoa[n]) < 1e-12, `differs from POA re-ranking after ${n + 1} teams`);
    }
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    const toHalf = (r) => {
      const i = r.findIndex((x) => x >= 0.5);
      return i < 0 ? `more than ${teams}` : String(i + 1);
    };
    t.diagnostic(`teams to reach 50%: Sightline ${toHalf(res.sightline)}, static ${toHalf(res.static)}, sweep ${toHalf(res.sweep)}`);
    for (const n of [4, 8, 16, 24]) {
      t.diagnostic(`after ${n} teams: Sightline ${pct(res.sightline[n - 1])}, static ${pct(res.static[n - 1])}, sweep ${pct(res.sweep[n - 1])}`);
    }
  });
}

/**
 * A moving subject. Between teams, 10% of each cell's remaining probability spreads to its
 * neighbours (a simple diffusion), and scoring follows that moving person. Sightline's map does not
 * model movement, so its edge is not guaranteed here (Stone's optimality assumes a still target).
 * What this checks is only what held when measured: Sightline stays within 1 percentage point of
 * the better fixed plan at every step, and every curve rises and stays under the ceiling. The
 * numbers are printed so they can be read, not to claim a win.
 */
const DRIFT = 0.1;

test("diffusion keeps the probability on the map and moves it to neighbours", () => {
  const grid = { rows: 3, cols: 3 };
  const q = [0, 0, 0, 0, 1, 0, 0, 0, 0];
  const out = diffuse(q, grid, DRIFT);
  assert.ok(Math.abs(out.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  assert.ok(Math.abs(out[4] - 0.9) < 1e-12);
  for (const i of [1, 3, 5, 7]) assert.ok(Math.abs(out[i] - 0.025) < 1e-12);
  for (const i of [0, 2, 6, 8]) assert.equal(out[i], 0);
});

for (const s of scenarios) {
  test(`moving subject, ${DRIFT * 100}% drift per team: how the plans compare (${s.name})`, (t) => {
    const scn = buildScenario({ name: s.name, lat: 49.37, lon: -122.945, radiusM: s.radiusM, priorScaleM: s.priorScaleM });
    const teams = 24;
    const still = compareStrategies(scn, { teams, teamPod: TEAM_POD });
    const moving = compareStrategies(scn, { teams, teamPod: TEAM_POD, drift: DRIFT });
    const res = moving.curves;
    for (const k of Object.keys(res)) {
      for (let n = 0; n < teams; n++) {
        assert.ok(res[k][n] <= 0.9 + 1e-12, `${k}: cannot find a person who is outside the map`);
        if (n) assert.ok(res[k][n] >= res[k][n - 1] - 1e-12, `${k} fell after ${n + 1} teams`);
      }
    }
    for (let n = 0; n < teams; n++) {
      assert.ok(res.sightline[n] >= res.sweep[n] - 0.01, `more than 1 point behind sweep after ${n + 1} teams`);
      assert.ok(res.sightline[n] >= res.static[n] - 0.01, `more than 1 point behind static after ${n + 1} teams`);
    }
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    const half = (r) => r.teamsToHalf;
    const fmt = (h) => `Sightline ${h.sightline ?? `>${teams}`}, static ${h.static ?? `>${teams}`}, sweep ${h.sweep ?? `>${teams}`}`;
    t.diagnostic(`teams to reach 50%: still ${fmt(half(still))}; moving ${fmt(half(moving))}`);
    for (const n of [4, 8, 16]) {
      const a = still.curves, b = res;
      t.diagnostic(
        `after ${n} teams, still: Sightline ${pct(a.sightline[n - 1])}, static ${pct(a.static[n - 1])}, sweep ${pct(a.sweep[n - 1])}; ` +
          `moving: Sightline ${pct(b.sightline[n - 1])}, static ${pct(b.static[n - 1])}, sweep ${pct(b.sweep[n - 1])}`,
      );
    }
    const worst = (other) => Math.max(...res.sightline.map((v, i) => res[other][i] - v));
    t.diagnostic(`moving: most Sightline was ever behind static ${(worst("static") * 100).toFixed(2)} points, behind sweep ${(worst("sweep") * 100).toFixed(2)} points (negative: never behind)`);
  });
}
