/**
 * Found on a live site on Dec 21, 2026: "Reset mission" said it was done but left 7 of 40 practice
 * issues in the project, because Jira was briefly busy and a check that failed read as "not ours".
 */
import test from "node:test";
import assert from "node:assert/strict";
import api from "@forge/api";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as jira from "../src/backend/jira.js";

const P = "SAR";
const ME = "u1";

/** Jira answers `status` to the requests `match` picks. `match` is asked on every try. */
function busy(match, status = 429) {
  const real = api.asApp;
  api.asApp = () => ({
    requestJira: async (route, options = {}) => {
      const path = route.value ?? String(route);
      const method = options.method ?? "GET";
      if (match(method, path)) return { status, ok: false, headers: { get: () => null }, text: async () => JSON.stringify({ errorMessages: ["busy"] }) };
      return real().requestJira(route, options);
    },
  });
  return () => {
    api.asApp = real;
  };
}
/** Picks the first try only of every request `match` picks. */
const firstTry = (match) => {
  const seen = new Set();
  return (method, path) => {
    const id = `${method} ${path}`;
    if (!match(method, path) || seen.has(id)) return false;
    seen.add(id);
    return true;
  };
};

test("Reset deletes every practice issue even when Jira is busy on the first try", async () => {
  for (const status of [429, 503]) {
    const site = install(P);
    await mission.startTraining(P, ME);
    const before = site.issues.size;
    const undo = busy(firstTry((m, p) => m === "DELETE" || p.includes("/properties/")), status);
    const r = await mission.resetMission(P, ME).finally(undo);
    assert.equal(site.issues.size, 0, `nothing is left behind after a ${status}`);
    assert.equal(r.deleted, before);
    assert.deepEqual(r.failed, []);
  }
});

test("an issue Reset could not check is kept and reported, never passed over in silence", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const [key] = [...site.issues.keys()];
  const undo = busy((m, p) => p.includes(`/issue/${key}/properties/`));
  const r = await mission.resetMission(P, ME).finally(undo);
  assert.deepEqual([...site.issues.keys()], [key]);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0], new RegExp(`^${key}: Jira 429`));
});

test("creating an issue is repeated after a 429 but not after a 503, which may have created it", async () => {
  const make = () => jira.createIssue({ projectKey: P, issueTypeId: "10001", summary: "s", labels: [] });
  const isCreate = (m, p) => m === "POST" && p === "/rest/api/3/issue";
  const site = install(P);
  let undo = busy(firstTry(isCreate), 429);
  await make().finally(undo);
  assert.equal(site.issues.size, 1);
  undo = busy(firstTry(isCreate), 503);
  await assert.rejects(make().finally(undo), /Jira 503/);
  assert.equal(site.issues.size, 1);
});

test("the after-action report's title carries the same day as its text", async () => {
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", undefined]) {
    const site = install(P);
    await mission.startTraining(P, ME);
    const { issueKey } = await mission.createAfterActionReport(P, ME, undefined, zone);
    const title = site.issues.get(issueKey).summary;
    const day = /\((\d{1,2} \w+ \d{4})\)$/.exec(title)?.[1];
    assert.ok(day, title);
    assert.ok(site.text(issueKey).includes(day), `${zone}: ${day} is the day in the report`);
  }
});
