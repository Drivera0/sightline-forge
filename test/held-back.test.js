/**
 * Held back: every write the Search Coordinator asks for that a rule in Sightline's code refuses is
 * listed in the Agent log with the rule in plain words, who asked and when. Runs the real Rovo action
 * functions from src/rovo.js against the in-memory Jira and Forge storage in test/helpers/fake-forge.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import api from "@forge/api";
import { kvs } from "@forge/kvs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { RULES, HELD_BACK_CAP, heldBackKey, recordHeldBack, readHeldBack, ruleFor } from "../src/backend/heldback.js";

// Refusals are logged by the code under test; keep the test output readable.
console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const LIVE = { name: "Held back search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`H${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const held = (site) => site.store.get(heldBackKey(site.projectKey))?.heldBack ?? [];

/** A live mission with nothing done yet. */
async function started() {
  const site = fresh();
  await mission.startLive(site.projectKey, ME, LIVE);
  return { site, P: site.projectKey };
}

/** Run one refused write and check it left exactly one held-back entry with this rule and action. */
async function expectHeld(site, run, { action, rule, by = ME }) {
  const before = held(site).length;
  const r = await run();
  assert.ok(r.error || r.recorded === false, `the write was refused: ${JSON.stringify(r).slice(0, 200)}`);
  const list = held(site);
  assert.equal(list.length, before + 1, `one held-back entry for ${action}`);
  const e = list[0];
  assert.equal(e.action, action);
  assert.equal(e.rule, rule);
  assert.equal(e.by, by);
  assert.ok(!Number.isNaN(Date.parse(e.at)), "has a time");
  assert.ok(e.what && !/\b(POA|POD|POS)\b/.test(e.what), "plain words");
  return r;
}

test("every rule the write actions enforce in code produces one held-back entry with its rule", async () => {
  const { site, P } = await started();
  const sectors = (await mission.getMission(P)).sectors.map((s) => s.sector);
  const [s1, s2, s3] = sectors;

  // Thoroughness outside the four presets, and the effort without a sweep width.
  await rovo.createAssignment({ projectKey: P, sector: s1 }, CTX);
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s1, pod: 65 }, CTX), { action: "record-search-result", rule: RULES.thoroughness });
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s1, spacingM: 20 }, CTX), { action: "record-search-result", rule: RULES.effort });
  // Asking for certainty that nobody is there: the same refusal, named for what was asked.
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s1, pod: 100 }, CTX), { action: "record-search-result", rule: RULES.neverEmpty });
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s1, pod: "empty" }, CTX), { action: "record-search-result", rule: RULES.neverEmpty });
  // A team already out; no team sent; already recorded as searched; not the open assignment.
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: s1 }, CTX), { action: "create-assignment", rule: RULES.teamOut });
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s2, pod: 70 }, CTX), { action: "record-search-result", rule: RULES.noTeam });
  const first = await rovo.recordSearchResult({ projectKey: P, sector: s1, pod: 70 }, CTX);
  assert.equal(first.recorded, true);
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: s1, pod: 70 }, CTX), { action: "record-search-result", rule: RULES.alreadySearched });
  const again = await rovo.createAssignment({ projectKey: P, sector: s1 }, CTX);
  assert.equal(again.created, true);
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector: first.issueKey, pod: 70 }, CTX), { action: "record-search-result", rule: RULES.notOpen });
  // A verification search of a sector nobody has searched; a sector not on the map.
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: s3, verify: true }, CTX), { action: "create-assignment", rule: RULES.noSearch });
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX), { action: "create-assignment", rule: RULES.sector });
  // An assignee that is not an account id.
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: s3, assignee: "Alana Grant" }, CTX), { action: "create-assignment", rule: RULES.assignee });
  // A decision outside the three; a detection that is not part of this search.
  await expectHeld(site, () => rovo.recordDecision({ projectKey: P, detection: "R-99", decision: "unsure" }, CTX), { action: "record-decision", rule: RULES.notThisMission });
  const report = await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove on the trail" }, CTX);
  assert.equal(report.created, true);
  await expectHeld(site, () => rovo.recordDecision({ projectKey: P, detection: report.id, decision: "maybe" }, CTX), { action: "record-decision", rule: RULES.decision });
  // A report outside the mapped area; a find with no place.
  await expectHeld(site, () => rovo.reportSighting({ projectKey: P, kind: "clue", lat: 10, lon: 10, note: "Far away" }, CTX), { action: "report-sighting", rule: RULES.outside });
  await expectHeld(site, () => rovo.markPersonFound({ projectKey: P }, CTX), { action: "mark-person-found", rule: RULES.where });

  // The search has ended: no new assignment, report or second find.
  const found = await rovo.markPersonFound({ projectKey: P, sector: s2 }, CTX);
  assert.equal(found.recorded, true);
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: s3 }, CTX), { action: "create-assignment", rule: RULES.ended });
  await expectHeld(site, () => rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "Another glove" }, CTX), { action: "report-sighting", rule: RULES.ended });
  await expectHeld(site, () => rovo.markPersonFound({ projectKey: P, sector: s3 }, CTX), { action: "mark-person-found", rule: RULES.alreadyFound });

  const m = await mission.getMission(P);
  assert.equal(m.agentLog.heldBack.length, held(site).length);
  for (const e of m.agentLog.heldBack) assert.doesNotMatch(JSON.stringify(e), CLEAR);
});

