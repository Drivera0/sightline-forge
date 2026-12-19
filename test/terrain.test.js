/** Terrain under a real mission's map (src/lib/terrain.js): tiles, decoding, resampling, hillshade, contours. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildScenario } from "../src/lib/scenario.js";
import { tileXY, tileUrl, tilesFor, pickZoom, terrarium, sampleDem, hillshade, contourInterval, elevationContours, elevationAt, TILE, TERRAIN_HOST } from "../src/lib/terrain.js";

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b}`);
const grid = (radiusM, lat = 49.37, lon = -122.945) => buildScenario({ name: "t", lat, lon, radiusM, priorScaleM: 400 }).grid;

/** RGBA pixels of one tile whose elevation is f(globalPixelX, globalPixelY) at zoom z. */
function fakeTile(z, x, y, f) {
  const px = new Uint8ClampedArray(TILE * TILE * 4);
  for (let j = 0; j < TILE; j++)
    for (let i = 0; i < TILE; i++) {
      const v = f(x * TILE + i, y * TILE + j) + 32768;
      const o = (j * TILE + i) * 4;
      px[o] = Math.floor(v / 256);
      px[o + 1] = Math.floor(v % 256);
      px[o + 2] = Math.round((v - Math.floor(v)) * 256);
      px[o + 3] = 255;
    }
  return px;
}
const tilesOf = (g, z, f) => new Map(tilesFor(g, z).map((t) => [`${t.z}/${t.x}/${t.y}`, fakeTile(t.z, t.x, t.y, f)]));

test("tile maths: Web Mercator tile coordinates and the Terrarium encoding", () => {
  assert.deepEqual(tileXY(0, 0, 1), [1, 1]);
  const [x, y] = tileXY(49.37, -122.945, 12);
  assert.deepEqual([Math.floor(x), Math.floor(y)], [649, 1400]);
  assert.equal(terrarium(128, 0, 0), 0);
  assert.equal(terrarium(131, 52, 128), 820.5);
  assert.equal(tileUrl(12, 649, 1400), `${TERRAIN_HOST}/terrarium/12/649/1400.png`);
});

test("the zoom fits the map: a few tiles for any radius Sightline allows", () => {
  for (const r of [250, 1000, 2500, 5000]) {
    const g = grid(r);
    const z = pickZoom(g);
    const n = tilesFor(g, z).length;
    assert.ok(z >= 10 && z <= 14, `radius ${r}: zoom ${z}`);
    assert.ok(n >= 1 && n <= 9, `radius ${r}: ${n} tiles`);
  }
  // A wider map is never fetched at a finer zoom than a narrower one.
  assert.ok(pickZoom(grid(5000)) <= pickZoom(grid(1000)));
});

test("sampling reads the tiles' elevations onto the map square, north up and east right", () => {
  const g = grid(1000);
  const z = pickZoom(g);
  const flat = sampleDem(g, z, tilesOf(g, z, () => 500), 64);
  assert.equal(flat.min, 500);
  assert.equal(flat.max, 500);
  close(flat.cellM, 2000 / 64, 1e-9, "metres per sample");
  // Elevation rising to the east (global pixel x) and to the south (global pixel y).
  const east = sampleDem(g, z, tilesOf(g, z, (px) => px / 10), 64);
  assert.ok(east.dem[10 * 64 + 60] > east.dem[10 * 64 + 3], "east is higher");
  close(east.dem[5 * 64 + 20], east.dem[50 * 64 + 20], 0.6, "no north-south change");
  const south = sampleDem(g, z, tilesOf(g, z, (_, py) => py / 10), 64);
  assert.ok(south.dem[60 * 64 + 10] > south.dem[3 * 64 + 10], "south is higher");
  // A missing tile leaves NaN, not a made-up height.
  const none = sampleDem(g, z, new Map(), 16);
  assert.ok(Number.isNaN(none.dem[0]));
  assert.equal(elevationAt(none, 0.5, 0.5), null);
  assert.equal(elevationAt(flat, 0.5, 0.5), 500);
});

