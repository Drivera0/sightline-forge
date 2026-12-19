/**
 * Plan sensitivity (src/lib/sensitivity.js) and the plan watcher (mission.checkPlan, planwatch.js):
 * fragility, the cheapest search that would change pick 1, the questions that change the plan, the
 * stress-test and check-plan actions, verification searches, and the one rate-limited comment.
 * Every expected number is derived by running the same pure functions on the same map.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { watchPlan, watchAllPlans, planWatchKey, PLAN_WATCH_HOURS } from "../src/backend/planwatch.js";
import { onPlanWatchUpdate } from "../src/planwatch-trigger.js";
import { onNudgeSchedule } from "../src/nudge-trigger.js";
import { buildScenario, sectorAreaKm2, sectorCentre, distanceM } from "../src/lib/scenario.js";
import { cellsInSector, planTeams, capLook, applyNegativeSearch, recordMissed, rankSectors, sectorLabels } from "../src/lib/searchmap.js";
import { hoursToReach, ASSUMED } from "../src/lib/teams.js";
import {
  replay,
  planOn,
  fragility,
  groupFragility,
  cheapestSearch,
  questionsThatChangeThePlan,
  doubtedPod,
  firstDifference,
  probeMinutes,
  NOTHING_CHANGES_LINE,
  PROBE_PODS,
} from "../src/lib/sensitivity.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const LIVE = { name: "Plan test", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`PS${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const storeCopy = (site) => JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent")).sort(([a], [b]) => (a < b ? -1 : 1)));

/** A plan context on the live scenario the tests use, with no team out and no lead. */
function ctxOf(scn, over = {}) {
  const labels = sectorLabels(scn.sectorsPerSide);
  const distance = Object.fromEntries(labels.map((s) => [s, distanceM(scn.lkp, sectorCentre(scn.grid, scn.sectorsPerSide, s))]));
  return {
    prior: scn.prior,
    grid: scn.grid,
    sectorsPerSide: scn.sectorsPerSide,
    podCap: scn.params.podCap ?? 1,
    distance,
    teams: 3,
    teamPod: 0.6,
    exclude: [],
    first: [],
    areaKm2: sectorAreaKm2(scn.grid, scn.sectorsPerSide),
    travelKm: Object.fromEntries(Object.entries(distance).map(([k, m]) => [k, m / 1000])),
    people: 4,
    ...over,
  };
}
const searchLook = (scn, sector, pod, extra = {}) => ({ kind: "search", sector, ref: `X-${sector}`, pod, cells: cellsInSector(scn.grid, scn.sectorsPerSide, sector).map((c) => [c, pod]), ...extra });

// ---------- pure: replay, fragility ----------

test("replay rebuilds the same map as applying the looks one by one with the POD ceiling", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn);
  const looks = [searchLook(scn, "B2", 0.7), searchLook(scn, "B2", 0.9), searchLook(scn, "C3", 0.5)];
  const r = replay(ctx, looks);
  let state = { p: scn.prior.slice(), outside: Math.max(0, 1 - scn.prior.reduce((a, b) => a + b, 0)) };
  let missed = scn.prior.map(() => 1);
  for (const l of looks) {
    const credited = capLook(missed, l.cells, ctx.podCap);
    state = applyNegativeSearch(state, credited);
    missed = recordMissed(missed, credited);
  }
  assert.deepEqual(r.missed, missed);
  r.state.p.forEach((v, i) => assert.ok(Math.abs(v - state.p[i]) < 1e-12));
});

