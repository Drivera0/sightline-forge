/**
 * Terrain under a real mission's map: hillshade and elevation contours, from the public Terrain Tiles
 * on AWS Open Data (Terrarium PNG encoding, the same tiles Mapzen published). The browser fetches only
 * the few public tiles that cover the map square; nothing about the mission is sent with them, though
 * the tile addresses do show which few-kilometre area is being viewed.
 *
 * Pure functions, no browser or Forge imports, so they are unit tested. The page (ui/src/terrain.js)
 * fetches and decodes the tiles and hands their pixels to `sampleDem`.
 *
 * Elevation data: the tiles combine SRTM, USGS 3DEP/NED, GMTED, ETOPO1 and other sources; about 30 m
 * resolution in most of the world, finer where national lidar exists. See TERRAIN_CREDIT.
 */
import { isoLines, joinLines, roundCorners, blur } from './contours.js';

export const TERRAIN_HOST = 'https://elevation-tiles-prod.s3.amazonaws.com';
export const tileUrl = (z, x, y) => `${TERRAIN_HOST}/terrarium/${z}/${x}/${y}.png`;
export const TERRAIN_CREDIT = 'Terrain: Terrain Tiles on AWS Open Data (Mapzen; SRTM, USGS 3DEP and others)';
export const TILE = 256;
const M_PER_DEG_LAT = 111320;
const EARTH_M_PER_PX_Z0 = 156543.03392; // Web Mercator metres per pixel at the equator, zoom 0
const MAX_ZOOM = 14; // the data is about 30 m in most places; zoom 14 is about 6-9 m a pixel
const MAX_TILES = 9;

/** Web Mercator tile coordinates (fractional) of a point at zoom z. */
export function tileXY(lat, lon, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return [x, y];
}

/** The map square's corners: north-west and south-east, from the grid. */
export function squareBounds(grid) {
  const sideM = grid.cellM * grid.cols;
  const kx = M_PER_DEG_LAT * Math.cos((grid.originNW.lat * Math.PI) / 180);
  return { n: grid.originNW.lat, w: grid.originNW.lon, s: grid.originNW.lat - (grid.cellM * grid.rows) / M_PER_DEG_LAT, e: grid.originNW.lon + sideM / kx, sideM };
}

/**
 * The zoom whose pixels are about `size` across the map square (finer is wasted, coarser blurs), held
 * at most MAX_ZOOM and lowered until the square needs at most MAX_TILES tiles.
 */
export function pickZoom(grid, size = 256) {
  const b = squareBounds(grid);
  const lat = (b.n + b.s) / 2;
  let z = Math.min(MAX_ZOOM, Math.max(1, Math.ceil(Math.log2((EARTH_M_PER_PX_Z0 * Math.cos((lat * Math.PI) / 180)) / (b.sideM / size)))));
  while (z > 1 && tilesFor(grid, z).length > MAX_TILES) z--;
  return z;
}

/** The tiles at zoom z that cover the map square, north-west first. */
export function tilesFor(grid, z) {
  const b = squareBounds(grid);
  const [x0, y0] = tileXY(b.n, b.w, z);
  const [x1, y1] = tileXY(b.s, b.e, z);
  const out = [];
  for (let y = Math.floor(y0); y <= Math.floor(y1); y++) for (let x = Math.floor(x0); x <= Math.floor(x1); x++) out.push({ z, x, y });
  return out;
}

/** Terrarium encoding: metres = R * 256 + G + B / 256 - 32768. */
export const terrarium = (r, g, b) => r * 256 + g + b / 256 - 32768;

/**
 * Elevation in metres on a size x size raster over the map square (samples at pixel centres, rows
 * north to south), bilinear between tile pixels. `tiles` maps "z/x/y" to RGBA pixels (TILE x TILE x 4);
 * a sample whose tile is missing is NaN. Returns { dem, size, min, max, cellM }.
 */
