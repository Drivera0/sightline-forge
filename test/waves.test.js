/**
 * Server-driven drone sweep: waves are released by reads, from the time since the mission started,
 * not by an open mission page calling releaseNextWave.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import training from "../src/data/training-mission.js";
import * as mission from "../src/backend/mission.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`W${String.fromCharCode(65 + (n++ % 26))}`);
const TOTAL = training.waves.length;
const allDetections = training.waves.flatMap((w) => w.detections);

/** Move the mission's start back in time, as if `ms` had passed since it started. */
function age(site, ms) {
  const key = `m:${site.projectKey}`;
  const rec = site.store.get(key);
  site.store.set(key, { ...rec, startedAt: new Date(Date.parse(rec.startedAt) - ms).toISOString() });
}
const creates = (site) => site.calls.filter((c) => c === "POST /rest/api/3/issue").length;

test("wave schedule: wave 1 at the start, then one every WAVE_SPACING_MS", () => {
  const start = Date.parse("2026-12-01T00:00:00Z");
  const m = { startedAt: new Date(start).toISOString() };
  const S = mission.WAVE_SPACING_MS;
  assert.equal(mission.wavesDue(m, TOTAL, start), 1);
  assert.equal(mission.wavesDue(m, TOTAL, start + S - 1), 1);
  assert.equal(mission.wavesDue(m, TOTAL, start + S), 2);
  assert.equal(mission.wavesDue(m, TOTAL, start + 100 * S), TOTAL);
  assert.equal(mission.wavesDue(m, 0, start + 100 * S), 0);
  assert.equal(mission.wavesDue({}, TOTAL, start), 0);
});

test("a read before the second wave is due shows only wave 1", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  assert.equal(m.wavesReleased, 1);
  assert.deepEqual(m.detections.map((d) => d.id).sort(), [...training.waves[0].detections].sort());
  assert.ok(m.detections.every((d) => d.issueKey));
  assert.equal(creates(site), training.waves[0].detections.length);
});

test("after every wave is due, one getMission read releases them all, with no page calls", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const m = await mission.getMission(P);
  assert.equal(m.wavesReleased, TOTAL);
  assert.equal(m.detections.length, allDetections.length);
  assert.deepEqual(m.detections.map((d) => d.id).sort(), [...allDetections].sort());
  assert.ok(m.detections.every((d) => d.issueKey), "every detection has its issue");
  assert.equal(new Set(m.detections.map((d) => d.issueKey)).size, allDetections.length);
  assert.equal(creates(site), allDetections.length);
  // Later reads create nothing more.
  await mission.getMission(P);
  assert.equal(creates(site), allDetections.length);
});

test("Rovo's situation read and the issue panel also move the sweep on", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * 2);
  const s = await mission.situation(P);
  assert.equal(s.droneSweep, `3 of ${TOTAL} waves flown`);

  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const firstKey = [...site.issues.keys()][0];
  const view = await mission.getIssueView(P, firstKey);
  assert.equal(view.kind, "detection");
  assert.equal((await mission.getMission(P)).wavesReleased, TOTAL);
});

test("two concurrent reads do not create duplicate issues", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  await Promise.all([mission.getMission(P), mission.getMission(P), mission.situation(P)]);
  // Whichever reader stopped at another's claim, the next read finishes the sweep.
  const m = await mission.getMission(P);
  assert.equal(m.wavesReleased, TOTAL);
  const keys = m.detections.map((d) => d.issueKey);
  assert.equal(keys.length, allDetections.length);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(site.issues.size, allDetections.length);
  assert.equal(creates(site), allDetections.length);
});

test("no wave is released after the person is found, however much time passes", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const det = (await mission.getMission(P)).detections[0];
  await mission.markFound(P, { detectionId: det.id }, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const m = await mission.getMission(P);
  assert.equal(m.wavesReleased, 1);
  assert.equal(creates(site), training.waves[0].detections.length);
});

test("a live mission has no sweep: reads release nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const m = await mission.getMission(P);
  assert.equal(m.totalWaves, 0);
  assert.equal(creates(site), 0);
});