test("fragility lists a search only when cutting its POD changes the plan, with the pick it changes", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn);
  const looks = [searchLook(scn, "B2", 0.7)];
  const items = fragility(ctx, looks);
  const base = planOn(ctx, replay(ctx, looks)).map((p) => p.sector);
  const cut = planOn(ctx, replay(ctx, [searchLook(scn, "B2", 0.7 * 0.6)])).map((p) => p.sector);
  const d = firstDifference(base, cut);
  if (!d) {
    assert.deepEqual(items, []);
    return;
  }
  assert.equal(items.length, 1);
  const f = items[0];
  assert.equal(f.sector, "B2");
  assert.equal(f.testedPod, 0.7 * 0.6);
  assert.equal(f.basis, "doubt");
  assert.deepEqual(f.planNow, base);
  assert.deepEqual(f.planIf, cut);
  assert.equal(f.pick, d.pick);
  assert.equal(f.says, `The plan rests on B2's 70%: if that search was nearer 42% (60% of what was reported), ${d.now} would be pick ${d.pick} instead of ${d.was}.`);
  assert.doesNotMatch(f.says, CLEAR);
});

test("fragility leaves out a search whose cut changes nothing, and uses a lower cross-check figure when one exists", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn);
  // A light search far out: cutting it cannot change the picks near the last known point.
  const looks = [searchLook(scn, "D4", 0.3)];
  const base = planOn(ctx, replay(ctx, looks)).map((p) => p.sector);
  const cut = planOn(ctx, replay(ctx, [searchLook(scn, "D4", 0.18)])).map((p) => p.sector);
  assert.deepEqual(base, cut);
  assert.deepEqual(fragility(ctx, looks), []);
  // An older record whose credited POD is above its coverage figure is tested at that figure.
  assert.deepEqual(doubtedPod({ pod: 0.7, podTeam: 0.7, podCoverage: 0.55 }), { pod: 0.55, basis: "cross-check" });
  assert.deepEqual(doubtedPod({ pod: 0.55, podTeam: 0.7, podCoverage: 0.55 }), { pod: 0.55 * 0.6, basis: "doubt" });
  assert.deepEqual(doubtedPod({ pod: 0.5 }), { pod: 0.3, basis: "doubt" });
});

test("fragility groups searches with the same effect into one line and keeps each search for its own verify", () => {
  // On a 4 x 4 layout (the training mission's) the last known point sits where B2, B3, C2 and C3 meet,
  // so four searches there have the same effect: the case grouping exists for.
  const scn = { ...buildScenario(LIVE), sectorsPerSide: 4 };
  const ctx = ctxOf(scn);
  const looks = [searchLook(scn, "B2", 0.7), searchLook(scn, "B3", 0.713), searchLook(scn, "C2", 0.7), searchLook(scn, "C3", 0.713)];
  const items = fragility(ctx, looks);
  const groups = groupFragility(items);
  // Every item lands in exactly one group, in order.
  assert.deepEqual(groups.flatMap((g) => g.items), items);
  for (const g of groups) {
    assert.deepEqual(g.sectors, g.items.map((f) => f.sector));
    for (const f of g.items) {
      assert.equal(f.pick, g.pick);
      assert.equal(f.was, g.was);
      assert.equal(f.basis, g.basis);
    }
    if (g.items.length === 1) assert.equal(g.says, g.items[0].says);
    else {
      const f = g.items[0];
      const named = g.items.map((x) => `${x.sector} ${Math.round(x.reportedPod * 1000) / 10}%`).join(", ");
      const effect = g.items.every((x) => x.now === x.sector) ? `that sector would be pick ${f.pick} instead of ${f.was}` : `${f.now} would be pick ${f.pick} instead of ${f.was}`;
      assert.equal(g.says, `The plan rests on ${g.items.length} earlier searches (${named}): if any of them was nearer 60% of what was reported, ${effect}.`);
    }
    assert.doesNotMatch(g.says, CLEAR);
    assert.doesNotMatch(g.says, /\d\.\d{2,}%/, "percents carry at most one decimal");
  }
  // On this map the four searches each put their own sector ahead of the same pick: one line, not four.
  assert.ok(items.length > 1 && groups.length < items.length, "searches with the same effect are folded together");
});

