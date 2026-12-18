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

/** Sum of the map (should be 1, up to float error). */
export function total(state) {
  return state.p.reduce((a, b) => a + b, state.outside);
}
