/**
 * Fixes from the second walk-through and an independent review: the "Leads to verify" count, bots in
 * "Who can go" (in twg.test.js), recalling teams after the person is found, issues from an earlier
 * mission, permission and parsing of field comments, and the detector recall caveat.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handleFieldComment, parseFieldComment } from "../src/backend/fieldcomment.js";
import { handler } from "../src/resolvers/index.js";

console.error = () => {};
console.log = () => {};
console.warn = () => {};

const ME = "user-1";
const LIVE = { name: "Review search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`RV${String.fromCharCode(65 + (n++ % 26))}`);
let cid = 9000;
const commentEvent = (issueKey, text, accountId = ME) => ({
  eventType: "avi:jira:commented:issue",
  atlassianId: accountId,
  issue: { key: issueKey, fields: { project: { key: issueKey.split("-")[0] } } },
  comment: { id: String(cid++), author: { accountId, accountType: "atlassian" }, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});
const invoke = (site, functionKey, payload, accountId = ME) =>
  handler({ call: { functionKey, payload }, context: { extension: { project: { key: site.projectKey } } } }, { principal: { accountId } });

// ---------- 1. Leads to verify ----------

test("Leads to verify counts only leads whose sector no team has searched since the confirmation", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const r = await mission.reportSighting(P, ME, { kind: "sighting", lat: 49.371, lon: -122.944, note: "person in red jacket" });
  await mission.decide(P, r.issueKey, "confirmed", ME);
  let m = await mission.getMission(P);
  assert.deepEqual(m.leads, { toVerify: 1, searchedSince: 0, unsure: 0 });

  const { issueKey } = await mission.createAssignment(P, r.sector, ME);
  m = await mission.getMission(P);
  assert.equal(m.leads.toVerify, 1, "a team on the way has not verified it yet");

  await mission.completeAssignment(P, issueKey, 0.7, ME);
  m = await mission.getMission(P);
  assert.deepEqual(m.leads, { toVerify: 0, searchedSince: 1, unsure: 0 }, "searched after the confirmation: handled");
  const steps = await mission.nextSteps(P);
  assert.ok(!steps.steps.some((s) => /confirmed sighting or credible lead/.test(s.what)), "nextSteps agrees with the tile");
});

// ---------- 3. Recall teams after the person is found ----------

async function foundWithTeamsOut(site) {
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const m0 = await mission.getMission(P);
  const [s1, s2, s3] = m0.recommendations.map((r) => r.sector);
  const a1 = await mission.createAssignment(P, s1, ME);
  const a2 = await mission.createAssignment(P, s2, ME);
  const a3 = await mission.createAssignment(P, s3, ME);
  await mission.completeAssignment(P, a3.issueKey, 0.5, ME);
  return { P, a1, a2, a3 };
}

test("recallTeams is refused while the search is on", async () => {
  const site = fresh();
  const { P, a1 } = await foundWithTeamsOut(site);
  await assert.rejects(mission.recallTeams(P, ME), /only after the person is marked found/);
  assert.equal((await mission.getMission(P)).sectors.find((s) => s.sector === a1.sector).assignment.status, "open");
});

test("recallTeams comments on and closes each open assignment, records no search result, and leaves the map alone", async () => {
  const site = fresh();
  const { P, a1, a2, a3 } = await foundWithTeamsOut(site);
  await mission.markFound(P, { sector: a1.sector, note: "walked out to the road" }, ME);
  const before = await mission.getMission(P);
  const commentsBefore = (k) => site.issues.get(k).comments.length;
  const c1 = commentsBefore(a1.issueKey);
  const c3 = commentsBefore(a3.issueKey);

  const r = await mission.recallTeams(P, "manager-2");
  assert.deepEqual(r.recalled.map((x) => x.issueKey).sort(), [a1.issueKey, a2.issueKey].sort());
  assert.equal(r.alreadyClosed, 1);

  for (const a of [a1, a2]) {
    const issue = site.issues.get(a.issueKey);
    assert.equal(issue.status, "done", "moved to a done status");
    const last = issue.comments.at(-1);
    assert.match(last, /recalled this team: the person was found in sector/);
    assert.match(last, new RegExp(`sector ${a1.sector}\\. No search result is recorded for this sector\\.`));
    assert.match(last, /"id":"manager-2"/);
    assert.doesNotMatch(last, CLEAR);
  }
  assert.equal(site.issues.get(a1.issueKey).comments.length, c1 + 1, "one comment per recalled team");
  assert.equal(site.issues.get(a3.issueKey).comments.length, c3, "a searched team is not touched");

  const after = await mission.getMission(P);
  assert.deepEqual(after.map.p, before.map.p, "map unchanged");
  assert.deepEqual(after.map.missed, before.map.missed, "no search credit");
  assert.equal(after.overallPod, before.overallPod);
  const asg = (sec) => after.sectors.find((s) => s.sector === sec).assignment;
  assert.equal(asg(a1.sector).status, "recalled");
  assert.equal(asg(a1.sector).pod, null);
  assert.equal(asg(a1.sector).returned, false);
  assert.equal(asg(a3.sector).status, "searched");
  assert.ok(after.events.some((e) => e.what === `Team for ${a2.sector} recalled after the person was found` && e.issueKey === a2.issueKey));

  // The status trigger fires for the move to done: a recalled team is not a team coming back.
  assert.deepEqual(await mission.onAssignmentStatus(P, a1.issueKey, "done"), { handled: false });

  // No result can be recorded for a recalled team, by page, Rovo or comment.
  await assert.rejects(mission.completeAssignment(P, a1.issueKey, 0.7, ME), /recalled after the person was found/);
  await assert.rejects(mission.resolveAssignment(P, a1.sector), /recalled after the person was found/);

  const view = await mission.getIssueView(P, a1.issueKey);
  assert.equal(view.status, "recalled");
  assert.equal(view.returned, false);

  // Idempotent.
  const again = await mission.recallTeams(P, ME);
  assert.deepEqual(again.recalled, []);
  assert.equal(site.issues.get(a1.issueKey).comments.length, c1 + 1);

  // Not open, not searched, after found the next step is still the report.
  const ns = await mission.nextSteps(P);
  assert.equal(ns.steps.length, 1);
  assert.equal(ns.steps[0].action, "write-after-action-report");
  const ho = await mission.handover(P, 24);
  assert.deepEqual(ho.teamsOut, []);

  const aar = site.text((await mission.createAfterActionReport(P, ME)).issueKey);
  assert.match(aar, new RegExp(`${a1.issueKey}.{0,80} recalled`));
  assert.match(aar, /recalled after the person was found/);
  assert.match(aar, /2 searched with results recorded|1 searched with results recorded/);
  assert.doesNotMatch(aar, CLEAR);
});

test("the recallTeams resolver needs write permission and works from the page", async () => {
  const site = fresh();
  const { P, a1 } = await foundWithTeamsOut(site);
  await mission.markFound(P, { sector: a1.sector }, ME);
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: false };
  let res = await invoke(site, "recallTeams", {}, "viewer-r");
  assert.equal(res.ok, false);
  assert.match(res.error, /You cannot create issues/);
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: true, TRANSITION_ISSUES: true, EDIT_ISSUES: true };
  res = await invoke(site, "recallTeams", {}, "manager-r");
  assert.equal(res.ok, true);
  assert.equal(res.data.recalled.length, 2);
});

// ---------- A1. Issues from an earlier mission ----------

test("after End mission and a new start, an old issue with the same id cannot change the new mission", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startSample(P, ME);
  const oldI1 = (await mission.getMission(P)).detections.find((d) => d.id === "I-01").issueKey;
  const oldSector = (await mission.getMission(P)).recommendations[0].sector;
  const oldAsg = await mission.createAssignment(P, oldSector, ME);
  await mission.resetMission(P, ME); // a real mission keeps its issues
  await mission.startSample(P, ME);
  const m = await mission.getMission(P);
  const newI1 = m.detections.find((d) => d.id === "I-01");
  assert.notEqual(newI1.issueKey, oldI1);
  const recBefore = site.store.get(`m:${P}:det:I-01`);

  // The panel says it belongs to an earlier mission and shows no live numbers.
  const view = await mission.getIssueView(P, oldI1);
  assert.equal(view.kind, "stale");
  assert.equal(view.earlierMission, true);
  assert.equal(view.poa, undefined);

  // Writes are refused with a plain message; the new record and the map are untouched.
  await assert.rejects(mission.decide(P, oldI1, "dismissed", ME), /earlier Sightline mission/);
  assert.deepEqual(site.store.get(`m:${P}:det:I-01`), recBefore);
  assert.deepEqual((await mission.getMission(P)).map.missed, m.map.missed);
  await assert.rejects(mission.markFound(P, { detectionId: oldI1 }, ME), /earlier Sightline mission/);
  assert.equal((await mission.getMission(P)).found, null);

  // An old assignment: no live numbers, no result recorded, no "team back".
  const newAsg = await mission.createAssignment(P, oldSector, ME);
  assert.equal((await mission.getIssueView(P, oldAsg.issueKey)).earlierMission, true);
  await assert.rejects(mission.completeAssignment(P, oldAsg.issueKey, 0.7, ME), /earlier Sightline mission/);
  await assert.rejects(mission.resolveAssignment(P, oldAsg.issueKey), /earlier Sightline mission/);
  assert.deepEqual(await mission.onAssignmentStatus(P, oldAsg.issueKey, "done"), { handled: false });
  assert.equal(site.store.get(`m:${P}:asg:${oldSector}`).issueKey, newAsg.issueKey);
  assert.equal(site.store.get(`m:${P}:asg:${oldSector}`).returnedAt, undefined);

  // A field comment on the old assignment records nothing.
  const r = await handleFieldComment(commentEvent(oldAsg.issueKey, "POD 70"));
  assert.equal(r.did, "earlier-mission");
  assert.equal(site.store.get(`m:${P}:asg:${oldSector}`).status, "open");
  assert.match(site.issues.get(oldAsg.issueKey).comments.at(-1), /earlier Sightline mission/);
});

test("an old issue whose property has no mission id counts as earlier when the record points at another issue", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const r = await mission.reportSighting(P, ME, { kind: "clue", lat: 49.371, lon: -122.944, note: "glove by the creek" });
  // An issue written before mission ids existed, for the same report id.
  site.issues.set(`${P}-999`, { summary: "old", labels: [], properties: { sightline: { kind: "report", id: r.id, sector: r.sector, mission: "live" } }, status: "new", assignee: null, comments: [] });
  assert.equal((await mission.getIssueView(P, `${P}-999`)).earlierMission, true);
  await assert.rejects(mission.decide(P, `${P}-999`, "confirmed", ME), /earlier Sightline mission/);
  // The same id's own issue still works, and a property without an id whose record matches is accepted.
  delete site.issues.get(r.issueKey).properties.sightline.missionId;
  assert.equal((await mission.getIssueView(P, r.issueKey)).kind, "detection");
  await mission.decide(P, r.issueKey, "confirmed", ME);
  assert.equal(site.store.get(`m:${P}:det:${r.id}`).decision, "confirmed");
});

test("every issue Sightline creates for a mission carries the mission id", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startSample(P, ME);
  const at = (await mission.getMission(P)).detections[0];
  const r = await mission.reportSighting(P, ME, { kind: "clue", lat: at.lat, lon: at.lon, note: "glove" });
  const a = await mission.createAssignment(P, (await mission.getMission(P)).recommendations[0].sector, ME);
  const id = site.store.get(`m:${P}`).id;
  assert.ok(id);
  for (const k of [r.issueKey, a.issueKey, site.store.get(`m:${P}:det:I-01`).issueKey]) assert.equal(site.issues.get(k).properties.sightline.missionId, id, k);
  const t = install("RVT");
  await mission.startTraining("RVT", ME);
  const first = [...t.issues.values()][0];
  assert.equal(first.properties.sightline.missionId, t.store.get("m:RVT").id);
});

// ---------- A2. Field comments need permission ----------

test("a field comment from someone who may not create issues records nothing and gets one short reply", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  site.userPermissions = { "outsider-1": { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: true } };
  const before = site.issues.get(issueKey).comments.length;
  const issuesBefore = site.issues.size;
  let r = await handleFieldComment(commentEvent(issueKey, "POD 70", "outsider-1"));
  assert.equal(r.did, "no-permission");
  r = await handleFieldComment(commentEvent(issueKey, "clue 49.371,-122.944 glove by the creek", "outsider-1"));
  assert.equal(r.did, "no-permission");
  assert.equal(site.store.get(`m:${P}:asg:${sector}`).status, "open");
  assert.equal(site.issues.size, issuesBefore, "no report issue filed");
  const added = site.issues.get(issueKey).comments.slice(before);
  assert.equal(added.length, 2);
  assert.match(added[0], /do not have permission to record results in project/);
  // Someone with permission still can.
  r = await handleFieldComment(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "search");
});

// ---------- A3. Ordinary prose on an assignment issue is ignored ----------

test("prose that starts with a command word is not a command without its argument", async () => {
  for (const text of ["Searched the creek, nothing", "Sighting reported by a hiker near the lake", "Clue: the trailhead register", "Help is on the way", "help me find the radio", "POD seemed low today", "spacing was wide"]) {
    assert.equal(parseFieldComment(text), null, text);
  }
  assert.deepEqual(parseFieldComment("help"), { type: "help", addressed: false });
  assert.equal(parseFieldComment("sightline searched the creek").type, "help", "addressed lines still get help");
  assert.equal(parseFieldComment("#sl clue by the creek").type, "help");
  assert.equal(parseFieldComment("POD 70").type, "pod");
  assert.equal(parseFieldComment("searched 70%").type, "pod");
  assert.equal(parseFieldComment("searched at 75%").type, "help", "a number that is not recordable still gets help");
  assert.equal(parseFieldComment("clue 49.37,-122.94 glove").type, "clue");

  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const { issueKey } = await mission.createAssignment(P, (await mission.getMission(P)).recommendations[0].sector, ME);
  const before = site.issues.get(issueKey).comments.length;
  const r = await handleFieldComment(commentEvent(issueKey, "Searched the creek, nothing"));
  assert.equal(r.handled, false);
  assert.equal(site.issues.get(issueKey).comments.length, before, "no help reply to ordinary prose");
});

// ---------- detector recall caveat ----------

test("the after-action report gives the detector recall with the HERIDAL split caveat", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const det = m.detections.find((d) => d.issueKey);
  await mission.decide(P, det.issueKey, "dismissed", ME);
  const text = site.text((await mission.createAfterActionReport(P, ME)).issueKey);
  assert.match(text, /whose split has been reported to leak; treat it as an upper bound/);
});
