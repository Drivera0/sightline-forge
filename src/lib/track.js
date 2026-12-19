/**
 * Search credit from a team's GPS track.
 *
 * A POD typed for a whole sector assumes the team searched all of it evenly. Teams do not: they follow
 * ground, skip a cliff band, run out of daylight. Their GPS units record where they actually walked,
 * and that is the usual debrief record in ground search. This module turns a track into search credit
 * cell by cell, so the map drains where the team walked and keeps the corner they never reached.
 *
 * Method (search theory, US Coast Guard "Theory of Search"):
 *   - The track is cut into steps of STEP_M metres. Each step sweeps a strip one sweep width W wide,
 *     centred on the step and square to it. The strip's area is spread over the cells it lies in.
 *   - A cell's coverage is the swept area that fell in it divided by its area: C = swept / cellArea.
 *     With Koopman's exponential detection function, its POD is 1 - e^(-C). Walking a cell twice
 *     adds coverage, so a cell crossed by several passes is credited more, with diminishing return.
 *   - Every POD is held at the mission's ceiling (podCap), like every other POD in the app.
 *   - GPS noise: fixes closer than JITTER_M to the last kept fix are dropped (a team standing still
 *     does not "search"), and a jump longer than GAP_M is treated as a gap in the recording, not as
 *     ground walked in a straight line.
 *
 * Several searchers walking one line abreast each carry a unit or are recorded as one track; this
 * module credits exactly the tracks it is given. Pure functions; no Forge imports.
 */

const M_PER_DEG_LAT = 111320; // same projection as the rest of the app (scenario.js, format.js)
const mPerDegLon = (lat) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

export const TRACK_LIMITS = {
  maxChars: 450_000, // a front-end request is capped at 500 KB
  maxPoints: 20_000,
  minSweepM: 1,
  maxSweepM: 200,
  stepM: 1, // a cell's credit is exact to about one step in its cellM of track (4% for 25 m cells)
  jitterM: 3,
  gapM: 250,
  keptLinePoints: 400, // points kept to draw the track on the map
  minCellPod: 0.002, // cells credited less than this are left out of the record
};

const num = (s) => (s == null ? NaN : Number(s));
const okLatLon = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/**
 * Read the track points from a GPX file (track points, or route points if it has no track) or from
 * GeoJSON (a LineString, MultiLineString, or a FeatureCollection holding them, as CalTopo and SARTopo
 * export tracks). Returns one array of { lat, lon } per track segment.
 */
export function parseTrack(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The track file is empty.');
  if (text.length > TRACK_LIMITS.maxChars) throw new Error(`The track file is too large (${Math.round(text.length / 1000)} KB). Export one team's track, under ${TRACK_LIMITS.maxChars / 1000} KB.`);
  const t = text.trim();
  const segments = t.startsWith('{') ? geoJsonSegments(t) : gpxSegments(t);
  const total = segments.reduce((n, s) => n + s.length, 0);
  if (total > TRACK_LIMITS.maxPoints) throw new Error(`The track has ${total} points; the limit is ${TRACK_LIMITS.maxPoints}. Export one team's track.`);
  const kept = segments.filter((s) => s.length >= 2);
  if (kept.length === 0) throw new Error('The file has no track with at least two points. Export the team\'s track as GPX or GeoJSON.');
  return kept;
}

function gpxSegments(xml) {
  if (!/<gpx[\s>]/i.test(xml)) throw new Error('This is not a GPX or GeoJSON file. Export the team\'s track as GPX (from the GPS unit, CalTopo, SARTopo or Gaia) or GeoJSON.');
  const pointsIn = (block, tag) => {
    const out = [];
    const re = new RegExp(`<${tag}\\b([^>]*)`, 'gi');
    let m;
    while ((m = re.exec(block))) {
      const lat = num(/\blat\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1]);
      const lon = num(/\blon\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1]);
      if (okLatLon(lat, lon)) out.push({ lat, lon });
    }
    return out;
  };
  const segs = [...xml.matchAll(/<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi)].map((m) => pointsIn(m[1], 'trkpt'));
  if (segs.some((s) => s.length)) return segs;
  const routes = [...xml.matchAll(/<rte\b[^>]*>([\s\S]*?)<\/rte>/gi)].map((m) => pointsIn(m[1], 'rtept'));
  return routes;
}

