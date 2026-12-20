/**
 * Mission geometry: the grid, the starting probability map (prior) and the sectors, built from a last
 * known point (LKP). The training mission ships a prebuilt scenario; a real mission builds one here
 * from what the search manager enters. Pure functions, no Forge imports, so they are unit tested.
 */

import { lpbCategory, lpbRingsM } from './lpb.js';
import { FLAT_WALK_M_PER_MIN } from './terrain.js';

const M_PER_DEG_LAT = 111320;

export const LIMITS = {
  // Up to 10 km: a map 20 km across, the same reach as a segment mission. The map keeps 40 cells a
  // side, so at the largest radius a cell is 500 m and a sector 4 km on a side.
  radiusM: { min: 250, max: 10000 },
  priorScaleM: { min: 50, max: 5000 },
  cellsPerSide: 40,
  // Odd, so the last known point (the centre of the map) lies inside one sector, C3, rather than on the
  // corner where four meet: the first job on a real mission is then one sector, not a four-way tie.
  // 40 cells / 5 = 8 cells a sector side. The training mission keeps its own 4 x 4 layout.
  sectorsPerSide: 5,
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
export function validateRings(rings, radiusM, { beyondMap = false } = {}) {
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
  // Published rings (a subject category) may reach past the map: the share beyond it is counted as
  // outside the map (see ringWeights), so only rings a person types in must fit.
  if (!beyondMap && d[3] > radiusM) {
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

/**
 * Search segments drawn in CalTopo or SARTopo (or any GIS tool) and exported as GeoJSON. Limits keep
 * the stored mission small and the map responsive.
 */
export const SEGMENT_LIMITS = {
  min: 2,
  max: 40,
  nameMax: 24,
  // The segments' bounding box, on its longer side. At 20 km the finest grid has 250 m cells, so a
  // segment under about a quarter of a square kilometre is mapped by the few cells under it.
  sideM: 20000,
  lkpNearM: 1000, // how far outside the segments' bounding box the last known point may be
  maxVertices: 3000, // kept in all, after thinning
  ringMaxVertices: 150, // kept per ring, after thinning
  minCellsPerSegment: 4,
  cellsPerSide: [40, 48, 56, 64, 72, 80],
  marginShare: 0.04, // margin round the segments, as a share of the map side
};

const r6 = (v) => Math.round(v * 1e6) / 1e6;

/** Area in m² of a ring of [lon, lat] (shoelace in local metres around lat0). Always positive. */
function ringAreaM2(ring, lat0) {
  const kx = mPerDegLon(lat0);
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += (ring[j][0] * kx) * (ring[i][1] * M_PER_DEG_LAT) - (ring[i][0] * kx) * (ring[j][1] * M_PER_DEG_LAT);
  }
  return Math.abs(a / 2);
}

/** Is (x = lon, y = lat) inside the ring? Ray casting; a point on an edge may go either way. */
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The polygons of a Polygon or MultiPolygon geometry: [[outer, ...holes], ...]. */
export const polygonsOf = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);

/** Is a point inside a Polygon or MultiPolygon geometry (inside an outer ring and in none of its holes)? */
export function pointInGeometry(geometry, lat, lon) {
  return polygonsOf(geometry).some(([outer, ...holes]) => inRing(lon, lat, outer) && !holes.some((h) => inRing(lon, lat, h)));
}

/** Area of a Polygon or MultiPolygon geometry in km² (holes taken out). */
export function geometryAreaKm2(geometry) {
  const polys = polygonsOf(geometry);
  const lat0 = polys[0][0][0][1];
  const m2 = polys.reduce((sum, [outer, ...holes]) => sum + ringAreaM2(outer, lat0) - holes.reduce((s, h) => s + ringAreaM2(h, lat0), 0), 0);
  return Math.max(0, m2) / 1e6;
}

/** Keep at most `max` points of a closed ring, evenly spaced, always closed again. */
function thinRing(ring, max) {
  const open = ring.slice(0, -1);
  if (open.length + 1 <= max) return ring;
  const keep = Math.max(3, max - 1);
  const out = Array.from({ length: keep }, (_, k) => open[Math.floor((k * open.length) / keep)]);
  return [...out, out[0]];
}

/**
 * Check and normalise search segments: a GeoJSON FeatureCollection (text or object) as CalTopo and
 * SARTopo export it. Polygon and MultiPolygon features become segments; points and lines are left
 * out with a note. Each segment is named from properties.title, else properties.name, else
 * "Segment N"; names are trimmed to 24 characters and made unique (case-insensitive) with a number.
 * Returns null when nothing was given. Throws a readable error for input that cannot be a search area.
 * @returns {{ segments: Array<{label: string, geometry: object}>, notes: string[] } | null}
 */
export function validateSegments(input) {
  if (input == null || (typeof input === 'string' && !input.trim())) return null;
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      throw new Error('The segments file is not valid GeoJSON: it does not parse as JSON. Export the segments from CalTopo or SARTopo as GeoJSON and paste or choose that file.');
    }
  }
  const features = data?.type === 'FeatureCollection' ? data.features : data?.type === 'Feature' ? [data] : null;
  if (!Array.isArray(features)) throw new Error('The segments must be a GeoJSON FeatureCollection, as CalTopo and SARTopo export it.');
  const notes = [];
  const skipped = { point: 0, line: 0, other: 0 };
  const raw = [];
  features.forEach((f, i) => {
    const g = f?.geometry;
    const t = g?.type;
    if (t === 'Polygon' || t === 'MultiPolygon') raw.push({ f, i });
    else if (t === 'Point' || t === 'MultiPoint') skipped.point += 1;
    else if (t === 'LineString' || t === 'MultiLineString') skipped.line += 1;
    else skipped.other += 1;
  });
  const left = [
    skipped.point && `${skipped.point} point${skipped.point === 1 ? '' : 's'}`,
    skipped.line && `${skipped.line} line${skipped.line === 1 ? '' : 's'}`,
    skipped.other && `${skipped.other} other feature${skipped.other === 1 ? '' : 's'}`,
  ].filter(Boolean);
  if (left.length) notes.push(`Left out ${left.join(', ')}: only polygons become segments.`);
  if (raw.length === 0) throw new Error('The segments file has no polygons. Draw the segments as polygons (areas) in CalTopo or SARTopo and export them as GeoJSON.');
  if (raw.length < SEGMENT_LIMITS.min) throw new Error(`Give at least ${SEGMENT_LIMITS.min} segments; this file has ${raw.length} polygon.`);
  if (raw.length > SEGMENT_LIMITS.max) throw new Error(`Give at most ${SEGMENT_LIMITS.max} segments; this file has ${raw.length} polygons. Export only the segments of this search.`);

  const used = new Set();
  const segments = raw.map(({ f, i }, k) => {
    const p = f.properties ?? {};
    const given = [p.title, p.name].map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')).map((v) => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).find(Boolean);
    let base = (given || `Segment ${k + 1}`).slice(0, SEGMENT_LIMITS.nameMax).trim();
    let label = base;
    for (let n = 2; used.has(label.toLowerCase()); n += 1) {
      const suffix = ` ${n}`;
      label = `${base.slice(0, SEGMENT_LIMITS.nameMax - suffix.length).trim()}${suffix}`;
    }
    if (label !== base) notes.push(`Two segments were named "${base}"; the later one is "${label}".`);
    used.add(label.toLowerCase());
    const where = `Segment "${label}" (feature ${i + 1})`;
    const polys = polygonsOf(f.geometry);
    if (!Array.isArray(polys) || polys.length === 0) throw new Error(`${where} has no coordinates.`);
    const clean = polys.map((rings) => {
      if (!Array.isArray(rings) || rings.length === 0) throw new Error(`${where} has a polygon with no rings.`);
      return rings.map((ring) => {
        if (!Array.isArray(ring)) throw new Error(`${where} has a ring that is not a list of points.`);
        const pts = ring.map((c) => {
          const lon = Number(c?.[0]);
          const lat = Number(c?.[1]);
          if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -80 || lat > 80) {
            throw new Error(`${where} has a point that is not a valid longitude, latitude pair (GeoJSON puts longitude first; latitude must be between -80 and 80).`);
          }
          return [r6(lon), r6(lat)];
        });
        const closed = pts.length && (pts[0][0] !== pts.at(-1)[0] || pts[0][1] !== pts.at(-1)[1]) ? [...pts, pts[0]] : pts;
        if (closed.length < 4) throw new Error(`${where} has a ring with fewer than 3 points.`);
        return closed;
      });
    });
    const geometry = clean.length === 1 ? { type: 'Polygon', coordinates: clean[0] } : { type: 'MultiPolygon', coordinates: clean };
    if (!(geometryAreaKm2(geometry) > 0)) throw new Error(`${where} has no area.`);
    return { label, geometry };
  });

  // The bounding box of every segment: a search area, not a region.
  const all = segments.flatMap((s) => polygonsOf(s.geometry).flatMap((rings) => rings[0]));
  const lats = all.map((c) => c[1]);
  const lons = all.map((c) => c[0]);
  const [s, n, w, e] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  if (e - w > 180) throw new Error('The segments cross the 180th meridian, which Sightline cannot map.');
  const heightM = (n - s) * M_PER_DEG_LAT;
  const widthM = (e - w) * mPerDegLon((n + s) / 2);
  if (Math.max(heightM, widthM) > SEGMENT_LIMITS.sideM) {
    throw new Error(
      `The segments span ${(widthM / 1000).toFixed(1)} km by ${(heightM / 1000).toFixed(1)} km; Sightline maps at most ${SEGMENT_LIMITS.sideM / 1000} km on a side. Export only the segments of this search.`,
    );
  }

  // Thin very detailed outlines so the stored mission stays small (the map works on cells anyway).
  const count = () => segments.reduce((sum, sg) => sum + polygonsOf(sg.geometry).flat().reduce((a, r) => a + r.length, 0), 0);
  const total = count();
  const perRing = Math.max(8, Math.min(SEGMENT_LIMITS.ringMaxVertices, Math.floor((SEGMENT_LIMITS.ringMaxVertices * SEGMENT_LIMITS.maxVertices) / Math.max(total, 1))));
  let thinned = false;
  for (const sg of segments) {
    const polys = polygonsOf(sg.geometry).map((rings) => rings.map((r) => {
      const t = thinRing(r, perRing);
      if (t !== r) thinned = true;
      return t;
    }));
    sg.geometry = sg.geometry.type === 'Polygon' ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
  }
  if (thinned) notes.push(`Detailed outlines were simplified to at most ${perRing} points each; the segment areas change very little.`);
  if (count() > SEGMENT_LIMITS.maxVertices * 1.5) throw new Error('The segment outlines have too many separate parts. Export simpler segments.');
  return { segments, notes };
}

