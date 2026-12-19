/**
 * Mission geometry: the grid, the starting probability map (prior) and the sectors, built from a last
 * known point (LKP). The training mission ships a prebuilt scenario; a real mission builds one here
 * from what the search manager enters. Pure functions, no Forge imports, so they are unit tested.
 */

const M_PER_DEG_LAT = 111320;

export const LIMITS = {
  radiusM: { min: 250, max: 5000 },
  priorScaleM: { min: 50, max: 5000 },
  cellsPerSide: 40,
  sectorsPerSide: 4,
  outsidePrior: 0.1,
};

const mPerDegLon = (lat) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/** The share of subjects found within each distance ring: 25%, 50%, 75% and 95%. */
export const RING_QUANTILES = [0.25, 0.5, 0.75, 0.95];
const RING_LABELS = ['25%', '50%', '75%', '95%'];

/**
 * Optional lost-person-behaviour distance rings: four distances in metres from the LKP within which
 * 25%, 50%, 75% and 95% of subjects of this kind are found, from the team's own reference. Accepts an
 * array or a comma/space separated string. Returns null when none were given. Throws a readable error.
 */
export function validateRings(rings, radiusM) {
  if (rings == null) return null;
  const parts = Array.isArray(rings) ? rings : String(rings).split(/[\s,;]+/);
  const raw = parts.map((v) => String(v ?? '').trim());
  if (raw.every((v) => v === '')) return null;
  if (raw.length !== 4 || raw.some((v) => v === '')) {
    throw new Error('Distance rings need all four distances (25%, 50%, 75% and 95%), or leave all four empty.');
  }
  const d = raw.map(Number);
  d.forEach((v, i) => {
    if (!Number.isFinite(v) || v <= 0) throw new Error(`The ${RING_LABELS[i]} ring must be a positive number of metres.`);
  });
  for (let i = 1; i < 4; i++) {
    if (!(d[i] > d[i - 1])) {
      throw new Error(`Distance rings must increase: the ${RING_LABELS[i]} ring (${d[i]} m) must be farther than the ${RING_LABELS[i - 1]} ring (${d[i - 1]} m).`);
    }
  }
  if (d[3] > radiusM) {
    const fix =
      d[3] <= LIMITS.radiusM.max
        ? `Raise the search radius to at least ${Math.ceil(d[3])} m.`
        : `The largest search radius is ${LIMITS.radiusM.max} m, so check the rings or use the typical travel distance instead.`;
    throw new Error(
      `The 95% ring (${d[3]} m) must fit inside the search radius (${radiusM} m): the map has to hold every ring and still have room ` +
        `for the 5% of subjects found beyond the 95% ring. ${fix}`,
    );
  }
  return d;
}

/** Check and normalise what a person typed for a new mission. Throws a readable error. */
export function validateMissionInput({ name, lat, lon, radiusM, priorScaleM, rings }) {
  const n = String(name ?? '').trim();
  if (n.length < 3 || n.length > 80) throw new Error('Give the mission a name of 3 to 80 characters.');
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || la < -80 || la > 80) throw new Error('Latitude must be a number between -80 and 80.');
  if (!Number.isFinite(lo) || lo < -180 || lo > 180) throw new Error('Longitude must be a number between -180 and 180.');
  const r = Number(radiusM);
  if (!(r >= LIMITS.radiusM.min && r <= LIMITS.radiusM.max)) {
    throw new Error(`Search radius must be between ${LIMITS.radiusM.min} and ${LIMITS.radiusM.max} m.`);
  }
  const s = Number(priorScaleM);
  if (!(s >= LIMITS.priorScaleM.min && s <= LIMITS.priorScaleM.max)) {
    throw new Error(`Typical travel distance must be between ${LIMITS.priorScaleM.min} and ${LIMITS.priorScaleM.max} m.`);
  }
  const d = validateRings(rings, r);
  return { name: n, lat: la, lon: lo, radiusM: r, priorScaleM: s, ...(d ? { rings: d } : {}) };
}

/**
 * Exact area of the disc of radius rho centred on the origin that lies inside the rectangle
 * [x0, x1] × [y0, y1]. Integrates the disc's vertical chord, clipped to [y0, y1], piece by piece
 * between the points where the clipping changes, using the antiderivative of sqrt(rho² - x²).
 */
