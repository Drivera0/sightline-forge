/**
 * Fetch and decode the public elevation tiles under a real mission's map, once per map square, and
 * work out the hillshade and contour lines (src/lib/terrain.js). Any failure (offline, blocked, a tile
 * missing) leaves the map on its plain grid: terrain is a backdrop, never needed for a number.
 */
import { useEffect, useState } from 'react';
import { pickZoom, tilesFor, tileUrl, sampleDem, hillshade, elevationContours, decodeBundledDem, TILE, TRAINING_DEM_FILE } from '../../src/lib/terrain.js';

const SIZE = 256; // samples per side over the map square
const cache = new Map(); // map square -> Promise of terrain

async function tilePixels(url) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error(`terrain tile ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(TILE, TILE) : Object.assign(document.createElement('canvas'), { width: TILE, height: TILE });
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, TILE, TILE).data;
}

const finish = (dem, zoom) => ({ ...dem, zoom, shade: hillshade(dem.dem, dem.size, dem.cellM), contours: elevationContours(dem) });

/** The training mission's elevation, a file in the app's own bundle: nothing is fetched from outside. */
async function loadBundled(grid) {
  const res = await fetch(TRAINING_DEM_FILE);
  if (!res.ok) throw new Error(`bundled terrain ${res.status}`);
  const dem = decodeBundledDem(await res.arrayBuffer(), grid);
  if (!dem) throw new Error('bundled terrain has the wrong size');
  return finish(dem, null);
}

async function loadTerrain(grid) {
  const z = pickZoom(grid, SIZE);
  const list = tilesFor(grid, z);
  const pixels = await Promise.all(list.map((t) => tilePixels(tileUrl(t.z, t.x, t.y))));
  const tiles = new Map(list.map((t, k) => [`${t.z}/${t.x}/${t.y}`, pixels[k]]));
  const dem = sampleDem(grid, z, tiles, SIZE);
  if (!Number.isFinite(dem.min) || !Number.isFinite(dem.max)) throw new Error('no elevation data here');
  return finish(dem, z);
}

/**
 * Terrain for the map (null while loading or on failure). `bundled` is the training mission: its
 * elevation comes from the app's own files; a real mission's comes from the public tiles.
 */
export function useTerrain(grid, bundled) {
  const key = grid ? `${bundled ? 'bundled' : 'tiles'},${grid.originNW.lat.toFixed(6)},${grid.originNW.lon.toFixed(6)},${grid.cellM * grid.cols}` : null;
  const [terrain, setTerrain] = useState(null);
  useEffect(() => {
    if (!key) {
      setTerrain(null);
      return undefined;
    }
    let live = true;
    if (!cache.has(key)) cache.set(key, (bundled ? loadBundled(grid) : loadTerrain(grid)).catch((e) => {
      console.warn(`Terrain not shown: ${e.message}`);
      cache.delete(key);
      return null;
    }));
    cache.get(key).then((t) => live && setTerrain(t));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return terrain;
}

/**
 * Paint the hillshade into an ImageData as shadow and light over whatever is under it: slopes facing
 * away from the north-west light are darkened, slopes facing it lightened, flat ground left clear.
 */
export function paintShade(img, shade, mode) {
  const flat = Math.SQRT1_2; // hillshade of flat ground with the light 45 degrees up
  const d = img.data;
  const dark = mode === 'dark';
  for (let k = 0; k < shade.length; k++) {
    const v = shade[k];
    const o = k * 4;
    if (Number.isNaN(v)) {
      d[o + 3] = 0;
      continue;
    }
    if (v < flat) {
      d[o] = d[o + 1] = d[o + 2] = 0;
      d[o + 3] = Math.round(Math.min(1, (flat - v) / flat) * (dark ? 0.7 : 0.5) * 255);
    } else {
      d[o] = d[o + 1] = d[o + 2] = 255;
      d[o + 3] = Math.round(Math.min(1, (v - flat) / (1 - flat)) * (dark ? 0.16 : 0.45) * 255);
    }
  }
}