/** The segments' bounding box: { s, n, w, e } in degrees. */
function segmentsBox(segments) {
  const all = segments.flatMap((sg) => polygonsOf(sg.geometry).flatMap((rings) => rings[0]));
  const lats = all.map((c) => c[1]);
  const lons = all.map((c) => c[0]);
  return { s: Math.min(...lats), n: Math.max(...lats), w: Math.min(...lons), e: Math.max(...lons) };
}

/** Distance in metres from a point to a bounding box (0 inside it). */
function distanceToBoxM(box, lat, lon) {
  const clat = Math.min(box.n, Math.max(box.s, lat));
  const clon = Math.min(box.e, Math.max(box.w, lon));
  return distanceM({ lat, lon }, { lat: clat, lon: clon });
}

/** Check and normalise what a person typed for a new mission. Throws a readable error. */
/** The longest time since last seen the start form takes: two weeks. */
export const LAST_SEEN_MAX_H = 336;

export function validateMissionInput({ name, lat, lon, radiusM, priorScaleM, rings, category, segments, lastSeenHoursAgo }) {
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
  // Optional: how long ago the person was last seen. Kept as a time, used only to show how far they
  // could have walked since (the map's chances do not depend on it).
  let seenH = null;
  if (lastSeenHoursAgo != null && String(lastSeenHoursAgo).trim() !== '') {
    seenH = Number(lastSeenHoursAgo);
    if (!Number.isFinite(seenH) || seenH < 0 || seenH > LAST_SEEN_MAX_H) {
      throw new Error(`Hours since last seen must be a number between 0 and ${LAST_SEEN_MAX_H}, or left empty.`);
    }
  }
  const seg = validateSegments(segments);
  // With segments the map covers the segments, not the search radius, so the rings need only fit
  // inside the largest map (the radius check is the grid mission's).
  // A subject category fills the rings from published statistics (src/lib/lpb.js); they replace typed rings.
  const cat = category == null || category === '' ? null : lpbCategory(String(category));
  if (category != null && category !== '' && !cat) throw new Error('Choose a subject category from the list, or none.');
  const d = cat ? validateRings(lpbRingsM(cat.id), Infinity, { beyondMap: true }) : validateRings(rings, seg ? Infinity : r);
  if (seg) {
    const box = segmentsBox(seg.segments);
    const off = distanceToBoxM(box, la, lo);
    if (off > SEGMENT_LIMITS.lkpNearM) {
      throw new Error(
        `The last known point is ${(off / 1000).toFixed(1)} km outside the segments. It must be inside or within ${SEGMENT_LIMITS.lkpNearM / 1000} km of them: check the latitude and longitude, or the segments file.`,
      );
    }
  }
  return { name: n, lat: la, lon: lo, radiusM: r, priorScaleM: s, ...(d ? { rings: d } : {}), ...(cat ? { ringSource: cat.id } : {}), ...(seg ? { segments: seg.segments } : {}), ...(seenH != null ? { lastSeenHoursAgo: seenH } : {}) };
}