export function sampleDem(grid, z, tiles, size = 256) {
  const b = squareBounds(grid);
  const dem = new Float32Array(size * size);
  const at = (tx, ty) => {
    // tx, ty: global pixel coordinates at zoom z
    const kx = Math.floor(tx / TILE);
    const ky = Math.floor(ty / TILE);
    const px = tiles.get(`${z}/${kx}/${ky}`);
    if (!px) return NaN;
    const o = ((ty - ky * TILE) * TILE + (tx - kx * TILE)) * 4;
    return terrarium(px[o], px[o + 1], px[o + 2]);
  };
  let min = Infinity;
  let max = -Infinity;
  for (let j = 0; j < size; j++) {
    const lat = b.n - ((j + 0.5) / size) * (b.n - b.s);
    for (let i = 0; i < size; i++) {
      const lon = b.w + ((i + 0.5) / size) * (b.e - b.w);
      const [fx, fy] = tileXY(lat, lon, z);
      // Pixel centres sit at +0.5: interpolate between the four nearest.
      const gx = fx * TILE - 0.5;
      const gy = fy * TILE - 0.5;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const ux = gx - x0;
      const uy = gy - y0;
      const v = (at(x0, y0) * (1 - ux) + at(x0 + 1, y0) * ux) * (1 - uy) + (at(x0, y0 + 1) * (1 - ux) + at(x0 + 1, y0 + 1) * ux) * uy;
      dem[j * size + i] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return { dem, size, min, max, cellM: b.sideM / size };
}

/**
 * Hillshade (Horn's method): light from the north-west, 45 degrees up, as most topographic maps do.
 * Returns 0 (facing away) .. 1 (facing the light) per sample; flat ground is about 0.71. Edge samples
 * reuse their neighbour; NaN where the elevation is missing.
 */
export function hillshade(dem, size, cellM, { azimuthDeg = 315, altitudeDeg = 45, exaggeration = 1 } = {}) {
  const out = new Float32Array(size * size);
  const zen = ((90 - altitudeDeg) * Math.PI) / 180;
  // Azimuth measured clockwise from north; in image space x runs east and y runs south.
  const az = ((360 - azimuthDeg + 90) * Math.PI) / 180;
  const e = (x, y) => dem[Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = e(x - 1, y - 1), b = e(x, y - 1), c = e(x + 1, y - 1);
      const d = e(x - 1, y), f = e(x + 1, y);
      const g = e(x - 1, y + 1), h = e(x, y + 1), i = e(x + 1, y + 1);
      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cellM);
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * cellM); // positive when the ground falls to the north
      const slope = Math.atan(exaggeration * Math.hypot(dzdx, dzdy));
      const aspect = Math.atan2(dzdy, -dzdx);
      const v = Math.cos(zen) * Math.cos(slope) + Math.sin(zen) * Math.sin(slope) * Math.cos(az - aspect);
      out[y * size + x] = Number.isNaN(v) ? NaN : Math.max(0, v);
    }
  }
  return out;
}

/** A round contour interval giving about 6-14 lines across this relief. */
export function contourInterval(min, max) {
  const relief = max - min;
  if (!(relief > 0)) return null;
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500]) if (relief / step <= 14) return step;
  return 1000;
}

/**
 * Elevation contour lines: one entry per level, { level, index, lines }, lines as polylines in map
 * fractions (0..1 from the north-west corner), open at the map edge. Every fifth level is an index
 * contour (drawn heavier and labelled), as on topographic maps. Lines shorter than 2% of the map are dropped.
 */
export function elevationContours({ dem, size, min, max }) {
  const step = contourInterval(min, max);
  if (!step) return { step: null, levels: [] };
  const levels = [];
  for (let level = Math.ceil(min / step) * step; level <= max; level += step) {
    const lines = joinLines(isoLines(dem, size, size, level, { open: true }))
      .filter((l) => pathLength(l) >= 0.02)
      .map((l) => roundCorners(l, 1));
    if (lines.length) levels.push({ level, index: Math.round(level / step) % 5 === 0, lines });
  }
  return { step, levels };
}

export function pathLength(line) {
  let s = 0;
  for (let k = 1; k < line.length; k++) s += Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
  return s;
}

/** Elevation in metres at map fractions (fx, fy), nearest sample; null where unknown. */
export function elevationAt({ dem, size }, fx, fy) {
  const i = Math.min(size - 1, Math.max(0, Math.floor(fx * size)));
  const j = Math.min(size - 1, Math.max(0, Math.floor(fy * size)));
  const v = dem[j * size + i];
  return Number.isNaN(v) ? null : v;
}

