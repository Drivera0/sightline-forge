/**
 * GPS track search credit (src/lib/track.js) and recording a team result from a track, end to end
 * against the in-memory Jira and storage.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrack, trackCredit, sectorSummary, sampleTrackGpx, TRACK_LIMITS } from '../src/lib/track.js';
import { install } from './helpers/fake-forge.js';
import * as mission from '../src/backend/mission.js';
import { handler } from '../src/resolvers/index.js';

console.error = () => {};
console.warn = () => {};

const grid = { originNW: { lat: 49.37, lon: -122.95 }, cellM: 25, rows: 40, cols: 40 };
const M = 111320;
const mLon = M * Math.cos((grid.originNW.lat * Math.PI) / 180);
const at = (eastM, southM) => ({ lat: grid.originNW.lat - southM / M, lon: grid.originNW.lon + eastM / mLon });
const gpx = (pts) => `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${pts.map((p) => `<trkpt lon="${p.lon}" lat="${p.lat}"><ele>100</ele></trkpt>`).join('')}</trkseg></trk></gpx>`;
/** A GPS unit's fixes along straight legs, one every 10 m, as a real recording would have them. */
const walk = (...legs) => {
  const out = [legs[0]];
  for (let i = 1; i < legs.length; i++) {
    const [a, b] = [legs[i - 1], legs[i]];
    const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
    for (let k = 1; k <= steps; k++) out.push([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
  }
  return out.map(([e, s]) => at(e, s));
};
const cellOf = (eastM, southM) => Math.floor(southM / 25) * 40 + Math.floor(eastM / 25);

test('reads GPX track points in either attribute order, and GeoJSON lines', () => {
  const g = parseTrack(gpx([at(10, 10), at(10, 60)]));
  assert.equal(g.length, 1);
  assert.equal(g[0].length, 2);
  const j = parseTrack(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-122.95, 49.37], [-122.949, 49.369]] } }] }));
  assert.equal(j[0].length, 2);
  const routeOnly = parseTrack('<gpx><rte><rtept lat="49.37" lon="-122.95"/><rtept lat="49.369" lon="-122.95"/></rte></gpx>');
  assert.equal(routeOnly[0].length, 2);
});

test('refuses files that are not a track, with a reason a person can act on', () => {
  assert.throws(() => parseTrack(''), /empty/);
  assert.throws(() => parseTrack('hello'), /not a GPX or GeoJSON/);
  assert.throws(() => parseTrack(JSON.stringify({ type: 'Polygon', coordinates: [] })), /no line/);
  assert.throws(() => parseTrack(gpx([at(10, 10)])), /at least two points/);
  assert.throws(() => parseTrack('x'.repeat(TRACK_LIMITS.maxChars + 1)), /too large/);
});

test('a straight walk credits the cells along it at 1 - e^(-W*L/A), and none away from it', () => {
  // 500 m due south down the middle of column 4 (east 112.5 m), sweep width 25 m = one cell wide.
  const { cells, lengthM } = trackCredit(grid, parseTrack(gpx(walk([112.5, 0], [112.5, 500]))), { sweepWidthM: 25 });
  assert.equal(lengthM, 500);
  const pod = new Map(cells);
  // Each cell on the line: swept area 25 m x 25 m = the cell's area, coverage 1, POD 1 - 1/e.
  const expected = 1 - Math.exp(-1);
  // Within one 1 m step of track in the cell's 25 m (the sampling step), which is about 1.5 points of POD.
  assert.ok(Math.abs(pod.get(cellOf(112.5, 250)) - expected) < 0.02, `${pod.get(cellOf(112.5, 250))}`);
  assert.equal(pod.get(cellOf(300, 250)) ?? 0, 0);
  assert.equal(pod.get(cellOf(112.5, 700)) ?? 0, 0);
});

test('walking a cell twice adds coverage with diminishing return, and the POD ceiling holds', () => {
  const once = new Map(trackCredit(grid, parseTrack(gpx(walk([112.5, 0], [112.5, 500]))), { sweepWidthM: 25 }).cells);
  const twice = new Map(trackCredit(grid, parseTrack(gpx(walk([112.5, 0], [112.5, 500], [112.6, 0]))), { sweepWidthM: 25 }).cells);
  const c = cellOf(112.5, 250);
  assert.ok(Math.abs(twice.get(c) - (1 - Math.exp(-2))) < 0.01);
  assert.ok(twice.get(c) > once.get(c));
  const capped = new Map(trackCredit(grid, parseTrack(gpx(walk([112.5, 0], [112.5, 500], [112.6, 0], [112.5, 500], [112.6, 0]))), { sweepWidthM: 25, podCap: 0.8 }).cells);
  assert.equal(capped.get(c), 0.8);
});

