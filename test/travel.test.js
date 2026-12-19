/**
 * The starting map on walking time: the page computes walking minutes from the last known point to
 * every map cell over the terrain (src/lib/terrain.js); the engine then measures distance as walking
 * distance (minutes × the flat off-path speed) instead of in a straight line.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { SAMPLE } from "../src/lib/sample-mission.js";
import { buildScenario, validateWalk, walkDistances, LIMITS } from "../src/lib/scenario.js";
import { FLAT_WALK_M_PER_MIN } from "../src/lib/terrain.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const { segments: _segs, ...GRID_FORM } = SAMPLE.form;
const N = LIMITS.cellsPerSide;
const GEO = { name: "Walk", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CELL = (2 * GEO.radiusM) / N;
/** Minutes to each cell on flat ground, times `slow(r, c)` (1 = flat, more = slower, null = unreachable). */
const minutes = (slow = () => 1) =>
  Array.from({ length: N * N }, (_, i) => {
    const r = Math.floor(i / N), c = i % N;
    const k = slow(r, c);
    return k === null ? null : (Math.hypot((c + 0.5) * CELL - GEO.radiusM, (r + 0.5) * CELL - GEO.radiusM) / FLAT_WALK_M_PER_MIN) * k;
  });
const walkOf = (m) => ({ tenths: validateWalk({ minutes: m }, N * N).tenths });
const sum = (a) => a.reduce((x, y) => x + y, 0);
const north = (p) => sum(p.filter((_, i) => Math.floor(i / N) < N / 2));

test("on flat ground the walking-time map is the straight-line map", () => {
  const plain = buildScenario(GEO);
  const flat = buildScenario({ ...GEO, walk: walkOf(minutes()) });
  assert.equal(flat.params.walk, true);
  assert.equal(plain.params.walk, undefined);
  // Minutes are stored in tenths, so cells agree to a small rounding, never exactly.
  flat.prior.forEach((v, i) => assert.ok(Math.abs(v - plain.prior[i]) < plain.prior[i] * 0.02 + 1e-9, `cell ${i}`));
  assert.ok(Math.abs(sum(flat.prior) - sum(plain.prior)) < 1e-9);
});

test("slow ground counts as further away: chance moves off it, the total on the map is unchanged", () => {
  const plain = buildScenario(GEO);
  // The northern half takes three times as long to cross.
  const hilly = buildScenario({ ...GEO, walk: walkOf(minutes((r) => (r < N / 2 ? 3 : 1))) });
  assert.ok(Math.abs(north(plain.prior) - sum(plain.prior) / 2) < 1e-9, "the straight-line map is even north and south");
  assert.ok(north(hilly.prior) < north(plain.prior) * 0.6, `north fell: ${north(hilly.prior)}`);
  assert.ok(Math.abs(sum(hilly.prior) - (1 - LIMITS.outsidePrior)) < 1e-9);
});

test("a cell that cannot be reached on foot keeps a small chance, never none", () => {
  const m = minutes((r, c) => (r < 4 && c < 4 ? null : 1));
  const walk = walkOf(m);
  assert.equal(walk.tenths[0], null);
  const d = walkDistances(walk, N * N);
  const far = Math.max(...d.filter((_, i) => walk.tenths[i] !== null));
  assert.ok(Math.abs(d[0] - far * 1.5) < 1e-6, "placed half as far again as the furthest reachable cell");
  const scn = buildScenario({ ...GEO, walk });
  assert.ok(scn.prior[0] > 0);
  assert.ok(scn.prior[0] < scn.prior[N * 5 + 5]);
});

test("distance rings on walking time keep each ring's share and the total on the map", () => {
  const rings = [200, 400, 700, 950];
  const plain = buildScenario({ ...GEO, rings });
  const hilly = buildScenario({ ...GEO, rings, walk: walkOf(minutes((r) => (r < N / 2 ? 3 : 1))) });
  assert.ok(Math.abs(sum(hilly.prior) - sum(plain.prior)) < 1e-9, "the same total on the map");
  assert.ok(north(hilly.prior) < north(plain.prior) * 0.8, "the slow half holds less");
  // The half of the chance nearest by walking sits within the 50% ring's distance, by walking distance.
  const d = walkDistances(walkOf(minutes((r) => (r < N / 2 ? 3 : 1))), N * N);
  const within = sum(hilly.prior.filter((_, i) => d[i] <= rings[1]));
  assert.ok(Math.abs(within / sum(hilly.prior) - 0.5) < 0.02, `50% ring holds ${within / sum(hilly.prior)}`);
});