/** Notes about a segments file (what was left out or renamed), for the start form. Never throws. */
export function segmentNotes(segments) {
  try {
    return validateSegments(segments)?.notes ?? [];
  } catch {
    return [];
  }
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
function ringWeights(rings, n, cellM, lkpEastM, lkpSouthM = lkpEastM) {
  const share = RING_QUANTILES.map((q, i) => q - (i ? RING_QUANTILES[i - 1] : 0)).concat(1 - RING_QUANTILES[3]);
  const cellArea = cellM * cellM;
  const bands = [];
  const bandTotals = new Array(share.length).fill(0);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x0 = c * cellM - lkpEastM;
      const y0 = r * cellM - lkpSouthM;
      const inside = rings.map((rho) => discRectArea(rho, x0, x0 + cellM, y0, y0 + cellM));
      const b = inside.map((v, k) => v - (k ? inside[k - 1] : 0)).concat(cellArea - inside[3]);
      const clean = b.map((v) => Math.max(0, v));
      clean.forEach((v, k) => (bandTotals[k] += v));
      bands.push(clean);
    }
  }
  // A ring that crosses the map's edge: its band keeps its density by area (share / the band's full
  // area), so only the part of the band on the map is counted, and the rest is outside the map. The
  // 5% beyond the 95% ring is then beyond the map too. Rings that fit keep the exact behaviour above.
  const full = rings.map((rho, k) => Math.PI * (rho * rho - (k ? rings[k - 1] * rings[k - 1] : 0)));
  const crosses = full.map((a, k) => bandTotals[k] < a * (1 - 1e-6));
  const spill = crosses[3];
  const density = share.map((sh, k) => {
    if (k < 4) return crosses[k] ? sh / full[k] : bandTotals[k] > 0 ? sh / bandTotals[k] : 0;
    return spill ? 0 : bandTotals[k] > 0 ? sh / bandTotals[k] : 0;
  });
  const weights = bands.map((b) => b.reduce((sum, v, k) => sum + v * density[k], 0));
  // The share of subjects the rings put on the map (1 when every ring fits).
  weights.mapped = crosses.some(Boolean) ? share.reduce((sum, sh, k) => sum + bandTotals[k] * density[k], 0) : 1;
  // The mass each band holds on the map (for the walking-time version of the rings, see walkRingWeights).
  weights.bandMass = share.map((sh, k) => bandTotals[k] * density[k]);
  return weights;
}

