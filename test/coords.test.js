// Coordinates as field teams give them: decimal degrees, UTM, MGRS / USNG.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toUtm, fromUtm, leadingCoord, parseCoord, utmText } from '../src/lib/coords.js';
import { parseFieldComment } from '../src/backend/fieldcomment.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

test('UTM round trip stays within a centimetre across zones and hemispheres', () => {
  for (const [lat, lon] of [[49.37, -122.945], [38.8977, -77.0365], [-33.8568, 151.2153], [0.5, 6.1], [-0.5, -78.5], [63.4, 10.4], [-45.03, 168.66]]) {
    const u = toUtm(lat, lon);
    const p = fromUtm(u.zone, u.easting, u.northing, lat >= 0);
    near(p.lat, lat, 1e-7, 'lat');
    near(p.lon, lon, 1e-7, 'lon');
  }
});

test('known points: published UTM and MGRS values', () => {
  // The White House: MGRS 18SUJ2337106519, UTM zone 18S.
  const wh = toUtm(38.8977, -77.0365);
  assert.equal(wh.zone, 18);
  assert.equal(wh.band, 'S');
  near(wh.easting, 323394, 60, 'easting');
  near(wh.northing, 4307396, 900, 'northing');
  const m = parseCoord('18SUJ2337106519');
  assert.equal(m.format, 'mgrs');
  near(m.lat, 38.8977, 0.01, 'lat');
  near(m.lon, -77.0365, 0.01, 'lon');
  // The central meridian of a zone at the equator is easting 500000, northing 0.
  const eq = toUtm(0, -123);
  near(eq.easting, 500000, 0.001);
  near(eq.northing, 0, 0.001);
  // One degree of latitude along the central meridian is about 110.6 km of grid northing at mid latitudes.
  near(toUtm(46, -123).northing - toUtm(45, -123).northing, 111100, 200);
});

test('MGRS agrees with UTM for the same ground, at every precision, in both hemispheres', () => {
  for (const [lat, lon] of [[49.3712, -122.9441], [38.8977, -77.0365], [-33.8568, 151.2153], [61.2, -149.9], [-41.29, 174.78]]) {
    const u = toUtm(lat, lon);
    const e = Math.floor(u.easting);
    const n = Math.floor(u.northing);
    const col = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'][(u.zone + 2) % 3][Math.floor(e / 100000) - 1];
    const row = 'ABCDEFGHJKLMNPQRSTUV'[(Math.floor(n / 100000) + (u.zone % 2 === 0 ? 5 : 0)) % 20];
    const e5 = String(e % 100000).padStart(5, '0');
    const n5 = String(n % 100000).padStart(5, '0');
    for (const digits of [5, 4, 3]) {
      const ref = `${u.zone}${u.band} ${col}${row} ${e5.slice(0, digits)} ${n5.slice(0, digits)}`;
      const p = parseCoord(ref);
      assert.ok(p, `parses ${ref}`);
      const tol = (10 ** (5 - digits)) / 111000 * 1.5 + 1e-5; // within the square named
      near(p.lat, lat, tol, ref);
      near(p.lon, lon, tol / Math.cos((lat * Math.PI) / 180), ref);
    }
  }
});

test('the three ways a team gives a position are read, with what follows kept', () => {
  const u = utmText(49.3712, -122.9441);
  assert.match(u, /^10U \d{6} \d{7}$/);
  const a = leadingCoord(`${u} glove by the creek`);
  assert.equal(a.format, 'utm');
  near(a.lat, 49.3712, 2e-5);
  near(a.lon, -122.9441, 2e-5);
  assert.equal(a.rest, 'glove by the creek');
  assert.deepEqual(leadingCoord('49.3712,-122.9441 glove'), { lat: 49.3712, lon: -122.9441, format: 'decimal', rest: 'glove' });
  assert.equal(leadingCoord('49.3712 -122.9441').format, 'decimal');
  assert.equal(parseCoord('10U 503712 5469345 and more'), null, 'parseCoord wants the coordinate alone');
  for (const bad of ['', 'glove by the creek', '49.37', '95.0, 10.0', '10U 5037 54693', '61U 503712 5469345', '10I 503712 5469345', '18SUJ233710651']) {
    assert.equal(parseCoord(bad), null, `refuses "${bad}"`);
  }
});

