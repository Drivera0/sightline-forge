/**
 * In-browser person detector. Everything runs on this page with onnxruntime-web (WebAssembly, one
 * thread, no worker): the photo is decoded, tiled and scored here and never leaves the browser.
 * The runtime and the model (about 10 MB) load on first use only, from this app's own files.
 *
 * Needs `permissions.content.scripts: ['unsafe-eval']` in manifest.yml (onnxruntime-web compiles
 * WebAssembly, which the Custom UI content security policy otherwise blocks).
 */
import { TILE, MAX_TILES, OVERLAP, DEFAULT_THRESHOLD, NMS_IOU, planTiles, decodeYolo, nms, toImage, mergeHits, rgbaToChw } from './geometry.js';

export const MODEL_FILE = 'models/sightline-detector-v2-int8.onnx';
export const MODEL_NAME = 'Sightline detector v2 (YOLO11s fine-tuned on HERIDAL aerial photos, int8)';

let loading = null;

/** Load onnxruntime-web and the model once; later calls reuse the session. */
export function loadDetector({ onProgress } = {}) {
  if (!loading) {
    loading = (async () => {
      const t0 = performance.now();
      onProgress?.({ phase: 'runtime', message: 'Loading the detector runtime…' });
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.numThreads = 1; // no SharedArrayBuffer in the Forge iframe
      ort.env.wasm.proxy = false;
      onProgress?.({ phase: 'model', message: 'Loading the detector model (about 10 MB)…' });
      const res = await fetch(new URL(MODEL_FILE, document.baseURI).href);
      if (!res.ok) throw new Error(`The detector model did not load (HTTP ${res.status}).`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      return { ort, session, input: session.inputNames[0], output: session.outputNames[0], loadMs: Math.round(performance.now() - t0) };
    })().catch((e) => {
      loading = null; // let the next try load again
      console.warn(`Detector did not load: ${e?.message ?? e}`);
      throw new Error('The person detector did not load in this browser. Check the connection and try again, or import detections instead.');
    });
  }
  return loading;
}

// Yield so the page can paint and follow a size change between tiles. An animation frame callback runs
// before the paint, so the wait goes on in a task after it; carrying straight on would hold the paint
// back until the next tile is scored and leave the frame blank. requestAnimationFrame does not fire in
// a hidden tab, so a timer ends the wait there and the run keeps going.
const AFTER_PAINT_MS = 20;
const HIDDEN_TAB_MS = 400;
const frame = () =>
  new Promise((resolve) => {
    const late = setTimeout(resolve, HIDDEN_TAB_MS);
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      clearTimeout(late);
      setTimeout(resolve, AFTER_PAINT_MS);
    });
  });

function abortError() {
  const e = new Error('Stopped.');
  e.name = 'AbortError';
  return e;
}

/** Decode a File/Blob (EXIF rotation applied) or use an <img>/ImageBitmap/canvas as is. */
async function toBitmap(source) {
  if (source instanceof Blob) {
    try {
      return await createImageBitmap(source, { imageOrientation: 'from-image' });
    } catch {
      throw new Error('That file could not be read as a photo. Try a JPEG or PNG.');
    }
  }
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement && !source.complete) await source.decode();
  return source;
}

const sizeOf = (img) => ({ width: img.naturalWidth || img.videoWidth || img.width, height: img.naturalHeight || img.videoHeight || img.height });

/**
 * Find possible people in a photo.
 * @param {Blob|HTMLImageElement|ImageBitmap|HTMLCanvasElement} source
 * @param {{ threshold?: number, maxTiles?: number, signal?: AbortSignal, onProgress?: (p: object) => void }} [opts]
 * @returns {Promise<{ hits: Array<{n,x,y,w,h,score,label}>, width, height, scale, tiles, timing: { loadMs, decodeMs, inferMs, msPerTile, totalMs }, model }>}
 *   Boxes are in the photo's own pixels (after EXIF rotation), best first.
 */
export async function detectPeople(source, { threshold = DEFAULT_THRESHOLD, maxTiles = MAX_TILES, signal, onProgress } = {}) {
  const t0 = performance.now();
  const det = await loadDetector({ onProgress });
  const loadMs = performance.now() - t0; // near zero once the model is loaded
  if (signal?.aborted) throw abortError();
  const tDecode = performance.now();
  const img = await toBitmap(source);
  const { width, height } = sizeOf(img);
  const plan = planTiles(width, height, { tile: TILE, overlap: OVERLAP, maxTiles });
  const canvas = document.createElement('canvas');
  canvas.width = TILE;
  canvas.height = TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const decodeMs = performance.now() - tDecode;

  const boxes = [];
  let inferMs = 0;
  for (let i = 0; i < plan.tiles.length; i++) {
    if (signal?.aborted) throw abortError();
    onProgress?.({ phase: 'tiles', done: i, total: plan.tiles.length, message: `Checking part ${i + 1} of ${plan.tiles.length}…` });
    await frame(); // let the page paint and respond between tiles
    const t = plan.tiles[i];
    ctx.fillStyle = 'rgb(114,114,114)'; // the grey the model was trained to see as padding
    ctx.fillRect(0, 0, TILE, TILE);
    // Source rectangle in original pixels for this tile (tiles are planned in scaled pixels).
    ctx.drawImage(img, t.x / plan.scale, t.y / plan.scale, t.w / plan.scale, t.h / plan.scale, 0, 0, t.w, t.h);
    const rgba = ctx.getImageData(0, 0, TILE, TILE).data;
    const tensor = new det.ort.Tensor('float32', rgbaToChw(rgba, TILE), [1, 3, TILE, TILE]);
    const tr = performance.now();
    const out = await det.session.run({ [det.input]: tensor });
    inferMs += performance.now() - tr;
    const y = out[det.output];
    const n = y.dims[2];
    for (const b of nms(decodeYolo(y.data, n, { threshold, validW: t.w, validH: t.h }), NMS_IOU)) boxes.push(toImage(b, t, plan.scale));
    tensor.dispose?.();
    y.dispose?.();
  }
  if (img !== source && typeof img.close === 'function') img.close();
  onProgress?.({ phase: 'done', done: plan.tiles.length, total: plan.tiles.length, message: 'Done.' });
  return {
    hits: mergeHits(boxes),
    width,
    height,
    scale: plan.scale,
    tiles: plan.tiles.length,
    threshold,
    model: MODEL_NAME,
    timing: {
      loadMs: Math.round(loadMs),
      decodeMs: Math.round(decodeMs),
      inferMs: Math.round(inferMs),
      msPerTile: Math.round(inferMs / Math.max(1, plan.tiles.length)),
      totalMs: Math.round(performance.now() - t0),
    },
  };
}
