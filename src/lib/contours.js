/**
 * Map display helpers: a smooth surface from the cell grid, and the lines around the smallest areas
 * that hold a given share of the chance (search planners read a map by these: "half the chance is
 * inside this line"). Display only: nothing here changes a number the app reports. Pure functions.
 */

/**
 * Catmull-Rom at fraction t between the 2nd and 3rd of four points, held between those two points.
 * The hold stops the cubic ringing at a sharp edge (a searched sector, a distance band), which would
 * otherwise draw dark halos on the surface and small false islands in the contours.
 */
function cubic(a, b, c, d, t) {
  const v = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  return Math.min(Math.max(b, c), Math.max(Math.min(b, c), v));
}

/**
 * Resample a cols x rows grid of cell values (cell centres) to (cols*f) x (rows*f) with Catmull-Rom
 * interpolation, edges clamped. Results are held inside [lo, hi] (the cubic can overshoot).
 * @returns {Float64Array} row-major, width cols*f
 */
export function upsample(values, cols, rows, f, { lo = 0, hi = Infinity } = {}) {
  const W = cols * f;
  const H = rows * f;
  const at = (c, r) => values[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))];
  // Along rows first (cols -> W), then down columns (rows -> H).
  const mid = new Float64Array(W * rows);
  for (let r = 0; r < rows; r++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / f - 0.5;
      const c = Math.floor(u);
      mid[r * W + x] = cubic(at(c - 1, r), at(c, r), at(c + 1, r), at(c + 2, r), u - c);
    }
  }
  const out = new Float64Array(W * H);
  const m = (x, r) => mid[Math.min(rows - 1, Math.max(0, r)) * W + x];
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / f - 0.5;
    const r = Math.floor(v);
    for (let x = 0; x < W; x++) {
      const val = cubic(m(x, r - 1), m(x, r), m(x, r + 1), m(x, r + 2), v - r);
      out[y * W + x] = Math.min(hi, Math.max(lo, val));
    }
  }
  return out;
}

/**
 * Blur a cols x rows grid with the binomial kernel [1 4 6 4 1] / 16 along each axis (about one cell of
 * spread), renormalised at the edges so the total is kept. Used before tracing contours, so the
 * lines follow where the chance is concentrated instead of every searched pocket.
 */
export function blur(values, cols, rows) {
  const K = [1, 4, 6, 4, 1];
  const pass = (src, w, h, horizontal) => {
    const out = new Float64Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        let wsum = 0;
        for (let k = -2; k <= 2; k++) {
          const xx = horizontal ? x + k : x;
          const yy = horizontal ? y : y + k;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          s += src[yy * w + xx] * K[k + 2];
          wsum += K[k + 2];
        }
        out[y * w + x] = s / wsum;
      }
    }
    return out;
  };
  return pass(pass(Float64Array.from(values), cols, rows, true), cols, rows, false);
}

/**
 * Round a polyline's corners (Chaikin: each pass cuts every corner at a quarter and three quarters of
 * its edges). A closed line (first point equals last) stays closed. Display only.
 */
