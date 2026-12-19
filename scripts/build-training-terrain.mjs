/**
 * Build the training mission's bundled elevation file, so its map shows hillshade and contour lines
 * without the page fetching anything.
 *
 *   node scripts/build-training-terrain.mjs        (needs network, python3 and Pillow to decode PNG)
 *
 * Fetches the public Terrain Tiles (AWS Open Data) covering the training map square once, resamples
 * them with the same code the page uses for real missions (src/lib/terrain.js), and writes
 * ui/public/terrain/training-dem.bin: 256 x 256 little-endian Int16, elevation in half metres, rows
 * north to south. See PROVENANCE.md.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import training from '../src/data/training-mission.js';
import { pickZoom, tilesFor, tileUrl, sampleDem } from '../src/lib/terrain.js';
import { TRAINING_DEM_SIZE, TRAINING_DEM_SCALE } from '../src/lib/terrain.js';

const grid = training.grid;
const z = pickZoom(grid, TRAINING_DEM_SIZE);
const tiles = new Map();
for (const t of tilesFor(grid, z)) {
  const res = await fetch(tileUrl(t.z, t.x, t.y));
  if (!res.ok) throw new Error(`tile ${t.z}/${t.x}/${t.y}: ${res.status}`);
  const png = Buffer.from(await res.arrayBuffer());
  const rgba = execFileSync('python3', ['-c', "import sys,io\nfrom PIL import Image\nsys.stdout.buffer.write(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA').tobytes())"], { input: png, maxBuffer: 1 << 24 });
  tiles.set(`${t.z}/${t.x}/${t.y}`, rgba);
}
const { dem, min, max } = sampleDem(grid, z, tiles, TRAINING_DEM_SIZE);
const out = new Int16Array(dem.length);
for (let k = 0; k < dem.length; k++) {
  if (Number.isNaN(dem[k])) throw new Error('missing elevation sample');
  out[k] = Math.round(dem[k] * TRAINING_DEM_SCALE);
}
mkdirSync(new URL('../ui/public/terrain/', import.meta.url), { recursive: true });
writeFileSync(new URL('../ui/public/terrain/training-dem.bin', import.meta.url), Buffer.from(out.buffer));
console.log(`zoom ${z}, ${tiles.size} tiles, ${Math.round(min)} to ${Math.round(max)} m, ${out.byteLength} bytes`);