test('GPS noise around a standing team and long gaps in the recording credit nothing', () => {
  const still = [at(100, 100), at(101, 101), at(100.5, 99.5), at(101.2, 100.4)];
  assert.throws(() => trackCredit(grid, parseTrack(gpx(still)), { sweepWidthM: 25 }), /does not move/);
  const r = trackCredit(grid, parseTrack(gpx([at(50, 50), at(50, 100), at(800, 900), at(800, 950)])), { sweepWidthM: 25 });
  assert.ok(r.gapsM > 1000);
  assert.equal(r.lengthM, 100);
  assert.equal(r.line.length, 2, 'the gap splits the drawn line');
  assert.equal(new Map(r.cells).get(cellOf(400, 500)) ?? 0, 0, 'nothing between the two ends of the gap');
});

test('sweep width outside 1 to 200 m is refused', () => {
  const s = parseTrack(gpx([at(10, 10), at(10, 60)]));
  assert.throws(() => trackCredit(grid, s, { sweepWidthM: 0 }), /Sweep width/);
  assert.throws(() => trackCredit(grid, s, { sweepWidthM: 500 }), /Sweep width/);
});

test('the sample track covers the west of its box and leaves the east unsearched', () => {
  const box = { x0: 500, x1: 750, y0: 250, y1: 500 };
  const r = trackCredit(grid, parseTrack(sampleTrackGpx(grid, box)), { sweepWidthM: 25 });
  const pod = new Map(r.cells);
  assert.ok(pod.get(cellOf(540, 375)) > 0.5, 'west of the box well searched');
  assert.equal(pod.get(cellOf(735, 375)) ?? 0, 0, 'east edge not reached');
  const sector = [];
  for (let y = 250; y < 500; y += 25) for (let x = 500; x < 750; x += 25) sector.push(cellOf(x, y));
  const prior = Array(1600).fill(1 / 1600);
  const sum = sectorSummary(r.cells, sector, prior);
  assert.ok(sum.pod > 0.3 && sum.pod < 0.7, `${sum.pod}`);
  assert.ok(sum.touchedShare > 0.5 && sum.touchedShare < 0.8, `${sum.touchedShare}`);
});

const invoke = async (site, functionKey, payload) => {
  const r = await handler({ call: { functionKey, payload }, context: { extension: { project: { key: site.projectKey } } } }, { principal: { accountId: 'user-1' } });
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

test('a team result from a GPS track drains the walked cells, keeps the unwalked part, and is logged', async () => {
  const site = install('TRK');
  const P = site.projectKey;
  await mission.startTraining(P, 'user-1');
  const { issueKey } = await mission.createAssignment(P, 'B3', 'user-1');
  const before = await mission.getMission(P);
  const sample = await invoke(site, 'sampleTrack', { sector: 'B3' });
  assert.equal(sample.sector, 'B3');
  const after = await invoke(site, 'completeFromPage', { issueKey, trackText: sample.gpx, sweepWidthM: sample.sweepWidthM });
  assert.ok(after);
  const m = await mission.getMission(P);
  const b3 = m.sectors.find((s) => s.sector === 'B3');
  assert.equal(b3.assignment.status, 'searched');
  assert.ok(b3.assignment.pod > 0.2 && b3.assignment.pod < 0.8, `${b3.assignment.pod}`);
  assert.ok(b3.assignment.track.lengthM > 1000);
  assert.ok(b3.poa < before.sectors.find((s) => s.sector === 'B3').poa);
  // Uneven credit inside B3: the west of the sector drains far more than the east.
  const { grid: g, missed } = m.map;
  const n = 4;
  const side = g.cols / n;
  const r0 = 1 * side;
  const c0 = 2 * side;
  const westMiss = missed[(r0 + 5) * g.cols + c0 + 1];
  const eastMiss = missed[(r0 + 5) * g.cols + c0 + side - 1];
  assert.ok(westMiss < 0.5, `west ${westMiss}`);
  assert.ok(eastMiss > 0.9, `east ${eastMiss}`);
  assert.equal(m.map.tracks.length, 1);
  assert.ok(m.map.tracks[0].line[0].length > 10);
  const comments = site.issues.get(issueKey).comments.map((c) => JSON.stringify(c)).join(' ');
  assert.match(comments, /GPS track: \d\.\d km walked, sweep width 25 m/);
  assert.match(m.events.map((e) => e.what).join(' '), /searched at .* POD \(GPS track/);
});

test('a track that misses the sector is refused and nothing is recorded', async () => {
  const site = install('TRX');
  const P = site.projectKey;
  await mission.startTraining(P, 'user-1');
  const { issueKey } = await mission.createAssignment(P, 'B3', 'user-1');
  const other = await mission.sampleTrack(P, 'D1');
  await assert.rejects(() => mission.completeAssignment(P, issueKey, null, 'user-1', undefined, { track: { text: other.gpx, sweepWidthM: 25 } }), /barely enters sector B3/);
  const m = await mission.getMission(P);
  assert.notEqual(m.sectors.find((s) => s.sector === 'B3').assignment.status, 'searched');
});