/** The most walking minutes accepted for a cell (100 hours), and the least of the map that must be reachable. */
export const WALK_LIMITS = { maxMinutes: 6000, minReachableShare: 0.25, fastestMPerMin: 100, slackCells: 2 };

/** Straight-line metres from the last known point to each cell's centre of a scenario's grid. */
export function cellDistancesM(scn) {
  const { originNW, cellM, rows, cols } = scn.grid;
  const east = (scn.lkp.lon - originNW.lon) * mPerDegLon(originNW.lat);
  const south = (originNW.lat - scn.lkp.lat) * M_PER_DEG_LAT;
  return Array.from({ length: rows * cols }, (_, i) => Math.hypot(((i % cols) + 0.5) * cellM - east, (Math.floor(i / cols) + 0.5) * cellM - south));
}

/**
 * Walking minutes from the last known point to each cell's centre, as the mission page computed them
 * from the terrain (src/lib/terrain.js, walkingMinutes). One value per cell of the mission's grid, row
 * by row from the north-west; null where the cell cannot be reached on foot (ground steeper than the
 * model walks). Stored in tenths of a minute. Throws a plain-words error when the input is not usable.
 *
 * The server cannot fetch terrain, so it cannot recompute these; with `straightM` (cellDistancesM) and
 * the cell size it checks what it can: nobody walks to a cell faster than 100 m a minute in a straight
 * line (the model's own top speed is 60 off path), with two cells of slack for where the page samples
 * the terrain. That refuses made-up times such as all zeros; who set the times is kept with the mission.
 */
export function validateWalk(input, cells, straightM = null, cellM = 0) {
  const m = input?.minutes;
  if (!Array.isArray(m) || m.length !== cells) throw new Error(`Walking times must be one value for each of the map's ${cells} cells. Reload the page and try again.`);
  let reachable = 0;
  const tenths = m.map((v) => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error('Walking times must be minutes of zero or more. Reload the page and try again.');
    reachable++;
    return Math.round(Math.min(n, WALK_LIMITS.maxMinutes) * 10);
  });
  if (straightM) {
    const tooFast = tenths.some((t, i) => t !== null && t / 10 < (straightM[i] - WALK_LIMITS.slackCells * cellM) / WALK_LIMITS.fastestMPerMin);
    if (tooFast) throw new Error('These walking times are faster than anyone can walk in a straight line, so they do not match this map. Reload the page and try again. The starting map was left as it was.');
  }
  if (reachable < cells * WALK_LIMITS.minReachableShare) {
    throw new Error('Too little of this map can be reached on foot in the terrain model, so walking time would say little here. The starting map was left as it was.');
  }
  return { tenths };
}

