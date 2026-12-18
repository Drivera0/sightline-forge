/**
 * Search probability map: where the missing person may be, and how that changes as areas are searched.
 *
 * The map is a grid of cells. Each cell holds the probability that the person is in it; `outside` holds
 * the probability that they are outside the mapped area. Everything always sums to 1.
 *
 * When a search of some cells finds nobody, Bayes' rule moves probability away from them:
 *   new p[i] = p[i] * (1 - pod[i]) / (1 - sum_j p[j] * pod[j])
 * where pod is the probability of detection: how likely that search was to find the person if they
 * were there. A search never takes a cell to zero, so the app never says an area is free of the person;
 * it reports how well each area has been searched.
 *
 * All functions are pure: they return new objects and never change their inputs.
 */

/** Starting map from a mission's prior. */
export function initialState(mission) {
  const p = mission.prior.slice();
  const inCells = p.reduce((a, b) => a + b, 0);
  return { p, outside: Math.max(0, 1 - inCells) };
}

/**
 * A search of some cells found nobody.
 * @param {{p: number[], outside: number}} state
 * @param {Array<[number, number]>} cells pairs of [cell index, pod in 0..1]; a cell may appear once
 */
export function applyNegativeSearch(state, cells) {
  const p = state.p.slice();
  if (cells.length === 0) return { p, outside: state.outside };
  const seen = new Set();
  let found = 0;
  for (const [idx, pod] of cells) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= p.length) throw new Error(`cell ${idx} is not on the map`);
    if (!(pod >= 0 && pod <= 1)) throw new Error(`pod ${pod} must be between 0 and 1`);
    if (seen.has(idx)) throw new Error(`cell ${idx} appears twice in one search`);
    seen.add(idx);
    found += p[idx] * pod;
  }
  const remaining = 1 - found;
  if (!(remaining > 0)) throw new Error("a search cannot remove all probability");
  for (const [idx, pod] of cells) p[idx] *= 1 - pod;
  for (let i = 0; i < p.length; i++) p[i] /= remaining;
  return { p, outside: state.outside / remaining };
}

/** Sector label ("A1" .. "D4") of a cell. Rows A.. run north to south, columns 1.. west to east. */
export function sectorOfCell(grid, sectorsPerSide, idx) {
  const row = Math.floor(idx / grid.cols);
  const col = idx % grid.cols;
  const sRow = Math.floor((row * sectorsPerSide) / grid.rows);
  const sCol = Math.floor((col * sectorsPerSide) / grid.cols);
  return String.fromCharCode(65 + sRow) + String(sCol + 1);
}

/** All sector labels, in reading order. */
export function sectorLabels(sectorsPerSide) {
  const out = [];
  for (let r = 0; r < sectorsPerSide; r++) {
    for (let c = 0; c < sectorsPerSide; c++) out.push(String.fromCharCode(65 + r) + String(c + 1));
  }
  return out;
}

/** Cell indices in a sector. */
export function cellsInSector(grid, sectorsPerSide, label) {
  if (!/^[A-Z][1-9][0-9]*$/.test(label)) throw new Error(`"${label}" is not a sector label`);
  const sRow = label.charCodeAt(0) - 65;
  const sCol = Number(label.slice(1)) - 1;
  if (sRow >= sectorsPerSide || sCol >= sectorsPerSide || sCol < 0) throw new Error(`no sector ${label}`);
  const out = [];
  for (let idx = 0; idx < grid.rows * grid.cols; idx++) {
    if (sectorOfCell(grid, sectorsPerSide, idx) === label) out.push(idx);
  }
  return out;
}

/** Probability that the person is in each sector (POA), and the map total including outside. */
export function sectorProbabilities(state, grid, sectorsPerSide) {
  const poa = Object.fromEntries(sectorLabels(sectorsPerSide).map((s) => [s, 0]));
  for (let i = 0; i < state.p.length; i++) poa[sectorOfCell(grid, sectorsPerSide, i)] += state.p[i];
  return poa;
}

/**
 * Cumulative POD of a sector: the chance that all searches so far would have found the person if
 * they were in it, weighted by where in the sector the prior put them.
 *   POD = 1 - (current share of sector mass relative to prior, before renormalising)
 * Computed from the per-cell "still missed" factors the app keeps.
 */
export function sectorCoverage(missed, prior, grid, sectorsPerSide) {
  const num = {};
  const den = {};
  for (let i = 0; i < prior.length; i++) {
    const s = sectorOfCell(grid, sectorsPerSide, i);
    num[s] = (num[s] ?? 0) + prior[i] * missed[i];
    den[s] = (den[s] ?? 0) + prior[i];
  }
  return Object.fromEntries(Object.keys(den).map((s) => [s, den[s] > 0 ? 1 - num[s] / den[s] : 0]));
}

/** Multiply per-cell "still missed" factors by (1 - pod) for a search. Pure. */
export function recordMissed(missed, cells) {
  const out = missed.slice();
  for (const [idx, pod] of cells) out[idx] *= 1 - pod;
  return out;
}

/**
 * Rank sectors for the next team. A team that searches a sector at `teamPod` would find the person
 * there with probability POA x teamPod (probability of success, POS). Sectors with an open
 * assignment are skipped. Returns the best first, with the numbers behind each.
 */
