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

/**
 * The sector layout every function below takes as `sectorsPerSide`: either a number n (an n x n grid
 * of square sectors A1 .. D4 for n = 4), or a segment layout for a mission built from CalTopo or
 * SARTopo segments: { kind: 'segments', labels, cellSector, cells } where cellSector[i] is the label
 * of the segment holding cell i (null when no segment does) and cells[label] lists its cells. A cell
 * in no segment belongs to no sector: it starts at zero and is left out of every sector's numbers.
 */
const isSegments = (L) => L !== null && typeof L === 'object';

/**
 * Find a sector of this layout from what a person or an agent typed: case and spacing do not matter,
 * and a leading "sector" or "segment" is allowed. Returns the sector's own label, or null.
 */
export function resolveSector(sectorsPerSide, input) {
  const want = String(input ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!want) return null;
  const bare = want.replace(/^(sector|segment)\s+/, '');
  const labels = sectorLabels(sectorsPerSide);
  return labels.find((l) => l.toLowerCase() === want) ?? labels.find((l) => l.toLowerCase() === bare) ?? null;
}

/** The valid sector names for an error message: "A1 to D4" for the grid, the segment names otherwise. */
export function sectorNamesText(sectorsPerSide) {
  if (!isSegments(sectorsPerSide)) {
    const labels = sectorLabels(sectorsPerSide);
    return `${labels[0]} to ${labels.at(-1)}`;
  }
  return sectorsPerSide.labels.map((l) => `"${l}"`).join(', ');
}

/** Sector label ("A1" .. "D4") of a cell. Rows A.. run north to south, columns 1.. west to east. Null for a cell in no segment. */
export function sectorOfCell(grid, sectorsPerSide, idx) {
  if (isSegments(sectorsPerSide)) return sectorsPerSide.cellSector[idx] ?? null;
  const row = Math.floor(idx / grid.cols);
  const col = idx % grid.cols;
  const sRow = Math.floor((row * sectorsPerSide) / grid.rows);
  const sCol = Math.floor((col * sectorsPerSide) / grid.cols);
  return String.fromCharCode(65 + sRow) + String(sCol + 1);
}

/** All sector labels, in reading order. */
export function sectorLabels(sectorsPerSide) {
  if (isSegments(sectorsPerSide)) return sectorsPerSide.labels.slice();
  const out = [];
  for (let r = 0; r < sectorsPerSide; r++) {
    for (let c = 0; c < sectorsPerSide; c++) out.push(String.fromCharCode(65 + r) + String(c + 1));
  }
  return out;
}

