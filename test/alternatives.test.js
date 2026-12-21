/**
 * The agent quotes alternatives; it must be given them. On Dec 21, 2026 Rovo answered "Assign a team to
 * C2" after get-next-steps, which returned no alternatives, and made up two with wrong numbers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";

console.error = () => {};
console.warn = () => {};

test("get-next-steps gives the same two alternatives as propose-assignment, never a sector with a team out", async () => {
  install("AL");
  await mission.startTraining("AL", "user-1");
  const first = (await mission.proposal("AL")).proposedSector;
  await mission.createAssignment("AL", first, "user-1");
  const p = await mission.proposal("AL");
  const step = (await mission.nextSteps("AL")).steps.find((x) => x.what.startsWith("Next sector to search"));
  assert.equal(step.sector, p.proposedSector);
  assert.equal(step.alternatives.length, 2);
  assert.deepEqual(step.alternatives, p.alternatives);
  assert.ok(!step.alternatives.some((a) => a.sector === first || a.sector === step.sector));
  assert.ok(step.alternatives.every((a) => /\d/.test(a.reason)), "each comes with its numbers");
});

test("the agent's instructions allow only alternatives an action returned", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(text, /Give alternatives only from the alternatives field of propose-assignment or get-next-steps/);
  assert.doesNotMatch(text, /Mention up to two alternatives/);
});