test("groupFragility keeps single items as they are and does not merge different effects", () => {
  const item = (sector, pick, was, now, basis = "doubt") => ({ sector, issueKey: `X-${sector}`, reportedPod: 0.7, testedPod: 0.42, basis, pick, was, now, topChanges: pick === 1, says: `own ${sector}` });
  const g = groupFragility([item("B2", 1, "A2", "B2"), item("B3", 2, "A2", "B3"), item("C2", 2, "A2", "C2"), item("C3", 2, "A2", "C3", "cross-check"), item("D1", 3, "A3", "A4"), item("D2", 3, "A3", "A4")]);
  assert.deepEqual(g.map((x) => x.sectors), [["B2"], ["B3", "C2"], ["C3"], ["D1", "D2"]]);
  assert.equal(g[0].says, "own B2");
  assert.equal(g[1].says, "The plan rests on 2 earlier searches (B3 70%, C2 70%): if any of them was nearer 60% of what was reported, that sector would be pick 2 instead of A2.");
  assert.equal(g[2].says, "own C3");
  assert.equal(g[3].says, "The plan rests on 2 earlier searches (D1 70%, D2 70%): if any of them was nearer 60% of what was reported, A4 would be pick 3 instead of A3.");
  assert.deepEqual(groupFragility([]), []);
});

// ---------- pure: cheapest search ----------

test("cheapest search: the cheapest probe that moves pick 1, costed as walk in plus search hours, and nothing cheaper does", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn);
  const looks = [];
  const c = cheapestSearch(ctx, looks);
  const now = replay(ctx, looks);
  const top = planOn(ctx, now)[0].sector;
  assert.equal(c.top, top);
  const probe = (sector, pod) => {
    const credited = capLook(now.missed, cellsInSector(scn.grid, scn.sectorsPerSide, sector).map((x) => [x, pod]), ctx.podCap);
    return planOn(ctx, { state: applyNegativeSearch(now.state, credited), missed: recordMissed(now.missed, credited) })[0].sector;
  };
  assert.ok(c.cheapest, "some probe changes pick 1");
  assert.notEqual(probe(c.cheapest.sector, c.cheapest.pod), top);
  assert.equal(c.cheapest.newTop, probe(c.cheapest.sector, c.cheapest.pod));
  const minutes = (ctx.travelKm[c.cheapest.sector] / ASSUMED.walkKmh + hoursToReach({ people: 4, pod: c.cheapest.pod, areaKm2: ctx.areaKm2 })) * 60;
  assert.equal(c.cheapest.minutes, Math.round(minutes));
  assert.equal(Math.round(probeMinutes(ctx, c.cheapest.sector, c.cheapest.pod)), c.cheapest.minutes);
  // No cheaper probe changes pick 1.
  for (const s of sectorLabels(scn.sectorsPerSide)) {
    for (const pod of PROBE_PODS) {
      if (probeMinutes(ctx, s, pod) < minutes - 1e-9) assert.equal(probe(s, pod), top, `${s} at ${pod} is cheaper and must not change pick 1`);
    }
  }
  // The contrast is a thorough (70%) probe that changes nothing.
  assert.equal(c.contrast.pod, 0.7);
  assert.equal(probe(c.contrast.sector, 0.7), top);
  assert.match(c.says, new RegExp(`^A .+ search of ${c.cheapest.sector} at ${Math.round(c.cheapest.pod * 100)}% is the cheapest search that could change the top pick: if nobody is found there, ${c.cheapest.newTop} becomes pick 1`));
  assert.ok(!c.says.includes("would decide"));
  assert.notEqual(c.cheapest.newTop, top);
  assert.match(c.says, /would change nothing\.$/);
  // Today's ranking says whether the top two are tied.
  const ranked = rankSectors(now.state, now.missed, scn.prior, scn.grid, scn.sectorsPerSide, { teamPod: 0.6, podCap: ctx.podCap, distance: ctx.distance });
  assert.equal(c.topTwoTied, ranked[0].pos - ranked[1].pos <= 0.0005);
});

