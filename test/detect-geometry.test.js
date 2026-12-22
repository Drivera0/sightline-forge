/** In-browser detector, pure parts: tiling, decoding the model output, NMS, mapping boxes to photo pixels, the import CSV and EXIF GPS. */
import test from "node:test";
import assert from "node:assert/strict";
import { axisStarts, planTiles, decodeYolo, iou, nms, toImage, mergeHits, rgbaToChw, hitsToDetectionsCsv, TILE, MAX_TILES } from "../ui/src/detect/geometry.js";
import { readExifGps } from "../ui/src/detect/exif.js";
import { parseDetections } from "../src/backend/mission.js";

test("axis starts cover the length with overlap and end flush with the edge", () => {
  assert.deepEqual(axisStarts(800, 1024, 128), [0]);
  assert.deepEqual(axisStarts(1024, 1024, 128), [0]);
  const s = axisStarts(4000, 1024, 128);
  assert.equal(s[0], 0);
  assert.equal(s.at(-1), 4000 - 1024);
  for (let i = 1; i < s.length; i++) assert.ok(s[i - 1] + 1024 - s[i] >= 128, "neighbours share at least the overlap");
  assert.equal(s.length, 5);
  assert.deepEqual(axisStarts(0), []);
});

test("plan tiles: a 4000x3000 photo is 20 full tiles at full size, every pixel covered", () => {
  const p = planTiles(4000, 3000);
  assert.equal(p.scale, 1);
  assert.equal(p.tiles.length, 20);
  for (const t of p.tiles) assert.ok(t.w === TILE && t.h === TILE);
  for (const [x, y] of [[0, 0], [3999, 2999], [2000, 1500], [3999, 0]]) assert.ok(p.tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h));
});

test("plan tiles: a small photo is one partial tile; a huge one is scaled down to the cap", () => {
  const small = planTiles(640, 480);
  assert.deepEqual(small.tiles, [{ x: 0, y: 0, w: 640, h: 480 }]);
  const huge = planTiles(12000, 9000);
  assert.ok(huge.tiles.length <= MAX_TILES);
  assert.ok(huge.scale < 1);
  assert.equal(huge.width, Math.round(12000 * huge.scale));
  const capped = planTiles(4000, 3000, { maxTiles: 4 });
  assert.ok(capped.tiles.length <= 4);
  assert.throws(() => planTiles(0, 10));
});

/** Channel-major output for boxes [cx, cy, w, h, score]. */
function output(boxes, n = 8) {
  const d = new Float32Array(5 * n);
  boxes.forEach((b, i) => b.forEach((v, c) => (d[c * n + i] = v)));
  return { d, n };
}

test("decode keeps boxes at or over the threshold, as top-left boxes, clipped to the valid part of the tile", () => {
  const { d, n } = output([
    [100, 200, 20, 40, 0.9],
    [300, 300, 10, 10, 0.1],
    [5, 5, 20, 20, 0.5],
    [700, 100, 30, 30, 0.95], // centre in the padding of a 640 px wide tile
  ]);
  const b = decodeYolo(d, n, { threshold: 0.29, validW: 640, validH: 1024 });
  assert.equal(b.length, 2);
  assert.deepEqual(b[0], { x: 90, y: 180, w: 20, h: 40, score: b[0].score });
  assert.ok(Math.abs(b[0].score - 0.9) < 1e-6);
  assert.deepEqual([b[1].x, b[1].y, b[1].w, b[1].h], [0, 0, 15, 15]);
  assert.throws(() => decodeYolo(new Float32Array(3), 1));
});

test("IoU and NMS: overlapping boxes collapse to the best; separate ones stay", () => {
  const a = { x: 0, y: 0, w: 10, h: 10, score: 0.8 };
  assert.equal(iou(a, a), 1);
  assert.equal(iou(a, { x: 20, y: 20, w: 5, h: 5 }), 0);
  assert.ok(Math.abs(iou(a, { x: 5, y: 0, w: 10, h: 10 }) - 50 / 150) < 1e-9);
  const kept = nms([a, { x: 1, y: 1, w: 10, h: 10, score: 0.9 }, { x: 50, y: 50, w: 10, h: 10, score: 0.4 }]);
  assert.deepEqual(kept.map((k) => k.score), [0.9, 0.4]);
});

test("boxes map from tile pixels back to the original photo, undoing the tile offset and the scale", () => {
  const b = toImage({ x: 10, y: 20, w: 30, h: 40, score: 0.7 }, { x: 896, y: 448 }, 0.5);
  assert.deepEqual(b, { x: 1812, y: 936, w: 60, h: 80, score: 0.7 });
});

test("the same person seen in two overlapping tiles is one hit after the merge", () => {
  const p = planTiles(1900, 1024);
  assert.equal(p.tiles.length, 2);
  const [t0, t1] = p.tiles;
  const person = { x: 900, y: 500, w: 30, h: 50 }; // in the overlap (876..1024)
  const inTile = (t, s) => ({ x: person.x - t.x, y: person.y - t.y, w: person.w, h: person.h, score: s });
  const hits = mergeHits([toImage(inTile(t0, 0.8), t0), toImage(inTile(t1, 0.6), t1), { x: 10, y: 10, w: 20, h: 20, score: 0.3 }]);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], { n: 1, x: 900, y: 500, w: 30, h: 50, score: 0.8, label: "possible person" });
  assert.equal(hits[1].n, 2);
});

