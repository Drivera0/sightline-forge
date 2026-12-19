/**
 * The coordinator on events (src/backend/propose.js): when a team result comes in from Jira, the one
 * reply Sightline already posts also proposes the next sector(s) and the top review item, and
 * "assign B3" in a comment acts on it. Also the read-only MCP server and records stored with via 'mcp' by earlier builds.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { handleFieldComment, parseFieldComment } from "../src/backend/fieldcomment.js";
import { coordinatorProposal } from "../src/backend/propose.js";
import { onIssueUpdated } from "../src/index.js";
import { agentAccountability, agentLog } from "../src/backend/accountability.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
const OTHER = "user-2";
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`Q${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
let cid = 5000;

const commentEvent = (issueKey, text, accountId = ME) => ({
  eventType: "avi:jira:commented:issue",
  atlassianId: accountId,
  issue: { key: issueKey, fields: { project: { key: issueKey.split("-")[0] } } },
  comment: { id: String(cid++), author: { accountId, accountType: "atlassian" }, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});

const assignmentIssues = (site) => [...site.issues.entries()].filter(([, i]) => i.labels.includes("sightline-assignment")).map(([k]) => k);
const people = (k) => Array.from({ length: k }, (_, i) => ({ accountId: `p-${i}`, displayName: `Person ${i}`, active: true, accountType: "atlassian" }));

async function teamOut(site) {
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { P, sector, issueKey };
}

// ---------- the proposal ----------

test("proposal: teams = people with no open assignment, at least 1 and at most 3; proposed only", async () => {
  const site = fresh();
  const { P } = await teamOut(site);
  site.assignableUsers = [];
  let p = await coordinatorProposal(P);
  assert.equal(p.teams, 1, "nobody counted: still one team");
  assert.equal(p.sectors.length, 1);
  assert.equal(p.people, 0); {
    assert.match(p.text, /^Coordinator proposes for the next team \(everyone in the project already has an open Sightline assignment\): send a team to [A-D]\d/);
    assert.doesNotMatch(p.text, /0 people/);
  }
  site.assignableUsers = people(2);
  p = await coordinatorProposal(P);
  assert.equal(p.teams, 2);
  assert.match(p.text, /^Coordinator proposes for 2 teams \(2 people in the project have no open Sightline assignment\): send a team to [A-D]\d/);
  site.assignableUsers = people(7);
  p = await coordinatorProposal(P);
  assert.equal(p.teams, 3, "capped at 3");
  assert.equal(p.sectors.length, 3);
  assert.equal(new Set(p.sectors).size, 3);
  const open = (await mission.getMission(P)).sectors.filter((s) => s.assignment && s.assignment.status === "open").map((s) => s.sector);
  assert.ok(!p.sectors.some((s) => open.includes(s)), "a sector with a team out is not proposed");
  assert.match(p.text, /Proposed only; nothing was assigned\./);
  assert.match(p.text, new RegExp(`Reply 'assign ${p.sectors[0]}' to create the assignment, or ask the Search Coordinator in Rovo\\.$`));
  assert.doesNotMatch(p.text, CLEAR);
  assert.doesNotMatch(p.text, /\bfree\b/, "Sightline does not know who is free");
});

test("proposal: names the top pending review item when there is one; none after the person is found", async () => {
  const site = fresh();
  const { P } = await teamOut(site);
  const pending = await mission.detectionList(P, "pending", "impact");
  const p = await coordinatorProposal(P);
  // The same rule as plan-shift: a field report, or a photo that moves a sector by 0.5 points or more.
  const worth = mission.reviewFirstItems(pending.detections);
  if (worth.length) {
    assert.equal(p.review.id, worth[0].id);
    assert.match(p.text, new RegExp(`Review ${worth[0].id}`));
  } else {
    assert.equal(p.review, null);
    assert.doesNotMatch(p.text, /Review /, "a photo that barely moves the map is not put forward");
  }
  // At the start of training every pending photo moves its sector by under half a point.
  assert.ok(pending.detections.length > 0 && pending.detections.every((d) => d.ifNotAPerson.dropInPercentagePoints < 0.5));
  assert.equal(p.review, null);

  // A field report waiting is put forward first.
  const rep = await mission.reportSighting(P, ME, { kind: "clue", lat: 49.37, lon: -122.945, note: "A glove on the trail" });
  const withReport = await coordinatorProposal(P);
  assert.equal(withReport.review.id, rep.id);
  assert.match(withReport.text, new RegExp(`Review ${rep.id} on ${rep.issueKey}`));
  await mission.markFound(P, { sector: "C3" }, ME);
  assert.equal(await coordinatorProposal(P), null);
});

// ---------- POD comment: one reply, with the proposal ----------

test("POD comment: the one reply carries the proposal; no extra comment and no assignment is created", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.assignableUsers = people(2);
  const before = site.issues.get(issueKey).comments.length;
  const issuesBefore = assignmentIssues(site).length;
  const r = await handleFieldComment(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "search");
  assert.equal(r.proposed.length, 2);
  const added = site.issues.get(issueKey).comments.slice(before);
  assert.equal(added.length, 1, "one reply, no extra comment");
  assert.match(added[0], /searched at 70% POD/);
  assert.match(added[0], /Coordinator proposes for 2 teams/);
  assert.match(added[0], /Proposed only; nothing was assigned\./);
  assert.doesNotMatch(added[0], CLEAR);
  assert.equal(assignmentIssues(site).length, issuesBefore, "a proposal creates nothing");
});

test("a clue comment files the report without a proposal block", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  const r = await handleFieldComment(commentEvent(issueKey, "clue 49.3712,-122.9441 glove by the creek"));
  assert.equal(r.did, "report");
  const reply = site.issues.get(issueKey).comments.at(-1);
  assert.doesNotMatch(reply, /Coordinator proposes/);
});

// ---------- board drag: the existing status comment carries the proposal ----------

test("board drag to Done: the status comment carries the proposal, and it is the only comment added", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.issues.get(issueKey).status = "done";
  const before = site.issues.get(issueKey).comments.length;
  const all = () => [...site.issues.values()].reduce((sum, i) => sum + i.comments.length, 0);
  const allBefore = all();
  const r = await onIssueUpdated({ issue: { key: issueKey, fields: { project: { key: P }, status: { statusCategory: { key: "done" } } } }, changelog: { items: [{ field: "status" }] } });
  assert.equal(r.handled, true);
  assert.equal(r.sector, sector);
  const added = site.issues.get(issueKey).comments.slice(before);
  assert.equal(added.length, 1);
  assert.equal(all(), allBefore + 1, "no comment anywhere else");
  assert.match(added[0], /marked as back/);
  assert.match(added[0], /Coordinator proposes/);
  assert.match(added[0], /Proposed only; nothing was assigned\./);
  assert.doesNotMatch(added[0], CLEAR);
});

test("board drag that is not a team coming back posts nothing", async () => {
  const site = fresh();
  const { P, issueKey } = await teamOut(site);
  site.issues.get(issueKey).status = "done";
  const ev = { issue: { key: issueKey, fields: { project: { key: P }, status: { statusCategory: { key: "done" } } } } };
  await onIssueUpdated(ev);
  const count = site.issues.get(issueKey).comments.length;
  const again = await onIssueUpdated(ev);
  assert.equal(again.handled, false);
  assert.equal(site.issues.get(issueKey).comments.length, count);
});

// ---------- "assign B3" ----------

test("parse: assign <sector>", () => {
  assert.deepEqual(parseFieldComment("assign B3"), { type: "assign", sector: "B3", addressed: false });
  assert.deepEqual(parseFieldComment("Sightline assign sector c2"), { type: "assign", sector: "C2", addressed: true });
  assert.equal(parseFieldComment("assign the dog team to the creek"), null, "ordinary words are left alone");
  assert.equal(parseFieldComment("#sl assign").type, "help");
});

test("assign B3 on a detection issue creates the assignment for the commenter, in one reply with the new key", async () => {
  const site = fresh();
  const { P } = await teamOut(site);
  const m = await mission.getMission(P);
  const det = m.detections.find((d) => d.issueKey);
  const target = m.recommendations.find((r) => r.sector)?.sector;
  const before = site.issues.get(det.issueKey).comments.length;
  const r = await handleFieldComment(commentEvent(det.issueKey, `assign ${target.toLowerCase()}`, OTHER));
  assert.equal(r.did, "assign");
  assert.equal(r.sector, target);
  const rec = site.store.get(`m:${P}:asg:${target}`);
  assert.equal(rec.issueKey, r.issueKey);
  assert.equal(rec.via, "comment");
  assert.equal(rec.createdBy, OTHER);
  assert.equal(site.issues.get(r.issueKey).assignee, OTHER, "assigned to the person who commented");
  const added = site.issues.get(det.issueKey).comments.slice(before);
  assert.equal(added.length, 1);
  assert.match(added[0], new RegExp(`created ${r.issueKey}: search sector`));
  // The new assignment's own log comment is posted as the app (no user behind a trigger).
  assert.match(site.issues.get(r.issueKey).comments.at(-1), /from a field team comment/);
});

test("assign is refused without permission: nothing is created", async () => {
  const site = fresh();
  const { P, issueKey } = await teamOut(site);
  const target = (await mission.getMission(P)).recommendations[0].sector;
  site.userPermissions = { [OTHER]: { BROWSE_PROJECTS: true, CREATE_ISSUES: false, TRANSITION_ISSUES: true } };
  const issuesBefore = site.issues.size;
  const r = await handleFieldComment(commentEvent(issueKey, `assign ${target}`, OTHER));
  assert.equal(r.did, "no-permission");
  assert.equal(site.issues.size, issuesBefore);
  assert.equal(site.store.get(`m:${P}:asg:${target}`), undefined);
  assert.match(site.issues.get(issueKey).comments.at(-1), /do not have permission .* Nothing was recorded/);
});

test("assign on a sector that already has a team out says so; assign off a Sightline issue is ignored", async () => {
  const site = fresh();
  const { sector, issueKey } = await teamOut(site);
  const r = await handleFieldComment(commentEvent(issueKey, `assign ${sector}`));
  assert.equal(r.did, "error");
  assert.match(site.issues.get(issueKey).comments.at(-1), /nothing was assigned: Sector .* already has an open assignment/);

  const plain = `${site.projectKey}-${site.nextIssue++}`;
  site.issues.set(plain, { summary: "Radio check", labels: [], properties: {}, status: "new", assignee: null, comments: [] });
  const ignored = await handleFieldComment(commentEvent(plain, "assign B3"));
  assert.equal(ignored.handled, false);
  assert.equal(site.issues.get(plain).comments.length, 0);
});

test("a POD 70 comment and a panel click at once record one search: one says recorded, the other nothing was recorded", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const before = site.issues.get(issueKey).comments.length;
  const [byComment, byClick] = await Promise.allSettled([handleFieldComment(commentEvent(issueKey, "POD 70")), mission.completeAssignment(P, issueKey, 0.5, OTHER)]);
  assert.equal(byComment.status, "fulfilled");
  const commentWon = byComment.value.did === "search";
  assert.equal(byClick.status === "fulfilled", !commentWon, "exactly one channel records");
  if (!commentWon) assert.equal(byComment.value.did, "error");
  else assert.match(byClick.reason.message, /being recorded by someone else|already recorded as searched/);
  const rec = site.store.get(`m:${P}:asg:${sector}`);
  assert.equal(rec.status, "searched");
  assert.equal(rec.pod, commentWon ? 0.7 : 0.5);
  const added = site.issues.get(issueKey).comments.slice(before).map(String);
  assert.equal(added.filter((c) => /as searched at/.test(c)).length, 1, "one comment says the sector was recorded");
});

// ---------- the MCP channel ----------

test("MCP is read-only: rovo.js has no MCP write handlers", () => {
  for (const k of Object.keys(rovo)) assert.ok(!k.endsWith("Mcp"), k);
});

// Earlier builds let MCP clients write and stored those records with via 'mcp'; they keep wording
// that never calls them approved in Rovo.
test("records stored with via 'mcp' by an earlier build are never described as approved in Rovo", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const target = (await mission.getMission(P)).recommendations[0].sector;
  const a = await mission.createAssignment(P, target, ME, "mcp");
  assert.ok(a.issueKey);
  assert.equal(site.store.get(`m:${P}:asg:${target}`).via, "mcp");
  const log = site.issues.get(a.issueKey).comments.at(-1);
  assert.match(log, /through an outside MCP client/);
  assert.doesNotMatch(log, /approved/);
  await mission.completeAssignment(P, a.issueKey, 0.7, ME, "mcp");
  assert.equal(site.store.get(`m:${P}:asg:${target}`).searchedVia, "mcp");

  const m = await mission.getMission(P);
  const ev = m.events.find((e) => e.what.startsWith(`Sector ${target} assigned`));
  assert.equal(ev.what, `Sector ${target} assigned (requested through an outside MCP client; that client decides how to confirm)`);
  assert.equal(m.agentLog.viaMcp, 2);
  assert.ok(m.agentLog.entries.every((e) => e.what.endsWith("(through an outside MCP client)")));
  assert.ok(!m.agentLog.lines.join(" ").includes("approved in Rovo by the person named."));

  // The same action through the Rovo agent keeps the approval wording.
  const other = m.recommendations[0].sector;
  await rovo.createAssignment({ projectKey: P, sector: other }, { accountId: ME });
  const ev2 = (await mission.getMission(P)).events.find((e) => e.what.startsWith(`Sector ${other} assigned`));
  assert.equal(ev2.what, `Sector ${other} assigned (asked through the Search Coordinator in Rovo, approved in Rovo)`);
});

test("accountability: Rovo and MCP writes are counted apart, with wording true for each", () => {
  const records = {
    decisions: { "D-01": { decision: "confirmed", decidedAt: "2026-12-01T01:00:00Z", decidedBy: ME, via: "rovo", issueKey: "X-1" } },
    assignments: { B2: { issueKey: "X-2", status: "open", createdAt: "2026-12-01T02:00:00Z", createdBy: OTHER, via: "mcp" } },
  };
  const acc = agentAccountability(records);
  assert.equal(acc.viaRovo, 1);
  assert.equal(acc.viaMcp, 1);
  assert.equal(acc.viaAgent, 2);
  assert.equal(acc.lines[0], "2 of 2 recorded actions came through the Search Coordinator: 1 in Rovo chat and 1 through an outside MCP client.");
  assert.ok(acc.lines.includes("Each Rovo agent action was approved in Rovo by the person named: Rovo chat shows an approval card before each write."));
  assert.ok(acc.lines.includes("The MCP action was requested through an outside MCP client by the person named; that client decides how to confirm."));
  assert.deepEqual(acc.byKind.assignment, { total: 1, viaRovo: 0, viaMcp: 1 });
  assert.deepEqual(acc.byPerson.map((p) => p.accountId).sort(), [ME, OTHER].sort());
  const rows = agentLog(records);
  assert.equal(rows.find((r) => r.kind === "assignment").what, "Assigned a team to sector B2 (through an outside MCP client)");
  assert.equal(rows.find((r) => r.kind === "decision").what, "Recorded D-01 as confirmed");
});
