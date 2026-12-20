// Coordinates as field teams give them: decimal degrees, UTM, or MGRS / USNG. WGS84 throughout.
// Pure functions, shared by the mission page and the field-comment reader.

const A = 6378137; // WGS84 semi-major axis, metres
const F = 1 / 298.257223563;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const BANDS = 'CDEFGHJKLMNPQRSTUVWX'; // 8° latitude bands from 80°S (X is 12°)
const COL_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ']; // 100 km column letters for zone % 3 = 1, 2, 0
const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV'; // 100 km row letters, repeating every 2,000 km

/** Meridional arc length from the equator to latitude phi (radians), in metres. */
function arc(phi) {
  const e4 = E2 * E2;
  const e6 = e4 * E2;
  return A * ((1 - E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi - ((3 * E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi) + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) - ((35 * e6) / 3072) * Math.sin(6 * phi));
}

/** UTM easting and northing (and zone) of a latitude and longitude. Northing is from the equator; false northing is added in the south. */
export function toUtm(lat, lon, inZone = null) {
  const zone = inZone ?? Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
  const phi = (lat * Math.PI) / 180;
  const lam = ((lon - (zone * 6 - 183)) * Math.PI) / 180;
  const N = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2;
  const C = EP2 * Math.cos(phi) ** 2;
  const a = Math.cos(phi) * lam;
  const easting = K0 * N * (a + ((1 - T + C) * a ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * EP2) * a ** 5) / 120) + 500000;
  let northing = K0 * (arc(phi) + N * Math.tan(phi) * ((a * a) / 2 + ((5 - T + 9 * C + 4 * C * C) * a ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * EP2) * a ** 6) / 720));
  if (lat < 0) northing += 10000000;
  return { zone, easting, northing, band: BANDS[Math.min(19, Math.max(0, Math.floor((lat + 80) / 8)))] };
}

/** Latitude and longitude of a UTM position. `north` says which hemisphere the northing is counted in. */
export function fromUtm(zone, easting, northing, north = true) {
  const x = easting - 500000;
  const y = north ? northing : northing - 10000000;
  const mu = y / K0 / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const N1 = A / Math.sqrt(1 - E2 * Math.sin(phi1) ** 2);
  const T1 = Math.tan(phi1) ** 2;
  const C1 = EP2 * Math.cos(phi1) ** 2;
  const R1 = (A * (1 - E2)) / (1 - E2 * Math.sin(phi1) ** 2) ** 1.5;
  const D = x / (N1 * K0);
  const phi = phi1 - ((N1 * Math.tan(phi1)) / R1) * ((D * D) / 2 - ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D ** 4) / 24 + ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D ** 6) / 720);
  const lam = (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D ** 5) / 120) / Math.cos(phi1);
  return { lat: (phi * 180) / Math.PI, lon: zone * 6 - 183 + (lam * 180) / Math.PI };
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const okLatLon = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** Is this latitude inside the band a letter names (with half a degree to spare at the edges)? */
function inBand(B, lat) {
  const south = -80 + 8 * BANDS.indexOf(B);
  return lat >= south - 0.5 && lat <= south + (B === 'X' ? 12.5 : 8.5);
}

function utmPoint(zone, band, easting, northing) {
  if (zone < 1 || zone > 60 || easting < 100000 || easting > 900000 || northing < 0 || northing > 10000000) return null;
  const B = band.toUpperCase();
  const at = (north) => {
    const p = fromUtm(zone, easting, northing, north);
    return okLatLon(p.lat, p.lon) ? { lat: r6(p.lat), lon: r6(p.lon) } : null;
  };
  // The letter is the latitude band (as GPS units show it): N and later are north of the equator.
  // The position has to fall in that band, or the letter and the numbers disagree.
  const p = at(B >= 'N');
  if (p && inBand(B, p.lat)) return p;
  // Many GIS tools write N or S for the hemisphere instead of the band. A real band N or S
  // position has already matched above, so here the letter can only mean the hemisphere.
  if (B === 'N' || B === 'S') return at(B === 'N');
  return null;
}

function mgrsPoint(zone, band, square, digits) {
  if (zone < 1 || zone > 60 || digits.length % 2 || digits.length < 2 || digits.length > 10) return null;
  const B = band.toUpperCase();
  const [colL, rowL] = square.toUpperCase();
  const col = COL_SETS[(zone + 2) % 3].indexOf(colL);
  const row = (ROW_LETTERS.indexOf(rowL) - (zone % 2 === 0 ? 5 : 0) + 20) % 20;
  if (col < 0 || ROW_LETTERS.indexOf(rowL) < 0) return null;
  const half = digits.length / 2;
  const res = 10 ** (5 - half); // metres per unit of the digits given
  // The digits name the south-west corner of a square; the point used is its middle.
  const easting = (col + 1) * 100000 + Number(digits.slice(0, half)) * res + res / 2;
  let northing = row * 100000 + Number(digits.slice(half)) * res + res / 2;
  // Row letters repeat every 2,000 km: take the repeat that falls in the latitude band.
  const bandSouth = -80 + 8 * BANDS.indexOf(B);
  const north = B >= 'N';
  // Bands are at most 12 degrees tall and the repeats are about 18 degrees apart, so at most one
  // repeat lands in the band. Trying each (rather than starting from the band's south edge) keeps
  // references just inside a band edge, where the edge's own northing is not a safe floor.
  void bandSouth;
  for (; northing <= 10000000; northing += 2000000) {
    const p = fromUtm(zone, easting, northing, north);
    if (okLatLon(p.lat, p.lon) && inBand(B, p.lat)) return { lat: r6(p.lat), lon: r6(p.lon) };
  }
  return null;
}

