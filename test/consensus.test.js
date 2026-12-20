/**
 * Consensus starting chances (the proportional consensus method) on a real mission: each planner rates every
 * sector 1-9, the ratings become shares and are averaged, and the map is recomputed from them with
 * every recorded search still applied.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { SAMPLE } from "../src/lib/sample-mission.js";
import { validateConsensus, gridLabels, buildScenario, validateMissionInput } from "../src/lib/scenario.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
// The sample mission now carries CalTopo segments; the grid cases use the same form without them.
const { segments: _segs, ...GRID_FORM } = SAMPLE.form;
const LABELS = gridLabels(5);
const flat = (v = 5) => Object.fromEntries(LABELS.map((l) => [l, v]));

test("ratings become shares that are averaged over planners and sum to 1", () => {
  const a = { planner: "Ana", scores: { ...flat(1), A1: 9 } };
  const b = { planner: "Ben", scores: flat(5) };
  const { planners, shares } = validateConsensus({ planners: [a, b] });
  assert.equal(planners.length, 2);
  const sum = Object.values(shares).reduce((x, y) => x + y, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  // Ana gives A1 9/33 (9 + 24 sectors at 1), Ben 1/25; the average.
  assert.ok(Math.abs(shares.A1 - (9 / 33 + 1 / 25) / 2) < 1e-9);
  assert.ok(shares.A1 > shares.B2);
});

test("bad ratings are refused with a readable reason", () => {
  assert.throws(() => validateConsensus({ planners: [] }), /at least one planner/);
  assert.throws(() => validateConsensus({ planners: [{ planner: "Ana", scores: { ...flat(), C3: 0 } }] }), /Ana: rate sector C3 from 1/);
  assert.throws(() => validateConsensus({ planners: [{ planner: "Ana", scores: { ...flat(), C3: 10 } }] }), /C3/);
  assert.throws(() => validateConsensus({ planners: [{ planner: "Ana", scores: flat() }, { planner: "ana", scores: flat() }] }), /different name/);
  assert.throws(() => validateConsensus({ planners: Array.from({ length: 9 }, (_, i) => ({ planner: `P${i}`, scores: flat() })) }), /at most 8/);
});

test("the prior holds each sector's share and still sums to the mapped mass", () => {
  const geo = validateMissionInput(GRID_FORM);
  const { planners, shares } = validateConsensus({ planners: [{ planner: "Ana", scores: { ...flat(2), E5: 9 } }] });
  const scn = buildScenario({ ...geo, consensus: { planners, shares } });
  const total = scn.prior.reduce((x, y) => x + y, 0);
  assert.ok(Math.abs(total - (1 - scn.params.outsidePrior)) < 1e-9);
  assert.equal(scn.params.consensus.planners, 1);
  // Sector E5 (bottom-right block of cells) holds its share of the mapped mass.
  const n = scn.grid.rows;
  let e5 = 0;
  for (let i = 0; i < scn.prior.length; i++) if (Math.floor(i / n) >= (4 * n) / 5 && i % n >= (4 * n) / 5) e5 += scn.prior[i];
  assert.ok(Math.abs(e5 - shares.E5 * (1 - scn.params.outsidePrior)) < 1e-9);
  // Without a consensus the prior is unchanged.
  assert.deepEqual(buildScenario(geo).prior, buildScenario({ ...geo }).prior);
});

test("setConsensus overrides the distance map, keeps recorded searches and is refused on training", async () => {
  const site = install("CNS");
  const P = site.projectKey;
  await mission.startLive(P, ME, GRID_FORM);
  const before = await mission.getMission(P);
  const top = [...before.sectors].sort((a, b) => b.poa - a.poa);
  // The last known point is inside the centre sector, so a fresh grid mission has one clear first sector.
  assert.equal(top[0].sector, "C3");
  assert.ok(top[0].poa - top[1].poa > 0.01, "no tie at the start of a grid mission");

  // A team searches A1 first; the search must still count after the consensus is set.
  const a = await mission.createAssignment(P, "A1", ME, "page");
  await mission.completeAssignment(P, a.issueKey, 0.7, ME, "page");

  const out = await mission.setConsensus(P, ME, { planners: [{ planner: "Ana", scores: { ...flat(3), B2: 9 } }, { planner: "Ben", scores: { ...flat(3), B2: 8, C3: 6 } }] });
  assert.equal(out.set, true);
  const after = await mission.getMission(P);
  const ranked = [...after.sectors].sort((x, y) => y.poa - x.poa);
  assert.equal(ranked[0].sector, "B2");
  assert.ok(ranked[0].poa - ranked[1].poa > 0.01, "no tie after the consensus");
  assert.equal(after.consensus.planners.length, 2);
  assert.equal(after.consensus.setBy, ME);
  const a1 = after.sectors.find((s) => s.sector === "A1");
  assert.ok(a1.coverage > 0.6, "A1's recorded search still counts");

  const rec = await mission.receipt(P, "B2");
  assert.match(JSON.stringify(rec), /consensus of 2 planners/);

  const t = install("CNT");
  await mission.startTraining(t.projectKey, ME);
  await assert.rejects(() => mission.setConsensus(t.projectKey, ME, { planners: [{ planner: "Ana", scores: flat() }] }), /training mission/);
});

test("consensus works on a CalTopo segment mission: segment names, shares and the receipt", async () => {
  const site = install("CNG");
  const P = site.projectKey;
  await mission.startLive(P, ME, SAMPLE.form);
  const m = await mission.getMission(P);
  const names = m.sectors.map((s) => s.sector);
  assert.ok(names.length >= 2 && !names.includes("A1"), "sectors are the named segments");
  const pick = names[names.length - 1];
  const scores = Object.fromEntries(names.map((n) => [n, n === pick ? 9 : 1]));
  await mission.setConsensus(P, ME, { planners: [{ planner: "Ana", scores }] });
  const after = await mission.getMission(P);
  const ranked = [...after.sectors].sort((x, y) => y.poa - x.poa);
  assert.equal(ranked[0].sector, pick);
  const sum = after.sectors.reduce((a, s) => a + s.poa, 0) + after.outside;
  assert.ok(Math.abs(sum - 1) < 1e-6);
  assert.match(JSON.stringify(await mission.receipt(P, pick)), /consensus of 1 planner, .*over the segments/);
  await assert.rejects(() => mission.setConsensus(P, ME, { planners: [{ planner: "Ana", scores: { ...scores, [pick]: 0 } }] }), /rate sector/);
});

test("planners who rate the rest of the world set how much of the chance lies off the map", () => {
  // One planner: 25 sectors at 5 (125) and the rest of the world at 5: 5 / 130 lies off the map.
  const one = validateConsensus({ planners: [{ planner: "Ana", scores: flat(5), outside: 5 }] });
  assert.ok(Math.abs(one.outside - 5 / 130) < 1e-12);
  assert.ok(Math.abs(Object.values(one.shares).reduce((x, y) => x + y, 0) - 1) < 1e-9, "the sectors still share the mapped chance");
  // Two planners are averaged.
  const two = validateConsensus({ planners: [{ planner: "Ana", scores: flat(5), outside: 9 }, { planner: "Ben", scores: flat(1), outside: 1 }] });
  assert.ok(Math.abs(two.outside - (9 / 134 + 1 / 26) / 2) < 1e-12);
  // All or none, and only 1 to 9.
  assert.throws(() => validateConsensus({ planners: [{ planner: "Ana", scores: flat(), outside: 5 }, { planner: "Ben", scores: flat() }] }), /every planner rates the rest of the world, or none/);
  assert.throws(() => validateConsensus({ planners: [{ planner: "Ana", scores: flat(), outside: 0 }] }), /rest of the world from 1/);
  assert.equal(validateConsensus({ planners: [{ planner: "Ana", scores: flat(), outside: "" }] }).outside, undefined);
  // The map then holds 1 - outside, on a grid mission.
  const geo = validateMissionInput(GRID_FORM);
  const scn = buildScenario({ ...geo, consensus: one });
  const total = scn.prior.reduce((x, y) => x + y, 0);
  assert.ok(Math.abs(total - (1 - 5 / 130)) < 1e-9, `mapped chance ${total}`);
  const plain = buildScenario({ ...geo, consensus: { planners: one.planners, shares: one.shares } });
  assert.ok(Math.abs(plain.prior.reduce((x, y) => x + y, 0) - 0.9) < 1e-9, "without a rating the map keeps its own figure");
});

test("a rest-of-world rating is stored with the mission and shows as the chance off the map", async () => {
  const site = install("CON");
  await mission.startLive("CON", ME, GRID_FORM);
  const r = await mission.setConsensus("CON", ME, { planners: [{ planner: "Ana", scores: flat(5), outside: 9 }] });
  assert.ok(Math.abs(r.outside - 9 / 134) < 1e-12);
  const m = await mission.getMission("CON");
  const onMap = m.sectors.reduce((a, s) => a + s.poa, 0);
  assert.ok(Math.abs(onMap - (1 - 9 / 134)) < 1e-6, `chance on the map ${onMap}`);
  void site;
});

test("only the search manager sets the starting chances", async () => {
  install("CON");
  await mission.startLive("CON", ME, GRID_FORM);
  await assert.rejects(() => mission.setConsensus("CON", "someone-else", { planners: [{ planner: "Ana", scores: flat(5) }] }), /Only the person who started this mission can set the starting chances/);
  const ok = await mission.setConsensus("CON", ME, { planners: [{ planner: "Ana", scores: flat(5) }] });
  assert.equal(ok.set, true);
});

test("a grid mission 10 km in radius builds, and anything wider is refused", () => {
  const geo = validateMissionInput({ ...GRID_FORM, radiusM: 10000, priorScaleM: 3000 });
  const scn = buildScenario(geo);
  assert.equal(scn.grid.cellM, 500);
  assert.equal(scn.grid.rows * scn.grid.cols, scn.prior.length);
  assert.ok(Math.abs(scn.prior.reduce((x, y) => x + y, 0) - (1 - scn.params.outsidePrior)) < 1e-9);
  assert.ok(scn.prior.every((v) => v > 0), "every cell keeps some chance");
  assert.throws(() => validateMissionInput({ ...GRID_FORM, radiusM: 10001 }), /radius/i);
});