test("cheapest search: a lead holds pick 1 unless the probe searches the lead's own sector", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn, { first: ["D4"] });
  const c = cheapestSearch(ctx, []);
  assert.equal(c.top, "D4");
  assert.equal(c.cheapest.sector, "D4", "only searching D4 handles the lead and moves pick 1");
  assert.match(c.says, /it also handles the lead there/);
});

// ---------- pure: questions ----------

test("questions: each unknown is planned at both ends, only those that change the plan are kept, largest swing first", () => {
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn, { exclude: ["C2"] });
  const looks = [searchLook(scn, "B2", 0.7)];
  const unknowns = [{ kind: "pod", sector: "C2", issueKey: "X-9" }, { kind: "report", id: "R-01", sector: "D4" }, { kind: "teams" }, { kind: "hours", people: 4 }];
  const r = questionsThatChangeThePlan(ctx, looks, unknowns);
  const now = replay(ctx, looks);
  // Recompute each end independently.
  const at = (pod) => {
    const credited = capLook(now.missed, cellsInSector(scn.grid, scn.sectorsPerSide, "C2").map((x) => [x, pod]), ctx.podCap);
    return planOn(ctx, { state: applyNegativeSearch(now.state, credited), missed: recordMissed(now.missed, credited) }, { exclude: [] }).map((p) => p.sector);
  };
  const byKind = Object.fromEntries(r.questions.map((q) => [q.unknown, q]));
  const podLow = at(0.3);
  const podHigh = at(0.9);
  if (podLow.join() !== podHigh.join()) {
    assert.deepEqual(byKind.pod.ifLow.plan, podLow);
    assert.deepEqual(byKind.pod.ifHigh.plan, podHigh);
    assert.equal(byKind.pod.ask, "How thoroughly did the team for C2 search (X-9)?");
  } else assert.equal(byKind.pod, undefined);
  // A credible lead in D4 puts D4 first; dismissed, the plan stays as it is.
  assert.deepEqual(byKind.report.ifHigh.plan[0], "D4");
  assert.deepEqual(byKind.report.ifLow.plan, planOn(ctx, now).map((p) => p.sector));
  // 1 team against 6.
  assert.deepEqual(byKind.teams.ifLow.plan, planOn(ctx, now, { teams: 1 }).map((p) => p.sector));
  assert.deepEqual(byKind.teams.ifHigh.plan, planOn(ctx, now, { teams: 6 }).map((p) => p.sector));
  assert.equal(byKind.teams.ifHigh.chance, planOn(ctx, now, { teams: 6 }).at(-1).cumulativePos);
  // Sorted by swing.
  for (let i = 1; i < r.questions.length; i++) assert.ok(r.questions[i - 1].swingPoints >= r.questions[i].swingPoints);
  for (const q of r.questions) assert.doesNotMatch(q.says, CLEAR);
  assert.equal(r.line, null);
});

test("questions: nothing to ask gives the plain line", () => {
  const scn = buildScenario(LIVE);
  const r = questionsThatChangeThePlan(ctxOf(scn), [], []);
  assert.deepEqual(r.questions, []);
  assert.equal(r.line, NOTHING_CHANGES_LINE);
  assert.equal(r.line, "Nothing else you could tell me changes this plan.");
});

// ---------- mission: stress-test, verify, plan id ----------

