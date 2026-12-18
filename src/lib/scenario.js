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

/** Check and normalise what a person typed for a new mission. Throws a readable error. */
export function validateMissionInput({ name, lat, lon, radiusM, priorScaleM }) {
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
  return { name: n, lat: la, lon: lo, radiusM: r, priorScaleM: s };
}

/**
 * A square grid centred on the LKP, 2 × radius wide, with a prior that falls off with distance from
 * the LKP: p ∝ exp(-d / priorScaleM). The mapped cells hold 1 - outsidePrior; the rest is the chance
 * the person is outside the mapped area, which the app always shows.
 */
export function buildScenario({ name, lat, lon, radiusM, priorScaleM }) {
  const n = LIMITS.cellsPerSide;
  const cellM = (2 * radiusM) / n;
  const originNW = {
    lat: lat + radiusM / M_PER_DEG_LAT,
    lon: lon - radiusM / mPerDegLon(lat),
  };
  const grid = { originNW, cellM, rows: n, cols: n };
  const raw = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const east = (c + 0.5) * cellM - radiusM;
      const south = (r + 0.5) * cellM - radiusM;
      raw.push(Math.exp(-Math.hypot(east, south) / priorScaleM));
    }
  }
  const total = raw.reduce((a, b) => a + b, 0);
  const inside = 1 - LIMITS.outsidePrior;
  return {
    name,
    lkp: { lat, lon },
    grid,
    sectorsPerSide: LIMITS.sectorsPerSide,
    prior: raw.map((v) => (v / total) * inside),
    params: { reviewPod: 0.9, podCap: 0.95, outsidePrior: LIMITS.outsidePrior, priorScaleM, radiusM },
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
