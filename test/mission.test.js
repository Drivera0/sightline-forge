/**
 * The mission backend end to end, against in-memory stand-ins for Forge storage and Jira
 * (test/helpers/fake-forge.js): the "person found" ending, the Jira workflow steps, the multi-team
 * plan, search credit, and the permission check on the UI resolvers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import training from "../src/data/training-mission.js";
import * as mission from "../src/backend/mission.js";
import { handler } from "../src/resolvers/index.js";
import * as rovo from "../src/rovo.js";
import { checkAccessAs } from "../src/backend/access.js";

// Refusals and skipped workflow steps are logged by the code under test; keep the test output readable.
console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const LIVE = { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
let n = 0;
/** A fresh fake site and project for each test. */
const fresh = () => install(`T${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const sectorOf = (m, sec) => m.sectors.find((s) => s.sector === sec);
const invoke = (site, functionKey, payload, { accountId = ME, extension } = {}) =>
  handler({ call: { functionKey, payload }, context: { extension: extension ?? { project: { key: site.projectKey } } } }, { principal: { accountId } });

test("an assignment is assigned to its creator, moved to in progress and linked to the sector's pending detections", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const sector = m.detections[0].sector;
  const pending = m.detections.filter((d) => d.sector === sector).map((d) => d.issueKey);
  const other = m.detections.find((d) => d.sector !== sector);

  const r = await mission.createAssignment(P, sector, ME);
  const issue = site.issues.get(r.issueKey);
  assert.equal(issue.assignee, ME);
  assert.equal(issue.status, "indeterminate");
  const linked = site.links.filter(([inward]) => inward === r.issueKey);
  assert.deepEqual(linked.map(([, outward]) => outward).sort(), [...pending].sort());
  assert.ok(linked.every(([, , type]) => type === "Relates"));
  assert.ok(pending.length > 0 && pending.length <= 10);
  if (other) assert.ok(!linked.some(([, outward]) => outward === other.issueKey));
  assert.deepEqual(r.linked.sort(), [...pending].sort());

  await mission.completeAssignment(P, r.issueKey, 0.7, ME);
  assert.equal(site.issues.get(r.issueKey).status, "done");
});

test("a decision moves the detection's issue: confirmed and dismissed are done, unsure is in progress", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const [a, b] = (await mission.getMission(P)).detections;
  await mission.decide(P, a.issueKey, "unsure", ME);
  assert.equal(site.issues.get(a.issueKey).status, "indeterminate");
  await mission.decide(P, a.issueKey, "confirmed", ME);
  assert.equal(site.issues.get(a.issueKey).status, "done");
  await mission.decide(P, b.issueKey, "dismissed", ME);
  assert.equal(site.issues.get(b.issueKey).status, "done");
  const before = site.calls.length;
  await mission.decide(P, b.issueKey, "dismissed", ME); // same decision again: nothing more is done
  assert.ok(!site.calls.slice(before).some((c) => c.includes("/transitions")));
});

test("a site where transitions, assignees and links all fail still runs the mission", async () => {
  const site = fresh();
  const P = site.projectKey;
  site.failWorkflow = true;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const r = await mission.createAssignment(P, m.detections[0].sector, ME);
  assert.deepEqual(r.linked, []);
  assert.equal(site.issues.get(r.issueKey).status, "new");
  await mission.decide(P, m.detections[0].issueKey, "dismissed", ME);
  const view = await mission.completeAssignment(P, r.issueKey, 0.5, ME);
  assert.equal(view.status, "searched");
  assert.equal((await mission.getMission(P)).detections[0].decision, "dismissed");
});

test("marking the person found from a detection ends the search and is reported everywhere", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  assert.equal(m.found, null);
  assert.ok(m.startedAt);
  const det = m.detections[0];
  const free = m.sectors.find((s) => s.sector !== det.sector).sector;
  await mission.createAssignment(P, free, ME);

  const res = await invoke(site, "markFound", { detectionId: det.id, note: "  Found by team 2, cold but walking.  " });
  assert.equal(res.ok, true, res.error);
  m = res.data;
  assert.equal(m.started, true);
  assert.deepEqual(Object.keys(m.found), ["at", "by", "sector", "detectionId", "issueKey", "note", "minutesFromStart", "teamsSent", "overallPod", "story"]);
  assert.equal(m.found.by, ME);
  assert.equal(m.found.sector, det.sector);
  assert.equal(m.found.detectionId, det.id);
  assert.equal(m.found.issueKey, det.issueKey);
  assert.equal(m.found.note, "Found by team 2, cold but walking.");
  assert.equal(m.found.minutesFromStart, 0);
  assert.equal(m.found.teamsSent, 1);
  close(m.found.overallPod, m.overallPod);
  assert.ok(m.events.some((e) => e.what.startsWith(`Person found in sector ${det.sector} (${det.id})`) && e.by === ME && e.issueKey === det.issueKey));
  const comments = site.issues.get(det.issueKey).comments.join("\n");
  assert.match(comments, /person found/);
  assert.match(comments, new RegExp(ME));

  // Idempotent: a second call, even with other details, returns what was recorded.
  const again = await mission.markFound(P, { sector: free, note: "other" }, "user-2");
  assert.equal(again.at, m.found.at);
  assert.equal(again.sector, det.sector);
  assert.equal(again.by, ME);
  assert.equal(site.issues.get(det.issueKey).comments.filter((c) => /person found/.test(c)).length, 1);

  // No new work can be created.
  const stop = /The person has been found\. Start a new mission to search again\./;
  await assert.rejects(mission.createAssignment(P, det.sector, ME), stop);
  await assert.rejects(mission.reportSighting(P, ME, { kind: "clue", lat: 49.37, lon: -122.945, note: "a glove" }), stop);
  await assert.rejects(mission.assignPlan(P, [det.sector], ME), stop);
  const wave = await mission.releaseNextWave(P);
  assert.equal(wave.done, true);
  assert.equal((await mission.getMission(P)).wavesReleased, 1);
  assert.deepEqual((await mission.planTeams(P, 3)).plan, []);

  // Decisions on what already exists are still allowed.
  const second = m.detections[1];
  const view = await mission.decide(P, second.issueKey, "dismissed", ME);
  assert.equal(view.decision, "dismissed");

  // The after-action report states the outcome and the time to find.
  const aar = await mission.createAfterActionReport(P, ME);
  const text = site.text(aar.issueKey);
  assert.match(text, /Outcome/);
  assert.match(text, /Person found\. /);
  assert.match(text, new RegExp(`Found in sector ${det.sector} at .*, 0 minutes after the mission started and after 1 team had been sent`));
  assert.ok(!text.includes("Next recommended sector"));
  assert.ok(!/\bclear(ed)?\b/i.test(text), "never says an area is clear");

  // The agent sees it too.
  const sit = await mission.situation(P);
  assert.equal(sit.personFound.sector, det.sector);
  assert.equal(sit.recommendedNextSector, null);
});

test("the person can be marked found by sector alone, and bad input is refused in plain words", async () => {
  const site = fresh();
  const P = site.projectKey;
  await assert.rejects(mission.markFound(P, { sector: "B2" }, ME), /No mission is running/);
  await mission.startLive(P, ME, LIVE);
  await assert.rejects(mission.markFound(P, {}, ME), /Say where the person was found/);
  await assert.rejects(mission.markFound(P, { sector: "Z9" }, ME), /No sector "Z9"/);
  await assert.rejects(mission.markFound(P, { detectionId: "D-99" }, ME), /No detection or report "D-99"/);
  assert.equal((await mission.getMission(P)).found, null);

  const report = await mission.reportSighting(P, ME, { kind: "sighting", lat: 49.371, lon: -122.944, note: "Someone waving near the creek" });
  const byIssueKey = await mission.markFound(P, { detectionId: report.issueKey.toLowerCase() }, ME);
  assert.equal(byIssueKey.detectionId, report.id);
  assert.equal(byIssueKey.sector, report.sector);
  assert.equal(byIssueKey.note, null);

  const site2 = fresh();
  await mission.startLive(site2.projectKey, ME, LIVE);
  const f = await mission.markFound(site2.projectKey, { sector: " b2 " }, ME);
  assert.deepEqual({ sector: f.sector, detectionId: f.detectionId, issueKey: f.issueKey }, { sector: "B2", detectionId: null, issueKey: null });
  const m = await mission.getMission(site2.projectKey);
  assert.equal(m.found.sector, "B2");
  assert.equal(m.found.teamsSent, 0);
  assert.equal(m.found.overallPod, 0);
  const text = site2.text((await mission.createAfterActionReport(site2.projectKey, ME)).issueKey);
  assert.match(text, /Found in sector B2/);
});

test("an open search reports its outcome as still open", async () => {
  const site = fresh();
  await mission.startLive(site.projectKey, ME, LIVE);
  const text = site.text((await mission.createAfterActionReport(site.projectKey, ME)).issueKey);
  assert.match(text, /Search still open\. /);
  assert.match(text, /Next recommended sector/);
});

test("a plan for several teams skips sectors with a team out and puts a confirmed lead first", async () => {
  const site = fresh();
  const P = site.projectKey;
  await assert.rejects(mission.planTeams(P, 3), /No mission is running/);
  await mission.startLive(P, ME, LIVE);
  const top = (await mission.getMission(P)).recommendations[0].sector;

  let r = await mission.planTeams(P, 3);
  assert.equal(r.teamPod, mission.TEAM_POD_DEFAULT);
  assert.equal(r.plan.length, 3);
  assert.equal(r.plan[0].sector, top);
  for (const p of r.plan) {
    assert.deepEqual(Object.keys(p), ["sector", "poaNow", "poa", "coverage", "pos", "cumulativePos", "tiedWith", "reason"]);
    assert.ok(p.reason.includes(p.sector) && p.reason.trim().endsWith("."));
    // One sentence, plus a note when the sector ties with others on its chance of a find.
    assert.equal(p.reason.replace(/ (Today: )?Tied with .*$/, "").split(". ").length, 1, "one sentence");
    assert.equal(/Tied with /.test(p.reason), p.tiedWith > 0);
    assert.ok(!/\bclear(ed)?\b/i.test(p.reason));
  }
  assert.ok(r.plan[2].cumulativePos > r.plan[1].cumulativePos && r.plan[1].cumulativePos > r.plan[0].cumulativePos);

  // Held at 1..6 and said; blank or unreadable means the default of 3, the same as plan-shift.
  let c = await mission.planTeams(P, 0);
  assert.equal(c.plan.length, 1);
  assert.equal(c.teamsNote, "Planned 1 team, the fewest Sightline plans (asked for 0).");
  c = await mission.planTeams(P, 40);
  assert.equal(c.plan.length, 6);
  assert.equal(c.teamsNote, "Planned 6 teams, the most Sightline plans at once (asked for 40).");
  c = await mission.planTeams(P, "many");
  assert.equal(c.plan.length, 3);
  assert.match(c.teamsNote, /"many" is not a number of teams, so Sightline planned 3, the default\./);
  assert.equal((await mission.planTeams(P, undefined)).plan.length, 3);
  assert.equal((await mission.planTeams(P, "")).teamsNote, undefined, "blank is the default, with no note");
  assert.equal((await mission.planTeams(P, 2)).teamsNote, undefined);

  // A team out in the top sector: the plan leaves that sector alone.
  await mission.createAssignment(P, top, ME);
  r = await mission.planTeams(P, 3);
  assert.ok(!r.plan.some((p) => p.sector === top));

  // A credible lead in a far corner goes first.
  const corner = "E5";
  const rep = await mission.reportSighting(P, ME, { kind: "sighting", lat: LIVE.lat - 0.0075, lon: LIVE.lon + 0.011, note: "Torch light seen on the ridge" });
  assert.equal(rep.sector, corner);
  await mission.decide(P, rep.issueKey, "confirmed", ME);
  r = await mission.planTeams(P, 3);
  assert.equal(r.plan[0].sector, corner);
  assert.match(r.plan[0].reason, /confirmed sighting or credible lead/);
  assert.equal(new Set(r.plan.map((p) => p.sector)).size, 3);

  // Assign the plan: free sectors are created, a sector with a team out and a bad label are skipped.
  const out = await mission.assignPlan(P, [...r.plan.map((p) => p.sector), top, "Q7"], ME);
  assert.deepEqual(out.created.map((c) => c.sector), r.plan.map((p) => p.sector));
  assert.ok(out.created.every((c) => site.issues.has(c.issueKey)));
  assert.deepEqual(out.skipped.map((s) => s.sector), [top, "Q7"]);
  assert.match(out.skipped[0].reason, /already has an open assignment/);
  assert.match(out.skipped[1].reason, /No sector/);
  await assert.rejects(mission.assignPlan(P, [], ME), /at least one sector/);
  await assert.rejects(mission.assignPlan(P, "B2", ME), /at least one sector/);
  await assert.rejects(mission.assignPlan(P, ["A1", "A2", "A3", "A4", "B1", "B2", "B3"], ME), /at most 6/);
  const m = await mission.getMission(P);
  for (const c of out.created) assert.equal(sectorOf(m, c.sector).assignment.issueKey, c.issueKey);
});

test("searching a sector again keeps the earlier search on the map, and never passes the POD ceiling", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const first = await mission.createAssignment(P, "B2", ME);
  await mission.completeAssignment(P, first.issueKey, 0.5, ME);
  close(sectorOf(await mission.getMission(P), "B2").coverage, 0.5);

  const second = await mission.createAssignment(P, "B2", ME);
  let m = await mission.getMission(P);
  close(sectorOf(m, "B2").coverage, 0.5); // the first search still counts while the second team is out
  assert.equal(sectorOf(m, "B2").assignment.status, "open");
  await mission.completeAssignment(P, second.issueKey, 0.7, ME);
  m = await mission.getMission(P);
  close(sectorOf(m, "B2").coverage, 1 - 0.5 * 0.3); // 1 - (1-0.5)(1-0.7)
  assert.equal(m.events.filter((e) => /^Sector B2 searched/.test(e.what)).length, 2);
  assert.equal(m.events.filter((e) => /^Sector B2 assigned/.test(e.what)).length, 2);

  for (let k = 0; k < 3; k++) {
    const again = await mission.createAssignment(P, "B2", ME);
    await mission.completeAssignment(P, again.issueKey, 0.9, ME);
  }
  m = await mission.getMission(P);
  close(sectorOf(m, "B2").coverage, 0.95); // the ceiling, not 99.985%
  assert.ok(Math.min(...m.map.missed) >= 0.05 - 1e-9);
  assert.ok(sectorOf(m, "B2").poa > 0, "a searched sector can still hold the person");
  await mission.markFound(P, { sector: "B2" }, ME);
  assert.equal((await mission.getMission(P)).found.teamsSent, 5);
});

test("dismissing two detections from the same photo credits their shared cells once", async () => {
  // Find two drone detections from one photo that share a cell, and fly far enough to release both.
  let pair;
  for (const a of training.detections) {
    for (const b of training.detections) {
      if (a.id < b.id && a.frame === b.frame && a.cells.some((c) => b.cells.includes(c))) pair ??= [a, b];
    }
  }
  assert.ok(pair, "the training data has such a pair");
  const [a, b] = pair;
  const shared = a.cells.find((c) => b.cells.includes(c));
  const wavesNeeded = Math.max(...pair.map((d) => training.waves.find((w) => w.detections.includes(d.id)).wave));

  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  for (let w = 1; w < wavesNeeded; w++) await mission.releaseNextWave(P);
  const before = (await mission.getMission(P)).map.missed[shared];
  const reviewPod = Math.min(training.params.reviewPod, training.params.podCap);

  const key = async (id) => (await mission.getMission(P)).detections.find((d) => d.id === id).issueKey;
  await mission.decide(P, await key(a.id), "dismissed", ME);
  const afterOne = (await mission.getMission(P)).map.missed[shared];
  close(afterOne, Math.max(before * (1 - reviewPod), 1 - training.params.podCap), 2e-3);

  await mission.decide(P, await key(b.id), "dismissed", ME);
  const m = await mission.getMission(P);
  assert.equal(m.map.missed[shared], afterOne, "the second dismissal of the same photo adds no credit to the shared cell");
  assert.ok(Math.min(...m.map.missed) >= 1 - training.params.podCap - 1e-3, "no cell passes the POD ceiling");
  close(m.map.p.reduce((s, v) => s + v, m.outside), 1, 1e-3);
});

test("UI resolvers check what the signed-in user may do in the project", async () => {
  const site = fresh();
  const P = site.projectKey;
  const as = (accountId) => ({ accountId });

  // Browse only: can look, cannot change anything.
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, DELETE_ISSUES: false };
  let res = await invoke(site, "getMission", {}, as("viewer"));
  assert.equal(res.ok, true);
  assert.equal(res.data.started, false);
  const writes = [
    ["startTraining", {}],
    ["startLive", LIVE],
    ["releaseNextWave", {}],
    ["reportSighting", { kind: "clue", lat: 1, lon: 1, note: "x" }],
    ["createAssignment", { sector: "B2" }],
    ["assignPlan", { sectors: ["B2"] }],
    ["markFound", { sector: "B2" }],
    ["recallTeams", {}],
    ["decideFromPage", { issueKey: `${P}-1`, decision: "dismissed" }],
    ["completeFromPage", { issueKey: `${P}-1`, pod: 0.5 }],
    ["createAfterActionReport", {}],
    ["resetMission", {}],
  ];
  for (const [name, payload] of writes) {
    res = await invoke(site, name, payload, as("viewer"));
    assert.equal(res.ok, false, `${name} should be refused`);
    assert.match(res.error, /You cannot create issues in project/, name);
  }
  for (const name of ["decide", "completeAssignment"]) {
    res = await invoke(site, name, { decision: "dismissed", pod: 0.5 }, { accountId: "viewer", extension: { project: { key: P }, issue: { key: `${P}-1` } } });
    assert.equal(res.ok, false);
    assert.match(res.error, /You cannot create issues in project/, name);
  }
  assert.equal(site.issues.size, 0);
  assert.equal(site.store.size, 0);

  // No access at all: cannot even read.
  site.permissions = { BROWSE_PROJECTS: false, CREATE_ISSUES: false, DELETE_ISSUES: false };
  for (const name of ["getMission", "planTeams", "getCrop"]) {
    res = await invoke(site, name, { teams: 2, id: "D-01" }, as("stranger"));
    assert.equal(res.ok, false);
    assert.match(res.error, /You do not have access to project/, name);
  }
  res = await invoke(site, "getIssueView", {}, { accountId: "stranger", extension: { issue: { key: `${P}-1` } } }); // project taken from the issue key
  assert.match(res.error, /You do not have access to project/);
  assert.ok(site.userCalls.at(-1).includes(`projectKey=${P}`));

  // Create but not delete: can run a training mission, cannot reset it; can end a real one.
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: true, TRANSITION_ISSUES: true, EDIT_ISSUES: true, DELETE_ISSUES: false };
  res = await invoke(site, "startTraining", {}, as("member"));
  assert.equal(res.ok, true, res.error);
  res = await invoke(site, "planTeams", { teams: 2 }, as("member"));
  assert.equal(res.data.plan.length, 2);
  res = await invoke(site, "resetMission", {}, as("member"));
  assert.equal(res.ok, false);
  assert.match(res.error, /You cannot delete issues in project/);
  assert.ok(site.issues.size > 0, "nothing was deleted");
  assert.ok(site.userCalls.at(-1).includes("DELETE_ISSUES"));

  site.permissions.DELETE_ISSUES = true;
  res = await invoke(site, "resetMission", {}, as("admin"));
  assert.equal(res.ok, true, res.error);
  assert.equal(site.issues.size, 0);

  site.permissions.DELETE_ISSUES = false;
  res = await invoke(site, "startLive", LIVE, as("member"));
  assert.equal(res.ok, true, res.error);
  res = await invoke(site, "assignPlan", { sectors: ["B2", "B3"] }, as("member"));
  assert.equal(res.data.created.length, 2);
  res = await invoke(site, "resetMission", {}, as("member")); // a real mission keeps its issues
  assert.equal(res.ok, true, res.error);
  assert.equal(site.issues.size, 2);
});

test("a passed permission check is reused for a short while, per user and level", async () => {
  const site = fresh();
  await invoke(site, "getMission", {}, { accountId: "poller" });
  await invoke(site, "getMission", {}, { accountId: "poller" });
  await invoke(site, "getMission", {}, { accountId: "poller" });
  assert.equal(site.userCalls.length, 1);
  // getMission asks whether the user may write (it decides whether the read may release sweep
  // waves), so a write right after it reuses that check.
  await invoke(site, "startLive", LIVE, { accountId: "poller" });
  assert.equal(site.userCalls.length, 1);
  await invoke(site, "getMission", {}, { accountId: "someone-else" });
  assert.equal(site.userCalls.length, 2);
  // A Browse-only viewer: the write check fails and the read check passes on the same answer from
  // Jira, which is kept for a minute too, so a polling page asks Jira once, not twice every poll.
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: false };
  for (let i = 0; i < 5; i += 1) {
    const res = await invoke(site, "getMission", {}, { accountId: "viewer-2" });
    assert.equal(res.ok, true);
  }
  assert.equal(site.userCalls.length, 3);
  // A refused write is refused again from the kept answer, without asking Jira.
  const refused = await invoke(site, "startTraining", {}, { accountId: "viewer-2" });
  assert.match(refused.error, /You cannot create issues/);
  assert.equal(site.userCalls.length, 3);
});

test("writes also need Edit issues, and giving an assignment to someone else needs Assign issues", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  site.permissions = { ...site.permissions, EDIT_ISSUES: false };
  let res = await invoke(site, "createAssignment", { sector: "B2" }, { accountId: "no-edit" });
  assert.equal(res.ok, false);
  assert.match(res.error, /You cannot edit issues in project/);
  site.permissions = { ...site.permissions, EDIT_ISSUES: true, ASSIGN_ISSUES: false };
  res = await invoke(site, "createAssignment", { sector: "B2", assignee: "someone-else-1" }, { accountId: "no-assign" });
  assert.equal(res.ok, false);
  assert.match(res.error, /You cannot assign issues in project/);
  assert.equal(site.issues.size, 0, "nothing was created");
  // Without an assignee (the creator takes it) Assign issues is not needed.
  res = await invoke(site, "createAssignment", { sector: "B2" }, { accountId: "no-assign" });
  assert.equal(res.ok, true, res.error);
  assert.ok(site.userCalls.at(-1).includes("EDIT_ISSUES") && site.userCalls.at(-1).includes("ASSIGN_ISSUES"));
  // A field team comment (no signed-in user) is checked for the same write permissions, Edit issues included.
  site.userPermissions = { "commenter-1": { ...site.permissions, EDIT_ISSUES: false } };
  await assert.rejects(checkAccessAs(P, "commenter-1"), /may not create, edit and move issues/);
  await checkAccessAs(P, ME);
});

test("Forge's consent prompt is let through instead of being shown as an error", async () => {
  const site = fresh();
  site.consentNeeded = true;
  await assert.rejects(invoke(site, "getMission", {}, { accountId: "new-user" }), { name: "NEEDS_AUTHENTICATION_ERR" });
  await assert.rejects(invoke(site, "startTraining", {}, { accountId: "new-user" }), { name: "NEEDS_AUTHENTICATION_ERR" });
  assert.equal(site.store.size, 0);
});

test("Rovo actions: plan-teams returns the plan with numbers, mark-person-found ends the search", async () => {
  const site = fresh();
  const P = site.projectKey;
  const ctx = { accountId: ME };
  await mission.startLive(P, ME, LIVE);

  const plan = await rovo.planTeams({ projectKey: P, teams: 3 }, ctx);
  assert.equal(plan.error, undefined);
  assert.equal(plan.teamsPlanned, 3);
  assert.deepEqual(plan.plan.map((p) => p.team), [1, 2, 3]);
  for (const p of plan.plan) {
    assert.match(p.chanceHereNow, /%$/);
    assert.match(p.chanceHereIfEarlierFindNobody, /%$/);
    assert.match(p.chanceThisTeamFindsThemIfEarlierFindNobody, /%$/);
    assert.match(p.chanceFoundByPlanSoFar, /%$/);
  }
  assert.match(plan.nextStep, /create-assignment/);
  assert.equal(site.issues.size, 0, "planning creates nothing");

  let r = await rovo.markPersonFound({ projectKey: P }, ctx);
  assert.match(r.error, /Say where the person was found/);

  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: true, EDIT_ISSUES: true, DELETE_ISSUES: false };
  r = await rovo.markPersonFound({ projectKey: P, sector: "C3" }, ctx);
  assert.match(r.error, /You cannot create issues/);
  assert.equal((await mission.getMission(P)).found, null);
  r = await rovo.planTeams({ projectKey: P, teams: 2 }, ctx); // reading is still allowed
  assert.equal(r.teamsPlanned, 2);

  site.permissions.CREATE_ISSUES = true;
  r = await rovo.markPersonFound({ projectKey: P, sector: "C3", note: "Found by a hiker" }, ctx);
  assert.equal(r.recorded, true);
  assert.equal(r.sector, "C3");
  assert.equal(r.teamsSent, 0);
  const found = (await mission.getMission(P)).found;
  assert.equal(found.sector, "C3");
  assert.equal(found.by, ME);
  assert.ok((await mission.getMission(P)).events.some((e) => e.what === "Person found in sector C3 (through the Rovo agent): Found by a hiker"));

  r = await rovo.createAssignment({ projectKey: P, sector: "B2" }, ctx);
  assert.match(r.error, /The person has been found/);
  r = await rovo.proposeAssignment({ projectKey: P }, ctx);
  assert.match(r.message, /The person has been found/);
  r = await rovo.planTeams({ projectKey: P, teams: 2 }, ctx);
  assert.equal(r.teamsPlanned, 0);
  assert.equal(r.nextStep, null);
});

test("two pages releasing the same sweep wave create its issues once", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const before = (await mission.getMission(P)).detections.length;
  // Both calls read the mission before either has finished: the second finds the first's claim.
  const [a, b] = await Promise.all([mission.releaseNextWave(P), mission.releaseNextWave(P)]);
  const waited = [a, b].filter((r) => r.waiting);
  const released = [a, b].filter((r) => !r.waiting);
  assert.ok(waited.length <= 1 && released.length >= 1);
  const m = await mission.getMission(P);
  const keys = m.detections.map((d) => d.issueKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(m.detections.length >= before);
  // The claim is gone once the wave is out, so the next wave is not blocked.
  const next = await mission.releaseNextWave(P);
  assert.ok(!next.waiting);
});

test("moving an assignment to done in Jira marks the team back and asks for the POD, once", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const sector = m.recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  const poaBefore = sectorOf(await mission.getMission(P), sector).poa;

  assert.deepEqual(await mission.onAssignmentStatus(P, issueKey, "indeterminate"), { handled: false });
  assert.deepEqual(await mission.onAssignmentStatus(P, issueKey, "done"), { handled: true, sector });
  const after = sectorOf(await mission.getMission(P), sector);
  assert.equal(after.assignment.returned, true);
  assert.equal(after.assignment.status !== "searched", true);
  close(after.poa, poaBefore); // the map waits for a real POD
  assert.deepEqual(await mission.onAssignmentStatus(P, issueKey, "done"), { handled: false });

  // A detection issue is not an assignment: nothing happens.
  const det = (await mission.getMission(P)).detections[0];
  assert.deepEqual(await mission.onAssignmentStatus(P, det.issueKey, "done"), { handled: false });

  await mission.completeAssignment(P, issueKey, 0.7, ME);
  assert.ok(sectorOf(await mission.getMission(P), sector).poa < poaBefore);
});

test("the after-action report is remembered on the mission, so the page can link to it after a reload", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  assert.equal((await mission.getMission(P)).report, null);
  const { issueKey } = await mission.createAfterActionReport(P, ME);
  const m = await mission.getMission(P);
  assert.equal(m.report.issueKey, issueKey);
  assert.ok(m.events.some((e) => e.what === "After-action report written" && e.issueKey === issueKey));
});

test("Rovo record-search-result closes the sector's assignment at the given POD and moves the map", async () => {
  const site = fresh();
  const P = site.projectKey;
  const ctx = { principal: { accountId: ME } }; // the user can arrive as context.principal
  await mission.startLive(P, ME, LIVE);

  let r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 70 }, ctx);
  assert.match(r.error, /no team assignment/);

  const a = await rovo.createAssignment({ projectKey: P, sector: "B2" }, ctx);
  assert.equal(a.created, true);
  r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 65 }, ctx);
  assert.match(r.error, /POD must be 30, 50, 70 or 90 percent/);
  r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: "abc" }, ctx);
  assert.match(r.error, /POD must be/);

  r = await rovo.recordSearchResult({ projectKey: P, sector: a.issueKey, pod: "70%" }, ctx);
  assert.equal(r.error, undefined);
  assert.equal(r.recorded, true);
  assert.equal(r.sector, "B2");
  assert.equal(r.pod, "70%");
  assert.equal(r.nextRecommendation.length, 3);
  assert.match(r.nextRecommendation[0].reason, /POD/);
  assert.ok(parseFloat(r.chanceHereAfter) < parseFloat(r.chanceHereBefore));
  const m = await mission.getMission(P);
  const b2 = m.sectors.find((s) => s.sector === "B2");
  assert.equal(b2.assignment.status, "searched");
  assert.ok(m.events.some((e) => e.what === "Sector B2 searched at 70% POD, nobody found (through the Rovo agent)" && e.by === ME));
  assert.match(site.text(a.issueKey), /through the Rovo agent/);

  r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 90 }, ctx);
  assert.match(r.error, /already recorded as searched/);
});

test("two requests to assign the same sector at once create one assignment", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const results = await Promise.allSettled([
    mission.createAssignment(P, "C3", ME),
    mission.createAssignment(P, "C3", "user-2", "rovo"),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const refused = results.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason.message, /being assigned by someone else|already has an open assignment/);
  const assignments = [...site.issues.values()].filter((i) => /Search sector C3/.test(i.summary ?? i.fields?.summary ?? ""));
  assert.equal(assignments.length, 1);
  // The claim is released: the sector can be assigned again once it has been searched.
  const m = await mission.getMission(P);
  assert.equal(m.sectors.find((s) => s.sector === "C3").assignment.status, "open");
});

test("two results for the same assignment at once record one search and post one comment", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const { issueKey } = await mission.createAssignment(P, "C3", ME);
  const before = site.issues.get(issueKey).comments.length;
  // A click in the panel and a Rovo approval for the same team, at the same moment.
  const results = await Promise.allSettled([
    mission.completeAssignment(P, issueKey, 0.7, ME),
    mission.completeAssignment(P, issueKey, 0.5, "user-2", "rovo"),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const refused = results.filter((r) => r.status === "rejected");
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason.message, /being recorded by someone else|already recorded as searched/);
  const posted = site.issues.get(issueKey).comments.slice(before).filter((c) => /as searched at/.test(String(c)));
  assert.equal(posted.length, 1, "one Sightline comment");
  const rec = site.store.get(`m:${P}:asg:C3`);
  assert.equal(rec.status, "searched");
  assert.equal(rec.pod, ok[0] === results[0] ? 0.7 : 0.5, "the stored POD is the winner's");
  assert.ok(![...site.store.keys()].some((k) => k.includes(":result:")), "the claim is released");
  // A later result for the same issue is refused plainly.
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.9, ME), /already recorded as searched/);
});

test("training score: a label stays hidden until someone decides, then the review is scored against it", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  for (let i = 0; i < 6; i++) if ((await mission.releaseNextWave(P)).done) break;
  let m = await mission.getMission(P);
  assert.equal(m.scorecard.decided, 0);
  assert.ok(m.detections.every((d) => d.labelledPerson === undefined), "no label before a decision");
  assert.ok(!JSON.stringify(m).includes("truePerson"));

  const byId = Object.fromEntries(m.detections.map((d) => [d.id, d]));
  // From the HERIDAL labels: D-22 and D-07 are people, D-25 and D-23 are not. D-05 shows a person HERIDAL never labelled.
  await mission.decide(P, byId["D-22"].issueKey, "confirmed", ME);
  await mission.decide(P, byId["D-07"].issueKey, "dismissed", ME); // a miss
  await mission.decide(P, byId["D-25"].issueKey, "confirmed", ME); // a false alarm
  await mission.decide(P, byId["D-05"].issueKey, "confirmed", ME); // right, though the label says otherwise: not scored
  await mission.decide(P, byId["D-23"].issueKey, "dismissed", ME);
  await mission.decide(P, byId["D-13"].issueKey, "unsure", ME);
  m = await mission.getMission(P);
  const sc = m.scorecard;
  assert.equal(sc.decided, 4);
  assert.equal(sc.correct, 2);
  assert.equal(sc.found, 1);
  assert.equal(sc.missed, 1);
  assert.equal(sc.falseAlarms, 1);
  assert.equal(sc.unsure, 1);
  assert.equal(sc.precision, 0.5);
  assert.equal(sc.recall, 0.5);
  assert.deepEqual(sc.mistakes.map((x) => x.id).sort(), ["D-07", "D-25"]);
  assert.equal(sc.notScored, 1);
  const after = Object.fromEntries(m.detections.map((d) => [d.id, d]));
  assert.equal(after["D-22"].labelledPerson, true);
  assert.equal(after["D-25"].labelledPerson, false);
  assert.equal(after["D-05"].labelledPerson, undefined, "a label in doubt is not shown as the answer");
  assert.equal(after["D-05"].labelInDoubt, true);
  assert.equal(after["D-13"].labelInDoubt, undefined, "unsure gives nothing away");
  assert.equal(after["D-13"].labelledPerson, undefined, "unsure does not reveal the label");
  assert.equal(after["D-11"].labelledPerson, undefined, "still pending: hidden");

  const sit = await mission.situation(P);
  assert.equal(sit.trainingScore.correct, 2);
  const report = await mission.createAfterActionReport(P, ME);
  assert.match(site.text(report.issueKey, "description"), /Training score/);
});

test("an assignment issue carries the team briefing fields", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const a = await mission.createAssignment(P, "B2", ME);
  const text = site.text(a.issueKey, "description");
  assert.match(text, /Team briefing \(ICS 204 fields\)/);
  assert.match(text, /Division \/ sector/);
  assert.match(text, /of the last known point/);
  assert.match(text, /Report back/);
  assert.doesNotMatch(text, /\bclear(ed)?\b/i);
});

test("Rovo brief-team gives a radio briefing by sector or from the assignment issue", async () => {
  const site = fresh();
  const P = site.projectKey;
  const ctx = { accountId: ME };
  await mission.startLive(P, ME, LIVE);
  const a = await mission.createAssignment(P, "C3", ME);
  let r = await rovo.briefTeam({ projectKey: P, sector: "B2" }, ctx);
  assert.equal(r.error, undefined);
  assert.equal(r.sector, "B2");
  assert.match(r.radioBriefing, /^Sector B2\. Centre /);
  assert.match(r.radioBriefing, /Report back your POD/);
  assert.doesNotMatch(r.radioBriefing, /\(not reviewed yet\)/, "each status is said once, not after every id");
  assert.match(r.fromLastKnownPoint, / m /);
  r = await rovo.briefTeam({ projectKey: P, context: { jira: { issueKey: a.issueKey } } }, ctx);
  assert.equal(r.sector, "C3");
  assert.equal(r.assignment.issueKey, a.issueKey);
  r = await rovo.briefTeam({ projectKey: P, sector: "Z9" }, ctx);
  assert.match(r.error, /No sector/);
  assert.doesNotMatch(JSON.stringify(await rovo.briefTeam({ projectKey: P }, ctx)), /\bclear(ed)?\b/i);
});

test("a real mission imports detections from any detector and reviews them like drone detections", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const { lkp } = await mission.getMission(P);
  const csv = [
    "lat,lon,confidence,note",
    `${lkp.lat + 0.001},${lkp.lon + 0.001},0.91,frame 12 red jacket`,
    `${lkp.lat - 0.002},${lkp.lon},73%,`,
    `${lkp.lat},${lkp.lon - 0.001}`,
    "not,a,number",
    "10,10,0.5,far away",
  ].join("\n");
  const r = await mission.importDetections(P, ME, csv);
  assert.equal(r.created.length, 3);
  assert.deepEqual(r.skipped.map((x) => x.line).sort(), [5, 6]);
  assert.match(r.skipped.find((x) => x.line === 6).reason, /outside the mapped search area/);
  let m = await mission.getMission(P);
  const imported = m.detections.filter((d) => d.id.startsWith("I-"));
  assert.equal(imported.length, 3);
  assert.equal(imported.find((d) => d.id === "I-01").confidence, 0.91);
  assert.equal(imported.find((d) => d.id === "I-02").confidence, 0.73);
  assert.equal(imported.find((d) => d.id === "I-03").confidence, null);
  assert.equal(m.queue.id, "I-01", "the most confident imported detection is reviewed first");
  assert.equal(m.queue.crop, null);
  assert.match(site.text(imported[0].issueKey, "description"), /From the detector: .*frame 12 red jacket/);

  // Dismissing one gives no search credit (the app holds a point, not a photo footprint), and the
  // review card promises no map change; the panel view works without a photo.
  const before = m.overallPod;
  assert.equal(m.queue.ifNotAPerson, undefined);
  const dismissedKey = imported.find((d) => d.id === "I-01").issueKey;
  await mission.decide(P, dismissedKey, "dismissed", ME);
  assert.match(site.issues.get(dismissedKey).comments.join(" "), /The map does not change/);
  m = await mission.getMission(P);
  assert.equal(m.overallPod, before);
  const view = await mission.getIssueView(P, imported[1].issueKey);
  assert.equal(view.kind, "detection");
  assert.equal(view.frame, null);

  // JSON works too, and the training mission refuses imports.
  const j = await mission.importDetections(P, ME, JSON.stringify([{ latitude: lkp.lat, longitude: lkp.lon, score: 0.4 }]));
  assert.equal(j.created[0].id, "I-04");
  const t = fresh();
  await mission.startTraining(t.projectKey, ME);
  await assert.rejects(mission.importDetections(t.projectKey, ME, "1,2,0.5"), /training mission has its own detections/);
});

test("the training score counts the first call, so changing it after the label shows cannot raise it", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  // Find a detection that is not a labelled person by deciding and reading the revealed label.
  let wrong = null;
  for (const d of m.detections.filter((x) => x.source === "drone" && x.issueKey)) {
    await mission.decide(P, d.issueKey, "confirmed", ME);
    const now = (await mission.getMission(P)).detections.find((x) => x.id === d.id);
    if (now.labelledPerson === false) {
      wrong = now;
      break;
    }
  }
  assert.ok(wrong, "the first wave has a detection that is not a labelled person");
  m = await mission.getMission(P);
  const before = m.scorecard.correct;
  assert.ok(m.scorecard.falseAlarms >= 1);
  await mission.decide(P, wrong.issueKey, "dismissed", ME);
  m = await mission.getMission(P);
  assert.equal(m.scorecard.correct, before, "flipping the call after seeing the label does not change the score");
  assert.equal(m.scorecard.changedAfterLabel, 1);
  assert.equal(m.detections.find((d) => d.id === wrong.id).decision, "dismissed", "the record keeps the changed call");
});

test("after-action report links are absolute, so they open from anywhere", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const r = await mission.createAfterActionReport(P, ME);
  const key = r.issueKey ?? r.key ?? r;
  const desc = site.text(typeof key === "string" ? key : [...site.issues.keys()].pop(), "description");
  assert.doesNotMatch(desc, /"href":"\/browse\//);
});

test("agent writes use the issue the user is viewing when no detection or sector is named", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const d = m.detections.find((x) => x.source === "drone" && x.issueKey);
  const ctx = { jira: { issueKey: d.issueKey } };
  const r = await rovo.recordDecision({ projectKey: P, decision: "unsure", context: ctx }, { principal: { accountId: ME } });
  const after = (await mission.getMission(P)).detections.find((x) => x.id === d.id);
  assert.equal(after.decision, "unsure", JSON.stringify(r).slice(0, 300));
});

test("shift handover lists what happened since the cutoff and exactly how it moved the map", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  let m = await mission.getMission(P);
  const sec = m.recommendations[0].sector;
  const open = m.recommendations[1].sector;
  const a = await mission.createAssignment(P, sec, ME);
  await mission.completeAssignment(P, a.issueKey, 0.7, ME);
  await mission.createAssignment(P, open, ME);
  const h = await mission.handover(P, 6);
  assert.ok(h.events.some((e) => e.what.includes(`Sector ${sec} searched at 70% POD`)));
  assert.deepEqual(h.teamsOut.map((t) => t.sector), [open]);
  const moved = h.mapChanges.find((x) => x.sector === sec);
  assert.ok(moved, "the searched sector shows a change");
  m = await mission.getMission(P);
  const before = m.sectors.find((s) => s.sector === sec);
  assert.match(moved.searchedPod, new RegExp(`^0% -> ${before.coverage >= 0.1 ? Math.round(before.coverage * 100) : ""}`));
  // A cutoff in the future of every record shows nothing moved.
  const later = await mission.handover(P, new Date(Date.now() + 1000).toISOString());
  assert.equal(later.mapChanges.length, 0);
  assert.equal(later.events.length, 0);
  // The agent action answers too.
  const r = await rovo.getHandover({ projectKey: P, since: "6" }, { accountId: ME });
  assert.equal(r.teamsOut.length, 1);
  await assert.rejects(mission.handover(P, "yesterday-ish"), /hours/);
});

test("what-if shows how a search would move the map without recording anything", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const before = await mission.getMission(P);
  const top = before.recommendations[0].sector;
  const w = await mission.whatIf(P, top, 90);
  assert.match(w.hypothetical, new RegExp(`Sector ${top} searched at 90% POD`));
  const [from, to] = w.searchedSector.chancePersonIsHere.split(" -> ").map(parseFloat);
  assert.ok(to < from);
  assert.ok(w.sectorsThatGainMost.every((g) => parseFloat(g.chancePersonIsHere.split(" -> ")[1]) >= parseFloat(g.chancePersonIsHere.split(" -> ")[0])));
  assert.equal(w.topChanges, w.rankingAfter[0].sector !== top);
  const after = await mission.getMission(P);
  assert.deepEqual(after.sectors, before.sectors, "nothing stored");
  const r = await rovo.whatIf({ projectKey: P, pod: "70%" }, { accountId: ME });
  assert.match(r.hypothetical, /70% POD/);
  await assert.rejects(mission.whatIf(P, "Z9", 50), /not a sector/);
});

test("each pending photo detection shows how Not a person would move its sector, and the map does exactly that", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  const d = m.detections.find((x) => x.ifNotAPerson && x.issueKey);
  assert.ok(d, "a pending detection carries its impact");
  assert.ok(d.ifNotAPerson.poaAfter < d.ifNotAPerson.poaNow);
  await mission.decide(P, d.issueKey, "dismissed", ME);
  m = await mission.getMission(P);
  const now = m.sectors.find((s) => s.sector === d.sector).poa;
  assert.ok(Math.abs(now - d.ifNotAPerson.poaAfter) < 1e-9, "the preview matches the real update");
  assert.equal(m.detections.find((x) => x.id === d.id).ifNotAPerson, undefined);
});

test("reset deletes the training mission's issues but keeps someone's own issue that only has the label", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const theirs = `${P}-${site.nextIssue++}`;
  site.issues.set(theirs, { summary: "My own task", labels: ["sightline-training"], properties: {}, status: "new", assignee: null, comments: [] });
  const r = await mission.resetMission(P, ME);
  assert.ok(r.deleted > 0);
  assert.equal(r.keptUnrecognised, 1);
  assert.ok(site.issues.has(theirs), "an issue the app did not create is kept");
  assert.equal([...site.issues.values()].filter((i) => i.properties?.sightline).length, 0);
});

test("the agent records a search result from track spacing and sweep width", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const m = await mission.getMission(P);
  const sec = m.recommendations[0].sector;
  await mission.createAssignment(P, sec, ME);
  const r = await rovo.recordSearchResult({ projectKey: P, sector: sec, spacingM: 20, sweepWidthM: 25 }, { accountId: ME });
  assert.match(r.podNote, /coverage says 71.3%/i);
  const after = await mission.getMission(P);
  assert.equal(Math.round(after.sectors.find((s) => s.sector === sec).assignment.pod * 1000) / 1000, 0.713);
});

test("next steps put a team that is back first, flag an overdue team, and end with the next sector", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  let m = await mission.getMission(P);
  const [s1, s2] = [m.recommendations[0].sector, m.recommendations[1].sector];
  const a1 = await mission.createAssignment(P, s1, ME);
  await mission.createAssignment(P, s2, ME);
  await mission.onAssignmentStatus(P, a1.issueKey, "done");
  // Send the second team out four hours ago.
  for (const [k, v] of site.store) if (k.endsWith(`:asg:${s2}`)) site.store.set(k, { ...v, createdAt: new Date(Date.now() - 4 * 3600e3).toISOString() });
  let r = await mission.nextSteps(P);
  // Searcher safety first: the team not heard from for four hours, then the team that is back.
  assert.match(r.steps[0].what, /No contact with the team in/);
  assert.equal(r.steps[0].sector, s2);
  assert.equal(r.steps[1].action, "record-search-result");
  assert.equal(r.steps[1].sector, s1);
  assert.ok(r.steps.some((x) => x.sector === s2 && /longer than/.test(x.what)));
  assert.equal(r.steps.at(-1).action, "create-assignment");
  r = await mission.nextSteps(P, 6);
  assert.ok(!r.steps.some((x) => /longer than/.test(x.what)), "four hours is not overdue at a 6 h threshold");
  const viaAgent = await rovo.getNextSteps({ projectKey: P }, { accountId: ME });
  assert.equal(viaAgent.steps[0].sector, s2);
  assert.equal(viaAgent.steps[1].sector, s1);
});
