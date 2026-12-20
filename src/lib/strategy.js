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
  teamPodIn,
} from './searchmap.js';
import { sectorCentre, distanceM, sectorAreaKm2, layoutOf } from './scenario.js';

export const STRATEGY_NAMES = ['sightline', 'static', 'sweep', 'rerankPoa'];

/** P(found by n) for n = 1..teams when `chooseNext(state, missed, n)` picks each team's sector. */
export function runStrategy(scn, chooseNext, teams, teamPod) {
  const { grid, prior } = scn;
  const sectorsPerSide = layoutOf(scn);
  let state = initialState(scn);
  let missed = prior.map(() => 1);
  const foundBy = [];
  for (let n = 0; n < teams; n++) {
    const sector = chooseNext(state, missed, n);
    const cells = cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, teamPodIn(sectorsPerSide, sector, teamPod)]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
    foundBy.push(prior.reduce((a, p, i) => a + p * (1 - missed[i]), 0));
  }
  return foundBy;
}

/**
 * One step of a simple diffusion: every cell passes `rate` of its probability to its in-grid
 * neighbours (north, south, east, west), split equally. Mass on the map is kept; nothing leaves.
 * Cells are in reading order, idx = row * cols + col.
 */
export function diffuse(q, grid, rate) {
  const { rows, cols } = grid;
  const out = q.slice();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const nb = [];
      if (r > 0) nb.push(idx - cols);
      if (r < rows - 1) nb.push(idx + cols);
      if (c > 0) nb.push(idx - 1);
      if (c < cols - 1) nb.push(idx + 1);
      const give = q[idx] * rate;
      out[idx] -= give;
      for (const j of nb) out[j] += give / nb.length;
    }
  }
  return out;
}

/**
 * Like runStrategy, but the person moves: after every team, `drift` of each cell's remaining
 * probability spreads to its neighbours (diffuse). Scoring follows the moving person; the map the
 * strategies choose from does not model movement (neither does the app). Starts from the prior.
 */
export function runStrategyWithDrift(scn, chooseNext, teams, teamPod, drift) {
  const { grid, prior } = scn;
  const sectorsPerSide = layoutOf(scn);
  let state = initialState(scn);
  let missed = prior.map(() => 1);
  let q = prior.slice(); // where the person really is and not yet found (sums to the on-map share still unfound)
  let found = 0;
  const foundBy = [];
  for (let n = 0; n < teams; n++) {
    const sector = chooseNext(state, missed, n);
    const cells = cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, teamPodIn(sectorsPerSide, sector, teamPod)]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
    for (const [i, pod] of cells) {
      found += q[i] * pod;
      q[i] *= 1 - pod;
    }
    foundBy.push(found);
    q = diffuse(q, grid, drift);
  }
  return foundBy;
}

/** The sector-choosing rules, keyed by STRATEGY_NAMES. */
export function strategies(scn, teamPod) {
  const { grid, prior } = scn;
  const sectorsPerSide = layoutOf(scn);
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
export function compareStrategies(scn, { teams = 16, teamPod = 0.6, drift = 0 } = {}) {
  const plans = strategies(scn, teamPod);
  // drift > 0: the person moves between teams (see runStrategyWithDrift). Default 0: unchanged.
  const run = (k) => (drift > 0 ? runStrategyWithDrift(scn, plans[k], teams, teamPod, drift) : runStrategy(scn, plans[k], teams, teamPod));
  const curves = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, run(k)]));
  const teamsToHalf = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, teamsToReach(curves[k], 0.5)]));
  const after = {};
  for (const n of CHECKPOINTS) {
    if (n <= teams) after[n] = Object.fromEntries(STRATEGY_NAMES.map((k) => [k, curves[k][n - 1]]));
  }
  const ceiling = Math.min(1, scn.prior.reduce((a, b) => a + b, 0));
  return { teams, teamPod, ceiling, curves, teamsToHalf, after };
}

/* ------------------------------------------------------------------------------------------------
 * Effort-aware prototype (not wired into the app). Scores plans against team-HOURS, not team count.
 *
 * Each assignment costs one team:
 *   travel out  = distance(LKP, sector centre) / walkKmh   (the LKP is the staging point)
 *   search      = sector area / searchKm2PerHour
 *   travel back = the same as travel out
 * Default searchKm2PerHour = 0.2: a ground team of 4 walking about 33 m apart (W/S near 0.9, which
 * gives POD about 0.6 for a 30 m sweep width) at 1.5 km/h in terrain covers 4 × 0.033 km × 1.5 km/h,
 * about 0.2 km² an hour. Default walkKmh = 3 (walking to the sector on trails and open ground).
 * Straight-line distance, so travel is a lower bound on real approach time.
 *
 * The chance of a find grows linearly through the search phase of an assignment (an approximation:
 * the team covers the sector at an even rate) and not at all while travelling. Effort is counted
 * end to end, so the next assignment starts when the team is back at the LKP. Team-hours do not depend
 * on how many teams run at once, so one sequence of assignments stands for the whole effort.
 * ---------------------------------------------------------------------------------------------- */

export const EFFORT_DEFAULTS = { teamPod: 0.6, walkKmh: 3, searchKm2PerHour: 0.2 };
export const HOUR_STRATEGY_NAMES = ['sightline', 'static', 'sweep', 'effort'];

