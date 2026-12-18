/**
 * Does the ranking Sightline shows actually help? Compares ways to send search teams, one sector
 * per team, each team searching at the same POD:
 *
 *   - sightline: before every team, re-rank sectors on the updated map (what the app recommends).
 *   - static:    rank sectors once by their starting probability and work down the list.
 *   - sweep:     work through the sectors in grid order, A1, A2, ... D4.
 *   - rerankPoa: send each team to the sector with the highest current probability (what a manager
 *                would do by hand with an up-to-date map).
 *
 * The chance the person has been found after n teams is computed exactly, not sampled:
 *   P(found by n) = sum over cells of prior[i] * (1 - missed[i])
 * where missed[i] is the product of (1 - pod) over every search that covered cell i.
 * Probability outside the map can never be found, so every curve stays under `ceiling`.
 *
 * Pure: no Forge, no storage. Used by the mission backend and the tests.
 */
import {
  initialState,
  applyNegativeSearch,
  cellsInSector,
  sectorLabels,
  sectorProbabilities,
  rankSectors,
  recordMissed,
} from './searchmap.js';

export const STRATEGY_NAMES = ['sightline', 'static', 'sweep', 'rerankPoa'];

/** P(found by n) for n = 1..teams when `chooseNext(state, missed, n)` picks each team's sector. */
export function runStrategy(scn, chooseNext, teams, teamPod) {
  const { grid, sectorsPerSide, prior } = scn;
  let state = initialState(scn);
  let missed = prior.map(() => 1);
  const foundBy = [];
  for (let n = 0; n < teams; n++) {
    const sector = chooseNext(state, missed, n);
    const cells = cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, teamPod]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
    foundBy.push(prior.reduce((a, p, i) => a + p * (1 - missed[i]), 0));
  }
  return foundBy;
}

/** The sector-choosing rules, keyed by STRATEGY_NAMES. */
export function strategies(scn, teamPod) {
  const { grid, sectorsPerSide, prior } = scn;
  const labels = sectorLabels(sectorsPerSide);
  const poa0 = sectorProbabilities(initialState(scn), grid, sectorsPerSide);
  const staticOrder = [...labels].sort((a, b) => poa0[b] - poa0[a] || a.localeCompare(b));
  return {
    sightline: (state, missed) => rankSectors(state, missed, prior, grid, sectorsPerSide, { teamPod })[0].sector,
    static: (_s, _m, n) => staticOrder[n % staticOrder.length],
    sweep: (_s, _m, n) => labels[n % labels.length],
    rerankPoa: (state) => {
      const poa = sectorProbabilities(state, grid, sectorsPerSide);
      return [...labels].sort((a, b) => poa[b] - poa[a] || a.localeCompare(b))[0];
    },
  };
}

/** 1-based number of teams for a curve to reach `target`, or null if it never does within the run. */
export const teamsToReach = (curve, target = 0.5) => {
  const i = curve.findIndex((x) => x >= target - 1e-12);
  return i < 0 ? null : i + 1;
};

const CHECKPOINTS = [4, 8, 16];

/**
 * Run every strategy on a scenario.
 * @returns {{
 *   teams: number, teamPod: number, ceiling: number,
 *   curves: Record<string, number[]>,          // P(found by n), index n-1
 *   teamsToHalf: Record<string, number|null>,  // teams to reach 50%, null if not within `teams`
 *   after: Record<number, Record<string, number>>, // value after 4, 8 and 16 teams (when run that far)
 * }}
 */
export function compareStrategies(scn, { teams = 16, teamPod = 0.6 } = {}) {
  const plans = strategies(scn, teamPod);
  const curves = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, runStrategy(scn, plans[k], teams, teamPod)]));
  const teamsToHalf = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, teamsToReach(curves[k], 0.5)]));
  const after = {};
  for (const n of CHECKPOINTS) {
    if (n <= teams) after[n] = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, curves[k][n - 1]]));
  }
  const ceiling = Math.min(1, scn.prior.reduce((a, b) => a + b, 0));
  return { teams, teamPod, ceiling, curves, teamsToHalf, after };
}
