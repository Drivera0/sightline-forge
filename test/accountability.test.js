/**
 * Agent accountability in the after-action report: src/backend/accountability.js on hand-made
 * records, then end to end with some actions through the Rovo actions in src/rovo.js and some
 * through mission.js directly, counted on the records as the report loads them.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { agentAccountability, accountabilitySection } from "../src/backend/accountability.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const OTHER = "user-2";
const LIVE = { name: "Accountability search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`AC${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);

/** The records the report has (snapshot's mission, decisions, assignments), read from the fake store. */
function recordsOf(site) {
  const P = site.projectKey;
  const decisions = {};
  const assignments = {};
  for (const [key, value] of site.store) {
    let m;
    if ((m = new RegExp(`^m:${P}:det:([^:]+)$`).exec(key))) decisions[m[1]] = structuredClone(value);
    else if ((m = new RegExp(`^m:${P}:asg:([^:]+)$`).exec(key))) assignments[m[1]] = structuredClone(value);
  }
  return { mission: structuredClone(site.store.get(`m:${P}`)), decisions, assignments };
}

// ---------- the pure count ----------

test("no records: nothing on record, no agent writes", () => {
  const a = agentAccountability({});
  assert.equal(a.total, 0);
  assert.equal(a.viaRovo, 0);
  assert.deepEqual(a.byKind, {});
  assert.deepEqual(a.byPerson, []);
  assert.match(a.lines[0], /No actions are on record/);
});

test("counts every kind of record, earlier rounds included, and who approved each agent write", () => {
  const records = {
    mission: {
      startedAt: "2026-12-01T10:00:00Z",
      startedBy: ME,
      found: { at: "2026-12-01T13:00:00Z", by: OTHER, sector: "B2", via: "rovo" },
      report: { issueKey: "SAR-99", at: "2026-12-01T12:00:00Z", by: ME },
    },
    decisions: {
      "D-01": { issueKey: "SAR-1" }, // released, nobody decided yet: not a write
      "D-02": { issueKey: "SAR-2", decision: "confirmed", decidedBy: ME, decidedAt: "t", via: "rovo" },
      "D-03": { issueKey: "SAR-3", decision: "dismissed", decidedBy: OTHER, decidedAt: "t" },
      "R-01": { issueKey: "SAR-4", report: { kind: "sighting", reportedBy: OTHER, via: "rovo" }, decision: "unsure", decidedBy: ME, decidedAt: "t", via: "rovo" },
      "R-02": { issueKey: "SAR-5", report: { kind: "clue", reportedBy: ME } },
      "I-01": { issueKey: "SAR-6", imported: { importedBy: ME } },
    },
    assignments: {
      B2: {
        issueKey: "SAR-8",
        status: "searched",
        pod: 0.7,
        createdBy: ME,
        createdAt: "t",
        via: "rovo", // the assignment came through the agent...
        searchedBy: OTHER,
        searchedAt: "t", // ...its search result did not (no searchedVia)
        earlier: [{ issueKey: "SAR-7", pod: 0.5, createdBy: OTHER, createdAt: "t", searchedBy: ME, searchedAt: "t", searchedVia: "rovo" }],
      },
      C3: { issueKey: "SAR-9", status: "open", createdBy: OTHER, createdAt: "t" },
    },
  };
  const a = agentAccountability(records);
  assert.deepEqual(a.byKind, {
    missionStart: { total: 1, viaRovo: 0 },
    import: { total: 1, viaRovo: 0 },
    sighting: { total: 2, viaRovo: 1 },
    decision: { total: 3, viaRovo: 2 },
    assignment: { total: 3, viaRovo: 1 },
    searchResult: { total: 2, viaRovo: 1 },
    found: { total: 1, viaRovo: 1 },
    afterActionReport: { total: 1, viaRovo: 0 },
  });
  assert.equal(a.total, 14);
  assert.equal(a.viaRovo, 6);
  // ME approved: D-02, R-01 decision, B2 assignment, SAR-7 search result. OTHER: R-01 report, the find.
  assert.deepEqual(a.byPerson, [
    { accountId: ME, count: 4 },
    { accountId: OTHER, count: 2 },
  ]);
  assert.equal(a.lines[0], "6 of 14 recorded actions came through the Rovo agent; each was approved in Rovo by the person named.");
  assert.match(a.lines[1], /^Through the agent: 1 of 2 field reports, 2 of 3 decisions on detections and reports, 1 of 3 sector assignments, 1 of 2 search results, 1 of 1 person-found record\.$/);
  assert.ok(a.lines.some((l) => /latest decision only/.test(l)));
  for (const l of a.lines) assert.doesNotMatch(l, CLEAR);
});

test("the report being written counts under the person and channel writing it, not the previous report", () => {
  const records = { mission: { startedAt: "t", startedBy: ME, report: { by: OTHER } } };
  const a = agentAccountability({ ...records, thisReport: { by: ME, via: "rovo" } });
  assert.deepEqual(a.byKind.afterActionReport, { total: 1, viaRovo: 1 });
  assert.deepEqual(a.byPerson, [{ accountId: ME, count: 1 }]);
});

