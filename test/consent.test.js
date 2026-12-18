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
