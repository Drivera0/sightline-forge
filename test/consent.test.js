/** A user who has never allowed the app gets a plain instruction from the agent, not a raw error. */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";

test("an agent action before the user has allowed access says how to allow it", async () => {
  const site = install("CNS");
  await mission.startTraining("CNS", "user-1");
  site.consentNeeded = true;
  const r = await rovo.getSituation({ projectKey: "CNS" }, { accountId: "user-2" });
  assert.equal(r.needsConsent, true);
  assert.match(r.error, /Allow access/);
  site.consentNeeded = false;
  const ok = await rovo.getSituation({ projectKey: "CNS" }, { accountId: "user-2" });
  assert.equal(ok.error, undefined);
});

test("a write needs Transition issues as well as Create issues, and reading does not", async () => {
  const site = install("TRN");
  await mission.startTraining("TRN", "user-1");
  site.permissions.TRANSITION_ISSUES = false;
  const w = await rovo.recordDecision({ projectKey: "TRN", detection: "D-22", decision: "unsure" }, { accountId: "user-3" });
  assert.match(w.error, /Transition issues/);
  const r = await rovo.getSituation({ projectKey: "TRN" }, { accountId: "user-3" });
  assert.equal(r.error, undefined);
});
