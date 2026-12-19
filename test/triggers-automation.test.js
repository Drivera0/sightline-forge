/**
 * The issue-updated trigger as Jira may really deliver it (with or without the issue's status in the
 * payload), and the Jira automation actions when there is no signed-in user to check access for.
 * Runs against the in-memory fakes in test/helpers/fake-forge.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import api from "@forge/api";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { onIssueUpdated, getNextSteps, getSituation } from "../src/index.js";
import { NO_USER_TEXT } from "../src/rovo.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`G${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const CLEAR = /\bclear(ed)?\b/i;

async function teamOut(site) {
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { P, sector, issueKey };
}
const returned = async (P, sector) => (await mission.getMission(P)).sectors.find((s) => s.sector === sector).assignment?.returned === true;
const statusItem = { field: "status", fieldtype: "jira", from: "3", fromString: "In Progress", to: "10002", toString: "Done" };

test("board drag: a payload that carries the issue's status marks the team back", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.issues.get(issueKey).status = "done";
  const calls = site.calls.length;
  const r = await onIssueUpdated({
    issue: { key: issueKey, fields: { project: { key: P }, status: { name: "Done", statusCategory: { key: "done" } } } },
    changelog: { items: [statusItem] },
  });
  assert.equal(r.handled, true);
  assert.equal(r.sector, sector);
  assert.ok(Array.isArray(r.proposed) && r.proposed.length >= 1, "the status comment carries a proposal");
  assert.equal(await returned(P, sector), true);
  assert.equal(site.calls.slice(calls).some((c) => c.endsWith("?fields=status")), false, "no extra status fetch");
  const reply = site.issues.get(issueKey).comments.at(-1);
  assert.match(reply, /marked as back/);
  assert.doesNotMatch(reply, CLEAR);
});

test("board drag: a payload with only a changelog status item reads the status from Jira", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.issues.get(issueKey).status = "done"; // what Jira now holds after the drag
  const r = await onIssueUpdated({ issue: { key: issueKey, fields: { project: { key: P } } }, changelog: { items: [statusItem] } });
  assert.equal(r.handled, true);
  assert.equal(r.sector, sector);
  assert.ok(site.calls.includes(`GET /rest/api/3/issue/${issueKey}?fields=status`), "status fetched as the app");
  assert.equal(await returned(P, sector), true);

  // Dragged back to in progress: the fetched category is not done, so nothing happens.
  const site2 = fresh();
  const t2 = await teamOut(site2);
  const r2 = await onIssueUpdated({ issue: { key: t2.issueKey }, changelog: { items: [{ ...statusItem, toString: "In Progress" }] } });
  assert.deepEqual(r2, { handled: false });
  assert.equal(await returned(t2.P, t2.sector), false);
});

test("an update that is not a status change is ignored, even if the payload carries a done status", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.issues.get(issueKey).status = "done";
  const calls = site.calls.length;
  const nComments = site.issues.get(issueKey).comments.length;
  const labelsOnly = { field: "labels", fieldtype: "jira", fromString: "", toString: "night-shift" };
  const r1 = await onIssueUpdated({ issue: { key: issueKey, fields: { project: { key: P } } }, changelog: { items: [labelsOnly] } });
  const r2 = await onIssueUpdated({
    issue: { key: issueKey, fields: { project: { key: P }, status: { statusCategory: { key: "done" } } } },
    changelog: { items: [labelsOnly] },
  });
  const r3 = await onIssueUpdated({ issue: { key: issueKey, fields: { project: { key: P } } } });
  for (const r of [r1, r2, r3]) assert.deepEqual(r, { handled: false, why: "not a status change" });
  assert.equal(site.calls.length, calls, "no Jira calls");
  assert.equal(site.issues.get(issueKey).comments.length, nComments);
  assert.equal(await returned(P, sector), false);
  assert.deepEqual(await onIssueUpdated({}), { handled: false, why: "no issue" });
});

test("automation action with no signed-in user: a clear error, not a crash, and nothing is read", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  api.asUser = () => {
    throw new Error("asUser() is not available: no user context");
  };
  for (const action of [getNextSteps, getSituation]) {
    const r = await action({ projectKey: P }, { installContext: "ari:cloud:jira::site/1" });
    assert.deepEqual(r, { error: NO_USER_TEXT(P), noUserContext: true });
    assert.match(r.error, /without a signed-in user/);
    assert.match(r.error, /Nothing was read or changed/);
  }
  // asUser exists but the request fails without a user: the same message.
  api.asUser = () => ({ requestJira: async () => Promise.reject(new Error("Forge: no user token")) });
  assert.equal((await getNextSteps({ projectKey: P }, {})).noUserContext, true);
  assert.equal((await getNextSteps({ projectKey: P })).noUserContext, true, "no context at all");
});

test("automation action: a real permission refusal keeps its own message", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  site.permissions.BROWSE_PROJECTS = false;
  const r = await getNextSteps({ projectKey: P }, {});
  assert.equal(r.noUserContext, undefined);
  assert.match(r.error, /You do not have access to project/);
  site.permissions.BROWSE_PROJECTS = true;
  const ok = await getNextSteps({ projectKey: P }, { accountId: "user-9" });
  assert.equal(ok.error, undefined);
});