/**
 * Effective distance of each cell from the last known point when the starting map follows walking
 * time: minutes × the speed on flat ground off path, so on flat ground it equals the straight-line
 * distance and on steep ground it is longer. A cell that cannot be reached on foot is placed half as
 * far again as the furthest reachable cell (never left out: the map never says a place is impossible).
 * Returns null when no usable walking times are stored for this grid.
 */
export function walkDistances(walk, cells) {
  const t = walk?.tenths;
  if (!Array.isArray(t) || t.length !== cells) return null;
  let far = 0;
  for (const v of t) if (v !== null && v > far) far = v;
  if (!(far > 0)) return null;
  return t.map((v) => ((v === null ? far * 1.5 : v) / 10) * FLAT_WALK_M_PER_MIN);
}

/**
 * Distance rings on walking time: each ring's band keeps the mass it holds on the map (weights.bandMass
 * from ringWeights), but a cell belongs to the band its walking distance falls in, and a band's mass is
 * spread evenly over its cells. A band with no cell passes its mass to the next band outward that has
 * one (inward when none does), so the total on the map is unchanged.
 */
function walkRingWeights(weights, rings, dist) {
  const bandOf = (d) => { let k = 0; while (k < rings.length && d > rings[k]) k++; return k; };
  const band = dist.map(bandOf);
  const count = new Array(rings.length + 1).fill(0);
  band.forEach((k) => count[k]++);
  const mass = [...weights.bandMass];
  for (let k = 0; k < mass.length; k++) {
    if (count[k] || !(mass[k] > 0)) continue;
    let to = -1;
    for (let j = k + 1; j < mass.length && to < 0; j++) if (count[j]) to = j;
    for (let j = k - 1; j >= 0 && to < 0; j--) if (count[j]) to = j;
    if (to >= 0) { mass[to] += mass[k]; mass[k] = 0; }
  }
  const out = band.map((k) => (count[k] ? mass[k] / count[k] : 0));
  out.mapped = weights.mapped;
  return out;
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
 * Consensus starting chances (the proportional consensus method): each planner rates every sector from 1 (least
 * likely) to 9 (most likely). Each planner's ratings become shares of
 * the mapped area, and the shares are averaged over the planners. No sector can be rated 0: a sector
 * with no chance at the start could never gain one, whatever the searches show. Throws a readable error.
 * Returns { planners: [{ planner, scores }], shares: { A1: 0.0.. } } with shares summing to 1.
 *
 * A planner may also rate the rest of the world (the ground off this map) on the same 1 to 9 scale.
 * When every planner does, `outside` is the averaged share of the chance that lies off the map, and
 * the sectors share what is left. When none does, the map keeps its own figure for off the map.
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
    const rest = p?.outside == null || String(p.outside).trim() === '' ? null : Number(p.outside);
    if (rest !== null && (!Number.isInteger(rest) || rest < 1 || rest > 9)) throw new Error(`${planner}: rate the rest of the world from 1 (least likely) to 9 (most likely), or leave it empty.`);
    return { planner, scores, ...(rest !== null ? { outside: rest } : {}) };
  });
  const rated = planners.filter((p) => p.outside != null).length;
  if (rated && rated !== planners.length) throw new Error('Either every planner rates the rest of the world, or none does.');
  const shares = Object.fromEntries(labels.map((l) => [l, 0]));
  for (const { scores } of planners) {
    const total = labels.reduce((a, l) => a + scores[l], 0);
    for (const l of labels) shares[l] += scores[l] / total / planners.length;
  }
  if (!rated) return { planners, shares };
  const outside = planners.reduce((a, p) => a + p.outside / (labels.reduce((t, l) => t + p.scores[l], 0) + p.outside), 0) / planners.length;
  return { planners, shares, outside };
}

/**
 * `sectorsPerSide` is stored with each real mission when it starts (see mission.startLive), so a
 * mission keeps its layout when the default changes. Missions started before it was stored used 4.
 */
/**
 * `moved` is the last known point after it was moved during the mission ({ lat, lon }). The grid and
 * its sectors stay where the mission started them (around lat, lon), so every recorded search keeps
 * its cells; only the starting chances are measured from the new point.
 */