function geoJsonSegments(json) {
  let g;
  try {
    g = JSON.parse(json);
  } catch {
    throw new Error('The GeoJSON could not be read. Export the team\'s track again.');
  }
  const out = [];
  const line = (coords) => out.push((coords ?? []).map(([lon, lat]) => ({ lat: num(lat), lon: num(lon) })).filter((p) => okLatLon(p.lat, p.lon)));
  const geom = (x) => {
    if (!x) return;
    if (x.type === 'LineString') line(x.coordinates);
    else if (x.type === 'MultiLineString') (x.coordinates ?? []).forEach(line);
    else if (x.type === 'GeometryCollection') (x.geometries ?? []).forEach(geom);
  };
  if (g?.type === 'FeatureCollection') (g.features ?? []).forEach((f) => geom(f?.geometry));
  else if (g?.type === 'Feature') geom(g.geometry);
  else geom(g);
  if (out.length === 0) throw new Error('The GeoJSON has no line. A track is a LineString; areas (polygons) are segments, not tracks.');
  return out;
}

/** Metres east and south of the grid's north-west corner. */
const project = (grid, { lat, lon }) => [(lon - grid.originNW.lon) * mPerDegLon(grid.originNW.lat), (grid.originNW.lat - lat) * M_PER_DEG_LAT];

/**
 * Search credit per cell from the track.
 * @param {{originNW: {lat: number, lon: number}, cellM: number, rows: number, cols: number}} grid
 * @param {Array<Array<{lat: number, lon: number}>>} segments from parseTrack
 * @param {{sweepWidthM: number, podCap?: number}} opts
 * @returns {{cells: Array<[number, number]>, lengthM: number, onMapM: number, gapsM: number,
 *   line: Array<Array<[number, number]>>}} cells: [cell index, POD]; line: the track, thinned, as [lat, lon]
 */
export function trackCredit(grid, segments, { sweepWidthM, podCap = 1 } = {}) {
  const W = Number(sweepWidthM);
  if (!(W >= TRACK_LIMITS.minSweepM && W <= TRACK_LIMITS.maxSweepM)) throw new Error(`Sweep width must be between ${TRACK_LIMITS.minSweepM} and ${TRACK_LIMITS.maxSweepM} m.`);
  const { stepM, jitterM, gapM } = TRACK_LIMITS;
  const width = grid.cols * grid.cellM;
  const height = grid.rows * grid.cellM;
  const swept = new Float64Array(grid.rows * grid.cols);
  // Sample lines across the strip, about 4 m apart (odd count, so one runs along the track itself).
  const lanes = Math.max(3, Math.ceil(W / 4) | 1);
  let lengthM = 0;
  let onMapM = 0;
  let gapsM = 0;
  const line = [];
  for (const seg of segments) {
    // Drop fixes that only show GPS noise around a standing team.
    const pts = [];
    for (const p of seg) {
      const xy = project(grid, p);
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(xy[0] - last.xy[0], xy[1] - last.xy[1]) >= jitterM) pts.push({ ...p, xy });
    }
    const drawn = [];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1].xy;
      const [x1, y1] = pts[i].xy;
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len > gapM) {
        gapsM += len;
        if (drawn.length > 1) line.push(drawn.splice(0));
        else drawn.length = 0;
        continue;
      }
      if (drawn.length === 0) drawn.push([pts[i - 1].lat, pts[i - 1].lon]);
      drawn.push([pts[i].lat, pts[i].lon]);
      lengthM += len;
      const ux = (x1 - x0) / len;
      const uy = (y1 - y0) / len;
      const steps = Math.max(1, Math.round(len / stepM));
      const ds = len / steps;
      const area = (ds * W) / lanes; // the strip's area in this step, shared by the lanes
      for (let k = 0; k < steps; k++) {
        const cx = x0 + ux * ds * (k + 0.5);
        const cy = y0 + uy * ds * (k + 0.5);
        if (cx >= 0 && cy >= 0 && cx < width && cy < height) onMapM += ds;
        for (let l = 0; l < lanes; l++) {
          const off = W * ((l + 0.5) / lanes - 0.5); // across the track, perpendicular to it
          const x = cx - uy * off;
          const y = cy + ux * off;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          swept[Math.floor(y / grid.cellM) * grid.cols + Math.floor(x / grid.cellM)] += area;
        }
      }
    }
    if (drawn.length > 1) line.push(drawn);
  }
  if (lengthM === 0) throw new Error('The track does not move: every fix is within a few metres of the last, or the gaps are too long to count as walking.');
  const cellArea = grid.cellM * grid.cellM;
  const cells = [];
  for (let i = 0; i < swept.length; i++) {
    if (swept[i] <= 0) continue;
    const pod = Math.min(1 - Math.exp(-swept[i] / cellArea), podCap);
    if (pod >= TRACK_LIMITS.minCellPod) cells.push([i, Math.round(pod * 1e4) / 1e4]);
  }
  return { cells, lengthM: Math.round(lengthM), onMapM: Math.round(onMapM), gapsM: Math.round(gapsM), line: thin(line, TRACK_LIMITS.keptLinePoints) };
}