test("stress-test writes nothing; after a recorded search its fragility matches the pure function on the mission's map", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 70 }, CTX);
  const before = storeCopy(site);
  const issues = site.issues.size;
  const t0 = Date.now();
  const r = await rovo.stressTest({ projectKey: P }, CTX);
  assert.ok(Date.now() - t0 < 5000, "well inside the action time limit");
  assert.equal(r.error, undefined);
  assert.equal(storeCopy(site), before);
  assert.equal(site.issues.size, issues);
  // The same answer from the pure functions on the same looks.
  const scn = buildScenario(LIVE);
  const ctx = ctxOf(scn);
  const pure = groupFragility(fragility(ctx, [searchLook(scn, "B2", 0.7)]));
  assert.deepEqual(r.fragility.map((f) => f.says), pure.map((f) => f.says));
  assert.deepEqual(r.plan, planOn(ctx, replay(ctx, [searchLook(scn, "B2", 0.7)])).map((p) => p.sector));
  assert.equal(r.cheapestSearch.says, cheapestSearch(ctx, [searchLook(scn, "B2", 0.7)]).says);
  // Team count was not given, so it is a question (1 team vs 6 always gives different plans).
  assert.ok(r.questionsThatChangeThePlan.some((q) => q.unknown === "teams"));
  for (const f of r.fragility) for (const x of f.searches) assert.deepEqual(x.verifyWrite.inputs, { projectKey: P, sector: x.sector, verify: true });
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
  // The page's resolver path gives the same answer.
  const sit = await rovo.getSituation({ projectKey: P }, CTX);
  assert.deepEqual((sit.fragility ?? []).map((f) => f.says), pure.map((f) => f.says));
});

test("a verification search is a create-assignment with verify: labelled sightline-verify and linked to the earlier search", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const first = await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  // Nothing to verify before a search is recorded.
  await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 70 }, CTX);
  const refused = await rovo.createAssignment({ projectKey: P, sector: "C3", verify: true }, CTX);
  assert.match(refused.error, /no recorded search to verify/);
  const v = await rovo.createAssignment({ projectKey: P, sector: "B2", verify: true }, CTX);
  assert.equal(v.error, undefined);
  assert.equal(v.verifies, first.issueKey);
  const issue = site.issues.get(v.issueKey);
  assert.ok(issue.labels.includes("sightline-verify"));
  assert.ok(issue.labels.includes("sightline-assignment"));
  assert.equal(issue.summary, "Verify search of sector B2");
  assert.equal(issue.properties.sightline.verifies, first.issueKey);
  assert.ok(site.links.some(([a, b]) => a === v.issueKey && b === first.issueKey));
  assert.match(v.message, new RegExp(`verification search of sector B2, linked to ${first.issueKey}`));
  // The earlier search still counts on the map.
  const m = await mission.getMission(P);
  assert.ok(m.sectors.find((s) => s.sector === "B2").coverage > 0.6);
});

test("plan ids round-trip, reject anything else, and plan-shift's id is the same for the same records", async () => {
  const id = mission.encodePlanId({ at: "2026-12-19T14:10:00.000Z", sectors: ["C2", "B3"], chance: 0.21567, teams: 2 });
  assert.deepEqual(mission.decodePlanId(id), { at: "2026-12-19T14:10:00.000Z", sectors: ["C2", "B3"], chance: 0.2157, teams: 2 });
  for (const bad of [null, "", "pl1.", "pl2.abc", "pl1.!!!!!!!!", mission.encodePlanId({ at: "nope", sectors: ["C2"], chance: 0.1 }), mission.encodePlanId({ at: "2026-12-19T14:10:00Z", sectors: ["ZZ9", "1A"], chance: 0.1 })]) {
    assert.equal(mission.decodePlanId(bad), null, String(bad));
  }
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const a = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  const b = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  assert.equal(a.planId, b.planId);
  assert.deepEqual(mission.decodePlanId(a.planId).sectors, a.plan.map((p) => p.sector));
  assert.equal(mission.decodePlanId(a.planId).chance, Math.round(mission.decodePlanId(a.planId).chance * 1e4) / 1e4);
  const pt = await rovo.planTeams({ projectKey: P, teams: 2 }, CTX);
  assert.equal(pt.planId, a.planId, "plan-teams and plan-shift name the same plan the same way");
  assert.match(pt.nextStep, /passing planId/);
});

// ---------- check-plan and the watcher ----------

async function approvedPlan(site, teams = 2) {
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const shift = await rovo.planShift({ projectKey: P, teams }, CTX);
  const made = [];
  for (const w of shift.writesToApprove) made.push(await rovo.createAssignment(w.inputs, CTX));
  return { P, shift, made };
}

