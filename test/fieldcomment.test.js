/**
 * Field reports by Jira comment (src/backend/fieldcomment.js): the grammar, and what one comment on
 * an assignment issue does to the mission. The Jira mobile app shows comments but not Forge UI.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { parseFieldComment, handleFieldComment, commentText } from "../src/backend/fieldcomment.js";
import { onIssueCommented } from "../src/comment-trigger.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`F${String.fromCharCode(65 + (n++ % 26))}`);
let cid = 1000;

const commentEvent = (issueKey, text, { id = String(cid++), author = { accountId: ME, accountType: "atlassian" } } = {}) => ({
  eventType: "avi:jira:commented:issue",
  atlassianId: author.accountId,
  issue: { key: issueKey, fields: { project: { key: issueKey.split("-")[0] } } },
  comment: { id, author, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});

const replies = (site, issueKey) => site.issues.get(issueKey).comments.filter((c) => c.includes("Sightline reply"));

async function teamOut(site) {
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const sector = m.recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { P, m, sector, issueKey };
}

test("parse table", () => {
  const cases = [
    ["POD 70", { type: "pod", pod: 0.7, addressed: false }],
    ["pod 90%", { type: "pod", pod: 0.9, addressed: false }],
    ["searched 70%", { type: "pod", pod: 0.7, addressed: false }],
    ["Searched at 50% POD", { type: "pod", pod: 0.5, addressed: false }],
    ["Sightline: POD 30", { type: "pod", pod: 0.3, addressed: true }],
    ["#sl searched 90%", { type: "pod", pod: 0.9, addressed: true }],
    ["spacing 20 sweep 25", { type: "effort", spacingM: 20, sweepWidthM: 25, addressed: false }],
    ["spacing 20m, sweep width 25m", { type: "effort", spacingM: 20, sweepWidthM: 25, addressed: false }],
    ["clue 49.3712,-122.9441 glove by the creek", { type: "clue", lat: 49.3712, lon: -122.9441, note: "glove by the creek", addressed: false }],
    ["sighting 49.37 -122.94 person in red jacket", { type: "sighting", lat: 49.37, lon: -122.94, note: "person in red jacket", addressed: false }],
    ["sightline help", { type: "help", addressed: true }],
    ["#sl", { type: "help", addressed: true }],
    ["Thanks, heading back now", null],
    ["Sightline is great", null],
    ["", null],
    ["Sightline reply: recorded sector B2 as searched at 70% POD", null],
    // The app's own comments must never read as commands.
    ["Sightline: Someone recorded sector B2 as searched at 70% POD.", null],
    ["Sightline: this assignment was moved to done in Jira", null],
  ];
  for (const [text, want] of cases) assert.deepEqual(parseFieldComment(text), want, text);

  // A POD that is not recordable gives help naming the choices, never a rounded value.
  const bad = parseFieldComment("POD 65");
  assert.equal(bad.type, "help");
  assert.match(bad.reason, /30, 50, 70, 90/);
  assert.equal(parseFieldComment("searched 75%").type, "help");
  assert.equal(parseFieldComment("clue 49.37").type, "help");
  assert.equal(parseFieldComment("clue 49.37,-122.94").type, "help"); // nothing said about what was found
  assert.equal(parseFieldComment("sighting 120,-122.94 person").type, "help");
  assert.equal(parseFieldComment("spacing 0 sweep 25").type, "help");
  // Only the first line counts.
  assert.deepEqual(parseFieldComment("POD 70\nwe also saw a deer"), { type: "pod", pod: 0.7, addressed: false });
  assert.equal(parseFieldComment("Back at base\nPOD 70"), null);
  assert.equal(commentText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "POD " }, { type: "text", text: "70" }] }] }).trim(), "POD 70");
});

test("POD 70 on an assignment issue records the search and posts one reply naming the next sector", async () => {
  const site = fresh();
  const { P, m, sector, issueKey } = await teamOut(site);
  const before = m.sectors.find((s) => s.sector === sector).poa;

  const r = await onIssueCommented(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "search");
  const after = await mission.getMission(P);
  const a = after.sectors.find((s) => s.sector === sector);
  assert.equal(a.assignment.status, "searched");
  assert.equal(a.assignment.pod, 0.7);
  assert.ok(a.poa < before, "the sector's chance falls");
  assert.equal(site.store.get(`m:${P}:asg:${sector}`).searchedVia, "comment");
  assert.equal(site.store.get(`m:${P}:asg:${sector}`).searchedBy, ME);

  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes(`searched at 70% POD`));
  // The same reply carries the proposal for the next sector; nothing was assigned.
  assert.ok(rep[0].includes(`Coordinator proposes`), rep[0]);
  assert.ok(rep[0].includes(`send a team to ${after.recommendations[0].sector}`), rep[0]);
  assert.ok(rep[0].includes("Proposed only; nothing was assigned."));
  assert.deepEqual(r.proposed[0], after.recommendations[0].sector);
  assert.ok(!/clear/i.test(rep[0]));
  assert.equal(site.issues.get(issueKey).status, "done");
});

test("effort on an assignment issue records the coverage POD it supports, with the cross-check in the reply", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  // 1 - exp(-25/20) = 71.3%, credited as is
  const r = await handleFieldComment(commentEvent(issueKey, "spacing 20 sweep 25"));
  assert.equal(Math.round(r.pod * 1000) / 1000, 0.713);
  assert.equal(Math.round(site.store.get(`m:${P}:asg:${sector}`).pod * 1000) / 1000, 0.713);
  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes("Coverage says 71.3% (sweep 25 m, spacing 20 m)"), rep[0]);
});

test("POD and effort in one comment: both kept, the map uses the lower, one reply", async () => {
  assert.deepEqual(parseFieldComment("POD 90 spacing 20 sweep 25"), { type: "pod", pod: 0.9, effort: { spacingM: 20, sweepWidthM: 25 }, addressed: false });
  assert.deepEqual(parseFieldComment("searched 50%, spacing 20m sweep width 25m"), { type: "pod", pod: 0.5, effort: { spacingM: 20, sweepWidthM: 25 }, addressed: false });
  assert.equal(parseFieldComment("POD 65 spacing 20 sweep 25").type, "help");
  assert.equal(parseFieldComment("POD 70 spacing 0 sweep 25").type, "help");
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const r = await handleFieldComment(commentEvent(issueKey, "POD 90 spacing 20 sweep 25"));
  assert.equal(r.did, "search");
  const a = site.store.get(`m:${P}:asg:${sector}`);
  assert.equal(a.podTeam, 0.9);
  assert.equal(Math.round(a.pod * 1000) / 1000, 0.713);
  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes("Team estimate 90%"), rep[0]);
});

test("POD 65 gets a help reply and records nothing", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const r = await handleFieldComment(commentEvent(issueKey, "POD 65"));
  assert.equal(r.did, "help");
  assert.notEqual(site.store.get(`m:${P}:asg:${sector}`).status, "searched");
  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes("30, 50, 70, 90"));
  assert.ok(rep[0].includes("Nothing was recorded"));
});

test("a clue with coordinates files a report", async () => {
  const site = fresh();
  const { P, m, issueKey } = await teamOut(site);
  const lat = (m.lkp.lat + 0.001).toFixed(5);
  const lon = (m.lkp.lon - 0.001).toFixed(5);
  const r = await handleFieldComment(commentEvent(issueKey, `clue ${lat},${lon} glove by the creek`));
  assert.equal(r.did, "report");
  assert.match(r.id, /^R-\d+$/);
  const rec = site.store.get(`m:${P}:det:${r.id}`);
  assert.equal(rec.report.kind, "clue");
  assert.equal(rec.report.note, "glove by the creek");
  assert.equal(rec.report.via, "comment");
  assert.ok(site.issues.has(r.issueKey));
  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes(r.issueKey));
});

test("a prefixed command works on any issue in the project; an unprefixed one off an assignment is ignored", async () => {
  const site = fresh();
  const { P, m } = await teamOut(site);
  const det = (await mission.getMission(P)).detections.find((d) => d.issueKey);
  const lat = m.lkp.lat.toFixed(5);
  const lon = m.lkp.lon.toFixed(5);
  const ignored = await handleFieldComment(commentEvent(det.issueKey, `sighting ${lat} ${lon} someone waving`));
  assert.equal(ignored.handled, false);
  assert.equal(replies(site, det.issueKey).length, 0);
  const done = await handleFieldComment(commentEvent(det.issueKey, `#sl sighting ${lat} ${lon} someone waving`));
  assert.equal(done.did, "report");
  // A POD belongs on the assignment issue.
  const pod = await handleFieldComment(commentEvent(det.issueKey, "sightline POD 70"));
  assert.equal(pod.did, "help");
});

test("the same comment delivered twice is recorded once", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const ev = commentEvent(issueKey, "POD 70", { id: "dup-1" });
  const first = await handleFieldComment(ev);
  const second = await handleFieldComment(structuredClone(ev));
  assert.equal(first.did, "search");
  assert.equal(second.handled, false);
  assert.equal(second.duplicate, true);
  assert.equal(replies(site, issueKey).length, 1);
  assert.equal(site.store.get(`m:${P}:asg:${sector}`).status, "searched");
});

test("a comment written by the app is ignored", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const r = await handleFieldComment(commentEvent(issueKey, "POD 70", { author: { accountId: "app-bot", accountType: "app" } }));
  assert.equal(r.handled, false);
  // Forge marks events the app caused itself as selfGenerated.
  const self = await handleFieldComment({ ...commentEvent(issueKey, "sightline help"), selfGenerated: true });
  assert.equal(self.handled, false);
  assert.notEqual(site.store.get(`m:${P}:asg:${sector}`).status, "searched");
  assert.equal(replies(site, issueKey).length, 0);
});

test("after the person is found, the reply says the search has ended and nothing is recorded", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  await mission.markFound(P, { sector }, ME);
  const r = await handleFieldComment(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "ended");
  assert.notEqual(site.store.get(`m:${P}:asg:${sector}`).status, "searched");
  const rep = replies(site, issueKey);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes("the search has ended"));
});
