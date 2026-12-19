/**
 * The demo, replayed. Drives the steps of the demo video script and the Devpost "How to test it"
 * section through the mission backend and the Rovo actions, against the in-memory Jira and Forge
 * storage in test/helpers/fake-forge.js, and checks every number and label those steps say will
 * appear on screen (the "Coverage 1.25 → POD 71%" preview and the "Recall 2 teams" count use the
 * page's own formula). Timings ("within about a minute", "about 10 seconds") are approximate and
 * not checked.
 * If a step's on-screen claim changes, this test fails before the video is recorded.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import training from "../src/data/training-mission.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { buildScenario } from "../src/lib/scenario.js";
import { compareStrategies } from "../src/lib/strategy.js";
import { crossCheckPod } from "../src/lib/coverage.js";
import { podFromEffort } from "../src/lib/searchmap.js";
import { pct } from "../ui/src/format.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const CLEAR = /\bclear(ed)?\b/i;
const pctOf = (x) => Math.round(x * 100);

/** Move the mission's start back in time, as if `ms` had passed: every sweep wave falls due. */
function age(site, ms) {
  const key = `m:${site.projectKey}`;
  const rec = site.store.get(key);
  site.store.set(key, { ...rec, startedAt: new Date(Date.parse(rec.startedAt) - ms).toISOString() });
}
const sectorOf = (m, sec) => m.sectors.find((s) => s.sector === sec);
/** Every heading text in an ADF document. */
const headings = (doc) => doc.content.filter((n) => n.type === "heading").map((n) => n.content.map((c) => c.text).join(""));
const textOf = (node) => (node.text ?? "") + (node.content ?? []).map(textOf).join(" ");