test("nothing through the agent says so, and an agent write with no account is called out", () => {
  const none = agentAccountability({ mission: { startedAt: "t", startedBy: ME }, decisions: { "D-01": { decision: "dismissed", decidedAt: "t", decidedBy: ME } } });
  assert.equal(none.viaRovo, 0);
  assert.match(none.lines[0], /^None of the 2 recorded actions came through the Rovo agent/);
  const anon = agentAccountability({ decisions: { "D-01": { decision: "dismissed", decidedAt: "t", decidedBy: null, via: "rovo" } } });
  assert.deepEqual(anon.byPerson, [{ accountId: null, count: 1 }]);
  assert.ok(anon.lines.some((l) => /1 agent action has no approving account on record/.test(l)));
});

test("the ADF section: a heading, the headline, a mention per approver, then the other sentences", () => {
  const acc = agentAccountability({ decisions: { "D-01": { decision: "confirmed", decidedAt: "t", decidedBy: ME, via: "rovo" } } });
  const nodes = accountabilitySection(acc);
  assert.equal(nodes[0].type, "heading");
  assert.equal(nodes[0].content[0].text, "Agent accountability");
  assert.equal(nodes[1].content[0].text, acc.lines[0]);
  const list = nodes.find((x) => x.type === "bulletList");
  assert.deepEqual(list.content[0].content[0].content[0], { type: "mention", attrs: { id: ME } });
  assert.match(list.content[0].content[0].content[1].text, /1 action$/);
  assert.doesNotMatch(JSON.stringify(nodes), CLEAR);
  // No approver list when nothing came through the agent.
  assert.equal(accountabilitySection(agentAccountability({})).some((x) => x.type === "bulletList"), false);
});

// ---------- end to end: Rovo actions and buttons on one mission ----------

/** Half the mission through the agent (ME approves), half through mission.js directly (OTHER). */
async function mixedMission() {
  const site = fresh();
  const P = site.projectKey;
  const CTX = { accountId: ME };
  await mission.startLive(P, OTHER, LIVE);
  const [s1, s2] = (await mission.getMission(P)).recommendations.map((r) => r.sector);
  const viaAgent = (r) => {
    assert.equal(r.error, undefined, r.error);
    return r;
  };
  viaAgent(await rovo.createAssignment({ projectKey: P, sector: s1 }, CTX));
  await mission.createAssignment(P, s2, OTHER);
  viaAgent(await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove on the trail" }, CTX));
  await mission.reportSighting(P, OTHER, { kind: "sighting", lat: LIVE.lat + 0.001, lon: LIVE.lon, note: "Someone heard a whistle" });
  viaAgent(await rovo.recordDecision({ projectKey: P, detection: "R-01", decision: "confirmed" }, CTX));
  await mission.decide(P, await mission.resolveDetectionIssue(P, "R-02"), "dismissed", OTHER);
  viaAgent(await rovo.recordSearchResult({ projectKey: P, sector: s1, pod: 70 }, CTX));
  await mission.completeAssignment(P, (await mission.resolveAssignment(P, s2)).issueKey, 0.5, OTHER);
  viaAgent(await rovo.markPersonFound({ projectKey: P, sector: s1 }, CTX));
  return site;
}

test("end to end: assignments, decisions and the find made through Rovo are counted and attributed to the approver", async () => {
  const site = await mixedMission();
  const acc = agentAccountability({ ...recordsOf(site), thisReport: { by: ME, via: "rovo" } });
  // start 1, assignments 2, field reports 2, decisions 2, search results 2, found 1, this report 1
  assert.equal(acc.total, 11);
  assert.deepEqual(acc.byKind.missionStart, { total: 1, viaRovo: 0 });
  assert.deepEqual(acc.byKind.assignment, { total: 2, viaRovo: 1 });
  assert.deepEqual(acc.byKind.decision, { total: 2, viaRovo: 1 });
  assert.deepEqual(acc.byKind.found, { total: 1, viaRovo: 1 });
  assert.deepEqual(acc.byKind.afterActionReport, { total: 1, viaRovo: 1 });
  assert.equal(acc.byKind.sighting.total, 2);
  assert.equal(acc.byKind.searchResult.total, 2);
  // Nobody but the approver is credited with an agent write.
  assert.deepEqual(acc.byPerson.map((p) => p.accountId), [ME]);
  for (const l of acc.lines) assert.doesNotMatch(l, CLEAR);
});

// These need the storage changes listed in the hand-off (mission.js stores no channel for a search
// result or a field report yet, and a decision keeps the channel of an earlier call). Remove `todo`
// once they are in.
test("end to end: search results and field reports made through Rovo are counted too", async () => {
  const site = await mixedMission();
  const acc = agentAccountability({ ...recordsOf(site), thisReport: { by: ME, via: "rovo" } });
  assert.deepEqual(acc.byKind.sighting, { total: 2, viaRovo: 1 });
  assert.deepEqual(acc.byKind.searchResult, { total: 2, viaRovo: 1 });
  assert.equal(acc.viaRovo, 6);
  assert.deepEqual(acc.byPerson, [{ accountId: ME, count: 6 }]);
  assert.equal(acc.lines[0], "6 of 11 recorded actions came through the Rovo agent; each was approved in Rovo by the person named.");
});

test("end to end: a call made in Rovo and then changed with a button counts as made with the button", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, OTHER, LIVE);
  await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove on the trail" }, { accountId: ME });
  await rovo.recordDecision({ projectKey: P, detection: "R-01", decision: "confirmed" }, { accountId: ME });
  await mission.decide(P, await mission.resolveDetectionIssue(P, "R-01"), "dismissed", OTHER);
  const acc = agentAccountability(recordsOf(site));
  assert.deepEqual(acc.byKind.decision, { total: 1, viaRovo: 0 });
});
