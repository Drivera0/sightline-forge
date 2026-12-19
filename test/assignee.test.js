/**
 * create-assignment through Rovo: who the issue goes to. The accountId alone decides. A value that is
 * not an account id is refused (nothing created) instead of silently assigning the requester, and
 * assigneeName, shown on Rovo's approval card, must match the account's real display name.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const ALANA = "60ad2d1f0c9e4b0071a1b2c3";
const CTX = { accountId: ME };
const LIVE = { name: "Assignee search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
let n = 0;
const fresh = async () => {
  const site = install(`AS${String.fromCharCode(65 + (n++ % 26))}`);
  site.users = { [ALANA]: { displayName: "Alana Grant" }, [ME]: { displayName: "Sam Lead" } };
  await mission.startLive(site.projectKey, ME, LIVE);
  return site;
};
const created = (site) => [...site.issues.keys()].length;
const noAssignmentIssue = (site) => assert.equal([...site.issues.values()].filter((i) => i.labels.includes("sightline-assignment")).length, 0);

test("a name passed as assignee is refused, nothing is created, and the agent is told to use get-available-searchers", async () => {
  const site = await fresh();
  const before = created(site);
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assignee: "Alana Grant" }, CTX);
  assert.match(r.error, /not a Jira account id/);
  assert.match(r.error, /get-available-searchers/);
  assert.match(r.error, /accountId/);
  assert.equal(created(site), before);
  noAssignmentIssue(site);
});

test("no assignee: the requester is assigned and the result says so", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2" }, CTX);
  assert.equal(r.error, undefined, r.error);
  assert.equal(site.issues.get(r.issueKey).assignee, ME);
  assert.equal(r.assignedTo, "you");
  assert.match(r.message, /Assigned to you/);
});

test("accountId with the matching assigneeName assigns that person, and the result names them", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assignee: ALANA, assigneeName: "alana  grant" }, CTX);
  assert.equal(r.error, undefined, r.error);
  assert.equal(site.issues.get(r.issueKey).assignee, ALANA);
  assert.equal(r.assignedTo, "Alana Grant");
  assert.equal(r.assigneeAccountId, ALANA);
  assert.match(r.message, /Assigned to Alana Grant/);
});

test("accountId alone (no name) still works; the accountId decides who is assigned", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assignee: ALANA }, CTX);
  assert.equal(r.error, undefined, r.error);
  assert.equal(site.issues.get(r.issueKey).assignee, ALANA);
});

test("an assigneeName that is not the account's real name is refused and nothing is created", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assignee: ALANA, assigneeName: "Ben Ortiz" }, CTX);
  assert.match(r.error, /belongs to Alana Grant, not Ben Ortiz/);
  noAssignmentIssue(site);
});

test("an account id Jira does not know is refused before anything is created", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assignee: "5b10ac8d82e05b22cc7d4ef5" }, CTX);
  assert.match(r.error, /no user with account id/);
  noAssignmentIssue(site);
});

test("an assigneeName without an account id is refused rather than assigning the requester", async () => {
  const site = await fresh();
  const r = await rovo.createAssignment({ projectKey: site.projectKey, sector: "B2", assigneeName: "Alana Grant" }, CTX);
  assert.match(r.error, /without an account id/);
  noAssignmentIssue(site);
});

test("the manifest gives create-assignment an optional assigneeName input and tells the agent to pass it", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  const block = text.split("\n    - key: create-assignment\n")[1].split("\n    - key: ")[0];
  assert.match(block, /\n        assigneeName:\n          title: Assignee name\n          type: string\n          required: false\n/);
  assert.match(text, /as assignee and\s+their name exactly as listed as assigneeName/);
});