/** Hours one team spends on each sector: { [label]: { travelOneWay, search, total } }. */
export function sectorCosts(scn, { walkKmh = EFFORT_DEFAULTS.walkKmh, searchKm2PerHour = EFFORT_DEFAULTS.searchKm2PerHour } = {}) {
  if (!(walkKmh > 0) || !(searchKm2PerHour > 0)) throw new Error('walkKmh and searchKm2PerHour must be positive');
  const { grid, lkp } = scn;
  const sectorsPerSide = layoutOf(scn);
  return Object.fromEntries(
    sectorLabels(sectorsPerSide).map((s) => {
      // Grid sectors are equal squares; a segment searches in proportion to its own area.
      const search = sectorAreaKm2(grid, sectorsPerSide, s) / searchKm2PerHour;
      const travelOneWay = distanceM(lkp, sectorCentre(grid, sectorsPerSide, s)) / 1000 / walkKmh;
      return [s, { travelOneWay, search, total: 2 * travelOneWay + search }];
    }),
  );
}

/** Chooser: the sector with the highest POA × POD / hours on the current map (ties by label). */
export function effortChooser(scn, { teamPod = EFFORT_DEFAULTS.teamPod, ...rates } = {}) {
  const { grid } = scn;
  const sectorsPerSide = layoutOf(scn);
  const costs = sectorCosts(scn, rates);
  return (state) => {
    const poa = sectorProbabilities(state, grid, sectorsPerSide);
    let best = null;
    let bestRate = -Infinity;
    for (const s of Object.keys(poa).sort()) {
      const rate = (poa[s] * teamPodIn(sectorsPerSide, s, teamPod)) / costs[s].total;
      if (rate > bestRate + 1e-15) {
        best = s;
        bestRate = rate;
      }
    }
    return best;
  };
}

/**
 * P(found) at hours 1..hours of cumulative team effort when `chooseNext(state, missed, n)` picks each
 * assignment, with costs from sectorCosts. Exact on the map like runStrategy; within an assignment the
 * gain is spread evenly over the search phase. Also returns the sequence of assignments.
 */
export function runStrategyByHours(scn, chooseNext, { hours = 24, teamPod = EFFORT_DEFAULTS.teamPod, ...rates } = {}) {
  const { grid, prior } = scn;
  const sectorsPerSide = layoutOf(scn);
  const costs = sectorCosts(scn, rates);
  let state = initialState(scn);
  let missed = prior.map(() => 1);
  let found = 0;
  let t = 0;
  const legs = []; // { sector, start, searchStart, searchEnd, end, before, after }
  for (let n = 0; t < hours; n++) {
    const sector = chooseNext(state, missed, n);
    const c = costs[sector];
    const cells = cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, teamPodIn(sectorsPerSide, sector, teamPod)]);
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
    const after = prior.reduce((a, p, i) => a + p * (1 - missed[i]), 0);
    legs.push({ sector, start: t, searchStart: t + c.travelOneWay, searchEnd: t + c.travelOneWay + c.search, end: t + c.total, before: found, after });
    found = after;
    t += c.total;
  }
  const at = (h) => {
    const leg = legs.find((l) => h < l.end) ?? legs[legs.length - 1];
    if (h <= leg.searchStart) return leg.before;
    if (h >= leg.searchEnd) return leg.after;
    return leg.before + ((leg.after - leg.before) * (h - leg.searchStart)) / (leg.searchEnd - leg.searchStart);
  };
  const curve = [];
  for (let h = 1; h <= hours; h++) curve.push(at(h));
  return { curve, legs };
}

const HOUR_CHECKPOINTS = [4, 8, 16, 24];

/**
 * Compare sightline (re-rank by POA), static, sweep and effort-aware (POA × POD / hours) by the chance
 * of a find against cumulative team-hours.
 * @returns {{ hours, teamPod, walkKmh, searchKm2PerHour, ceiling,
 *   costs: Record<string, {travelOneWay:number, search:number, total:number}>,
 *   curves: Record<string, number[]>,            // P(found) at hour h, index h-1
 *   order: Record<string, string[]>,             // sectors in the order each plan took them
 *   after: Record<number, Record<string, number>> // at 4, 8, 16 and 24 hours (when run that far)
 * }}
 */
export function compareByHours(scn, { hours = 24, teamPod = EFFORT_DEFAULTS.teamPod, walkKmh = EFFORT_DEFAULTS.walkKmh, searchKm2PerHour = EFFORT_DEFAULTS.searchKm2PerHour } = {}) {
  const rates = { walkKmh, searchKm2PerHour };
  const plans = { ...strategies(scn, teamPod), effort: effortChooser(scn, { teamPod, ...rates }) };
  const runs = Object.fromEntries(HOUR_STRATEGY_NAMES.map((k) => [k, runStrategyByHours(scn, plans[k], { hours, teamPod, ...rates })]));
  const curves = Object.fromEntries(HOUR_STRATEGY_NAMES.map((k) => [k, runs[k].curve]));
  const order = Object.fromEntries(HOUR_STRATEGY_NAMES.map((k) => [k, runs[k].legs.map((l) => l.sector)]));
  const after = {};
  for (const h of HOUR_CHECKPOINTS) {
    if (h <= hours) after[h] = Object.fromEntries(HOUR_STRATEGY_NAMES.map((k) => [k, curves[k][h - 1]]));
  }
  const ceiling = Math.min(1, scn.prior.reduce((a, b) => a + b, 0));
  return { hours, teamPod, walkKmh, searchKm2PerHour, ceiling, costs: sectorCosts(scn, rates), curves, order, after };
}