test("validateWalk refuses a wrong size, bad values and a map that is mostly unreachable", () => {
  assert.throws(() => validateWalk({ minutes: [1, 2, 3] }, N * N), /one value for each of the map's 1600 cells/);
  assert.throws(() => validateWalk({}, N * N), /one value for each/);
  assert.throws(() => validateWalk({ minutes: minutes().map((v, i) => (i === 7 ? -1 : v)) }, N * N), /zero or more/);
  assert.throws(() => validateWalk({ minutes: minutes().map((v, i) => (i === 7 ? "x" : v)) }, N * N), /zero or more/);
  assert.throws(() => validateWalk({ minutes: minutes((r) => (r < 32 ? null : 1)) }, N * N), /Too little of this map can be reached/);
  // Very long times are capped, not refused.
  assert.equal(validateWalk({ minutes: minutes().map((v, i) => (i === 0 ? 1e9 : v)) }, N * N).tenths[0], 60000);
});

test("setTravelBasis changes the map, keeps recorded searches, can be undone, and is refused on training and after a find", async () => {
  const site = install("TRV");
  const P = site.projectKey;
  await mission.startLive(P, ME, GRID_FORM);
  const before = await mission.getMission(P);
  assert.equal(before.travel, null);
  const cells = before.map.grid.rows * before.map.grid.cols;
  const rows = before.map.grid.rows;
  const cellM = before.map.grid.cellM;
  const half = (rows * cellM) / 2;
  const mins = Array.from({ length: cells }, (_, i) => {
    const r = Math.floor(i / rows), c = i % rows;
    return (Math.hypot((c + 0.5) * cellM - half, (r + 0.5) * cellM - half) / FLAT_WALK_M_PER_MIN) * (r < rows / 2 ? 3 : 1);
  });

  const a = await mission.createAssignment(P, "A1", ME, "page");
  await mission.completeAssignment(P, a.issueKey, 0.7, ME, "page");

  const searched = await mission.getMission(P);
  const out = await mission.setTravelBasis(P, ME, { minutes: mins });
  assert.deepEqual({ set: out.set, basis: out.basis }, { set: true, basis: "walk" });
  const after = await mission.getMission(P);
  assert.equal(after.travel.basis, "walk");
  assert.equal(after.travel.setBy, ME);
  const poa = (m, s) => m.sectors.find((x) => x.sector === s).poa;
  assert.ok(poa(after, "B3") < poa(before, "B3") * 0.7, "the slow sector north of the last known point fell");
  assert.ok(poa(after, "D3") > poa(before, "D3"), "the sector to the south rose");
  assert.ok(after.sectors.find((s) => s.sector === "A1").coverage > 0.6, "A1's recorded search still counts");
  assert.match(JSON.stringify(await mission.receipt(P, "D3")), /walking time over the terrain/);

  await assert.rejects(() => mission.setTravelBasis(P, ME, { minutes: [1, 2] }), /one value for each/);
  // Made-up times are refused: nobody reaches the far corner in no time, and the map stays as it was.
  await assert.rejects(() => mission.setTravelBasis(P, ME, { minutes: mins.map(() => 0) }), /faster than anyone can walk/);
  await assert.rejects(() => mission.setTravelBasis(P, ME, { minutes: mins.map((v, i) => (i < 3 ? 0 : 6000)) }), /faster than anyone can walk/);
  assert.equal((await mission.getMission(P)).travel.setAt, after.travel.setAt, "a refused change leaves the map as it was");
  // The agent's situation read says what the starting map measures, so it can explain a sector's drop.
  const sit = await mission.situation(P);
  assert.match(sit.startingMap, /walking time over the terrain, not in a straight line/);
  assert.match(sit.startingMap, /model/);

  const back = await mission.setTravelBasis(P, ME, { off: true });
  assert.equal(back.basis, "distance");
  const restored = await mission.getMission(P);
  assert.equal(restored.travel, null);
  assert.ok(Math.abs(poa(restored, "D3") - poa(searched, "D3")) < 1e-12, "back to the map as it was before walking time");
  assert.doesNotMatch(JSON.stringify(await mission.receipt(P, "D3")), /walking time/);
  assert.equal((await mission.situation(P)).startingMap, undefined);

  await mission.markFound(P, { sector: "C3", note: "Found by the team near the creek." }, ME);
  await assert.rejects(() => mission.setTravelBasis(P, ME, { minutes: mins }), /has been found/);

  const t = install("TRT");
  await mission.startTraining(t.projectKey, ME);
  await assert.rejects(() => mission.setTravelBasis(t.projectKey, ME, { minutes: mins }), /training mission/);
});

test("walking time works on a CalTopo segment mission", async () => {
  const site = install("TRS");
  const P = site.projectKey;
  await mission.startLive(P, ME, SAMPLE.form);
  const before = await mission.getMission(P);
  const g = before.map.grid;
  const mins = Array.from({ length: g.rows * g.cols }, (_, i) => 60 + (Math.floor(i / g.cols) < g.rows / 2 ? 400 : 10));
  await mission.setTravelBasis(P, ME, { minutes: mins });
  const after = await mission.getMission(P);
  assert.equal(after.travel.basis, "walk");
  const total = (m) => m.sectors.reduce((s, x) => s + x.poa, 0);
  assert.ok(Math.abs(total(after) - total(before)) < 1e-6, "the same total over the segments");
  assert.ok(after.sectors.some((s, i) => Math.abs(s.poa - before.sectors[i].poa) > 0.01), "the shares moved");
});

test("last seen: the start form's hours become a stored time, the agent is told, and it never moves the map", async () => {
  const { install } = await import("./helpers/fake-forge.js");
  const mission = await import("../src/backend/mission.js");
  const { validateMissionInput } = await import("../src/lib/scenario.js");
  const base = { name: "Overdue hiker", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
  assert.throws(() => validateMissionInput({ ...base, lastSeenHoursAgo: "-1" }), /between 0 and 336/);
  assert.throws(() => validateMissionInput({ ...base, lastSeenHoursAgo: "soon" }), /between 0 and 336/);
  assert.equal(validateMissionInput({ ...base, lastSeenHoursAgo: "" }).lastSeenHoursAgo, undefined);
  install("LS1");
  await mission.startLive("LS1", "u1", base);
  const plain = await mission.getMission("LS1");
  assert.equal(plain.lastSeenAt, null);
  assert.equal((await mission.situation("LS1")).lastSeen, undefined);
  install("LS2");
  await mission.startLive("LS2", "u1", { ...base, lastSeenHoursAgo: "3.5" });
  const m = await mission.getMission("LS2");
  const ago = (Date.now() - Date.parse(m.lastSeenAt)) / 3600e3;
  assert.ok(Math.abs(ago - 3.5) < 0.01);
  // The chances are the same with and without it.
  assert.deepEqual(m.sectors.map((s) => s.poa), plain.sectors.map((s) => s.poa));
  const sit = await mission.situation("LS2");
  assert.match(sit.lastSeen, /^Last seen 3 h 30 min ago/);
  assert.doesNotMatch(sit.lastSeen, /within reach/);
  // With walking times from the page, the agent can also say how much of the map is within a walk.
  const cells = m.map.grid.rows * m.map.grid.cols;
  const far = Array.from({ length: cells }, (_, k) => (k % 2 ? 60 : 600));
  await mission.setTravelBasis("LS2", "u1", { minutes: far });
  assert.match((await mission.situation("LS2")).lastSeen, /about 50% of the map is within reach.*limit on walking, not where the person is/);
});

test("walkReach: the outline holds the cells within the time, and is not drawn when all or none are", async () => {
  const { walkReach } = await import("../src/lib/terrain.js");
  const size = 32;
  const minutes = new Float64Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) minutes[j * size + i] = Math.hypot(i - 16, j - 16) * 5;
  const mid = walkReach({ minutes }, size, 40);
  assert.ok(mid.share > 0.15 && mid.share < 0.25, String(mid.share));
  assert.ok(mid.lines.length >= 1);
  assert.equal(walkReach({ minutes }, size, 1000).lines.length, 0);
  assert.equal(walkReach({ minutes }, size, 1000).share, 1);
  assert.equal(walkReach({ minutes }, size, 0).lines.length, 0);
});

test("the decision log records each change of the starting map, with who made it", async () => {
  install("TL1");
  await mission.startLive("TL1", "u1", { name: "Overdue hiker", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const m = await mission.getMission("TL1");
  const cells = m.map.grid.rows * m.map.grid.cols;
  await mission.setTravelBasis("TL1", "u1", { minutes: Array.from({ length: cells }, (_, k) => (k % 2 ? 60 : 600)) });
  await mission.setTravelBasis("TL1", "u1", { off: true });
  const what = (await mission.getMission("TL1")).events.map((e) => e.what);
  assert.ok(what.includes("Starting map set to follow walking time over the terrain"));
  assert.ok(what.includes("Starting map set back to straight-line distance"));
  assert.ok((await mission.getMission("TL1")).events.filter((e) => /Starting map/.test(e.what)).every((e) => e.by === "u1"));
});

test("walkReach counts only ground that can be walked to, so small unreachable patches never hold the share down", async () => {
  const { walkReach } = await import("../src/lib/terrain.js");
  const size = 64;
  const minutes = new Float64Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) minutes[j * size + i] = i % 9 === 0 && j % 9 === 0 ? Infinity : Math.hypot(i - 32, j - 32);
  const r = walkReach({ minutes }, size, 10000);
  assert.equal(r.share, 1);
  assert.equal(r.lines.length, 0);
});

test("a sighting title is one line and never splits an emoji", async () => {
  const site = install("TT1");
  await mission.startLive("TT1", "u1", { name: "Overdue hiker", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const note = "Glove\nfound by the creek " + "🧤".repeat(90);
  const r = await mission.reportSighting("TT1", "u1", { kind: "clue", lat: 49.37, lon: -122.945, note });
  const title = site.issues.get(r.issueKey).summary;
  assert.doesNotMatch(title, /\n/);
  assert.ok(!/[\uD800-\uDBFF]$/.test(title.replace(/…$/, "")), "no lone surrogate before the ellipsis");
  assert.ok(title.isWellFormed ? title.isWellFormed() : true);
});