/**
 * The training mission's elevation ships inside the app (ui/public/terrain/training-dem.bin, built by
 * scripts/build-training-terrain.mjs), so its map shows terrain without the page fetching anything:
 * TRAINING_DEM_SIZE squared little-endian Int16, elevation times TRAINING_DEM_SCALE, rows north to south.
 */
export const TRAINING_DEM_SIZE = 256;
export const TRAINING_DEM_SCALE = 2;
export const TRAINING_DEM_FILE = 'terrain/training-dem.bin';

/** Decode a bundled elevation file for `grid` into the shape `sampleDem` returns; null if it is the wrong size. */
export function decodeBundledDem(buffer, grid, size = TRAINING_DEM_SIZE) {
  if (!buffer || buffer.byteLength !== size * size * 2) return null;
  const view = new DataView(buffer);
  const dem = new Float32Array(size * size);
  let min = Infinity;
  let max = -Infinity;
  for (let k = 0; k < dem.length; k++) {
    const v = view.getInt16(k * 2, true) / TRAINING_DEM_SCALE;
    dem[k] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { dem, size, min, max, cellM: squareBounds(grid).sideM / size };
}

/**
 * Walking time over the terrain, from Tobler's hiking function (Tobler 1993, "Three presentations on
 * geographical analysis and modeling"): walking speed in km/h on a path is 6·exp(−3.5·|slope + 0.05|),
 * slope as rise over run, fastest on a gentle downhill; off a path it is 0.6 of that. Ground steeper
 * than 31 degrees is treated as not walkable. A model of an average walker on open ground: it knows
 * nothing of vegetation, water, cliffs smaller than the elevation data, injury or darkness.
 */
export const toblerKmh = (slope) => 6 * Math.exp(-3.5 * Math.abs(slope + 0.05));
export const OFF_PATH_FACTOR = 0.6;
/** Metres a minute on flat ground off path: where walking time and straight-line distance agree. */
export const FLAT_WALK_M_PER_MIN = (6 * Math.exp(-3.5 * 0.05) * OFF_PATH_FACTOR * 1000) / 60;
export const MAX_WALK_SLOPE = Math.tan((31 * Math.PI) / 180);

// Sixteen directions (king and knight moves), so a time outline on flat ground is close to a circle.
const WALK_MOVES = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2],
].map(([dx, dy]) => ({ dx, dy, len: Math.hypot(dx, dy) }));

/**
 * Minutes on foot, off path, from map fractions (fx, fy) to every elevation sample: the quickest route
 * over the terrain (Dijkstra over the sample grid). Infinity where no walkable route exists or the
 * elevation is unknown. Returns a Float32Array, size × size, rows north to south.
 */
export function walkingMinutes({ dem, size, cellM }, fx, fy) {
  const n = size * size;
  const time = new Float32Array(n).fill(Infinity);
  const si = Math.min(size - 1, Math.max(0, Math.floor(fx * size)));
  const sj = Math.min(size - 1, Math.max(0, Math.floor(fy * size)));
  const start = sj * size + si;
  if (Number.isNaN(dem[start])) return time;
  // Binary heap of [time, node] pairs in two parallel arrays; stale entries are skipped on pop.
  const hT = [0];
  const hN = [start];
  time[start] = 0;
  const push = (t, k) => {
    let i = hT.length;
    hT.push(t);
    hN.push(k);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (hT[up] <= t) break;
      hT[i] = hT[up];
      hN[i] = hN[up];
      i = up;
    }
    hT[i] = t;
    hN[i] = k;
  };
  const pop = () => {
    const top = hN[0];
    const t = hT.pop();
    const k = hN.pop();
    const len = hT.length;
    if (len) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= len) break;
        if (c + 1 < len && hT[c + 1] < hT[c]) c++;
        if (hT[c] >= t) break;
        hT[i] = hT[c];
        hN[i] = hN[c];
        i = c;
      }
      hT[i] = t;
      hN[i] = k;
    }
    return top;
  };
  const done = new Uint8Array(n);
  while (hT.length) {
    const k = pop();
    if (done[k]) continue;
    done[k] = 1;
    const i = k % size;
    const j = (k - i) / size;
    const e = dem[k];
    for (const m of WALK_MOVES) {
      const x = i + m.dx;
      const y = j + m.dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const q = y * size + x;
      if (done[q]) continue;
      const eq = dem[q];
      if (Number.isNaN(eq)) continue;
      const run = m.len * cellM;
      const slope = (eq - e) / run;
      if (Math.abs(slope) > MAX_WALK_SLOPE) continue;
      const t = time[k] + (run / 1000 / (toblerKmh(slope) * OFF_PATH_FACTOR)) * 60;
      if (t < time[q]) {
        time[q] = t;
        push(t, q);
      }
    }
  }
  return time;
}