test('a field comment can give a clue or sighting as a UTM or MGRS grid reference', () => {
  const u = utmText(49.3712, -122.9441);
  const a = parseFieldComment(`clue ${u} red glove by the creek`);
  assert.equal(a.type, 'clue');
  near(a.lat, 49.3712, 2e-5);
  near(a.lon, -122.9441, 2e-5);
  assert.equal(a.note, 'red glove by the creek');
  const b = parseFieldComment('sighting: 18S UJ 23371 06519, man in a blue jacket');
  assert.equal(b.type, 'sighting');
  near(b.lat, 38.8977, 0.01);
  assert.equal(b.note, 'man in a blue jacket');
  // Decimal degrees read exactly as before.
  const c = parseFieldComment('clue 49.3712,-122.9441 glove');
  assert.deepEqual([c.lat, c.lon, c.note], [49.3712, -122.9441, 'glove']);
  assert.match(JSON.stringify(parseFieldComment('sightline clue somewhere near the creek')), /UTM or MGRS/);
});

test("review fixes: hemisphere letters, band check, band edges, near the equator, Norway and Svalbard", async () => {
  const { leadingCoord: lc, parseCoord: pc, utmText: ut, gridFill: gf } = await import("../src/lib/coords.js");
  // S written for "south" (GIS style) and the band form give the same place (Sydney).
  const band = pc("56H 334873 6252187");
  const hemi = pc("56S 334873 6252187");
  assert.ok(band.lat < -33.8 && band.lat > -33.9, String(band.lat));
  assert.deepEqual({ lat: hemi.lat, lon: hemi.lon }, { lat: band.lat, lon: band.lon });
  // A real band S position (32 to 40 N) stays in the north.
  assert.ok(pc("10S 550000 4180000").lat > 37);
  // A band letter that disagrees with the numbers is refused.
  assert.equal(pc("10C 503712 5469345"), null);
  // References just inside a band edge, and low-precision ones, are placed (they were refused).
  for (const [ref, lat, lon] of [["37G BG 84889 81760", -47.9813, 36.1172], ["49H BR 46093 72149", -39.9627, 108.0273]]) {
    const p = pc(ref);
    assert.ok(p && Math.abs(p.lat - lat) < 0.001 && Math.abs(p.lon - lon) < 0.001, `${ref} ${JSON.stringify(p)}`);
  }
  for (const ref of ["10U EU 0 1", "10V EH 0 0", "36M WS 0 1"]) assert.ok(pc(ref), ref);
  // Within 100 km north of the equator the northing has fewer than six digits.
  const eq = pc("37N 500000 55000");
  assert.ok(eq && eq.lat > 0.49 && eq.lat < 0.51, JSON.stringify(eq));
  // Read-back uses the zones maps use in Norway and on Svalbard.
  assert.match(ut(60.3913, 5.3221), /^32V 297\d{3} 6700\d{3}$/);
  assert.match(ut(79, 10), /^33X /);
  assert.match(ut(78.9, 20), /^33X /);
  // What a latitude box converts: grid references and "lat, lon" with decimal points, nothing else.
  assert.deepEqual(gf("10U 503712 5469345"), { lat: "49.37680", lon: "-122.94886" });
  assert.deepEqual(gf("49.3712, -122.9441"), { lat: "49.37120", lon: "-122.94410" });
  assert.equal(gf("49,3712"), null);
  assert.equal(gf("49,37"), null);
  assert.equal(gf("49.3712"), null);
  assert.ok(lc("10U 503712 5469345 glove").rest === "glove");
});