const DEC = '(-?\\d{1,3}(?:\\.\\d+)?)';
const RE_DECIMAL = new RegExp(`^${DEC}\\s*(?:,\\s*|\\s+)${DEC}(?![\\d.])`);
const RE_UTM = /^(\d{1,2})\s*([C-HJ-NP-X])\s+(\d{6})(?:\.\d+)?\s*(?:m?E)?\s*[,\s]\s*(\d{1,7})(?:\.\d+)?\s*(?:m?N)?(?![\d.])/i;
const RE_MGRS = /^(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z]{2})\s*(\d{1,5}\s+\d{1,5}|\d{2,10})(?![\d.])/i;

/**
 * Read a coordinate from the start of a text: decimal degrees ("49.3712, -122.9441"), UTM
 * ("10U 503712 5469345") or MGRS / USNG ("10U EV 0371 6934", "18SUJ2337106519"). Returns
 * { lat, lon, format, rest } with `rest` the text after the coordinate, or null when the text does
 * not start with one. An MGRS reference names a square; its middle is the point used.
 */
export function leadingCoord(text) {
  const t = String(text ?? '').trim();
  let m = RE_UTM.exec(t);
  if (m) {
    const p = utmPoint(Number(m[1]), m[2], Number(m[3]), Number(m[4]));
    if (p) return { ...p, format: 'utm', rest: t.slice(m[0].length).trim() };
  }
  m = RE_MGRS.exec(t);
  if (m) {
    const parts = m[4].trim().split(/\s+/);
    const digits = parts.length === 2 ? (parts[0].length === parts[1].length ? parts.join('') : null) : parts[0];
    const p = digits ? mgrsPoint(Number(m[1]), m[2], m[3], digits) : null;
    if (p) return { ...p, format: 'mgrs', rest: t.slice(m[0].length).trim() };
  }
  m = RE_DECIMAL.exec(t);
  if (m && okLatLon(Number(m[1]), Number(m[2]))) return { lat: Number(m[1]), lon: Number(m[2]), format: 'decimal', rest: t.slice(m[0].length).trim() };
  return null;
}

/** A whole text that is one coordinate (nothing after it), or null. */
export function parseCoord(text) {
  const p = leadingCoord(text);
  return p && !p.rest ? { lat: p.lat, lon: p.lon, format: p.format } : null;
}

/** The UTM zone maps use at a place: the 6 degree zone, except in south-west Norway (32V) and on Svalbard (31X, 33X, 35X, 37X). */
export function gridZone(lat, lon) {
  const zone = Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) return 32;
  if (lat >= 72 && lat <= 84 && lon >= 0 && lon < 42) return lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37;
  return zone;
}

/**
 * What a whole position entered in a latitude box fills in: { lat, lon } as text in decimal degrees,
 * or null when the text is not one. A grid reference always counts. "lat, lon" counts only when both
 * numbers have a decimal point, so a latitude written with a decimal comma ("49,37") is left alone.
 */
export function gridFill(text) {
  const t = String(text ?? '').trim();
  const p = parseCoord(t);
  if (!p) return null;
  if (p.format === 'decimal' && !/^-?\d+\.\d+\s*(?:,\s*|\s+)-?\d+\.\d+$/.test(t)) return null;
  return { lat: p.lat.toFixed(5), lon: p.lon.toFixed(5) };
}

/**
 * Props for a latitude box that also takes a whole position: it is converted when pasted, or when
 * the box is left, never while typing (a half-typed grid reference is a valid shorter one).
 */
export const gridBox = (apply) => ({
  onPaste: (e) => {
    const p = gridFill(e.clipboardData?.getData('text'));
    if (p) {
      e.preventDefault();
      apply(p);
    }
  },
  onBlur: (e) => {
    const p = gridFill(e.target.value);
    if (p) apply(p);
  },
});

/** A position as UTM text, e.g. "10U 503712 5469345", for reading back over the radio. */
export function utmText(lat, lon) {
  if (!okLatLon(lat, lon) || lat < -80 || lat > 84) return '';
  const u = toUtm(lat, lon, gridZone(lat, lon));
  return `${u.zone}${u.band} ${Math.round(u.easting)} ${Math.round(u.northing)}`;
}