/** Keep about `max` points in total, spread evenly, keeping each part's ends. Coordinates to 6 places. */
function thin(parts, max) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const every = Math.max(1, Math.ceil(total / max));
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  return parts.map((p) => p.filter((_, i) => i % every === 0 || i === p.length - 1).map(([lat, lon]) => [r6(lat), r6(lon)]));
}

/**
 * How thoroughly the track searched one sector, as one number: the share of the sector's starting
 * probability the track would have found (prior-weighted POD over the sector's cells). Also the share
 * of the sector's cells the track touched at all.
 */
export function sectorSummary(cells, sectorCells, prior) {
  const pod = new Map(cells);
  let weight = 0;
  let found = 0;
  let touched = 0;
  for (const c of sectorCells) {
    const w = prior[c] ?? 0;
    weight += w;
    const p = pod.get(c) ?? 0;
    found += w * p;
    if (p >= 0.05) touched++;
  }
  return { pod: weight > 0 ? Math.round((found / weight) * 1e4) / 1e4 : 0, touchedShare: sectorCells.length ? touched / sectorCells.length : 0 };
}

/**
 * A made-up sample track for trying the feature: a team sweeping the sector in parallel passes
 * `spacingM` apart, starting at its west edge, covering `share` of its width and turning back before
 * the east edge (as a team that ran out of time would), with a little GPS wander. Deterministic.
 * Returns GPX text, so it goes through exactly the same path as an uploaded file.
 */
export function sampleTrackGpx(grid, box, { spacingM = 20, share = 0.6, name = 'Sample track (made up)' } = {}) {
  // box: { x0, y0, x1, y1 } in metres east and south of the grid's north-west corner.
  const toLatLon = (x, y) => ({ lat: grid.originNW.lat - y / M_PER_DEG_LAT, lon: grid.originNW.lon + x / mPerDegLon(grid.originNW.lat) });
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const inset = 6;
  const xEnd = box.x0 + (box.x1 - box.x0) * share;
  const pts = [];
  let down = true;
  for (let x = box.x0 + spacingM / 2; x <= xEnd; x += spacingM) {
    const ys = [];
    for (let y = box.y0 + inset; y <= box.y1 - inset; y += 8) ys.push(y);
    if (!down) ys.reverse();
    for (const y of ys) pts.push(toLatLon(x + rand() * 2.5, y + rand() * 2));
    down = !down;
  }
  const t0 = Date.UTC(2026, 0, 1, 9, 0, 0);
  const trkpts = pts.map((p, i) => `<trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"><time>${new Date(t0 + i * 8000).toISOString()}</time></trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Sightline sample"><trk><name>${name}</name><trkseg>${trkpts}</trkseg></trk></gpx>`;
}