test("permission rules: a user who may not change the mission, or may not assign others, is held back", async () => {
  const { site, P } = await started();
  const sector = (await mission.getMission(P)).sectors[0].sector;
  site.users["5b10ac8d82e05b22cc7d4ef5"] = { displayName: "Alana Grant", accountType: "atlassian", active: true };
  site.permissions.ASSIGN_ISSUES = false;
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector, assignee: "5b10ac8d82e05b22cc7d4ef5" }, CTX), { action: "create-assignment", rule: RULES.assignOthers });
  site.permissions.CREATE_ISSUES = false;
  await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector }, CTX), { action: "create-assignment", rule: RULES.permission });
  await expectHeld(site, () => rovo.recordSearchResult({ projectKey: P, sector, pod: 70 }, CTX), { action: "record-search-result", rule: RULES.permission });
});

test("a write with no signed-in person to approve it is held back, with nobody named", async () => {
  const { site, P } = await started();
  api.asUser = () => {
    throw new Error("asUser() is not available: no user context");
  };
  const r = await expectHeld(site, () => rovo.createAssignment({ projectKey: P, sector: "B2" }, {}), { action: "create-assignment", rule: RULES.approve, by: null });
  assert.equal(r.noUserContext, true);
  // A read is never listed: it is not a write.
  await rovo.getSituation({ projectKey: P }, {});
  assert.equal(held(site).length, 1);
});

test("refusals that are not one of Sightline's rules are not listed: no project access, no mission, and reads", async () => {
  const site = fresh();
  const P = site.projectKey;
  assert.match((await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX)).error, /No mission is running/);
  await mission.startLive(P, ME, LIVE);
  assert.ok((await rovo.whatIf({ projectKey: P, sector: "Z9", pod: 70 }, CTX)).error, "a read refused");
  site.permissions.BROWSE_PROJECTS = false;
  assert.match((await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX)).error, /do not have access/);
  assert.equal(site.store.has(heldBackKey(P)), false, "nothing stored for a project the user cannot see");
  assert.equal(ruleFor("Jira 500: something broke"), null);
  assert.equal(ruleFor("Sector B2 is being assigned by someone else right now. Refresh to see it."), null);
});

