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

test("Rovo's situation read and the issue panel create no issues; the hourly trigger moves the sweep on", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * 2);
  const issuesBefore = site.issues.size;
  const storeBefore = JSON.stringify([...site.store]);
  const s = await mission.situation(P);
  // Waves 2 and 3 are due: a read shows them, and creates no issue for them.
  const awaiting = training.waves[1].detections.length + training.waves[2].detections.length;
  assert.equal(s.droneSweep, `3 of ${TOTAL} waves flown; issue being created for ${awaiting} new detection${awaiting === 1 ? "" : "s"}`, "a read action shows due waves and creates nothing");
  assert.equal(JSON.stringify([...site.store]), storeBefore, "the read wrote nothing");
  const firstKey = [...site.issues.keys()][0];
  const view = await mission.getIssueView(P, firstKey);
  assert.equal(view.kind, "detection");
  assert.equal((await mission.getMission(P, { release: false })).wavesReleased, 1, "a Browse-only page read releases nothing");
  assert.equal(site.issues.size, issuesBefore);

  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const { onNudgeSchedule } = await import("../src/nudge-trigger.js");
  await onNudgeSchedule();
  assert.equal((await mission.situation(P)).droneSweep, `${TOTAL} of ${TOTAL} waves flown`, "the hourly trigger released the rest");
});

test("the page resolver releases due waves only for someone who may create issues", async () => {
  const site = fresh();
  const P = site.projectKey;
  const { handler } = await import("../src/resolvers/index.js");
  const call = (accountId) => handler({ call: { functionKey: "getMission", payload: {} }, context: { extension: { project: { key: P } } } }, { principal: { accountId } });
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: false };
  let res = await call("viewer-w");
  assert.equal(res.ok, true);
  assert.equal(res.data.wavesReleased, 1, "a viewer's read creates no issues");
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: true, TRANSITION_ISSUES: true, EDIT_ISSUES: true };
  res = await call("manager-w");
  assert.equal(res.data.wavesReleased, TOTAL);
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

test("straight to Rovo after Start: due waves count in every read action, with no write; issues follow on the next write-capable read", async () => {
  const site = fresh();
  const P = site.projectKey;
  const rovo = await import("../src/rovo.js");
  const CTX = { accountId: ME };
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const storeBefore = JSON.stringify([...site.store]);
  const issuesBefore = site.issues.size;

  const list = await rovo.getDetections({ projectKey: P }, CTX);
  assert.equal(list.count, Math.min(40, allDetections.length), "every flown detection is listed");
  const waiting = list.detections.filter((d) => !d.issueKey);
  assert.ok(waiting.length > 0);
  for (const d of waiting) assert.equal(d.issue, "issue being created", d.id);
  assert.match(list.issueNote, /issue being created/);
  const sit = await rovo.getSituation({ projectKey: P }, CTX);
  assert.equal(sit.detections.total, allDetections.length);
  assert.match(sit.droneSweep, new RegExp(`^${TOTAL} of ${TOTAL} waves flown; issue being created for \\d+ new detections$`));
  // The map moved with the flown waves too: the same as after the issues exist.
  const mapNow = await rovo.getProbabilityMap({ projectKey: P }, CTX);
  await rovo.planShift({ projectKey: P }, CTX);
  await rovo.getNextSteps({ projectKey: P }, CTX);
  assert.equal(JSON.stringify([...site.store]), storeBefore, "no read action wrote anything");
  assert.equal(site.issues.size, issuesBefore, "no read action created an issue");

  // A read that may create issues (the page of someone with Create issues) creates them; the map is unchanged.
  const m = await mission.getMission(P);
  assert.equal(m.wavesReleased, TOTAL);
  assert.ok(m.detections.every((d) => d.issueKey));
  assert.deepEqual(await rovo.getProbabilityMap({ projectKey: P }, CTX), mapNow);
  assert.equal((await rovo.getSituation({ projectKey: P }, CTX)).droneSweep, `${TOTAL} of ${TOTAL} waves flown`);
});

test("record-decision on a flown detection whose issue is still being created creates the due issues first", async () => {
  const site = fresh();
  const P = site.projectKey;
  const rovo = await import("../src/rovo.js");
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const last = training.waves[TOTAL - 1].detections[0];
  const r = await rovo.recordDecision({ projectKey: P, detection: last, decision: "unsure" }, { accountId: ME });
  assert.equal(r.error, undefined);
  assert.equal(r.recorded, true);
  assert.equal(r.detection, last);
});