export function buildScenario({ name, lat, lon, radiusM, priorScaleM, rings, ringSource, consensus, segments, walk, moved = null, sectorsPerSide = LIMITS.sectorsPerSide }) {
  if (Array.isArray(segments) && segments.length) return buildSegmentScenario({ name, lat, lon, radiusM, priorScaleM, rings, ringSource, segments, consensus, walk, moved });
  const n = LIMITS.cellsPerSide;
  const cellM = (2 * radiusM) / n;
  const originNW = {
    lat: lat + radiusM / M_PER_DEG_LAT,
    lon: lon - radiusM / mPerDegLon(lat),
  };
  const grid = { originNW, cellM, rows: n, cols: n };
  const useRings = Array.isArray(rings) && rings.length === 4;
  // With walking times stored (see validateWalk), distance means walking distance over the terrain.
  const walkM = walkDistances(walk, n * n);
  // The last known point's place on the grid, in metres from its north-west corner: the centre, unless it was moved.
  const lkpEast = moved ? (moved.lon - originNW.lon) * mPerDegLon(originNW.lat) : radiusM;
  const lkpSouth = moved ? (originNW.lat - moved.lat) * M_PER_DEG_LAT : radiusM;
  let raw = useRings ? ringWeights(rings, n, cellM, lkpEast, lkpSouth) : [];
  if (useRings && walkM) raw = walkRingWeights(raw, rings, walkM);
  for (let r = 0; !useRings && r < n; r++) {
    for (let c = 0; c < n; c++) {
      const east = (c + 0.5) * cellM - lkpEast;
      const south = (r + 0.5) * cellM - lkpSouth;
      raw.push(Math.exp(-(walkM ? walkM[r * n + c] : Math.hypot(east, south)) / priorScaleM));
    }
  }
  // Consensus: each sector holds its averaged share; inside a sector the cells keep the shape of the
  // distance prior, so the chance still leans towards the last known point within each sector.
  const shares = consensus?.shares;
  if (shares) {
    const sps = sectorsPerSide;
    const secOf = (i) => String.fromCharCode(65 + Math.floor((Math.floor(i / n) * sps) / n)) + String(Math.floor(((i % n) * sps) / n) + 1);
    const sums = {};
    raw.forEach((v, i) => { sums[secOf(i)] = (sums[secOf(i)] ?? 0) + v; });
    for (let i = 0; i < raw.length; i++) raw[i] = sums[secOf(i)] > 0 ? (raw[i] / sums[secOf(i)]) * (shares[secOf(i)] ?? 0) : 0;
  }
  const total = raw.reduce((a, b) => a + b, 0);
  // With rings that reach past the map, the map holds only the share of subjects found on it.
  // Planners who rated the rest of the world decide how much of the chance lies off the map.
  const inside = shares && Number.isFinite(consensus.outside) ? 1 - consensus.outside : Math.min(1 - LIMITS.outsidePrior, useRings ? raw.mapped ?? 1 : 1);
  return {
    name,
    lkp: moved ? { lat: moved.lat, lon: moved.lon } : { lat, lon },
    grid,
    sectorsPerSide,
    prior: raw.map((v) => (v / total) * inside),
    params: { reviewPod: 0.9, podCap: 0.95, outsidePrior: LIMITS.outsidePrior, priorScaleM, radiusM, ...(useRings ? { rings } : {}), ...(useRings && ringSource ? { ringSource } : {}), ...(shares ? { consensus: { planners: consensus.planners.length } } : {}), ...(walkM ? { walk: true } : {}) },
  };
}

/**
 * Which segment holds each cell's centre, on an n × n grid over the square `side` metres wide from
 * `originNW`. Returns the label per cell (null outside every segment) and the cells per segment.
 */
function assignCells(segs, originNW, side, n) {
  const cellM = side / n;
  const kx = mPerDegLon(originNW.lat);
  const cellSector = new Array(n * n).fill(null);
  const cells = Object.fromEntries(segs.map((s) => [s.label, []]));
  for (let r = 0; r < n; r++) {
    const lat = originNW.lat - ((r + 0.5) * cellM) / M_PER_DEG_LAT;
    for (let c = 0; c < n; c++) {
      const lon = originNW.lon + ((c + 0.5) * cellM) / kx;
      const hit = segs.find((s) => lat >= s.box.s && lat <= s.box.n && lon >= s.box.w && lon <= s.box.e && pointInGeometry(s.geometry, lat, lon));
      if (hit) {
        const idx = r * n + c;
        cellSector[idx] = hit.label;
        cells[hit.label].push(idx);
      }
    }
  }
  return { cellM, cellSector, cells };
}

