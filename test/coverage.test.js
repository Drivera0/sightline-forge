/**
 * Coverage cross-check: POD from track spacing and sweep width (1 - e^(-W/S)) next to the team's own
 * estimate. The map credits the lower of the two; both are kept and shown.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import { crossCheckPod, podNote } from "../src/lib/coverage.js";
import * as mission from "../src/backend/mission.js";
import { handler } from "../src/resolvers/index.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const LIVE = { name: "Coverage test", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
let n = 0;
const fresh = () => install(`CV${String.fromCharCode(65 + (n++ % 26))}`);
const sectorOf = (m, sec) => m.sectors.find((s) => s.sector === sec);

test("coverage POD: sweep 25 m at 20 m spacing is 1 - e^-1.25 = 71.3%", () => {
  const r = crossCheckPod({ effort: { spacingM: 20, sweepWidthM: 25 } });
  close(r.podCoverage, 1 - Math.exp(-1.25));
  assert.equal(Math.round(r.podCoverage * 1000) / 10, 71.3);
  close(r.coverage, 1.25);
  assert.equal(r.basis, "coverage");
  assert.equal(r.pod, r.podCoverage, "effort only: the map uses the coverage POD, not a rounded preset");
  assert.equal(r.podTeam, null);
});

test("lower of the two: the map never credits more than either figure supports", () => {
  const high = crossCheckPod({ podTeam: 0.9, effort: { spacingM: 20, sweepWidthM: 25 } });
  close(high.pod, 0.713495);
  assert.equal(high.podTeam, 0.9);
  assert.equal(high.basis, "lower-of-two");
  const low = crossCheckPod({ podTeam: 0.5, effort: { spacingM: 20, sweepWidthM: 25 } });
  assert.equal(low.pod, 0.5);
  const teamOnly = crossCheckPod({ podTeam: 0.7 });
  assert.deepEqual([teamOnly.pod, teamOnly.podCoverage, teamOnly.basis], [0.7, null, "team"]);
  assert.throws(() => crossCheckPod({}), /POD estimate/);
});

test("coverage POD is held at the mission's POD ceiling", () => {
  const r = crossCheckPod({ effort: { spacingM: 5, sweepWidthM: 50 }, podCap: 0.95 });
  assert.equal(r.podCoverage, 0.95);
});

test("the cross-check line names both figures and which one the map uses", () => {
  const r = crossCheckPod({ podTeam: 0.7, effort: { spacingM: 20, sweepWidthM: 15 } });
  assert.equal(podNote(r), "Team estimate 70% · coverage says 52.8% (sweep 15 m, spacing 20 m) · map uses 52.8%");
  assert.equal(podNote(crossCheckPod({ effort: { spacingM: 20, sweepWidthM: 25 } })), "Coverage says 71.3% (sweep 25 m, spacing 20 m); no team estimate given");
  assert.equal(podNote(crossCheckPod({ podTeam: 0.7 })), null, "team only: nothing to cross-check");
});

test("recording both: the assignment keeps podTeam and podCoverage, the map, log and report use the lower", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  const view = await mission.completeAssignment(P, issueKey, 0.7, ME, undefined, { effort: { spacingM: 20, sweepWidthM: 15 } });
  const cov = 1 - Math.exp(-0.75);
  close(view.pod, cov);
  assert.equal(view.podTeam, 0.7);
  close(view.podCoverage, cov);
  assert.deepEqual(view.effort, { spacingM: 20, sweepWidthM: 15 });
  assert.match(view.podNote, /^Team estimate 70% · coverage says 52.8% \(sweep 15 m, spacing 20 m\) · map uses 52.8%$/);

  const m = await mission.getMission(P);
  const a = sectorOf(m, sector).assignment;
  close(a.pod, cov);
  assert.equal(a.podTeam, 0.7);
  // The map credited the lower POD: the sector's searched-so-far equals it (one search, under the cap).
  close(sectorOf(m, sector).coverage, cov, 1e-3);
  assert.ok(m.events.some((e) => /searched at 52.8% POD \(Team estimate 70% · coverage says 52.8%/.test(e.what)), "decision log names both figures");
  const comments = site.issues.get(issueKey).comments.join("\n");
  assert.match(comments, /map uses 52.8%/);
  assert.doesNotMatch(comments, /\bclear(ed)?\b/i);

  const aar = await mission.createAfterActionReport(P, ME);
  const text = site.text(aar.issueKey);
  assert.match(text, /searched at 52\.8% \(Team estimate 70% · coverage says 52\.8% \(sweep 15 m, spacing 20 m\) · map uses 52\.8%\)/);
  assert.match(text, /lower of the two/);

  const sit = await mission.situation(P);
  assert.match(sit.assignments.find((x) => x.sector === sector).podCrossCheck, /map uses 52.8%/);
});

test("team-only result behaves as before: no cross-check fields, presets enforced", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  await assert.rejects(mission.completeAssignment(P, issueKey, 0.65, ME), /POD must be one of/);
  const view = await mission.completeAssignment(P, issueKey, 0.7, ME);
  assert.equal(view.pod, 0.7);
  assert.equal(view.podCoverage, undefined);
  assert.equal(view.podNote, null);
  const a = sectorOf(await mission.getMission(P), sector).assignment;
  assert.deepEqual(Object.keys(a).sort(), ["issueKey", "pod", "returned", "status"]);
});

test("the mission page can record effort only, and a later round keeps the earlier cross-check", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const first = await mission.createAssignment(P, sector, ME);
  const r = await handler(
    { call: { functionKey: "completeFromPage", payload: { issueKey: first.issueKey, spacingM: 20, sweepWidthM: 25 } }, context: { extension: { project: { key: P } } } },
    { principal: { accountId: ME } },
  );
  assert.equal(r.ok, true, r.error);
  close(r.data.pod, 0.713495);
  assert.equal(r.data.podTeam, null);
  await mission.createAssignment(P, sector, ME);
  const m = await mission.getMission(P);
  assert.ok(m.events.some((e) => /searched at 71.3% POD \(Coverage says 71.3% \(sweep 25 m, spacing 20 m\); no team estimate given\)/.test(e.what)), "the earlier round's cross-check stays in the log");
});