/** Cell indices in a sector. */
export function cellsInSector(grid, sectorsPerSide, label) {
  if (isSegments(sectorsPerSide)) {
    const cells = sectorsPerSide.cells?.[label];
    if (!cells) throw new Error(`no sector ${label}`);
    return cells.slice();
  }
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
  for (let i = 0; i < state.p.length; i++) {
    const s = sectorOfCell(grid, sectorsPerSide, i);
    if (s !== null) poa[s] += state.p[i];
  }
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
    if (s === null) continue;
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
 * The POD one team reaches in a sector, for the same effort that gives `teamPod` in a sector of
 * average size. On a grid every sector is the same size, so this is `teamPod`. On segments drawn in
 * CalTopo or SARTopo the sizes differ: the same team-hours spread over twice the ground give half
 * the coverage, and by Koopman's random-search formula POD = 1 - exp(-coverage). Without this a
 * large segment would rank as if one team could search it as thoroughly as a small one.
 */
export function teamPodIn(sectorsPerSide, sector, teamPod) {
  const list = sectorsPerSide?.sectors;
  if (!Array.isArray(list) || !(teamPod > 0 && teamPod < 1)) return teamPod;
  const areas = list.map((x) => x.areaKm2).filter((a) => a > 0);
  const area = list.find((x) => x.label === sector)?.areaKm2;
  if (!(area > 0) || !areas.length) return teamPod;
  const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
  return 1 - Math.exp((Math.log(1 - teamPod) * mean) / area);
}

/** Two sectors whose chance of a find differs by no more than this (0.05 percentage points) are tied. */
export const TIE_TOLERANCE = 0.0005;

/**
 * Chance that one more team, searching every cell of a sector at `teamPod`, finds the person there
 * (probability of success, POS), on the map as it is now.
 *
 * Given the person is in cell i, the earlier searches have already missed them there (that is what
 * the posterior p[i] says), and the new team detects them with the POD that `capLook` credits the
 * look: teamPod while the cell is well below the ceiling, less once its cumulative POD nears
 * `podCap`, nothing once it is at the ceiling. So
 *   POS(sector) = sum over its cells of p[i] x credited[i]
 * which is the same credit the app records when the team reports back, so the ranking, the plan and
 * the recorded result use one number. Without a ceiling (podCap 1) this is POA x teamPod.
 * @returns {Record<string, number>} POS by sector label
 */
export function sectorPos(state, missed, grid, sectorsPerSide, { teamPod = 0.6, podCap = 1 } = {}) {
  const pos = Object.fromEntries(sectorLabels(sectorsPerSide).map((s) => [s, 0]));
  const podOf = Object.fromEntries(Object.keys(pos).map((s) => [s, teamPodIn(sectorsPerSide, s, teamPod)]));
  const credited = capLook(
    missed,
    state.p.map((_, i) => [i, podOf[sectorOfCell(grid, sectorsPerSide, i)] ?? teamPod]),
    podCap,
  );
  for (const [i, pod] of credited) {
    const s = sectorOfCell(grid, sectorsPerSide, i);
    if (s !== null) pos[s] += state.p[i] * pod;
  }
  return pos;
}

/**
 * Rank sectors for the next team by the chance a team at `teamPod` finds the person there (POS, see
 * `sectorPos`). A sector already searched close to the POD ceiling ranks below a less searched one
 * with the same POA, because a new team can add less there. Sectors with an open assignment are
 * skipped.
 *
 * Sectors whose POS is within TIE_TOLERANCE of the best in their group are a tie. A tie is broken by
 * distance from the last known point (nearer first: shorter travel, more time searching), given as
 * `distance` (metres by sector, compared to the nearest 10 m), then by name. Without `distance` the
 * order is plain POS, then name. Each item carries `tiedWith`: how many other sectors
 * share its tie (0 when none), and `tieGroup`: the first sector of its tie (itself when none).
 * Returns the best first, with the numbers behind each.
 */
export function rankSectors(state, missed, prior, grid, sectorsPerSide, { teamPod = 0.6, exclude = [], podCap = 1, distance = null } = {}) {
  const poa = sectorProbabilities(state, grid, sectorsPerSide);
  const coverage = sectorCoverage(missed, prior, grid, sectorsPerSide);
  const pos = sectorPos(state, missed, grid, sectorsPerSide, { teamPod, podCap });
  const skip = new Set(exclude);
  // Metres to the nearest 10, so sector centres that are the same distance out on the grid (and
  // differ only by map-projection rounding) count as equally near.
  const dist = (s) => Math.round((distance?.[s] ?? 0) / 10);
  // Without distances the order stays plain POS (then name), the exact greedy order.
  const within = distance ? (a, b) => dist(a.sector) - dist(b.sector) || a.sector.localeCompare(b.sector) : (a, b) => b.pos - a.pos || a.sector.localeCompare(b.sector);
  const byPos = Object.keys(poa)
    .filter((s) => !skip.has(s))
    .map((s) => ({ sector: s, poa: poa[s], coverage: coverage[s], pos: pos[s], teamPod: Math.min(teamPodIn(sectorsPerSide, s, teamPod), podCap) }))
    .sort((a, b) => b.pos - a.pos || a.sector.localeCompare(b.sector));
  const out = [];
  for (let i = 0; i < byPos.length; ) {
    let j = i + 1;
    while (j < byPos.length && byPos[i].pos - byPos[j].pos <= TIE_TOLERANCE) j++;
    const group = byPos.slice(i, j).sort(within);
    for (const r of group) out.push({ ...r, tiedWith: group.length - 1, tieGroup: group[0].sector });
    i = j;
  }
  return out;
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
 * Plan for several teams at once: the sectors where a team is most likely to find the person.
 *
 * The picks are the current ranking (`rankSectors`: by POS, ties by distance from the last known
 * point, then name), after any `first` sectors, which go first in that order (for example a sector
 * holding a confirmed lead). Assuming the earlier teams find nobody does not reorder the rest: a miss
 * in one sector scales every other sector's probability by the same factor, so the order of the
 * sectors left is unchanged. It does change the numbers, so each item has them as they would be when
 * that team goes out, if the teams before it found nobody:
 *   `poa`, `coverage`  the sector's POA and POD so far, if the earlier teams found nobody;
 *   `pos`              the chance this team finds the person, if the earlier teams found nobody;
 *   `cumulativePos`    the chance, on the map as it is now, that the plan up to and including this
 *                      team finds the person;
 *   `tiedWith`         from the current ranking (see `rankSectors`).
 * Each assumed miss uses the same POD-ceiling credit (`capLook`) the app records. `exclude` lists
 * sectors never to choose. Pure.
 */
export function planTeams(state, missed, prior, grid, sectorsPerSide, { teams = 1, teamPod = 0.6, exclude = [], first = [], podCap = 1, distance = null } = {}) {
  const now = rankSectors(state, missed, prior, grid, sectorsPerSide, { teamPod, exclude, podCap, distance });
  const onMap = new Set(now.map((r) => r.sector));
  const forced = [...new Set(first)].filter((x) => onMap.has(x));
  const order = [...forced, ...now.map((r) => r.sector).filter((x) => !forced.includes(x))].slice(0, Math.max(0, teams));
  const tied = Object.fromEntries(now.map((r) => [r.sector, r.tiedWith]));
  const plan = [];
  let s = state;
  let m = missed;
  let allMiss = 1; // chance that every team in the plan so far finds nobody
  for (const sector of order) {
    const poa = sectorProbabilities(s, grid, sectorsPerSide)[sector];
    const coverage = sectorCoverage(m, prior, grid, sectorsPerSide)[sector];
    const podHere = teamPodIn(sectorsPerSide, sector, teamPod);
    const credited = capLook(m, cellsInSector(grid, sectorsPerSide, sector).map((i) => [i, podHere]), podCap);
    const pos = credited.reduce((sum, [i, pod]) => sum + s.p[i] * pod, 0);
    allMiss *= 1 - pos;
    plan.push({ sector, poa, coverage, pos, cumulativePos: 1 - allMiss, tiedWith: tied[sector], teamPod: Math.min(podHere, podCap) });
    s = applyNegativeSearch(s, credited);
    m = recordMissed(m, credited);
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
