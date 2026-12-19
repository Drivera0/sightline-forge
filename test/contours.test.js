/** Smooth map surface and chance contours (src/lib/contours.js). Display only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { upsample, shareThreshold, shareLevel, isoLines, joinLines, blur, ringArea, roundCorners } from '../src/lib/contours.js';

test('upsampling keeps a flat field flat and passes through the cell values', () => {
  const flat = upsample(Array(9).fill(0.3), 3, 3, 4);
  assert.equal(flat.length, 144);
  for (const v of flat) assert.ok(Math.abs(v - 0.3) < 1e-12);
  // A smooth ramp is reproduced exactly between cell centres (Catmull-Rom is exact on linear data).
  const ramp = upsample([0, 1, 2, 3], 4, 1, 2);
  assert.ok(Math.abs(ramp[3] - 1.25) < 1e-12, `${ramp[3]}`);
});

test('upsampling never goes below zero next to a sharp edge', () => {
  const edge = upsample([0, 0, 1, 1, 0, 0], 6, 1, 8);
  assert.ok(Math.min(...edge) >= 0);
});

test('the 50% threshold picks the smallest set of cells holding half the chance', () => {
  const p = [0.4, 0.1, 0.3, 0.2];
  assert.equal(shareThreshold(p, 0.5), 0.3); // 0.4 + 0.3 = 0.7 >= 0.5, and 0.4 alone is not enough
  assert.equal(shareThreshold(p, 0.4), 0.4);
  assert.equal(shareThreshold(p, 1), 0.1);
  assert.equal(shareThreshold([0, 0], 0.5), null);
  // Only in-map cells count: the share is of their sum, whatever lies outside the map.
  assert.equal(shareThreshold([0.2, 0.05, 0.05], 0.5), 0.2);
});

test('the iso line around a peak is closed and sits at the right radius', () => {
  const W = 60;
  const f = new Float64Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) f[y * W + x] = Math.max(0, 1 - Math.hypot(x + 0.5 - 30, y + 0.5 - 30) / 20);
  const lines = joinLines(isoLines(f, W, W, 0.5)); // value 0.5 at radius 10 samples = 1/6 of the map
  assert.equal(lines.length, 1);
  const line = lines[0];
  const first = line[0];
  const last = line[line.length - 1];
  assert.ok(Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6, 'closed');
  for (const [x, y] of line) assert.ok(Math.abs(Math.hypot(x - 0.5, y - 0.5) - 10 / 60) < 0.01);
});

test('on a map of flat distance bands the line runs once round the band edge, not through the band', () => {
  // Three bands of equal chance (as Koester-ring starting maps have), with rounding noise inside them.
  const n = 40;
  const p = new Float64Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const r = Math.hypot(x + 0.5 - 20, y + 0.5 - 20);
      const band = r < 6 ? 0.004 : r < 14 ? 0.001 : 0.0002;
      p[y * n + x] = band * (1 + ((x * 7 + y * 13) % 5) * 1e-12);
    }
  const soft = blur(p, n, n);
  const f = 4;
  const lines = joinLines(isoLines(upsample(soft, n, n, f), n * f, n * f, shareLevel(soft, 0.5))).filter((l) => ringArea(l) >= 2 / (n * n));
  assert.equal(lines.length, 1, `${lines.length} lines`);
});

test('rounding corners keeps a closed line closed and inside its original outline', () => {
  const square = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  const r = roundCorners(square, 3);
  assert.ok(Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) < 1e-12);
  for (const [x, y] of r) assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1);
  assert.ok(ringArea(r) < 1 && ringArea(r) > 0.8);
});

test('a region touching the map edge is closed along the edge', () => {
  const W = 10;
  const f = new Float64Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < 3; x++) f[y * W + x] = 1;
  const lines = joinLines(isoLines(f, W, W, 0.5));
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.ok(Math.hypot(l[0][0] - l[l.length - 1][0], l[0][1] - l[l.length - 1][1]) < 1e-6);
});

test("chance outlines: one ring on a smooth field, never a scribble on a striped one", async () => {
  const { chanceContours, MAX_OUTLINE } = await import("../src/lib/contours.js");
  const n = 40;
  const bump = Float64Array.from({ length: n * n }, (_, k) => Math.exp(-(((k % n) - 20) ** 2 + (Math.floor(k / n) - 20) ** 2) / 60));
  const smooth = chanceContours(bump, n, n);
  assert.deepEqual(smooth.map((c) => [c.share, c.lines.length]), [[0.5, 1], [0.8, 1]]);
  // A sweep half flown: every other row searched hard. The outlines stay short or are left out.
  const striped = bump.map((v, k) => (Math.floor(k / n) % 2 ? v * 0.15 : v));
  const len = (l) => l.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0);
  for (const c of chanceContours(striped, n, n)) assert.ok(c.lines.reduce((s, l) => s + len(l), 0) <= MAX_OUTLINE * 1.2, `${c.share}: ${c.lines.length} lines`);
  // Nothing on the map: no outline, no error.
  assert.deepEqual(chanceContours(new Float64Array(n * n), n, n).map((c) => c.lines.length), [0, 0]);
});
