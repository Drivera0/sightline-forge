/**
 * Pure geometry for the in-browser person detector: tile planning, decoding the model's output,
 * non-maximum suppression and mapping boxes back to photo pixels. No DOM, so it runs in node tests.
 *
 * The model (Sightline detector v2, YOLO11s) takes a 1x3x1024x1024 RGB tile scaled to 0..1 and
 * returns 1x5xN: for each of N anchors, box centre x, centre y, width, height (tile pixels) and one
 * class score (0..1, already a probability).
 */

export const TILE = 1024;
export const OVERLAP = 128;
export const MAX_TILES = 48;
/** Score cut-off used by the Sightline project for candidates (chosen there on validation photos). */
export const DEFAULT_THRESHOLD = 0.29;
export const NMS_IOU = 0.5;

/** Start offsets along one axis: tiles of `tile` px, at least `overlap` px shared, last one flush with the edge. */
export function axisStarts(length, tile = TILE, overlap = OVERLAP) {
  if (!(length > 0)) return [];
  if (length <= tile) return [0];
  const stride = tile - overlap;
  if (!(stride > 0)) throw new Error('overlap must be smaller than the tile');
  const n = Math.ceil((length - tile) / stride) + 1;
  const step = (length - tile) / (n - 1); // spread evenly so the last tile ends at the edge
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.round(i * step));
  return out;
}

/**
 * Plan tiles for a photo of width x height. If the photo needs more than maxTiles tiles at full size,
 * it is scaled down (scale < 1) until it fits; tiles are then in scaled pixels.
 * Returns { scale, width, height (scaled), tiles: [{ x, y, w, h }] } where w, h are the part of the
 * tile that holds photo pixels (less than `tile` only when the photo is smaller than a tile).
 */
export function planTiles(width, height, { tile = TILE, overlap = OVERLAP, maxTiles = MAX_TILES } = {}) {
  if (!(width > 0 && height > 0)) throw new Error('The photo has no pixels.');
  let scale = 1;
  for (let guard = 0; guard < 200; guard++) {
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const xs = axisStarts(w, tile, overlap);
    const ys = axisStarts(h, tile, overlap);
    if (xs.length * ys.length <= maxTiles) {
      const tiles = [];
      for (const y of ys) for (const x of xs) tiles.push({ x, y, w: Math.min(tile, w - x), h: Math.min(tile, h - y) });
      return { scale, width: w, height: h, tiles };
    }
    scale *= 0.9;
  }
  throw new Error('Could not fit the photo into the tile budget.');
}

/**
 * Decode one tile's output (Float32Array of length 5 * n, channel-major as the model returns it) into
 * boxes in tile pixels: [{ x, y, w, h, score }] with x, y the top-left corner. Boxes are clipped to the
 * valid part of the tile (validW x validH); boxes whose centre lies in the padding are dropped.
 */
export function decodeYolo(data, n, { threshold = DEFAULT_THRESHOLD, validW = TILE, validH = TILE } = {}) {
  if (data.length < 5 * n) throw new Error(`model output too short: ${data.length} for ${n} anchors`);
  const out = [];
  for (let i = 0; i < n; i++) {
    const score = data[4 * n + i];
    if (!(score >= threshold)) continue;
    const cx = data[i];
    const cy = data[n + i];
    if (cx >= validW || cy >= validH) continue;
    const bw = data[2 * n + i];
    const bh = data[3 * n + i];
    const x1 = Math.max(0, cx - bw / 2);
    const y1 = Math.max(0, cy - bh / 2);
    const x2 = Math.min(validW, cx + bw / 2);
    const y2 = Math.min(validH, cy + bh / 2);
    if (x2 <= x1 || y2 <= y1) continue;
    out.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1, score });
  }
  return out;
}

/** Intersection over union of two { x, y, w, h } boxes. */
export function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy non-maximum suppression: keep the best-scoring box, drop others overlapping it by more than iouMax. */
export function nms(boxes, iouMax = NMS_IOU) {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const keep = [];
  for (const b of sorted) if (keep.every((k) => iou(k, b) <= iouMax)) keep.push(b);
  return keep;
}

/** Map a box from tile pixels to original photo pixels, given the tile's offset (scaled pixels) and the plan's scale. */
export function toImage(box, tile, scale = 1) {
  return { ...box, x: (box.x + tile.x) / scale, y: (box.y + tile.y) / scale, w: box.w / scale, h: box.h / scale };
}

/**
 * Merge per-tile boxes (each already mapped to photo pixels) into one list: NMS across tiles, best
 * first, rounded to whole pixels, with a label and a 1-based number.
 */
export function mergeHits(boxes, { iouMax = NMS_IOU, label = 'possible person', limit = Infinity } = {}) {
  return nms(boxes, iouMax)
    .slice(0, limit)
    .map((b, i) => ({ n: i + 1, x: Math.round(b.x), y: Math.round(b.y), w: Math.max(1, Math.round(b.w)), h: Math.max(1, Math.round(b.h)), score: Math.round(b.score * 1000) / 1000, label }));
}

/** RGBA pixels (ImageData.data) of a tile canvas to a 1x3xT xT float tensor body, channel-major, 0..1. */
export function rgbaToChw(rgba, size = TILE) {
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  for (let i = 0, p = 0; p < plane; p++, i += 4) {
    out[p] = rgba[i] / 255;
    out[plane + p] = rgba[i + 1] / 255;
    out[2 * plane + p] = rgba[i + 2] / 255;
  }
  return out;
}

export const MAX_ADD = 50; // importDetections takes at most 50 rows at a time

const clean = (s) => String(s ?? '').replace(/[;\t\r\n]+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim();

/**
 * Hits as the CSV that mission.importDetections reads (lat, lon, confidence, note). Every hit gets
 * the one position chosen for the photo, so the note says the position is the photo's, not the
 * person's, and gives the box so a reviewer can find it in the photo.
 */
export function hitsToDetectionsCsv(hits, { lat, lon, name = '', width, height, source = '' } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Choose where the photo was taken first.');
  const photo = clean(name).slice(0, 80) || 'photo';
  const rows = hits.slice(0, MAX_ADD).map((h) => {
    const note = clean(
      `In-browser detector on ${photo}${width && height ? ` (${width}x${height} px)` : ''}: box ${h.n ?? ''} at x ${h.x}, y ${h.y}, ${h.w}x${h.h} px. ` +
        `Position is where the photo was taken${source ? ` (${source})` : ''}, not the person's own location. Needs a person to review.`,
    ).slice(0, 300);
    return [lat.toFixed(6), lon.toFixed(6), h.score, note].join(',');
  });
  return ['lat,lon,confidence,note', ...rows].join('\n');
}