test("RGBA to CHW scales to 0..1 by channel", () => {
  const rgba = new Uint8ClampedArray([255, 0, 51, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const t = rgbaToChw(rgba, 2);
  assert.deepEqual(Array.from(t.slice(0, 4)), [1, 0, 0, 1]);
  assert.deepEqual(Array.from(t.slice(4, 8)), [0, 1, 0, 1]);
  assert.ok(Math.abs(t[8] - 0.2) < 1e-6);
});

test("hits become CSV that importDetections reads: one position, score as confidence, the box in the note", () => {
  const hits = [{ n: 1, x: 10, y: 20, w: 30, h: 40, score: 0.81 }, { n: 2, x: 1, y: 2, w: 3, h: 4, score: 0.3 }];
  const csv = hitsToDetectionsCsv(hits, { lat: 49.37123, lon: -122.94811, name: "DJI_0042, flight 2;b.JPG", width: 4000, height: 3000, source: "GPS in the photo file" });
  const { rows, skipped } = parseDetections(csv);
  assert.equal(skipped.length, 0);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].lat, 49.37123);
  assert.equal(rows[0].lon, -122.94811);
  assert.equal(rows[0].confidence, 0.81);
  assert.match(rows[0].note, /box 1 at x 10, y 20, 30x40 px/);
  assert.match(rows[0].note, /not the person's own location/);
  assert.doesNotMatch(rows[0].note, /\bclear/i);
  assert.ok(rows[0].note.length <= 300);
  assert.throws(() => hitsToDetectionsCsv(hits, {}), /where the photo was taken/);
  const many = Array.from({ length: 60 }, (_, i) => ({ n: i + 1, x: 0, y: 0, w: 1, h: 1, score: 0.5 }));
  assert.equal(parseDetections(hitsToDetectionsCsv(many, { lat: 1, lon: 1 })).rows.length, 50);
});

/** A minimal JPEG with an EXIF GPS block, big-endian TIFF. */
function makeExifGpsJpeg(lat, lon) {
  const toDms = (d) => {
    const a = Math.abs(d);
    const deg = Math.floor(a);
    const minF = (a - deg) * 60;
    const min = Math.floor(minF);
    const sec = Math.round((minF - min) * 60 * 10000);
    return [[deg, 1], [min, 1], [sec, 10000]];
  };
  const tiff = new DataView(new ArrayBuffer(200));
  let p = 0;
  const w16 = (x) => (tiff.setUint16(p, x), (p += 2));
  const w32 = (x) => (tiff.setUint32(p, x), (p += 4));
  w16(0x4d4d); w16(42); w32(8); // header, IFD0 at 8
  w16(1); w16(0x8825); w16(4); w32(1); w32(26); w32(0); // IFD0: one entry, the GPS IFD at 26
  w16(4); // GPS IFD: four entries, values from 80
  w16(1); w16(2); w32(2); tiff.setUint8(p, lat < 0 ? 83 : 78); p += 4;
  w16(2); w16(5); w32(3); w32(80);
  w16(3); w16(2); w32(2); tiff.setUint8(p, lon < 0 ? 87 : 69); p += 4;
  w16(4); w16(5); w32(3); w32(104);
  w32(0);
  p = 80;
  for (const [n, d] of [...toDms(lat), ...toDms(lon)]) (w32(n), w32(d));
  const body = new Uint8Array(tiff.buffer, 0, p);
  const app1Len = 2 + 6 + body.length;
  const out = new Uint8Array(2 + 2 + app1Len + 2);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0xffd8);
  dv.setUint16(2, 0xffe1);
  dv.setUint16(4, app1Len);
  out.set([0x45, 0x78, 0x69, 0x66, 0, 0], 6);
  out.set(body, 12);
  dv.setUint16(12 + body.length, 0xffd9);
  return out.buffer;
}

test("EXIF GPS: read from a JPEG that has it, null for one without or for junk", () => {
  const g = readExifGps(makeExifGpsJpeg(49.371234, -122.948111));
  assert.ok(Math.abs(g.lat - 49.371234) < 1e-5);
  assert.ok(Math.abs(g.lon + 122.948111) < 1e-5);
  const s = readExifGps(makeExifGpsJpeg(-33.5, 151.25));
  assert.ok(Math.abs(s.lat + 33.5) < 1e-5 && Math.abs(s.lon - 151.25) < 1e-5);
  assert.equal(readExifGps(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer), null);
  assert.equal(readExifGps(new Uint8Array([1, 2, 3]).buffer), null);
  assert.equal(readExifGps(new ArrayBuffer(0)), null);
});

test("a paste with no detections in it is refused with the format to use, not reported as created 0", () => {
  for (const text of ["hello world", "lat, lon, confidence, note", "# a comment", "[]"]) {
    assert.throws(() => parseDetections(text), /No detections found in that text\. Paste one per line as lat, lon, confidence, note\./, text);
  }
  assert.equal(parseDetections("lat,lon,confidence\n49.1,-123.1,0.8").rows.length, 1);
});
