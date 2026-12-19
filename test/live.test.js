/**
 * Live updates (src/backend/live.js): every write path tells the project's open pages that the
 * mission changed, the message carries no mission data, and a failure never breaks the write.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install, liveUpdates, fakeRealtime } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { handler } from "../src/resolvers/index.js";
import { announce, subscribeToken, channelOf, useTransport } from "../src/backend/live.js";

const ME = "user-1";
const LIVE = { name: "Live test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const page = (P) => ({ context: { accountId: ME, extension: { project: { key: P } } } });
const invoke = (name, P, payload = {}) => handler({ call: { functionKey: name, payload }, context: page(P).context });

test("a page write, an agent write and a read: only the writes tell the open pages, and with no mission data", async () => {
  const site = install("LIV");
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  liveUpdates.length = 0;

  const read = await invoke("getMission", P);
  assert.equal(read.ok, true);
  assert.equal(liveUpdates.length, 0, "a read announces nothing");

  const a = await rovo.createAssignment({ projectKey: P, sector: "B2" }, { accountId: ME });
  assert.ok(a.issueKey, JSON.stringify(a));
  assert.equal(liveUpdates.length, 1);
  assert.equal(liveUpdates[0].channel, channelOf(P));
  assert.deepEqual(liveUpdates[0].claims, { projectKey: P });
  assert.deepEqual(Object.keys(liveUpdates[0].payload).sort(), ["at", "what"], "only what kind of change and when");

  // A read action of the agent, and a write a rule refuses, announce nothing.
  await rovo.getSituation({ projectKey: P }, { accountId: ME });
  await rovo.recallTeams({ projectKey: P }, { accountId: ME });
  assert.equal(liveUpdates.length, 1);

  const found = await invoke("markFound", P, { sector: "B2" });
  assert.equal(found.ok, true, found.error);
  assert.equal(liveUpdates.length, 2);
  assert.equal(liveUpdates[1].payload.what, "page");
});

test("the subscribe token is for this project's channel only, and subscribe-only", async () => {
  install("LIV2");
  const t = await subscribeToken("LIV2");
  assert.equal(t.channel, "sightline-mission-LIV2");
  assert.deepEqual(JSON.parse(t.token), { channel: "sightline-mission-LIV2", claims: { projectKey: "LIV2" }, permissions: ["subscribe"] });
  // The fake platform refuses a publish with that token, as the real one does.
  const r = await fakeRealtime.publishGlobal(t.channel, {}, { token: t.token });
  assert.ok(r.errors?.length);
});

test("a platform failure or a hang never breaks the write: announce answers false", async () => {
  install("LIV3");
  useTransport({ signRealtimeToken: async () => { throw new Error("realtime is down"); }, publishGlobal: async () => ({}) });
  assert.equal(await announce("LIV3"), false);
  useTransport({ signRealtimeToken: () => new Promise(() => {}), publishGlobal: async () => ({}) });
  const t0 = Date.now();
  assert.equal(await announce("LIV3"), false);
  assert.ok(Date.now() - t0 < 3000, "gives up after a moment");
  useTransport({ signRealtimeToken: async () => ({ token: null, errors: [{ message: "no" }] }), publishGlobal: async () => ({}) });
  assert.equal(await announce("LIV3"), false);
  await assert.rejects(() => subscribeToken("LIV3"), /Live updates are not available/);
  useTransport(fakeRealtime);
  assert.equal(await announce("LIV3"), true);
  assert.equal(await announce(null), false);
});