test("approved writes and held-back writes are counted separately in the Agent log", async () => {
  const { site, P } = await started();
  const [a, b] = (await mission.getMission(P)).sectors.map((s) => s.sector);
  assert.equal((await rovo.createAssignment({ projectKey: P, sector: a }, CTX)).created, true);
  assert.equal((await rovo.createAssignment({ projectKey: P, sector: b }, CTX)).created, true);
  await rovo.recordSearchResult({ projectKey: P, sector: a, pod: 65 }, CTX);
  // A write made in the page is neither.
  const log = (await mission.getMission(P)).agentLog;
  assert.equal(log.viaRovo, 2);
  assert.equal(log.entries.length, 2);
  assert.equal(log.heldBack.length, 1);
  assert.ok(log.entries.every((e) => !e.rule), "held-back entries are not mixed into the writes");
  assert.deepEqual(Object.keys(log.heldBack[0]).sort(), ["action", "at", "by", "rule", "what"]);
  assert.equal(log.heldBack[0].what, "Record a search result");
  assert.equal(held(site).length, 1);
});

test("held-back entries from before the mission started are not shown, and a reset removes them", async () => {
  const site = fresh();
  const P = site.projectKey;
  site.store.set(heldBackKey(P), { heldBack: [{ at: "2000-01-01T00:00:00.000Z", by: ME, action: "create-assignment", what: "Assign a team", rule: RULES.ended }] });
  await mission.startLive(P, ME, LIVE);
  assert.deepEqual((await mission.getMission(P)).agentLog.heldBack, []);
  await rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX);
  assert.equal((await mission.getMission(P)).agentLog.heldBack.length, 1);
  await mission.resetMission(P, ME);
  assert.equal(site.store.has(heldBackKey(P)), false);
});

test("the held-back list stays within the Agent log's cap", async () => {
  const { site, P } = await started();
  for (let i = 0; i < HELD_BACK_CAP + 5; i++) await recordHeldBack(P, { action: "create-assignment", rule: RULES.sector, by: ME });
  await rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX);
  assert.equal(held(site).length, HELD_BACK_CAP);
  assert.equal((await readHeldBack(P)).length, HELD_BACK_CAP);
  assert.equal((await mission.getMission(P)).agentLog.heldBack.length, HELD_BACK_CAP);
  assert.equal(HELD_BACK_CAP, 100, "the same cap as the Agent log's rows");
});

test("a logging failure never breaks or holds up the action: same answer, and the page still loads", async () => {
  const { site, P } = await started();
  const key = heldBackKey(P);
  const refusedAnswer = (await rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX)).error;
  const realGet = kvs.get;
  const realSet = kvs.set;
  try {
    // Storage refuses the write.
    kvs.set = async (k, v, o) => {
      if (k === key) throw new Error("storage down");
      return realSet(k, v, o);
    };
    assert.equal((await rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX)).error, refusedAnswer);
    // Storage never answers: the action still returns, after at most about a second.
    kvs.get = (k) => (k === key ? new Promise(() => {}) : realGet(k));
    const t0 = Date.now();
    assert.equal((await rovo.createAssignment({ projectKey: P, sector: "Z9" }, CTX)).error, refusedAnswer);
    assert.ok(Date.now() - t0 < 3000, "gave up waiting");
    // Recording never throws, whatever it is given.
    await recordHeldBack(null, { action: "x", rule: "y" });
    await recordHeldBack(P, { action: "create-assignment", rule: null });
    // Reading storage that fails gives an empty list, so getMission still works.
    kvs.get = async (k) => {
      if (k === key) throw new Error("storage down");
      return realGet(k);
    };
    assert.deepEqual(await readHeldBack(P), []);
    assert.equal((await mission.getMission(P)).started, true);
  } finally {
    kvs.get = realGet;
    kvs.set = realSet;
  }
  // An approved write still goes through normally.
  assert.equal((await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX)).created, true);
  assert.equal(held(site).length, 1, "only the first refusal was stored");
});

test("rule wording: few plain words, and never says an area is empty", () => {
  for (const rule of Object.values(RULES)) {
    assert.doesNotMatch(rule, CLEAR);
    assert.doesNotMatch(rule, /\b(POA|POD|POS)\b/);
    assert.ok(rule === RULES.neverEmpty || rule.split(/\s+/).length <= 8, rule);
  }
  assert.equal(RULES.neverEmpty, "Sightline reports how well an area was searched, never that nobody is there");
  assert.equal(RULES.approve, "Needs a person to approve");
  assert.equal(RULES.ended, "The search has ended");
});