test("check-plan: no plan, then holds after the approved creates, and it writes nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const none = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(none.status, "no-plan");
  const shift = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  for (const w of shift.writesToApprove) {
    const r = await rovo.createAssignment(w.inputs, CTX);
    assert.equal(r.planRecorded, shift.planId);
    assert.match(r.message, /Run check-plan/);
  }
  const rec = site.store.get(`m:${P}:plan`);
  assert.deepEqual(rec.sectors, shift.plan.map((p) => p.sector));
  assert.equal(Object.keys(rec.written).length, 2);
  assert.equal(rec.expectedChance, mission.decodePlanId(shift.planId).chance);
  const before = storeCopy(site);
  const r = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(storeCopy(site), before);
  assert.equal(r.status, "holds");
  assert.deepEqual(r.bestPlanNow.slice().sort(), rec.sectors.slice().sort());
  assert.equal(r.planChanceNow, shift.plan.at(-1).chanceFoundByPlanSoFar);
  assert.equal(r.writeToApprove, null);
  assert.match(r.says, /^The plan approved at \d\d:\d\d UTC holds: /);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("check-plan: a write that did not land, and one not made yet, each name the one write to approve", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const shift = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  const [w1, w2] = shift.writesToApprove;
  await rovo.createAssignment(w1.inputs, CTX);
  let r = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(r.status, "write-missing");
  assert.equal(r.says, `A write did not land: ${w2.inputs.sector} has no assignment from the plan approved at ${r.approvedAt.slice(11, 16)} UTC yet.`);
  assert.deepEqual(r.writeToApprove.inputs, { projectKey: P, sector: w2.inputs.sector, planId: shift.planId });
  await rovo.createAssignment(r.writeToApprove.inputs, CTX);
  assert.equal((await rovo.checkPlan({ projectKey: P }, CTX)).status, "holds");
  // The assignment record for the first sector goes missing (for example it was reset by hand).
  site.store.delete(`m:${P}:asg:${w1.inputs.sector}`);
  r = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(r.status, "write-missing");
  assert.match(r.says, new RegExp(`^A write did not land: the assignment for ${w1.inputs.sector} \\(${P}-\\d+\\) is not on Sightline's record`));
  assert.equal(r.writeToApprove.inputs.sector, w1.inputs.sector);
});

test("check-plan: a lead confirmed outside the plan means re-plan, with what changed and the one write; the watcher comments once", async () => {
  const site = fresh();
  const { P, made } = await approvedPlan(site);
  const planSectors = made.map((m) => m.sector);
  // A field report in a sector outside the plan, confirmed as a credible lead.
  const free = ["D4", "A1", "D1", "A4"].find((s) => !planSectors.includes(s));
  const { centre } = await rovo.briefTeam({ projectKey: P, sector: free }, CTX);
  const rep = await rovo.reportSighting({ projectKey: P, kind: "clue", lat: centre.lat, lon: centre.lon, note: "A jacket" }, CTX);
  await rovo.recordDecision({ projectKey: P, detection: rep.id, decision: "confirmed" }, CTX);
  const before = storeCopy(site);
  const r = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(storeCopy(site), before, "check-plan writes nothing");
  assert.equal(r.status, "replan");
  assert.equal(r.changed[0], `${rep.id} was confirmed in ${free}`);
  assert.equal(r.bestPlanNow[0], free);
  assert.equal(r.writeToApprove.action, "create-assignment");
  assert.equal(r.writeToApprove.inputs.sector, free);
  assert.match(r.commentText, new RegExp(`^The plan approved at \\d\\d:\\d\\d UTC is no longer the best: ${rep.id} was confirmed in ${free}\\..*Proposed only; nothing changed\\.$`));
  assert.ok(made.some((m) => m.issueKey === r.affectedIssueKey));
  assert.doesNotMatch(JSON.stringify(r), CLEAR);

  // The watcher posts that text once on the affected assignment; a second run within the window does not.
  const assignmentsBefore = JSON.stringify([...site.store].filter(([k]) => k.includes(":asg:")));
  const issuesBefore = site.issues.size;
  const first = await watchPlan(P);
  assert.equal(first.posted, true);
  assert.equal(first.issueKey, r.affectedIssueKey);
  const comments = () => site.issues.get(r.affectedIssueKey).comments.filter((c) => c.includes("is no longer the best"));
  assert.equal(comments().length, 1);
  assert.ok(comments()[0].includes(r.commentText));
  assert.equal((await watchPlan(P)).posted, false);
  assert.equal((await watchPlan(P, Date.now() + 1 * 3600e3)).reason, "posted recently");
  // After the window the same re-plan is not repeated either.
  assert.equal((await watchPlan(P, Date.now() + (PLAN_WATCH_HOURS + 0.5) * 3600e3)).reason, "same message already posted");
  assert.equal(comments().length, 1);
  // Comments only: no assignment record or issue was created or changed.
  assert.equal(JSON.stringify([...site.store].filter(([k]) => k.includes(":asg:"))), assignmentsBefore);
  assert.equal(site.issues.size, issuesBefore);
  assert.ok(site.store.has(planWatchKey(r.affectedIssueKey)));
});