/** A point inside a geometry, near its middle: the area centroid when it is inside, else the nearest of its cells. */
function centreOf(geometry, cellIdx, originNW, cellM, n) {
  const [outer] = polygonsOf(geometry).reduce((best, p) => (ringAreaM2(p[0], p[0][0][1]) > ringAreaM2(best[0], best[0][0][1]) ? p : best));
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
    const f = outer[j][0] * outer[i][1] - outer[i][0] * outer[j][1];
    a += f;
    cx += (outer[j][0] + outer[i][0]) * f;
    cy += (outer[j][1] + outer[i][1]) * f;
  }
  const c = a ? { lat: cy / (3 * a), lon: cx / (3 * a) } : { lat: outer[0][1], lon: outer[0][0] };
  if (pointInGeometry(geometry, c.lat, c.lon) || !cellIdx.length) return { lat: r6(c.lat), lon: r6(c.lon) };
  const kx = mPerDegLon(originNW.lat);
  const at = (idx) => ({ lat: originNW.lat - ((Math.floor(idx / n) + 0.5) * cellM) / M_PER_DEG_LAT, lon: originNW.lon + (((idx % n) + 0.5) * cellM) / kx });
  const best = cellIdx.map(at).reduce((p, q) => (distanceM(c, q) < distanceM(c, p) ? q : p));
  return { lat: r6(best.lat), lon: r6(best.lon) };
}

/**
 * A segment mission: the grid covers the segments (and the last known point) with a small margin,
 * each cell belongs to the segment holding its centre, and cells outside every segment get no
 * starting chance (that share stays with the outside-the-map mass). The grid is made finer, up to
 * 80 cells on a side, until every segment has at least 4 cells. The distance prior (or the rings)
 * from the last known point still shapes the chance inside and across segments.
 */
function buildSegmentScenario({ name, lat, lon, radiusM, priorScaleM, rings, ringSource, segments, consensus, walk, moved = null }) {
  const segs = segments.map((s) => {
    const pts = polygonsOf(s.geometry).flatMap((p) => p[0]);
    const la = pts.map((c) => c[1]);
    const lo = pts.map((c) => c[0]);
    return { ...s, box: { s: Math.min(...la), n: Math.max(...la), w: Math.min(...lo), e: Math.max(...lo) } };
  });
  const box = segmentsBox(segments);
  box.s = Math.min(box.s, lat);
  box.n = Math.max(box.n, lat);
  box.w = Math.min(box.w, lon);
  box.e = Math.max(box.e, lon);
  const midLat = (box.s + box.n) / 2;
  const midLon = (box.w + box.e) / 2;
  const span = Math.max((box.n - box.s) * M_PER_DEG_LAT, (box.e - box.w) * mPerDegLon(box.n));
  const side = Math.max(span, 200) / (1 - 2 * SEGMENT_LIMITS.marginShare);
  const originNW = { lat: midLat + side / 2 / M_PER_DEG_LAT, lon: 0 };
  originNW.lon = midLon - side / 2 / mPerDegLon(originNW.lat);
  let fit = null;
  for (const n of SEGMENT_LIMITS.cellsPerSide) {
    fit = { n, ...assignCells(segs, originNW, side, n) };
    if (segs.every((s) => fit.cells[s.label].length >= SEGMENT_LIMITS.minCellsPerSegment)) break;
  }
  const { n, cellM, cellSector, cells } = fit;
  // A segment too small for any cell centre still gets the cell under its middle, so it can be searched.
  for (const s of segs) {
    if (cells[s.label].length) continue;
    const c = centreOf(s.geometry, [], originNW, cellM, n);
    const idx = cellAt({ originNW, cellM, rows: n, cols: n }, c.lat, c.lon);
    if (idx < 0) continue;
    const prev = cellSector[idx];
    if (prev) cells[prev] = cells[prev].filter((i) => i !== idx);
    cellSector[idx] = s.label;
    cells[s.label].push(idx);
  }
  const grid = { originNW: { lat: r6(originNW.lat), lon: r6(originNW.lon) }, cellM, rows: n, cols: n };
  // The grid was laid out around the first last known point; the chances are measured from the current one.
  const lkpNow = moved ?? { lat, lon };
  const lkpEast = (lkpNow.lon - grid.originNW.lon) * mPerDegLon(grid.originNW.lat);
  const lkpSouth = (grid.originNW.lat - lkpNow.lat) * M_PER_DEG_LAT;
  const useRings = Array.isArray(rings) && rings.length === 4;
  const walkM = walkDistances(walk, n * n);
  const ringShape = useRings ? ringWeights(rings, n, cellM, lkpEast, lkpSouth) : null;
  const shape = useRings
    ? walkM ? walkRingWeights(ringShape, rings, walkM) : ringShape
    : cellSector.map((_, i) => Math.exp(-(walkM ? walkM[i] : Math.hypot((((i % n) + 0.5) * cellM) - lkpEast, ((Math.floor(i / n) + 0.5) * cellM) - lkpSouth)) / priorScaleM));
  let raw = shape.map((v, i) => (cellSector[i] ? v : 0));
  let total = raw.reduce((a, b) => a + b, 0);
  if (!(total > 0)) {
    // Every ring's mass fell outside the segments: spread the chance evenly over the segments.
    raw = cellSector.map((s) => (s ? 1 : 0));
    total = raw.reduce((a, b) => a + b, 0);
  }
  // Consensus: each segment holds its averaged share; inside a segment the cells keep the distance shape.
  const shares = consensus?.shares;
  if (shares) {
    const sums = {};
    raw.forEach((v, i) => { if (cellSector[i]) sums[cellSector[i]] = (sums[cellSector[i]] ?? 0) + v; });
    raw = raw.map((v, i) => (cellSector[i] && sums[cellSector[i]] > 0 ? (v / sums[cellSector[i]]) * (shares[cellSector[i]] ?? 0) : 0));
    total = raw.reduce((a, b) => a + b, 0);
  }
  const inside = shares && Number.isFinite(consensus.outside) ? 1 - consensus.outside : Math.min(1 - LIMITS.outsidePrior, useRings ? shape.mapped ?? 1 : 1);
  const sectors = segs.map((s) => ({
    label: s.label,
    areaKm2: geometryAreaKm2(s.geometry),
    centre: centreOf(s.geometry, cells[s.label], grid.originNW, cellM, n),
    geometry: s.geometry,
  }));
  const layout = { kind: 'segments', labels: sectors.map((s) => s.label), cellSector, cells, sectors };
  return {
    name,
    lkp: { lat: lkpNow.lat, lon: lkpNow.lon },
    grid,
    sectorsPerSide: null,
    layout,
    sectors,
    cellSector,
    prior: raw.map((v) => (v / total) * inside),
    params: { reviewPod: 0.9, podCap: 0.95, outsidePrior: LIMITS.outsidePrior, priorScaleM, radiusM: side / 2, segments: true, ...(useRings ? { rings } : {}), ...(useRings && ringSource ? { ringSource } : {}), ...(shares ? { consensus: { planners: consensus.planners.length } } : {}) , ...(walkM ? { walk: true } : {}) },
  };
}

