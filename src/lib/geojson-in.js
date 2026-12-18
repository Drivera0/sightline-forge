/**
 * GeoJSON in: points a search manager marked in CalTopo, SARTopo or a GIS tool, read back into
 * Sightline. Point features with a numeric confidence become detections for review; every other
 * point becomes a field report (a clue). Tracks and areas are not imported. Pure, so it is tested,
 * and shared by the mission page and the tests.
 */

export const MAX_POINTS = 50;

const TRACKS_AND_AREAS = 'tracks and areas are not imported; only points';

/** Confidence as 0..1, from 0..1 or a percentage; undefined when not given, NaN when unusable. */
function confidenceOf(v) {
  if (typeof v !== 'number') return undefined;
  if (!Number.isFinite(v) || v < 0 || v > 100) return NaN;
  return v > 1 ? v / 100 : v;
}

const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/**
 * Read a FeatureCollection, a single Feature or a bare Point geometry (text or an object).
 * GeoJSON puts longitude first: coordinates are [lon, lat, ...]. Returns the points it could use and,
 * for the rest, the 1-based feature number and the reason.
 */
export function parseGeoJsonPoints(text) {
  let data = text;
  if (typeof text === 'string' || text == null) {
    const src = String(text ?? '').trim();
    if (!src) throw new Error('Paste GeoJSON first, or choose a .geojson or .json file.');
    try {
      data = JSON.parse(src);
    } catch {
      throw new Error('That is not valid JSON. Export the map as GeoJSON and paste the whole file.');
    }
  }
  if (!data || typeof data !== 'object') throw new Error('GeoJSON must be a FeatureCollection, a Feature or a Point.');

  let features;
  if (data.type === 'FeatureCollection') {
    if (!Array.isArray(data.features)) throw new Error('The FeatureCollection has no "features" list.');
    features = data.features;
  } else if (data.type === 'Feature') {
    features = [data];
  } else if (typeof data.type === 'string' && 'coordinates' in data) {
    features = [{ type: 'Feature', geometry: data, properties: {} }];
  } else {
    throw new Error('GeoJSON must be a FeatureCollection, a Feature or a Point.');
  }

  const points = [];
  const skipped = [];
  features.forEach((f, i) => {
    const index = i + 1;
    const skip = (reason) => skipped.push({ index, reason });
    const g = f?.geometry;
    const props = f?.properties && typeof f.properties === 'object' ? f.properties : {};
    if (!g || typeof g !== 'object') return skip(props.class === 'Folder' ? 'a folder, not a point' : 'no location');
    if (g.type !== 'Point') {
      if (/LineString|Polygon/.test(String(g.type))) return skip(TRACKS_AND_AREAS);
      if (g.type === 'MultiPoint') return skip('a group of points; export them as single markers');
      return skip(`${g.type ?? 'unknown'} geometry is not imported; only points`);
    }
    const c = g.coordinates;
    if (!Array.isArray(c) || c.length < 2) return skip('the point has no coordinates');
    const [lon, lat] = c.map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return skip('coordinates must be numbers');
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return skip('coordinates out of range: GeoJSON is [longitude, latitude], latitude within ±90 and longitude within ±180');
    const conf = confidenceOf(props.confidence);
    if (Number.isNaN(conf)) return skip('confidence must be between 0 and 1, or a percentage');
    if (points.length >= MAX_POINTS) return skip(`more than ${MAX_POINTS} points; import the rest separately`);
    const p = { lat, lon, title: str(props.title) || str(props.name), description: str(props.description), kind: conf === undefined ? 'clue' : 'detection' };
    if (conf !== undefined) p.confidence = conf;
    points.push(p);
  });
  return { points, skipped };
}

/** One line of text for a point: its title and description. */
export function pointNote(p) {
  return [p.title, p.description].filter(Boolean).join(': ');
}

/**
 * The detection-kind points as CSV in the format mission.parseDetections reads: a header row, then
 * lat, lon, confidence, note. The note is last, so its commas survive; semicolons, tabs and line
 * breaks (which the parser also splits on) become spaces.
 */
export function toDetectionsCsv(points) {
  const rows = points
    .filter((p) => p.kind === 'detection')
    .map((p) => {
      const note = pointNote(p).replace(/[;\t\r\n]+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim().slice(0, 300);
      return [p.lat, p.lon, p.confidence ?? '', note].join(',');
    });
  return ['lat,lon,confidence,note', ...rows].join('\n');
}

/** The field-report payload for a clue point: what the "Report a sighting or clue" path takes. */
export function clueReport(p) {
  let note = pointNote(p).replace(/\s+/g, ' ').trim();
  if (note.length < 3) note = `Map marker at ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  return { kind: 'clue', lat: p.lat, lon: p.lon, note: note.slice(0, 500) };
}
