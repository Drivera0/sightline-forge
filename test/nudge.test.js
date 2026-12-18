/**
 * The hourly reminder for overdue teams (src/backend/nudge.js): one comment per overdue assignment per
 * 3-hour window, nothing for a team with a recorded result, nothing once the person is found.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { nudgeOverdue } from "../src/backend/nudge.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`N${String.fromCharCode(65 + (n++ % 26))}`);

/** Start a training mission, send a team to the top sector, and backdate it by `hoursAgo`. */
async function teamOut(site, hoursAgo) {
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const sector = m.recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  const key = `m:${P}:asg:${sector}`;
  site.store.set(key, { ...site.store.get(key), createdAt: new Date(Date.now() - hoursAgo * 3600e3).toISOString() });
  return { P, sector, issueKey };
}

const reminders = (site, issueKey) => site.issues.get(issueKey).comments.filter((c) => c.includes("no search result recorded"));

test("an overdue team gets one reminder, and a second run within 3 hours posts nothing", async () => {
  const site = fresh();
  const { sector, issueKey } = await teamOut(site, 4);
  const first = await nudgeOverdue();
  assert.equal(first.filter((s) => s.posted).length, 1);
  assert.equal(first[0].issueKey, issueKey);
  assert.equal(first[0].hours, 4);
  const posted = reminders(site, issueKey);
  assert.equal(posted.length, 1);
  assert.ok(posted[0].includes(`team out on ${sector} for 4 hours`));
  assert.ok(posted[0].includes("record the result with the POD"));
  assert.ok(!/clear/i.test(posted[0]));

  const second = await nudgeOverdue(Date.now() + 2 * 3600e3);
  assert.equal(second.filter((s) => s.posted).length, 0);
  assert.equal(reminders(site, issueKey).length, 1);

  // After the window, the team still out gets a fresh reminder.
  const third = await nudgeOverdue(Date.now() + 3.5 * 3600e3);
  assert.equal(third.filter((s) => s.posted).length, 1);
  assert.equal(reminders(site, issueKey).length, 2);
});

test("a team out less than 3 hours gets nothing", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site, 1);
  assert.deepEqual(await nudgeOverdue(), []);
  assert.equal(reminders(site, issueKey).length, 0);
});

test("a team with a recorded result gets nothing", async () => {
  const site = fresh();
  const { P, issueKey } = await teamOut(site, 5);
  await mission.completeAssignment(P, issueKey, 0.7, ME);
  assert.deepEqual(await nudgeOverdue(), []);
  assert.equal(reminders(site, issueKey).length, 0);
});

test("after the person is found, nothing is posted", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site, 5);
  await mission.markFound(P, { sector }, ME);
  assert.deepEqual(await nudgeOverdue(), []);
  assert.equal(reminders(site, issueKey).length, 0);
});