export function discRectArea(rho, x0, x1, y0, y1) {
  const a = Math.max(x0, -rho);
  const b = Math.min(x1, rho);
  if (!(rho > 0) || a >= b || y0 >= y1) return 0;
  const rr = rho * rho;
  const G = (x) => {
    const t = Math.max(-rho, Math.min(rho, x));
    return 0.5 * (t * Math.sqrt(Math.max(0, rr - t * t)) + rr * Math.asin(t / rho));
  };
  const xs = [a, b];
  for (const y of [y0, y1]) {
    if (Math.abs(y) < rho) {
      const k = Math.sqrt(rr - y * y);
      if (k > a && k < b) xs.push(k);
      if (-k > a && -k < b) xs.push(-k);
    }
  }
  xs.sort((p, q) => p - q);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const u = xs[i];
    const v = xs[i + 1];
    if (v <= u) continue;
    const m = (u + v) / 2;
    const h = Math.sqrt(Math.max(0, rr - m * m));
    if (Math.min(y1, h) - Math.max(y0, -h) <= 0) continue;
    const intH = G(v) - G(u);
    const top = y1 < h ? y1 * (v - u) : intH;
    const bottom = y0 > -h ? y0 * (v - u) : -intH;
    area += top - bottom;
  }
  return area;
}

/**
 * Prior from distance rings: the share of the mapped mass inside each ring radius equals its
 * quantile (25/50/75/95%), the last 5% lies beyond the 95% ring on the rest of the map, and the mass of
 * each band is spread evenly by area (exact cell-by-band areas, so thin rings and rings smaller than a
 * cell still work). Returns raw weights that sum to 1; buildScenario scales them to 1 - outsidePrior.
 */
function ringWeights(rings, n, cellM, radiusM) {
  const share = RING_QUANTILES.map((q, i) => q - (i ? RING_QUANTILES[i - 1] : 0)).concat(1 - RING_QUANTILES[3]);
  const cellArea = cellM * cellM;
  const bands = [];
  const bandTotals = new Array(share.length).fill(0);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x0 = c * cellM - radiusM;
      const y0 = r * cellM - radiusM;
      const inside = rings.map((rho) => discRectArea(rho, x0, x0 + cellM, y0, y0 + cellM));
      const b = inside.map((v, k) => v - (k ? inside[k - 1] : 0)).concat(cellArea - inside[3]);
      const clean = b.map((v) => Math.max(0, v));
      clean.forEach((v, k) => (bandTotals[k] += v));
      bands.push(clean);
    }
  }
  return bands.map((b) => b.reduce((sum, v, k) => sum + (bandTotals[k] > 0 ? (share[k] * v) / bandTotals[k] : 0), 0));
}

/**
 * A square grid centred on the LKP, 2 × radius wide, with a prior that falls off with distance from
 * the LKP: p ∝ exp(-d / priorScaleM). The mapped cells hold 1 - outsidePrior; the rest is the chance
 * the person is outside the mapped area, which the app always shows. With distance rings, the shape
 * comes from the rings instead (see ringWeights) and priorScaleM is not used for the prior.
 */
/** Sector labels of a square grid: A1 .. D4 for 4 per side. */
export function gridLabels(sectorsPerSide) {
  const labels = [];
  for (let r = 0; r < sectorsPerSide; r++) for (let c = 0; c < sectorsPerSide; c++) labels.push(String.fromCharCode(65 + r) + String(c + 1));
  return labels;
}

/**
 * Consensus starting chances (the Mattson consensus): each planner rates every sector from 1 (least
 * likely) to 9 (most likely), as on an ICS 215A worksheet. Each planner's ratings become shares of
 * the mapped area, and the shares are averaged over the planners. No sector can be rated 0: a sector
 * with no chance at the start could never gain one, whatever the searches show. Throws a readable error.
 * Returns { planners: [{ planner, scores }], shares: { A1: 0.0.. } } with shares summing to 1.
 */
export function validateConsensus(input, labels = gridLabels(LIMITS.sectorsPerSide)) {
  const list = Array.isArray(input?.planners) ? input.planners : null;
  if (!list || list.length < 1) throw new Error("Add at least one planner's ratings.");
  if (list.length > 8) throw new Error('Use at most 8 planners.');
  const names = new Set();
  const planners = list.map((p, i) => {
    const planner = String(p?.planner ?? '').trim().slice(0, 40) || `Planner ${i + 1}`;
    if (names.has(planner.toLowerCase())) throw new Error(`Two planners are both called "${planner}". Give each a different name.`);
    names.add(planner.toLowerCase());
    const scores = {};
    for (const l of labels) {
      const v = Number(p?.scores?.[l]);
      if (!Number.isInteger(v) || v < 1 || v > 9) throw new Error(`${planner}: rate sector ${l} from 1 (least likely) to 9 (most likely).`);
      scores[l] = v;
    }
    return { planner, scores };
  });
  const shares = Object.fromEntries(labels.map((l) => [l, 0]));
  for (const { scores } of planners) {
    const total = labels.reduce((a, l) => a + scores[l], 0);
    for (const l of labels) shares[l] += scores[l] / total / planners.length;
  }
  return { planners, shares };
}

