/**
 * Fixes from the live walk-through: one comment per field-comment action, trigger comments posted
 * as the app without an asUser attempt, the after-action report naming each action's channel, and
 * the Quick start steps (several teams planned, Rovo asked) kept across reloads.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { kvs } from "@forge/kvs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as jira from "../src/backend/jira.js";
import * as rovo from "../src/rovo.js";
import { handleFieldComment } from "../src/backend/fieldcomment.js";
import { nudgeOverdue } from "../src/backend/nudge.js";
import { agentAccountability } from "../src/backend/accountability.js";

const warnings = [];
console.error = () => {};
console.log = () => {};
console.warn = (...a) => warnings.push(a.join(" "));

const ME = "user-1";
const CTX = { accountId: ME };
const LIVE = { name: "Walk-through search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`WT${String.fromCharCode(65 + (n++ % 26))}`);
let cid = 5000;

const commentEvent = (issueKey, text) => ({
  eventType: "avi:jira:commented:issue",
  atlassianId: ME,
  issue: { key: issueKey, fields: { project: { key: issueKey.split("-")[0] } } },
  comment: { id: String(cid++), author: { accountId: ME, accountType: "atlassian" }, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});

async function teamOut(site) {
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const m = await mission.getMission(P);
  const sector = m.recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { P, m, sector, issueKey };
}

// ---------- 1. one comment for one field-comment action ----------

test("POD 70 by comment posts exactly one app comment: the reply, with person, outcome, before/after and next sector", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  const before = site.issues.get(issueKey).comments.length; // the assignment comment
  const r = await handleFieldComment(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "search");
  const added = site.issues.get(issueKey).comments.slice(before);
  assert.equal(added.length, 1, "one comment for one action");
  const reply = added[0];
  assert.match(reply, /Sightline reply/);
  assert.match(reply, new RegExp(`"id":"${ME}"`), "names the person");
  assert.match(reply, /searched at 70% POD/);
  assert.match(reply, /Nobody was found there/);
  assert.match(reply, /the sector is not declared empty/);
  assert.match(reply, new RegExp(`Chance the person is in ${sector}: [\\d.]+% before, [\\d.]+% now`));
  assert.match(reply, /Coordinator proposes for (\d teams?|the next team) .*send a team to [A-D]\d/);
  assert.doesNotMatch(reply, CLEAR);
  assert.equal(site.store.get(`m:${P}:asg:${sector}`).searchedVia, "comment");
  // The page and Rovo paths still post their own log comment.
  const other = (await mission.getMission(P)).recommendations[0].sector;
  const second = await mission.createAssignment(P, other, ME);
  const c0 = site.issues.get(second.issueKey).comments.length;
  await mission.completeAssignment(P, second.issueKey, 0.5, ME);
  assert.equal(site.issues.get(second.issueKey).comments.length, c0 + 1);
  assert.match(site.issues.get(second.issueKey).comments.at(-1), /recorded sector .* as searched at 50% POD/);
});

test("a clue by comment posts one reply on the assignment issue and nothing else there", async () => {
  const site = fresh();
  const { m, issueKey } = await teamOut(site);
  const before = site.issues.get(issueKey).comments.length;
  const r = await handleFieldComment(commentEvent(issueKey, `clue ${(m.lkp.lat + 0.001).toFixed(5)},${(m.lkp.lon - 0.001).toFixed(5)} glove by the creek`));
  assert.equal(r.did, "report");
  assert.equal(site.issues.get(issueKey).comments.length, before + 1);
  assert.equal(site.issues.get(r.issueKey).comments.length, 0, "the new report issue gets no extra comment");
});

// ---------- 2. trigger comments go straight out as the app ----------

test("addComment with asApp posts as the app, never tries asUser, and logs nothing", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.consentNeeded = true; // asUser would throw, as it does in a trigger
  warnings.length = 0;
  await jira.addComment(issueKey, [jira.adf.p(jira.adf.text("hello"))], { asApp: true });
  assert.deepEqual(site.commentsBy.at(-1), [issueKey, "app"]);
  assert.deepEqual(warnings, []);
  // Without the option (the UI path) it still tries the user first and says so when it falls back.
  await jira.addComment(issueKey, [jira.adf.p(jira.adf.text("hello again"))]);
  assert.deepEqual(site.commentsBy.at(-1), [issueKey, "app"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /posted as the app/);
});

test("the UI path still posts as the user when Jira allows it", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  assert.deepEqual(site.commentsBy.find(([k]) => k === issueKey), [issueKey, "user"]);
});

test("the comment trigger and the hourly reminder post without an asUser warning", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.consentNeeded = true;
  warnings.length = 0;
  await handleFieldComment(commentEvent(issueKey, "sightline help"));
  assert.deepEqual(site.commentsBy.at(-1), [issueKey, "app"]);

  const other = await mission.createAssignment(P, sector === "A1" ? "A2" : "A1", ME); // posts as the app with a warning (UI path)
  warnings.length = 0;
  const key = `m:${P}:asg:${sector === "A1" ? "A2" : "A1"}`;
  site.store.set(key, { ...site.store.get(key), createdAt: new Date(Date.now() - 4 * 3600e3).toISOString() });
  const summary = await nudgeOverdue();
  assert.ok(summary.some((s) => s.issueKey === other.issueKey && s.posted));
  assert.deepEqual(site.commentsBy.at(-1), [other.issueKey, "app"]);
  assert.deepEqual(warnings, [], "no asUser attempt in a trigger");
});

// ---------- 3. accountability and decision log name the channel ----------

test("accountability counts the page, field team comments and the Rovo agent", () => {
  const a = agentAccountability({
    mission: { startedAt: "t", startedBy: ME },
    decisions: { "D-01": { decision: "dismissed", decidedAt: "t", decidedBy: ME } },
    assignments: {
      B2: { issueKey: "X-1", createdBy: ME, createdAt: "t", status: "searched", pod: 0.7, searchedBy: ME, searchedAt: "t", searchedVia: "comment" },
    },
    thisReport: { by: ME },
  });
  assert.equal(a.total, 5);
  assert.equal(a.viaComment, 1);
  assert.equal(a.viaRovo, 0);
  assert.equal(a.inPage, 4);
  assert.equal(a.lines[0], "Of the 5 recorded actions: 4 made in the Sightline page, 1 from a field team comment on a Jira issue and none through the Rovo agent.");
  assert.match(a.lines[1], /^From field team comments: 1 search result, each recorded under the person who wrote the comment\.$/);
  assert.ok(!a.lines.some((l) => /each was made directly in the Sightline page/.test(l)));

  const all3 = agentAccountability({
    mission: { startedAt: "t", startedBy: ME },
    decisions: { "D-01": { decision: "confirmed", decidedAt: "t", decidedBy: ME, via: "rovo" } },
    assignments: { B2: { issueKey: "X-1", createdBy: ME, createdAt: "t", status: "searched", pod: 0.7, searchedBy: ME, searchedAt: "t", searchedVia: "comment" } },
  });
  assert.match(all3.lines[0], /^Of the 4 recorded actions: 2 made in the Sightline page, 1 from a field team comment on a Jira issue and 1 through the Rovo agent\.$/);
  assert.ok(all3.lines.some((l) => /^Through the agent: 1 of 1 decision on a detection or report\.$/.test(l)));
  for (const l of [...a.lines, ...all3.lines]) assert.doesNotMatch(l, CLEAR);
});

test("the after-action report names the field-comment and Rovo channels in its decision log and counts them", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  await handleFieldComment(commentEvent(issueKey, "POD 70"));
  const next = (await mission.getMission(P)).recommendations[0].sector;
  const a = await rovo.createAssignment({ projectKey: P, sector: next }, CTX);
  assert.equal(a.created, true);
  await rovo.recordSearchResult({ projectKey: P, sector: next, pod: 50 }, CTX);

  const events = (await mission.getMission(P)).events.map((e) => e.what);
  assert.ok(events.includes(`Sector ${sector} searched at 70% POD, nobody found (from a field team comment)`));
  assert.ok(events.includes(`Sector ${next} searched at 50% POD, nobody found (through the Rovo agent)`));

  const { issueKey: aar } = await mission.createAfterActionReport(P, ME);
  const text = site.text(aar);
  assert.ok(text.includes(`Sector ${sector} searched at 70% POD, nobody found (from a field team comment)`));
  assert.ok(text.includes(`Sector ${next} searched at 50% POD, nobody found (through the Rovo agent)`));
  // start, 2 assignments (1 by Rovo), 2 search results (1 by comment, 1 by Rovo), this report
  assert.ok(text.includes("Of the 6 recorded actions: 3 made in the Sightline page, 1 from a field team comment on a Jira issue and 2 through the Rovo agent."), text);
  assert.doesNotMatch(text, CLEAR);
});

// ---------- 4 and 5. Quick start kept across reloads ----------

test("plannedAt: null until a plan assigns two or more sectors, then kept", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  assert.equal((await mission.getMission(P)).plannedAt, null);
  await mission.assignPlan(P, ["A1"], ME);
  assert.equal((await mission.getMission(P)).plannedAt, null, "one sector is not a plan of several teams");
  const r = await mission.assignPlan(P, ["B2", "C3"], ME);
  assert.equal(r.created.length, 2);
  const at = (await mission.getMission(P)).plannedAt;
  assert.ok(at && !Number.isNaN(Date.parse(at)));
  await mission.assignPlan(P, ["D4", "A4"], ME);
  assert.equal((await mission.getMission(P)).plannedAt, at, "the first time is kept");
});

test("read (GET) Rovo actions write nothing to storage", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const realSet = kvs.set;
  const realDelete = kvs.delete;
  const writes = [];
  kvs.set = async (key, value) => {
    writes.push(key);
    return realSet(key, value);
  };
  kvs.delete = async (key) => {
    writes.push(key);
    return realDelete(key);
  };
  try {
    for (const [name, fn] of Object.entries({ getSituation: rovo.getSituation, getNextSteps: rovo.getNextSteps, planShift: rovo.planShift })) {
      const r = await fn({ projectKey: P }, CTX);
      assert.equal(r.error, undefined, name);
    }
  } finally {
    kvs.set = realSet;
    kvs.delete = realDelete;
  }
  assert.deepEqual(writes, []);
  assert.equal((await mission.getMission(P)).agentAskedAt, null, "asking the agent is not recorded");
});

test("agentAskedAt: set by a write made through the agent, cleared by a new mission", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  assert.equal((await mission.getMission(P)).agentAskedAt, null);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const r = await rovo.createAssignment({ projectKey: P, sector }, CTX);
  assert.equal(r.error, undefined);
  const at = (await mission.getMission(P)).agentAskedAt;
  assert.ok(at && !Number.isNaN(Date.parse(at)));

  await mission.resetMission(P, ME);
  await mission.startLive(P, ME, LIVE);
  assert.equal((await mission.getMission(P)).agentAskedAt, null);
});
