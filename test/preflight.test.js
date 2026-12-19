/** The start screen's pre-flight check: one plain fix per problem, and Start is blocked only when starting would fail. */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import { preflight } from "../src/backend/preflight.js";

const byId = (r) => Object.fromEntries(r.checks.map((c) => [c.id, c]));

test("a project where everything works passes every check", async () => {
  install("PFA");
  const r = await preflight("PFA", "user-1");
  assert.equal(r.ok, true);
  assert.ok(r.checks.length >= 5);
  for (const c of r.checks) {
    assert.equal(c.ok, true, c.id);
    assert.equal(c.fix, null, c.id);
  }
  assert.deepEqual(Object.keys(byId(r)).sort(), ["assign", "browse", "create", "delete", "doneStatus", "edit", "issueType", "transition"]);
});

test("missing Transition issues blocks starting and says who to ask", async () => {
  const site = install("PFT");
  site.permissions.TRANSITION_ISSUES = false;
  const r = await preflight("PFT", "user-1");
  assert.equal(r.ok, false);
  const t = byId(r).transition;
  assert.equal(t.ok, false);
  assert.equal(t.blocking, true);
  assert.match(t.fix, /Transition issues permission/);
  assert.equal(byId(r).create.ok, true);
});

test("missing Delete issues only warns", async () => {
  const site = install("PFD");
  site.permissions.DELETE_ISSUES = false;
  const r = await preflight("PFD", "user-1");
  assert.equal(r.ok, true);
  assert.equal(byId(r).delete.ok, false);
  assert.match(byId(r).delete.fix, /Delete issues/);
});

test("a workflow with no Done-category status warns without blocking", async () => {
  const site = install("PFS");
  site.projectStatuses = [
    { id: "10001", name: "Task", subtask: false, statuses: [{ id: "1", name: "To Do", statusCategory: { key: "new" } }] },
  ];
  const r = await preflight("PFS", "user-1");
  assert.equal(r.ok, true);
  const d = byId(r).doneStatus;
  assert.equal(d.ok, false);
  assert.equal(d.blocking, false);
  assert.match(d.fix, /Done category/);
  for (const c of r.checks) assert.doesNotMatch(`${c.label} ${c.fix ?? ""}`, /\bclear(ed)?\b/i);
});

test("the user's consent prompt is passed through untouched", async () => {
  const site = install("PFC");
  site.consentNeeded = true;
  await assert.rejects(preflight("PFC", "user-1"), (e) => e.name === "NEEDS_AUTHENTICATION_ERR");
});
