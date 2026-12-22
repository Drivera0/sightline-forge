/**
 * The mission lock under contention. Forge storage can answer "key already exists" for a lock whose
 * holder lets go a moment later, so the key is gone when the app looks at it. Found on a fresh site
 * on Dec 21, 2026: the sweep then failed after creating an issue, and its retry created it again.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { kvs } from "@forge/kvs";
import { install } from "./helpers/fake-forge.js";
import training from "../src/data/training-mission.js";
import * as mission from "../src/backend/mission.js";
import { eventKind } from "../ui/src/event-kind.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const all = training.waves.flatMap((w) => w.detections);
const creates = (site) => site.calls.filter((c) => c === "POST /rest/api/3/issue").length;
/** What production storage throws (message copied from the app's log). */
const taken = () => Object.assign(new Error("Provided key already exists and cannot be overwritten"), { name: "ForgeKvsAPIError" });

/** Make every sweep wave due. */
function allDue(site) {
  const key = `m:${site.projectKey}`;
  const rec = site.store.get(key);
  site.store.set(key, { ...rec, startedAt: new Date(Date.parse(rec.startedAt) - mission.WAVE_SPACING_MS * training.waves.length).toISOString() });
}

test("a lock released just after it was refused is waited for, and no issue is created twice", async () => {
  const site = install("LA");
  await mission.startTraining("LA", ME);
  allDue(site);
  const set = kvs.set;
  let asked = 0;
  let refused = 0;
  kvs.set = async (key, value, options) => {
    // Every third request for the lock is refused although nothing is stored by the time it is read.
    if (key.endsWith(":lock") && options?.keyPolicy && !site.store.has(key) && ++asked % 3 === 0) {
      refused += 1;
      throw taken();
    }
    return set(key, value, options);
  };
  for (let i = 0; i < 8; i++) await mission.getMission("LA");
  const m = await mission.getMission("LA");
  assert.ok(refused > 3, "the race was exercised");
  assert.equal(m.wavesReleased, training.waves.length);
  assert.equal(creates(site), all.length, "one create per detection");
  assert.equal(site.issues.size, all.length);
});

test("an issue that could not be recorded because the lock stayed busy is removed, so a retry leaves one", async () => {
  const site = install("LB");
  await mission.startTraining("LB", ME);
  allDue(site);
  const set = kvs.set;
  let busy = true;
  kvs.set = async (key, value, options) => {
    if (busy && key.endsWith(":lock") && options?.keyPolicy) throw taken();
    return set(key, value, options);
  };
  const before = site.issues.size;
  await mission.getMission("LB");
  assert.ok(creates(site) > before, "issues were created while the lock was busy");
  assert.equal(site.issues.size, before, "and removed again, since nothing recorded them");
  busy = false;
  const m = await mission.getMission("LB");
  assert.equal(m.wavesReleased, training.waves.length);
  assert.equal(site.issues.size, all.length);
  assert.ok(m.detections.every((d) => site.issues.has(d.issueKey)), "every detection's issue exists");
});

test("the decision log files every decision on a detection or report under Reviews", () => {
  for (const what of ["D-22 confirmed", "D-07 dismissed", "I-03 unsure", "R-01 reported (sighting) in sector B2", "D-22 confirmed (by the team)"]) assert.equal(eventKind(what), "review", what);
  for (const what of ["Sector C3 assigned", "Sector B3 searched at 70% POD, nobody found", "Team for C3 recalled after the person was found"]) assert.equal(eventKind(what), "teams", what);
  for (const what of ["Mission started: Training mission: Mount Seymour", "Person found in sector C3 (D-22)", "Person found in sector C3 (D-22): the team radioed in", "Person reported found in sector C3 by the team (later withdrawn)", "After-action report written"]) assert.equal(eventKind(what), "other", what);
});
