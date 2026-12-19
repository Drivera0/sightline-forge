/** Smooth map surface and chance contours (src/lib/contours.js). Display only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { upsample, shareThreshold, isoLines, joinLines } from '../src/lib/contours.js';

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

test('a region touching the map edge is closed along the edge', () => {
  const W = 10;
  const f = new Float64Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < 3; x++) f[y * W + x] = 1;
  const lines = joinLines(isoLines(f, W, W, 0.5));
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.ok(Math.hypot(l[0][0] - l[l.length - 1][0], l[0][1] - l[l.length - 1][1]) < 1e-6);
});