test("check-plan: re-plan when the best plan beats the approved one by more than the threshold, numbers from planTeams", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const planned = await mission.planTeams(P, 2);
  // An approved plan that kept a weak far sector (D4) in place of pick 2; none of its writes made yet.
  const id = mission.encodePlanId({ at: "2026-01-01T00:00:00.000Z", sectors: [planned.plan[0].sector, "D4"], chance: 0.1, teams: 2 });
  site.store.set(`m:${P}:plan`, { id, at: "2026-01-01T00:00:00.000Z", approvedAt: "2026-01-01T14:10:00.000Z", sectors: [planned.plan[0].sector, "D4"], teams: 2, expectedChance: 0.1, written: {} });
  const r = await mission.checkPlan(P);
  assert.equal(r.status, "replan");
  assert.deepEqual(r.bestPlanNow, planned.plan.map((p) => p.sector));
  assert.equal(r.bestChanceNow, `${Math.round(planned.plan.at(-1).cumulativePos * 1000) / 10}%`);
  assert.ok(r.gapPercentagePoints > mission.PLAN_MOVED_PP);
  assert.equal(r.writeToApprove.inputs.sector, planned.plan[1].sector);
  assert.match(r.says, new RegExp(`sending a team to ${planned.plan[1].sector} instead of D4 gives ${r.bestChanceNow.replace(".", "\\.")}\\.$`));
  assert.match(r.says, /approved at 14:10 UTC/);
  assert.equal(r.affectedIssueKey, null, "no team of the plan is out, so there is no assignment to comment on");
  assert.equal((await watchPlan(P)).posted, false);
});

test("the hourly trigger and the issue-updated trigger run the same check; a non-Sightline issue is ignored", async () => {
  const site = fresh();
  const { P, made } = await approvedPlan(site);
  const free = ["D4", "A1", "D1", "A4"].find((s) => !made.some((m) => m.sector === s));
  const { centre } = await rovo.briefTeam({ projectKey: P, sector: free }, CTX);
  const rep = await rovo.reportSighting({ projectKey: P, kind: "sighting", lat: centre.lat, lon: centre.lon, note: "Someone waving" }, CTX);
  await rovo.recordDecision({ projectKey: P, detection: rep.id, decision: "confirmed" }, CTX);
  const ignored = await onPlanWatchUpdate({ issue: { key: `${P}-999`, fields: { project: { key: P }, labels: ["other"] } } });
  assert.deepEqual(ignored, { handled: false, why: "not a Sightline issue" });
  const viaUpdate = await onPlanWatchUpdate({ issue: { key: made[0].issueKey, fields: { project: { key: P }, labels: ["sightline", "sightline-assignment"] } } });
  assert.equal(viaUpdate.handled, true);
  assert.equal(viaUpdate.status, "replan");
  assert.equal(viaUpdate.posted, true);
  // The hourly run finds the same plan and posts nothing more in the window.
  const all = await watchAllPlans();
  assert.deepEqual(all.map((x) => [x.projectKey, x.status, x.posted]), [[P, "replan", false]]);
  await onNudgeSchedule(); // runs without throwing and posts nothing more
  const total = made.reduce((sum, m) => sum + site.issues.get(m.issueKey).comments.filter((c) => c.includes("is no longer the best")).length, 0);
  assert.equal(total, 1);
});

