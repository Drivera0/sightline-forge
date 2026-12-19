/**
 * Integrity of the stored mission against copied issue properties, racing writers and Reset:
 * - an issue property (which anyone who may edit an issue can write) never makes an issue part of
 *   a mission, so it can neither change a record nor get itself deleted by Reset;
 * - Reset deletes only the issues the app created and recorded, whose property names the mission,
 *   and removes every stored record by its known key, even when the storage query lags;
 * - writers racing on the mission record (sweep waves, Person found, reports) never drop each
 *   other's changes, and ids are never handed out twice;
 * - an earlier assignment's issue panel shows its own result, read only.
 */
import test from "node:test";
import assert from "node:assert/strict";
import api from "@forge/api";
import { kvs } from "@forge/kvs";
import { install } from "./helpers/fake-forge.js";
import training from "../src/data/training-mission.js";
import * as mission from "../src/backend/mission.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const LIVE = { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
let n = 0;
const fresh = () => install(`G${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const TOTAL = training.waves.length;
const age = (site, ms) => {
  const key = `m:${site.projectKey}`;
  const rec = site.store.get(key);
  site.store.set(key, { ...rec, startedAt: new Date(Date.parse(rec.startedAt) - ms).toISOString() });
};
/** Someone's own issue in the project, with a Sightline property copied from one of the app's issues. */
function spoof(site, from, labels = []) {
  const key = `${site.projectKey}-${site.nextIssue++}`;
  site.issues.set(key, { summary: "My own task", labels, properties: { sightline: structuredClone(site.issues.get(from).properties.sightline) }, status: "new", assignee: null, comments: [] });
  return key;
}
const storedKeys = (site) => [...site.store.keys()].filter((k) => k === `m:${site.projectKey}` || k.startsWith(`m:${site.projectKey}:`));

test("a copied issue property cannot record a decision, and Reset never deletes that issue", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const d = (await mission.getMission(P)).detections.find((x) => x.issueKey);
  const theirs = spoof(site, d.issueKey);

  await assert.rejects(mission.decide(P, theirs, "dismissed", ME), new RegExp(mission.EARLIER_MISSION_MESSAGE.slice(0, 40)));
  assert.equal(site.store.get(`m:${P}:det:${d.id}`).issueKey, d.issueKey, "the record still points at the app's issue");
  assert.equal(site.store.get(`m:${P}:det:${d.id}`).decision, undefined);
  assert.deepEqual(site.issues.get(theirs).labels, [], "their issue was not touched");
  assert.equal((await mission.getIssueView(P, theirs)).kind, "stale", "the panel offers no buttons on it");

  // The real issue still works, and stores its own key whatever happens.
  await mission.decide(P, d.issueKey, "confirmed", ME);
  assert.equal(site.store.get(`m:${P}:det:${d.id}`).issueKey, d.issueKey);

  const r = await mission.resetMission(P, ME);
  assert.ok(site.issues.has(theirs), "an issue with a copied property is never deleted");
  assert.ok(!site.issues.has(d.issueKey));
  assert.ok(r.deleted > 0);
  assert.equal(r.failed.length, 0);
});

test("Reset deletes only recorded issues whose property names this mission; labelled issues are kept and counted", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const [a, b] = m.detections.filter((x) => x.issueKey);
  // An app-created issue whose property someone rewrote to name another mission: not deleted.
  site.issues.get(b.issueKey).properties.sightline.missionId = "someone-else";
  // A labelled issue with a property naming this very mission, but never recorded by the app: kept.
  const labelled = spoof(site, a.issueKey, ["sightline", "sightline-training"]);
  const asg = await mission.createAssignment(P, m.recommendations[0].sector, ME);
  const aar = await mission.createAfterActionReport(P, ME);

  const r = await mission.resetMission(P, ME);
  assert.ok(!site.issues.has(a.issueKey));
  assert.ok(!site.issues.has(asg.issueKey), "the assignment is deleted");
  assert.ok(!site.issues.has(aar.issueKey), "the after-action report is deleted");
  assert.ok(site.issues.has(b.issueKey), "a recorded issue whose property names another mission is kept");
  assert.ok(site.issues.has(labelled), "a labelled issue the app never recorded is kept");
  assert.equal(r.keptUnrecognised, 2);
  // Every delete keeps subtasks: the app creates none, so any subtask is someone's own work.
  const deletes = site.calls.filter((c) => c.startsWith("DELETE "));
  assert.ok(deletes.length > 0 && deletes.every((c) => c.endsWith("?deleteSubtasks=false")));
});

test("Reset removes every stored record even when the storage query lags behind", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  const m = await mission.getMission(P);
  await mission.decide(P, m.detections.find((x) => x.issueKey).issueKey, "dismissed", ME);
  await mission.reportSighting(P, ME, { kind: "clue", lat: training.lkp.lat, lon: training.lkp.lon, note: "a glove" });
  const sectors = m.recommendations.slice(0, 2).map((r) => r.sector);
  const made = await mission.assignPlan(P, sectors, ME); // records the plan too
  assert.equal(made.created.length, 2);
  const sec = made.created[0].sector;
  const first = made.created[0].issueKey;
  await mission.completeAssignment(P, first, 0.5, ME);
  await mission.createAssignment(P, sec, ME); // the sector again: the first is now an earlier assignment
  await mission.createAfterActionReport(P, ME);
  assert.ok(storedKeys(site).length > 10);

  // A storage query that has not caught up yet finds nothing.
  const realQuery = kvs.query;
  kvs.query = () => {
    const q = { where: () => q, limit: () => q, cursor: () => q, getMany: async () => ({ results: [] }) };
    return q;
  };
  let r;
  try {
    r = await mission.resetMission(P, ME);
  } finally {
    kvs.query = realQuery;
  }
  assert.deepEqual(storedKeys(site), [], "no record is left behind");
  assert.equal([...site.issues.values()].filter((i) => i.properties?.sightline).length, 0, "every issue the mission created is gone");
  assert.equal(r.failed.length, 0);
  // A new mission starts clean: nothing from the old one shows.
  await mission.startTraining(P, ME);
  const again = await mission.getMission(P);
  assert.equal(again.detections.filter((d) => d.decision !== "pending").length, 0);
  assert.ok(again.sectors.every((s) => !s.assignment));
});

test("a sweep wave still being created when Reset runs cannot write anything back", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  // Reset lands while the wave's first issue is being created in Jira.
  const realAsApp = api.asApp;
  let resetDone = null;
  api.asApp = () => {
    const app = realAsApp();
    return {
      requestJira: async (route, options = {}) => {
        const path = route.value ?? String(route);
        if (!resetDone && (options.method ?? "GET") === "POST" && path === "/rest/api/3/issue") resetDone = mission.resetMission(P, ME);
        if (resetDone && (options.method ?? "GET") === "POST" && path === "/rest/api/3/issue") await resetDone;
        return app.requestJira(route, options);
      },
    };
  };
  try {
    await mission.releaseNextWave(P).catch(() => {});
    await resetDone;
  } finally {
    api.asApp = realAsApp;
  }
  assert.deepEqual(storedKeys(site), [], "the late wave stored nothing");
  assert.equal(site.issues.size, 0, "the issue created after Reset was removed again");
});

test("Person found is never lost to a sweep wave written at the same moment", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  age(site, mission.WAVE_SPACING_MS * TOTAL);
  // Person found is marked just as the sweep wave is about to store its advanced counter: the wave
  // read the mission record before Person found was written.
  const realSet = kvs.set;
  let marking = null;
  kvs.set = async (key, value, options) => {
    if (!marking && key === `m:${P}` && !value.found && value.wavesReleased > (site.store.get(key)?.wavesReleased ?? 0)) {
      marking = mission.markFound(P, { sector: "B2" }, ME);
      await Promise.race([marking.catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
    }
    return realSet(key, value, options);
  };
  let found;
  try {
    await mission.releaseNextWave(P);
    found = await marking;
  } finally {
    kvs.set = realSet;
  }
  const rec = site.store.get(`m:${P}`);
  assert.equal(rec.found?.sector, "B2");
  assert.equal(rec.found.at, found.at);
  // Every later write keeps it.
  await mission.getMission(P);
  await mission.createAfterActionReport(P, ME);
  assert.equal(site.store.get(`m:${P}`).found.at, found.at);
});

test("reports filed at the same moment get different ids and are all listed on the mission", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const notes = ["a glove", "a red jacket", "footprints", "a whistle", "a water bottle"];
  const made = await Promise.all(notes.map((note) => mission.reportSighting(P, ME, { kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note })));
  const ids = made.map((r) => r.id);
  assert.equal(new Set(ids).size, notes.length, `ids ${ids.join(", ")}`);
  assert.deepEqual([...site.store.get(`m:${P}`).reportIds].sort(), [...ids].sort());
  const m = await mission.getMission(P);
  assert.equal(m.detections.filter((d) => d.source === "report").length, notes.length);
});

test("two people pressing Start at once get one mission", async () => {
  const site = fresh();
  const P = site.projectKey;
  const results = await Promise.allSettled([mission.startLive(P, ME, LIVE), mission.startLive(P, "user-2", LIVE)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(results.find((r) => r.status === "rejected").reason.message, /already running/);
});

test("the panel on an earlier assignment shows its own result, read only; the current one keeps its buttons", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const first = await mission.createAssignment(P, "B2", ME);
  await mission.completeAssignment(P, first.issueKey, 0.7, ME);
  const second = await mission.createAssignment(P, "B2", ME);

  const old = await mission.getIssueView(P, first.issueKey);
  assert.equal(old.kind, "assignment");
  assert.equal(old.earlier, true);
  assert.equal(old.status, "searched");
  assert.equal(old.pod, 0.7);
  assert.equal(old.searchedBy, ME);
  assert.equal(old.currentIssueKey, second.issueKey);
  assert.deepEqual(old.podChoices, [], "no buttons on an earlier assignment");
  await assert.rejects(mission.completeAssignment(P, first.issueKey, 0.5, ME), /not part of the current mission/);

  const now = await mission.getIssueView(P, second.issueKey);
  assert.equal(now.status, "open");
  assert.equal(now.earlier, undefined);
  assert.deepEqual(now.podChoices, mission.POD_CHOICES);
});