/**
 * The sector layout of a scenario (or of a computed map) for the functions in searchmap.js: the
 * number of sectors per side of a square grid (A1 .. D4), or the segment layout of a mission built
 * from CalTopo or SARTopo segments ({ kind: 'segments', labels, cellSector, cells, sectors }).
 */
export const layoutOf = (scn) => scn?.layout ?? scn?.sectorsPerSide;

/** Is this layout (or scenario) a segment layout? */
export const isSegmentLayout = (L) => L !== null && typeof L === 'object' && (L.kind === 'segments' || L.layout?.kind === 'segments');

/** Which sector holds a point: the segment containing it (segment missions), else the cell's sector. Null when none does. */
export function sectorAtPoint(scn, lat, lon) {
  const L = layoutOf(scn);
  const cell = cellAt(scn.grid, lat, lon);
  if (isSegmentLayout(L)) {
    const hit = L.sectors.find((s) => pointInGeometry(s.geometry, lat, lon));
    return hit ? hit.label : cell >= 0 ? L.cellSector[cell] : null;
  }
  if (cell < 0) return null;
  const sRow = Math.floor((Math.floor(cell / scn.grid.cols) * L) / scn.grid.rows);
  const sCol = Math.floor(((cell % scn.grid.cols) * L) / scn.grid.cols);
  return String.fromCharCode(65 + sRow) + String(sCol + 1);
}

/** Total area of the mapped sectors in km²: every grid square, or the segments' own areas. */
export function mappedAreaKm2(grid, L) {
  if (isSegmentLayout(L)) return L.sectors.reduce((sum, s) => sum + s.areaKm2, 0);
  return sectorAreaKm2(grid, L) * L ** 2;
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
  if (isSegmentLayout(sectorsPerSide)) {
    const s = sectorsPerSide.sectors.find((x) => x.label === label);
    if (!s) throw new Error(`no sector ${label}`);
    return s.centre;
  }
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

/**
 * Area of one sector in square kilometres. Grid sectors are equal squares; a segment has its own
 * area (give its label; without one, the segments' mean area).
 */
export function sectorAreaKm2(grid, sectorsPerSide, label) {
  if (isSegmentLayout(sectorsPerSide)) {
    const list = sectorsPerSide.sectors;
    const s = label == null ? null : list.find((x) => x.label === label);
    return s ? s.areaKm2 : list.reduce((sum, x) => sum + x.areaKm2, 0) / list.length;
  }
  const sideM = (grid.cols * grid.cellM) / sectorsPerSide;
  return (sideM * sideM) / 1e6;
}