export function buildScenario({ name, lat, lon, radiusM, priorScaleM, rings, consensus }) {
  const n = LIMITS.cellsPerSide;
  const cellM = (2 * radiusM) / n;
  const originNW = {
    lat: lat + radiusM / M_PER_DEG_LAT,
    lon: lon - radiusM / mPerDegLon(lat),
  };
  const grid = { originNW, cellM, rows: n, cols: n };
  const useRings = Array.isArray(rings) && rings.length === 4;
  const raw = useRings ? ringWeights(rings, n, cellM, radiusM) : [];
  for (let r = 0; !useRings && r < n; r++) {
    for (let c = 0; c < n; c++) {
      const east = (c + 0.5) * cellM - radiusM;
      const south = (r + 0.5) * cellM - radiusM;
      raw.push(Math.exp(-Math.hypot(east, south) / priorScaleM));
    }
  }
  // Consensus: each sector holds its averaged share; inside a sector the cells keep the shape of the
  // distance prior, so the chance still leans towards the last known point within each sector.
  const shares = consensus?.shares;
  if (shares) {
    const sps = LIMITS.sectorsPerSide;
    const secOf = (i) => String.fromCharCode(65 + Math.floor((Math.floor(i / n) * sps) / n)) + String(Math.floor(((i % n) * sps) / n) + 1);
    const sums = {};
    raw.forEach((v, i) => { sums[secOf(i)] = (sums[secOf(i)] ?? 0) + v; });
    for (let i = 0; i < raw.length; i++) raw[i] = sums[secOf(i)] > 0 ? (raw[i] / sums[secOf(i)]) * (shares[secOf(i)] ?? 0) : 0;
  }
  const total = raw.reduce((a, b) => a + b, 0);
  const inside = 1 - LIMITS.outsidePrior;
  return {
    name,
    lkp: { lat, lon },
    grid,
    sectorsPerSide: LIMITS.sectorsPerSide,
    prior: raw.map((v) => (v / total) * inside),
    params: { reviewPod: 0.9, podCap: 0.95, outsidePrior: LIMITS.outsidePrior, priorScaleM, radiusM, ...(useRings ? { rings } : {}), ...(shares ? { consensus: { planners: consensus.planners.length } } : {}) },
  };
}

/** Grid cell holding a point, or -1 if the point is off the map. */
export function cellAt(grid, lat, lon) {
  const east = (lon - grid.originNW.lon) * mPerDegLon(grid.originNW.lat);
  const south = (grid.originNW.lat - lat) * M_PER_DEG_LAT;
  const c = Math.floor(east / grid.cellM);
  const r = Math.floor(south / grid.cellM);
  if (r < 0 || c < 0 || r >= grid.rows || c >= grid.cols) return -1;
  return r * grid.cols + c;
}

/** Distance in metres between two points (equirectangular, fine at search-area scale). */
export function distanceM(a, b) {
  const x = (b.lon - a.lon) * mPerDegLon((a.lat + b.lat) / 2);
  const y = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.hypot(x, y);
}

/** Compass bearing in degrees and a word (N, NE, ...) from a to b. */
export function bearing(a, b) {
  const x = (b.lon - a.lon) * mPerDegLon((a.lat + b.lat) / 2);
  const y = (b.lat - a.lat) * M_PER_DEG_LAT;
  const deg = (Math.atan2(x, y) * 180) / Math.PI;
  const d = (deg + 360) % 360;
  const words = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return { deg: Math.round(d), word: words[Math.round(d / 45) % 8] };
}

/** Centre point of a sector, for directions in reports and agent answers. */
export function sectorCentre(grid, sectorsPerSide, label) {
  const sRow = label.charCodeAt(0) - 65;
  const sCol = Number(label.slice(1)) - 1;
  const sideM = (grid.cols * grid.cellM) / sectorsPerSide;
  const south = (sRow + 0.5) * sideM;
  const east = (sCol + 0.5) * sideM;
  return {
    lat: grid.originNW.lat - south / M_PER_DEG_LAT,
    lon: grid.originNW.lon + east / mPerDegLon(grid.originNW.lat),
  };
}

/** Area of one sector in square kilometres. */
export function sectorAreaKm2(grid, sectorsPerSide) {
  const sideM = (grid.cols * grid.cellM) / sectorsPerSide;
  return (sideM * sideM) / 1e6;
}