export function rankSectors(state, missed, prior, grid, sectorsPerSide, { teamPod = 0.6, exclude = [] } = {}) {
  const poa = sectorProbabilities(state, grid, sectorsPerSide);
  const coverage = sectorCoverage(missed, prior, grid, sectorsPerSide);
  const skip = new Set(exclude);
  return Object.keys(poa)
    .filter((s) => !skip.has(s))
    .map((s) => ({ sector: s, poa: poa[s], coverage: coverage[s], pos: poa[s] * teamPod }))
    .sort((a, b) => b.pos - a.pos || a.sector.localeCompare(b.sector));
}

/**
 * Limit a search so that no cell's cumulative POD passes `podCap`.
 *
 * Independent looks at a cell combine as products of their miss probabilities: after looks with
 * pod_1..pod_n the cumulative POD is 1 - (1-pod_1)(1-pod_2)...(1-pod_n). That is the standard
 * treatment and it is what `recordMissed` and `applyNegativeSearch` do. On top of it the app holds a
 * ceiling: however many times a cell is searched, it never counts as searched beyond `podCap`.
 *
 * Returns the same cells with the POD each one can still be credited, given `missed` so far. Pass the
 * result to both `applyNegativeSearch` and `recordMissed`. Pure.
 */
export function capLook(missed, cells, podCap = 1) {
  const floor = 1 - podCap;
  return cells.map(([idx, pod]) => {
    const before = missed[idx];
    const after = Math.min(before, Math.max(before * (1 - pod), floor));
    return [idx, before > 0 ? 1 - after / before : 0];
  });
}

/**
 * Search credit from drone detections that a reviewer dismissed as "not a person".
 *
 * One photo of a cell is one look, however many detections in that photo touch the cell. So the
 * credit is counted once per photo (frame) and cell: two dismissed detections from the same photo
 * that share a cell credit it once, while dismissed detections from different photos are separate
 * looks and combine as a product of misses.
 *
 * @param {Array<{id?: string, frame?: string, cells: number[]}>} dismissed dismissed drone detections
 * @param {number} reviewPod POD of a person reviewing the photo
 * @returns {Array<Array<[number, number]>>} one search per photo, each cell at most once
 */
export function reviewLooks(dismissed, reviewPod) {
  const byFrame = new Map();
  for (const d of dismissed) {
    const key = d.frame ?? d.id;
    if (!byFrame.has(key)) byFrame.set(key, new Set());
    for (const c of d.cells ?? []) byFrame.get(key).add(c);
  }
  return [...byFrame.values()]
    .filter((cells) => cells.size > 0)
    .map((cells) => [...cells].sort((a, b) => a - b).map((c) => [c, reviewPod]));
}

/**
 * Plan for several teams at once. Picks the sector with the best probability of success, then
 * assumes that team finds nobody (the same Bayes update the map uses), re-ranks, and picks again,
 * so the teams are spread over the sectors most worth searching together.
 *
 * Each item has the numbers at the time it was chosen: `poa` and `coverage` of the sector, `pos` =
 * poa x teamPod given that the teams before it found nobody, and `cumulativePos`: the chance, on the
 * map as it is now, that the person is found by the plan up to and including this team.
 *
 * `first` lists sectors to take first, in that order (for example a sector holding a confirmed lead);
 * the rest are chosen greedily. `exclude` lists sectors never to choose. Pure.
 */
export function planTeams(state, missed, prior, grid, sectorsPerSide, { teams = 1, teamPod = 0.6, exclude = [], first = [] } = {}) {
  const skip = new Set(exclude);
  const forced = [...new Set(first)].filter((s) => !skip.has(s));
  const plan = [];
  let s = state;
  let m = missed;
  let allMiss = 1; // chance that every team in the plan so far finds nobody
  while (plan.length < teams) {
    const ranked = rankSectors(s, m, prior, grid, sectorsPerSide, { teamPod, exclude: [...skip] });
    if (ranked.length === 0) break; // no sectors left
    const wanted = forced.shift();
    const pick = wanted ? ranked.find((r) => r.sector === wanted) : ranked[0];
    if (!pick) continue; // `wanted` is not a sector on this map: ignore it
    allMiss *= 1 - pick.pos;
    plan.push({ ...pick, cumulativePos: 1 - allMiss });
    const cells = cellsInSector(grid, sectorsPerSide, pick.sector).map((i) => [i, teamPod]);
    s = applyNegativeSearch(s, cells);
    m = recordMissed(m, cells);
    skip.add(pick.sector);
  }
  return plan;
}

/** Sum of the map (should be 1, up to float error). */
export function total(state) {
  return state.p.reduce((a, b) => a + b, state.outside);
}

/**
 * POD from search effort with Koopman's random-search formula: POD = 1 - exp(-W / S), for a team
 * walking parallel tracks S metres apart with an effective sweep width W metres (how wide a strip
 * they would reliably search; it depends on terrain, cover and the subject). Also gives the largest
 * recordable POD choice that does not overstate it. Pure.
 */
export function podFromEffort({ spacingM, sweepWidthM }, choices = [0.3, 0.5, 0.7, 0.9]) {
  const S = Number(spacingM);
  const W = Number(sweepWidthM);
  if (!(S > 0) || !(W > 0)) throw new Error('Give the track spacing and the sweep width as positive numbers of metres.');
  const pod = 1 - Math.exp(-W / S);
  const recordAs = [...choices].sort((a, b) => b - a).find((c) => c <= pod + 1e-9) ?? null;
  return { pod, coverage: W / S, recordAs };
}