const WALK_LEVELS = [5, 10, 20, 30, 60, 120, 240, 480];

/** "20 min", "1 h", "2 h 30 min": a walking time in words. */
export const walkWords = (minutes) => {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
};

/**
 * Walking-time outlines from the last known point: { minutes (per sample), levels: [{ minutes, lines }] },
 * lines in map fractions. Up to three round times are drawn, the longest being the largest whose
 * outline still holds at most 80% of the map, so the outlines suit a 1 km map and a 20 km one alike.
 * Null when nothing can be walked from the start.
 */
export function walkOutlines(terrain, fx, fy) {
  const { size } = terrain;
  const minutes = walkingMinutes(terrain, fx, fy);
  const share = (lv) => {
    let c = 0;
    for (let k = 0; k < minutes.length; k++) if (minutes[k] <= lv) c++;
    return c / minutes.length;
  };
  let top = -1;
  WALK_LEVELS.forEach((lv, k) => {
    const s = share(lv);
    if (s > 0.01 && s <= 0.8) top = k;
  });
  if (top === -1) return minutes.some((v) => v > 0 && Number.isFinite(v)) ? { minutes, levels: [] } : null;
  const picked = WALK_LEVELS.slice(Math.max(0, top - 2), top + 1);
  // Unreachable ground counts as far away, not infinitely so, so the line can be traced beside it.
  const cap = WALK_LEVELS[top] * 2;
  const field = blur(Float64Array.from(minutes, (v) => Math.min(v, cap)), size, size);
  const levels = picked
    .map((lv) => ({
      minutes: lv,
      lines: joinLines(isoLines(field, size, size, lv, { open: true }))
        .filter((l) => pathLength(l) >= 0.08)
        .map((l) => roundCorners(l, 2)),
    }))
    .filter((l) => l.lines.length);
  return { minutes, levels };
}

/**
 * The edge of the ground that can be walked to within `limit` minutes of the start, from walkOutlines'
 * field: `lines` in map fractions and `share`, the part of the map inside. No lines when all of the
 * map, or almost none of it, is inside. An upper bound on walking, never a statement of where anyone is.
 */
export function walkReach({ minutes }, size, limit) {
  if (!(limit > 0)) return { share: 0, lines: [] };
  // The share is of the ground that can be walked to at all: cliffs and gaps in the elevation data are
  // not "further away", so they must not keep the share below 100% for ever.
  let inside = 0;
  let reachable = 0;
  for (let k = 0; k < minutes.length; k++) {
    if (Number.isFinite(minutes[k])) reachable++;
    if (minutes[k] <= limit) inside++;
  }
  const share = reachable ? inside / reachable : 0;
  if (share >= 0.995 || share <= 0.005) return { share, lines: [] };
  const field = blur(Float64Array.from(minutes, (v) => Math.min(v, limit * 2)), size, size);
  const lines = joinLines(isoLines(field, size, size, limit, { open: true }))
    .filter((l) => pathLength(l) >= 0.08)
    .map((l) => roundCorners(l, 2));
  return { share, lines };
}

/** Minutes on foot to map fractions (fx, fy), from walkOutlines' field; null where no route is known. */
export function walkMinutesAt({ minutes }, size, fx, fy) {
  const i = Math.min(size - 1, Math.max(0, Math.floor(fx * size)));
  const j = Math.min(size - 1, Math.max(0, Math.floor(fy * size)));
  const v = minutes[j * size + i];
  return Number.isFinite(v) ? v : null;
}