test("hillshade lights slopes facing the north-west and darkens those facing the south-east", () => {
  const n = 20;
  const ramp = (sign) => Float32Array.from({ length: n * n }, (_, k) => sign * ((k % n) + Math.floor(k / n)) * 5);
  const flat = hillshade(new Float32Array(n * n), n, 10)[210];
  close(flat, Math.cos(Math.PI / 4), 1e-6, "flat ground");
  // Ground rising to the south-east faces north-west, towards the light.
  assert.ok(hillshade(ramp(1), n, 10)[210] > flat + 0.1);
  assert.ok(hillshade(ramp(-1), n, 10)[210] < flat - 0.1);
});

test("contours: a round interval, rings around a hill, index lines every fifth level, open at the edge", () => {
  assert.equal(contourInterval(0, 60), 5);
  assert.equal(contourInterval(300, 1300), 100);
  assert.equal(contourInterval(800, 800), null);
  const size = 80;
  const dem = Float32Array.from({ length: size * size }, (_, k) => 1000 - Math.hypot((k % size) - 40, Math.floor(k / size) - 40) * 10);
  let min = Infinity;
  let max = -Infinity;
  for (const v of dem) { min = Math.min(min, v); max = Math.max(max, v); }
  const c = elevationContours({ dem, size, min, max });
  assert.equal(c.step, 50);
  const ring = c.levels.find((l) => l.level === 800);
  assert.equal(ring.lines.length, 1);
  const r = ring.lines[0].map(([x, y]) => Math.hypot(x - 40.5 / size, y - 40.5 / size) * size);
  for (const d of r) close(d, 20, 1.2, "the 800 m line is 20 samples from the top");
  assert.ok(c.levels.every((l) => l.index === (Math.round(l.level / 50) % 5 === 0)));
  // A tilted plane: each line crosses the map and ends at its edges.
  const tilt = Float32Array.from({ length: size * size }, (_, k) => (k % size) * 3);
  const t = elevationContours({ dem: tilt, size, min: 0, max: 237 });
  for (const l of t.levels) for (const line of l.lines) {
    const ys = line.map((p) => p[1]);
    assert.ok(Math.min(...ys) < 0.02 && Math.max(...ys) > 0.98, "runs edge to edge");
  }
});

test("the tile host is declared in the manifest, marked as carrying no end-user data", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  assert.match(text, /external:\n\s+fetch:\n\s+client:\n\s+- address: ['"]?https:\/\/elevation-tiles-prod\.s3\.amazonaws\.com['"]?\n\s+inScopeEUD: false/);
});

test("the training mission's elevation is a file in the app, so its terrain needs no fetch", async () => {
  const { decodeBundledDem, hillshade: shade, elevationContours: lines, TRAINING_DEM_FILE, TRAINING_DEM_SIZE } = await import("../src/lib/terrain.js");
  const training = (await import("../src/data/training-mission.js")).default;
  const file = readFileSync(new URL(`../ui/public/${TRAINING_DEM_FILE}`, import.meta.url));
  const dem = decodeBundledDem(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), training.grid);
  assert.equal(dem.size, TRAINING_DEM_SIZE);
  // Mount Seymour's upper slopes: roughly 900 to 1,250 m across this one-kilometre square.
  assert.ok(dem.min > 850 && dem.max < 1300 && dem.max - dem.min > 100, `${dem.min}..${dem.max}`);
  assert.ok(Math.abs(dem.cellM - (training.grid.cellM * training.grid.cols) / TRAINING_DEM_SIZE) < 0.05);
  assert.ok(shade(dem.dem, dem.size, dem.cellM).every((v) => v >= 0 && v <= 1));
  assert.ok(lines(dem).levels.length >= 6);
  assert.equal(decodeBundledDem(new ArrayBuffer(10), training.grid), null);
});