export function roundCorners(line, passes = 2) {
  let pts = line;
  const closed = pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-9;
  for (let k = 0; k < passes; k++) {
    const out = closed ? [] : [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      out.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    if (closed) out.push(out[0]);
    else out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

/** Area enclosed by a closed polyline (shoelace), in squared map fractions. */
export function ringArea(line) {
  let a = 0;
  for (let i = 0; i < line.length - 1; i++) a += line[i][0] * line[i + 1][1] - line[i + 1][0] * line[i][1];
  return Math.abs(a) / 2;
}

/**
 * The cell value at which the smallest set of cells holding `share` of the in-map chance is cut off:
 * take cells from most to least likely until their sum reaches share x (sum of all cells). Cells at or
 * above the returned value make up that set. Returns null when the map holds no chance.
 */
export function shareThreshold(p, share) {
  const sorted = Array.from(p).filter((v) => v > 0).sort((a, b) => b - a);
  const total = sorted.reduce((s, v) => s + v, 0);
  if (!(total > 0)) return null;
  let acc = 0;
  for (const v of sorted) {
    acc += v;
    if (acc >= share * total - 1e-12) return v;
  }
  return sorted[sorted.length - 1];
}

/**
 * The level to trace for `share`: between the cut-off value and the next lower distinct value. Maps
 * built from distance rings have wide bands of equal chance; tracing at the cut-off itself would run
 * the line through the inside of a band, along rounding noise. Tracing between the two runs it along
 * the band's edge. Values within a relative 1e-6 of each other count as equal.
 */
export function shareLevel(p, share) {
  const t = shareThreshold(p, share);
  if (t == null) return null;
  let below = 0;
  for (const v of p) if (v < t * (1 - 1e-6) && v > below) below = v;
  return (t * (1 - 1e-6) + below) / 2 > below ? (t + below) / 2 : t;
}

/**
 * The line where a W x H field (samples at pixel centres) crosses level t, by marching squares with
 * linear interpolation along each square's edges. Returns line pieces [[x1, y1, x2, y2], ...] in
 * fractions of the map (0..1 from the north-west corner). The field is treated as 0 outside the map,
 * so a region touching the edge is closed along it. With `open`, only squares inside the map are
 * traced, so lines end at the edge (elevation contours); squares with a missing (NaN) corner are skipped.
 */
export function isoLines(field, W, H, t, { open = false } = {}) {
  const v = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : field[y * W + x]);
  const out = [];
  // Square corners at sample (x, y) .. (x+1, y+1); position of sample x is (x + 0.5) / W.
  const px = (x) => (x + 0.5) / W;
  const py = (y) => (y + 0.5) / H;
  const lerp = (a, b) => (a === b ? 0.5 : (t - a) / (b - a));
  const from = open ? 0 : -1;
  const lastY = open ? H - 1 : H;
  const lastX = open ? W - 1 : W;
  for (let y = from; y < lastY; y++) {
    for (let x = from; x < lastX; x++) {
      const a = v(x, y); // top left
      const b = v(x + 1, y); // top right
      const c = v(x + 1, y + 1); // bottom right
      const d = v(x, y + 1); // bottom left
      if (Number.isNaN(a + b + c + d)) continue;
      const k = (a >= t ? 8 : 0) | (b >= t ? 4 : 0) | (c >= t ? 2 : 0) | (d >= t ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const top = () => [px(x) + lerp(a, b) / W, py(y)];
      const right = () => [px(x + 1), py(y) + lerp(b, c) / H];
      const bottom = () => [px(x) + lerp(d, c) / W, py(y + 1)];
      const left = () => [px(x), py(y) + lerp(a, d) / H];
      const seg = (p, q) => out.push([p[0], p[1], q[0], q[1]]);
      const centreHigh = (a + b + c + d) / 4 >= t;
      switch (k) {
        case 1: case 14: seg(left(), bottom()); break;
        case 2: case 13: seg(bottom(), right()); break;
        case 3: case 12: seg(left(), right()); break;
        case 4: case 11: seg(top(), right()); break;
        case 6: case 9: seg(top(), bottom()); break;
        case 7: case 8: seg(left(), top()); break;
        case 5: // top-right and bottom-left high
          if (centreHigh) { seg(left(), top()); seg(bottom(), right()); } else { seg(top(), right()); seg(left(), bottom()); }
          break;
        case 10: // top-left and bottom-right high
          if (centreHigh) { seg(top(), right()); seg(left(), bottom()); } else { seg(left(), top()); seg(bottom(), right()); }
          break;
        default: break;
      }
    }
  }
  return out;
}

/**
 * Join line pieces that share end points into polylines, so a line can be drawn as one smooth path.
 * Ends are matched after rounding to 1e-6 of the map.
 */
export function joinLines(pieces) {
  const key = (x, y) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  const ends = new Map();
  pieces.forEach((s, i) => {
    for (const k of [key(s[0], s[1]), key(s[2], s[3])]) {
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(i);
    }
  });
  const used = new Uint8Array(pieces.length);
  const lines = [];
  const walk = (line, x, y) => {
    for (;;) {
      const next = (ends.get(key(x, y)) ?? []).find((j) => !used[j]);
      if (next == null) return;
      used[next] = 1;
      const s = pieces[next];
      if (key(s[0], s[1]) === key(x, y)) [x, y] = [s[2], s[3]];
      else [x, y] = [s[0], s[1]];
      line.push([x, y]);
    }
  };
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s = pieces[i];
    const fwd = [[s[0], s[1]], [s[2], s[3]]];
    walk(fwd, s[2], s[3]);
    const back = [];
    walk(back, s[0], s[1]);
    lines.push([...back.reverse(), ...fwd]);
  }
  return lines;
}

const perimeter = (line) => {
  let s = 0;
  for (let k = 1; k < line.length; k++) s += Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
  return s;
};

/** Most outline there can be before the lines stop reading as an outline: this many map widths in total. */
export const MAX_OUTLINE = 7;

/**
 * The chance outlines for a probability field: for each share (0.5, 0.8), the lines round about the
 * smallest area holding that share of the chance on the map, as [{ share, lines }], lines in map
 * fractions, largest loop first.
 *
 * The field is blurred by about a cell first. A field broken into stripes (a drone sweep half flown:
 * every other strip searched) would still give dozens of thin loops that cover the map in line, so
 * the field is blurred again, up to three more times, until an outline's lines total at most
 * MAX_OUTLINE map widths; loops under two cells, or under 4% of the largest loop, are left out. If
 * the lines are still that tangled the share gets no outline: no outline is better than a scribble.
 */
export function chanceContours(p, cols, rows, shares = [0.5, 0.8]) {
  const minArea = 2 / (cols * rows);
  const out = shares.map((share) => ({ share, lines: [] }));
  let soft = p;
  const pending = new Set(shares);
  for (let pass = 0; pass < 4 && pending.size; pass++) {
    soft = blur(soft, cols, rows);
    for (const share of [...pending]) {
      const t = shareLevel(soft, share);
      if (t == null) {
        pending.delete(share);
        continue;
      }
      const loops = joinLines(isoLines(soft, cols, rows, t))
        .map((l) => ({ l, a: ringArea(l) }))
        .filter((x) => x.a >= minArea)
        .sort((a, b) => b.a - a.a);
      const kept = loops.filter((x) => x.a >= 0.04 * loops[0].a).map((x) => x.l);
      if (kept.reduce((s, l) => s + perimeter(l), 0) > MAX_OUTLINE) continue; // too tangled: blur again
      out.find((o) => o.share === share).lines = kept.map((l) => roundCorners(l, 3));
      pending.delete(share);
    }
  }
  return out;
}