test("demo replay: the video script and the Devpost test steps, end to end", async (t) => {
  const site = install("DEMO");
  const P = site.projectKey;

  // ---- Shot 2 / step 2: Start the training mission; 36 detections in six waves, labelled sightline-training.
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  assert.equal(m.kind, "training");
  assert.equal(m.totalWaves, 6);
  assert.equal(m.wavesReleased, 1);
  age(site, mission.WAVE_SPACING_MS * 10);
  m = await mission.getMission(P);
  assert.equal(m.wavesReleased, 6);
  assert.equal(m.detections.length, 36);
  assert.equal(m.sectors.length, 16);
  const detectionIssues = [...site.issues.values()].filter((i) => i.labels.includes("sightline-detection"));
  assert.equal(detectionIssues.length, 36);
  assert.ok(detectionIssues.every((i) => i.labels.includes("sightline-training")));
  // The training note the overlay and the agent repeat.
  const sit0 = await rovo.getSituation({ projectKey: P }, CTX);
  assert.equal(sit0.note, "Training mission: real aerial test photos on a simulated flight path. No real person is missing.");
  assert.equal(sit0.droneSweep, "6 of 6 waves flown");
  // Devpost "How we built it": 7 of the 36 detections are labelled people.
  assert.equal(training.detections.filter((d) => d.truePerson).length, 7);

  // ---- Shot 3 / step 3: the top detection is D-22 at 82%, a labelled person. Answer Person.
  assert.equal(m.queue.id, "D-22");
  assert.equal(pctOf(m.queue.confidence), 82);
  assert.equal(m.queue.remaining, 36);
  assert.equal(training.detections.find((d) => d.id === "D-22").truePerson, true);
  const d22 = m.detections.find((d) => d.id === "D-22");
  assert.equal(d22.labelledPerson, undefined, "no label is shown before the decision");
  await mission.decide(P, d22.issueKey, "confirmed", ME);
  m = await mission.getMission(P);
  // The page's "Training check: D-22 is a labelled person in the dataset. Your call matches."
  assert.equal(m.detections.find((d) => d.id === "D-22").labelledPerson, true);
  // Training score card: "1 of 1 correct", with the published baseline marks.
  assert.equal(m.scorecard.decided, 1);
  assert.equal(m.scorecard.correct, 1);
  assert.deepEqual([m.scorecard.baseline.precision, m.scorecard.baseline.recall], [0.59, 0.68]);
  // The decision is a comment on the issue, posted as the reviewer, naming them.
  assert.match(site.issues.get(d22.issueKey).comments.join("\n"), new RegExp(ME));
  assert.deepEqual(site.commentsBy.filter(([k]) => k === d22.issueKey).at(-1), [d22.issueKey, "user"]);

  // ---- Shot 5 / step 2: D-22's sector is the top pick; send a team there. The pick moves on to the
  // most likely sector with no team out.
  const top = m.recommendations[0].sector;
  assert.equal(top, d22.sector, "a confirmed sighting goes first");
  assert.equal(top, "C3");
  const a1 = await mission.createAssignment(P, top, ME);
  assert.match(a1.issueKey, new RegExp(`^${P}-\\d+$`));
  m = await mission.getMission(P);
  const next = m.recommendations[0].sector;
  assert.equal(next, "B2", "sectors with a team out are skipped");

  // ---- Shot 5 / step 3: a team searches B2 at 70% and finds nobody: B2 drops, every other sector rises,
  // C3 included, and the pick moves to B3.
  const a2 = await mission.createAssignment(P, next, ME);
  // Optional in step 3: From spacing…, spacing 20 and sweep width 25 shows "Coverage 1.25 → POD 71%"
  // (the panel's own formula and formatter); with the team's 70% the map uses the lower figure, 70%.
  const typed = podFromEffort({ spacingM: "20", sweepWidthM: "25" });
  assert.equal(`Coverage ${Math.round(typed.coverage * 100) / 100} → POD ${pct(typed.pod)}`, "Coverage 1.25 → POD 71%");
  assert.equal(crossCheckPod({ podTeam: 0.7, effort: { spacingM: 20, sweepWidthM: 25 } }).pod, 0.7);
  const before = await mission.getMission(P);
  await mission.completeAssignment(P, a2.issueKey, 0.7, ME);
  m = await mission.getMission(P);
  assert.equal((sectorOf(before, next).poa * 100).toFixed(1), "7.8");
  assert.equal((sectorOf(m, next).poa * 100).toFixed(1), "2.5");
  for (const s of m.sectors.filter((x) => x.sector !== next)) assert.ok(s.poa > sectorOf(before, s.sector).poa, `${s.sector} rises`);
  assert.ok(sectorOf(m, next).poa > 0, "the searched sector can still hold the person");
  assert.equal(m.recommendations[0].sector, "B3");
  assert.match(site.issues.get(a2.issueKey).comments.join("\n"), /not declared empty/);
  assert.match(site.issues.get(a2.issueKey).comments.join("\n"), /the map moves probability to other sectors/);
  assert.equal(site.issues.get(a2.issueKey).status, "done", "the B2 assignment moves to done");

  // ---- Step 4: "What needs doing now?" names strong detections to review, starting with D-07, then B3.
  const steps = await mission.nextSteps(P);
  const stepsText = JSON.stringify(steps);
  const review = steps.steps.find((x) => x.action === "record-decision");
  assert.match(review.what, /not reviewed yet, starting with D-07[,.]/, stepsText);
  const nextSector = steps.steps.find((x) => /^Next sector to search:/.test(x.what));
  assert.match(nextSector.what, /^Next sector to search: B3\./, stepsText);
  // "with its numbers (POA, POD so far, and a team's chance of a find)"
  assert.match(nextSector.what, /chance the person is in .*POD.*would find them with .* probability/, stepsText);
  assert.ok(steps.steps.indexOf(review) < steps.steps.indexOf(nextSector), "the detections come before the next sector");

  // ---- Shot 6: "I have three teams, where should they go?" plans B3, C2, A2; each pick's numbers
  // assume the teams before it find nobody. A2 ties with seven other sectors at the same chance of a
  // find and the same distance from the last known point, so it is listed by name, and says so.
  const plan = await mission.planTeams(P, 3);
  assert.equal(plan.teamPod, 0.6);
  const planned = plan.plan.map((p) => p.sector);
  assert.deepEqual(planned, ["B3", "C2", "A2"]);
  for (let i = 1; i < 3; i++) assert.ok(plan.plan[i].cumulativePos > plan.plan[i - 1].cumulativePos);
  assert.match(plan.plan[1].reason, /^If the team before it find nobody/);
  assert.equal(plan.plan[2].tiedWith, 7);
  assert.match(plan.plan[2].reason, /Tied with 7 other sectors at 3\.5% chance of a find; as near to the last known point as the next one, so listed by name\./);
  // Shot 6 asks "Plan the next shift for 3 teams" (plan-shift): the review line, the same three
  // sectors each with a radio briefing, and nothing written.
  const storeBefore = JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent")));
  const shift = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  assert.equal(shift.error, undefined, shift.error);
  assert.deepEqual(shift.plan.map((p) => p.sector), ["B3", "C2", "A2"]);
  assert.ok(shift.plan.every((p) => p.radioBriefing && p.chanceHereNow && p.chanceThisTeamFindsThemIfEarlierFindNobody));
  // Every pending photo here moves its sector by under half a percentage point, so the shift plan
  // lists none and says so, with how many are waiting.
  assert.deepEqual(shift.reviewFirst, []);
  assert.equal(shift.reviewNote, "No pending review would move the map much right now. 35 are waiting for review.");
  assert.ok(shift.summary.startsWith(shift.reviewNote), shift.summary);
  assert.deepEqual(shift.writesToApprove.map((w) => [w.action, w.inputs.sector]), [["create-assignment", "B3"], ["create-assignment", "C2"], ["create-assignment", "A2"]]);
  assert.match(shift.nothingWritten, /^Nothing was written/);
  assert.equal(JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent"))), storeBefore, "plan-shift writes nothing");

  // The situation the agent reads: the backlog, one team out (C3) and the pick with POA, POD and POS.
  const sit = await rovo.getSituation({ projectKey: P }, CTX);
  assert.equal(sit.detections.total, 36);
  assert.equal(sit.detections.needsReview, 35);
  assert.equal(sit.assignments.filter((a) => a.status !== "searched").length, 1);
  assert.match(sit.recommendedNextSector.reason, /chance the person is in .*searched so far to .* POD\. A team searching it at 60% POD would find them with .* probability\./);
  assert.ok(!CLEAR.test(JSON.stringify(sit)));

  // Step 4: the agent assigns a team to B3 (after Rovo's approval card).
  const ca = await rovo.createAssignment({ projectKey: P, sector: "B3" }, CTX);
  assert.equal(ca.error, undefined, ca.error);
  const b3 = ca.issueKey;
  assert.equal(site.issues.get(b3).summary, "Search sector B3");
  assert.equal(site.issues.get(b3).assignee, ME, "assigned to you");
  assert.equal(site.issues.get(b3).status, "indeterminate", "in progress");

  // Also try: drag B3 to Done on the board: the team is back, a POD is asked for, the map does not move.
  const beforeDrag = await mission.getMission(P);
  site.issues.get(b3).status = "done";
  const r = await mission.onAssignmentStatus(P, b3, "done");
  assert.deepEqual(r, { handled: true, sector: "B3" });
  m = await mission.getMission(P);
  assert.equal(sectorOf(m, "B3").assignment.returned, true);
  assert.deepEqual(m.sectors.map((s) => s.poa), beforeDrag.sectors.map((s) => s.poa), "the map is left alone until a POD is recorded");
  assert.ok(JSON.stringify(await mission.nextSteps(P)).includes(`Team for B3 is back (${b3})`));

  // ---- Shot 8 / step 5: Person found at D-22 by the team sent to C3, then the after-action report.
  const found = await mission.markFound(P, { detectionId: "D-22", note: "Found by Team 1 near the creek, cold but walking" }, ME);
  assert.equal(found.sector, d22.sector);
  assert.equal(found.detectionId, "D-22");
  m = await mission.getMission(P);
  assert.ok(m.found && Number.isInteger(m.found.minutesFromStart), "the banner has a time to find");
  assert.equal(m.found.sector, "C3", "Person found in sector C3");
  // The banner's "Recall 2 teams (C3 and B3)": the page counts sectors whose team is not searched or recalled.
  const out = m.sectors.filter((s) => s.assignment && s.assignment.status !== "searched" && s.assignment.status !== "recalled");
  assert.deepEqual(out.map((s) => s.sector).sort(), ["B3", "C3"]);
  assert.equal((await mission.planTeams(P, 3)).plan.length, 0, "no more teams once the person is found");
  const { issueKey: aar } = await mission.createAfterActionReport(P, ME);
  const report = site.issues.get(aar);
  assert.ok(report.labels.includes("sightline-after-action"));
  const doc = report.description;
  // "outcome, sector table, training score, decision log with names and times, method and limits"
  assert.deepEqual(headings(doc), [
    "Outcome",
    "Summary",
    "Sectors",
    "Confirmed sightings and credible leads",
    "Training score: the review against the dataset labels",
    "Decision log",
    "Agent accountability",
    "Method and limits",
  ]);
  const body = textOf(doc);
  assert.match(body, /Training mission\..*No real person was missing\./);
  assert.match(body, new RegExp(`Person found\\..*Found in sector ${d22.sector}`));
  assert.match(body, /Correct decisions.*1 of 1/);
  assert.match(body, /Drone sweep: 6 of 6 waves flown\./);
  const sectorTable = doc.content[doc.content.findIndex((n) => n.type === "heading" && textOf(n) === "Sectors") + 1];
  assert.equal(sectorTable.type, "table");
  assert.equal(sectorTable.content.length, 17, "a header row and 16 sectors");
  const log = doc.content[doc.content.findIndex((n) => n.type === "heading" && textOf(n) === "Decision log") + 1];
  assert.ok(log.content.length >= 6, "every decision is in the log");
  assert.ok(log.content.every((li) => JSON.stringify(li).includes('"mention"') && /GMT/.test(textOf(li))), "each with a name and a time");
  assert.ok(JSON.stringify(doc).includes('"text":"Sightline never declares an area empty. A sector searched at high POD can still hold the person."'));
  assert.ok(!CLEAR.test(body));

  // ---- Step 8: Reset mission deletes every issue the training mission created.
  await mission.resetMission(P, ME);
  assert.equal([...site.issues.values()].filter((i) => i.labels.includes("sightline-training")).length, 0);
  assert.equal((await mission.getMission(P)).started, false);
});

test("demo replay, shot 9: teams to reach a 50% chance of a find (simulation, 16 sectors, POD 60%)", () => {
  const run = (priorScaleM, radiusM) =>
    compareStrategies(buildScenario({ name: "sim", lat: 49.37, lon: -122.945, radiusM, priorScaleM }), { teams: 24, teamPod: 0.6 }).teamsToHalf;
  // "Person stayed close: Sightline 5, rank once 7, grid sweep 11."
  const close = run(150, 1000);
  assert.deepEqual([close.sightline, close.static, close.sweep], [5, 7, 11]);
  // "Flat starting map: 15, 15, 15."
  const flat = run(1500, 2000);
  assert.deepEqual([flat.sightline, flat.static, flat.sweep], [15, 15, 15]);
});

test("demo replay, shot 10: a Rovo agent with seventeen actions and no requests outside Atlassian", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  const agentActions = [.../\n      actions:\n((?:        - [\w-]+\n)+)/.exec(text)[1].matchAll(/- ([\w-]+)/g)];
  assert.equal(agentActions.length, 17);
  for (const mod of ["jira:projectPage:", "jira:issuePanel:", "rovo:agent:", "trigger:", "scheduledTrigger:"]) assert.ok(text.includes(`\n  ${mod}\n`), mod);
  assert.ok(!/\n\s+external:/.test(text), "no external addresses declared");
});