test("assign all records the plan it makes, so the page's plan is watched too", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const planned = await mission.planTeams(P, 2);
  const sectors = planned.plan.map((p) => p.sector);
  const r = await mission.assignPlan(P, sectors, ME);
  assert.equal(r.created.length, 2);
  const rec = site.store.get(`m:${P}:plan`);
  assert.deepEqual(rec.sectors, sectors);
  assert.equal(rec.expectedChance, Math.round(planned.plan.at(-1).cumulativePos * 1e4) / 1e4);
  assert.equal((await mission.checkPlan(P)).status, "holds");
});

test("next steps add the cheapest deciding search when the top two are tied, and plan-shift carries the insights", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const st = await rovo.stressTest({ projectKey: P }, CTX);
  const steps = await rovo.getNextSteps({ projectKey: P }, CTX);
  const cheap = steps.steps.find((s) => s.kind === "cheapest-search");
  if (st.cheapestSearch.topTwoTied && st.cheapestSearch.sector) {
    assert.equal(cheap.what, st.cheapestSearch.says);
    assert.equal(cheap.action, "create-assignment");
  } else assert.equal(cheap, undefined);
  const shift = await rovo.planShift({ projectKey: P }, CTX);
  assert.equal(shift.cheapestSearch.says, st.cheapestSearch.says);
  assert.deepEqual(shift.questionsThatChangeThePlan.map((q) => q.says), st.questionsThatChangeThePlan.map((q) => q.says));
  assert.equal(shift.fragilityLine, "No team search is recorded yet, so the plan rests on the starting map and the drone sweep only.");
  assert.match(shift.howToUse, /run check-plan/);
});

test("the person found: stress-test and check-plan say the search is over", async () => {
  const site = fresh();
  const { P } = await approvedPlan(site);
  await rovo.markPersonFound({ projectKey: P, sector: "C3" }, CTX);
  assert.match((await rovo.stressTest({ projectKey: P }, CTX)).message, /The person has been found/);
  const c = await rovo.checkPlan({ projectKey: P }, CTX);
  assert.equal(c.status, "over");
  assert.equal((await watchPlan(P)).posted, false);
});

// ---------- manifest ----------

test("manifest: stress-test and check-plan are GET actions on the agent; create-assignment takes planId and verify", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  for (const key of ["stress-test", "check-plan"]) {
    const block = text.split(`\n    - key: ${key}\n`)[1].split("\n    - key: ")[0];
    assert.match(block, /actionVerb: GET/);
    const desc = /\n      description: (.*)/.exec(block)[1];
    assert.ok(desc.length <= 255, `${key} description is ${desc.length} characters`);
    assert.doesNotMatch(desc, CLEAR);
  }
  const ca = text.split("\n    - key: create-assignment\n")[1].split("\n    - key: ")[0];
  assert.match(ca, /\n        planId:\n/);
  assert.match(ca, /\n        verify:\n          title: Verification search\n          type: boolean/);
  for (const m of ca.matchAll(/\n          description: (.*)/g)) assert.ok(m[1].length <= 255);
  assert.match(text, /handler: index\.stressTest/);
  assert.match(text, /handler: index\.checkPlan/);
  assert.match(text, /- key: plan-watch-updated\n      function: on-plan-watch-update/);
  const prompt = text.split("prompt: |")[1].split("conversationStarters:")[0];
  assert.match(prompt, /run check-plan/);
  assert.match(prompt, /questionsThatChangeThePlan/);
  assert.match(prompt, /Quote fragility, cheapestSearch and questionsThatChangeThePlan says as/);
});
