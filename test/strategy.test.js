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
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildScenario } from "../src/lib/scenario.js";
import {
  initialState,
  applyNegativeSearch,
  cellsInSector,
  sectorLabels,
  sectorProbabilities,
  rankSectors,
  recordMissed,
} from "../src/lib/searchmap.js";

const TEAM_POD = 0.6;

function run(scn, chooseNext, teams) {
  const { grid, sectorsPerSide, prior } = scn;
  let state = initialState(scn);
  let missed = prior.map(() => 1);
  const foundBy = [];
  for (let n = 0; n < teams; n++) {
    const sector = chooseNext(state, missed, n);
    const cells = cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, TEAM_POD]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
    foundBy.push(prior.reduce((a, p, i) => a + p * (1 - missed[i]), 0));
  }
  return foundBy;
}

function strategies(scn) {
  const { grid, sectorsPerSide, prior } = scn;
  const labels = sectorLabels(sectorsPerSide);
  const poa0 = sectorProbabilities(initialState(scn), grid, sectorsPerSide);
  const staticOrder = [...labels].sort((a, b) => poa0[b] - poa0[a] || a.localeCompare(b));
  return {
    sightline: (state, missed) => rankSectors(state, missed, prior, grid, sectorsPerSide, { teamPod: TEAM_POD })[0].sector,
    static: (_s, _m, n) => staticOrder[n % staticOrder.length],
    sweep: (_s, _m, n) => labels[n % labels.length],
    // What a manager would do by hand with an up-to-date map: send the team to the sector with the
    // highest current probability.
    rerankPoa: (state) => {
      const poa = sectorProbabilities(state, grid, sectorsPerSide);
      return [...labels].sort((a, b) => poa[b] - poa[a] || a.localeCompare(b))[0];
    },
  };
}

const scenarios = [
  { name: "typical: 1 km radius, 400 m travel", radiusM: 1000, priorScaleM: 400 },
  { name: "wide: 2 km radius, 1500 m travel", radiusM: 2000, priorScaleM: 1500 },
  { name: "tight: 1 km radius, 150 m travel", radiusM: 1000, priorScaleM: 150 },
];

for (const s of scenarios) {
  test(`re-ranking finds the person sooner than a fixed plan (${s.name})`, (t) => {
    const scn = buildScenario({ name: s.name, lat: 49.37, lon: -122.945, radiusM: s.radiusM, priorScaleM: s.priorScaleM });
    const teams = 24;
    const plans = strategies(scn);
    const res = Object.fromEntries(Object.entries(plans).map(([k, f]) => [k, run(scn, f, teams)]));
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
