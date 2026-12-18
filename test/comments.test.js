/**
 * Comments are posted as the person who acted (asUser) when Forge allows it, and as the app when it
 * does not. The comment text names the person either way.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`C${String.fromCharCode(65 + (n++ % 26))}`);

/** Start a training mission, decide its first detection, and return who posted the decision comment. */
async function decideFirst(site) {
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const [d] = (await mission.getMission(P)).detections;
  const before = site.issues.get(d.issueKey).comments.length;
  await mission.decide(P, d.issueKey, "dismissed", ME);
  const comments = site.issues.get(d.issueKey).comments;
  assert.equal(comments.length, before + 1, "exactly one decision comment");
  assert.match(comments.at(-1), /Sightline decision/);
  assert.match(comments.at(-1), new RegExp(ME), "the comment names the person");
  return site.commentsBy.filter(([key]) => key === d.issueKey).at(-1)[1];
}

test("a decision comment is posted as the user when possible", async () => {
  const site = fresh();
  assert.equal(await decideFirst(site), "user");
});

test("without the user's consent the decision comment falls back to the app", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const [d] = (await mission.getMission(P)).detections;
  site.consentNeeded = true;
  await mission.decide(P, d.issueKey, "dismissed", ME);
  const comments = site.issues.get(d.issueKey).comments;
  assert.match(comments.at(-1), /Sightline decision/);
  assert.match(comments.at(-1), new RegExp(ME));
  assert.deepEqual(site.commentsBy.at(-1), [d.issueKey, "app"]);
});

test("a 403 for the user falls back to the app", async () => {
  const site = fresh();
  site.userCommentStatus = 403;
  assert.equal(await decideFirst(site), "app");
});

test("a 401 for the user falls back to the app", async () => {
  const site = fresh();
  site.userCommentStatus = 401;
  assert.equal(await decideFirst(site), "app");
});

test("with no user context at all (asUser throws) the comment is posted as the app", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const [d] = (await mission.getMission(P)).detections;
  const api = (await import("@forge/api")).default;
  const asUser = api.asUser;
  api.asUser = () => {
    throw new Error("asUser is not available in this context");
  };
  try {
    await mission.decide(P, d.issueKey, "confirmed", ME);
  } finally {
    api.asUser = asUser;
  }
  assert.deepEqual(site.commentsBy.at(-1), [d.issueKey, "app"]);
});
