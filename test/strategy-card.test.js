/** The summary numbers behind the "Does re-ranking help?" card. */
import test from "node:test";
import assert from "node:assert/strict";
import { buildScenario } from "../src/lib/scenario.js";
import { compareStrategies, teamsToReach, STRATEGY_NAMES } from "../src/lib/strategy.js";
import training from "../src/data/training-mission.js";

const scn = buildScenario({ name: "card", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });

test("compareStrategies defaults to 16 teams at POD 0.6", () => {
  const r = compareStrategies(scn);
  assert.equal(r.teams, 16);
  assert.equal(r.teamPod, 0.6);
  for (const k of STRATEGY_NAMES) assert.equal(r.curves[k].length, 16, k);
  assert.deepEqual(Object.keys(r.after).map(Number), [4, 8, 16]);
});

test("summary fields agree with the curves", () => {
  const r = compareStrategies(scn);
  // 10% of the probability is outside the map in a built scenario.
  assert.ok(Math.abs(r.ceiling - 0.9) < 1e-9);
  for (const k of STRATEGY_NAMES) {
    const c = r.curves[k];
    for (let i = 1; i < c.length; i++) assert.ok(c[i] >= c[i - 1] - 1e-12, `${k} never goes down`);
    assert.ok(c.at(-1) <= r.ceiling + 1e-12, `${k} stays under the ceiling`);
    for (const n of [4, 8, 16]) assert.equal(r.after[n][k], c[n - 1], `${k} after ${n}`);
    const h = r.teamsToHalf[k];
    if (h === null) assert.ok(c.every((x) => x < 0.5), `${k} never reaches 50%`);
    else {
      assert.ok(c[h - 1] >= 0.5 - 1e-12, `${k} reaches 50% at ${h}`);
      if (h > 1) assert.ok(c[h - 2] < 0.5, `${k} not before ${h}`);
    }
  }
});

test("Sightline reaches 50% no later than the fixed plans", () => {
  const r = compareStrategies(scn, { teams: scn.sectorsPerSide ** 2 });
  const s = r.teamsToHalf.sightline;
  assert.notEqual(s, null);
  for (const k of ["static", "sweep"]) {
    const other = r.teamsToHalf[k];
    assert.ok(other === null || s <= other, `sightline ${s} vs ${k} ${other}`);
    for (const n of [4, 8, 16]) assert.ok(r.after[n].sightline >= r.after[n][k] - 1e-12, `${k} after ${n}`);
  }
});

test("fewer teams than a checkpoint leaves that checkpoint out", () => {
  const r = compareStrategies(scn, { teams: 6 });
  assert.deepEqual(Object.keys(r.after).map(Number), [4]);
  assert.equal(r.curves.sightline.length, 6);
});

test("teamsToReach", () => {
  assert.equal(teamsToReach([0.1, 0.4, 0.5, 0.7]), 3);
  assert.equal(teamsToReach([0.1, 0.2]), null);
  assert.equal(teamsToReach([0.6]), 1);
});

test("works on the bundled training mission", () => {
  const r = compareStrategies({ ...training });
  assert.equal(r.curves.sightline.length, 16);
  assert.ok(r.ceiling > 0 && r.ceiling <= 1);
  for (let n = 0; n < 16; n++) assert.ok(r.curves.sightline[n] >= r.curves.sweep[n] - 1e-12);
});

test("the page's strategyCheck answers for a running mission and creates nothing", async () => {
  const { install } = await import("./helpers/fake-forge.js");
  const mission = await import("../src/backend/mission.js");
  const site = install("STC");
  await mission.startLive("STC", "user-1", { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const before = site.issues.size;
  const r = await mission.strategyCheck("STC");
  assert.equal(r.started, true);
  assert.ok(r.curves.sightline.length === 25, "one team per sector of the 5 x 5 grid");
  assert.match(r.note, /not field evidence/);
  assert.equal(site.issues.size, before);
});
