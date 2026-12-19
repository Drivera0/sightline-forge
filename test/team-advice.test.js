/**
 * Independent-judge fixes: blank agent inputs fall back like missing ones; the review-first rule
 * shared by plan-shift, the page and the proactive proposal; team sizes and hours (teamNotes,
 * hoursAvailable) giving numbers-from-the-backend teamAdvice through the agent and the page button.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { parseTeamNotes, teamCount, expectedPod, hoursToReach, hoursFrom, ASSUMED } from "../src/lib/teams.js";
import { sectorAreaKm2, sectorCentre, distanceM } from "../src/lib/scenario.js";
import training from "../src/data/training-mission.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`J${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const storeCopy = (site) => JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent")).sort(([a], [b]) => (a < b ? -1 : 1)));

// ---------- 1. blank inputs ----------

test("a blank projectKey (or \"null\", \"undefined\", spaces) falls back to the page the user is on", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  for (const projectKey of ["", "   ", "null", "undefined", "NULL", null]) {
    const r = await rovo.getSituation({ projectKey, context: { jira: { projectKey: P } } }, CTX);
    assert.equal(r.error, undefined, JSON.stringify(projectKey));
    assert.equal(r.started, true);
  }
  // Blank with no page context still asks which project.
  assert.match((await rovo.getSituation({ projectKey: "" }, CTX)).error, /Which Jira project/);
  // A blank issueKey does not hide the page context either.
  assert.equal((await rovo.getSituation({ projectKey: "", issueKey: " ", context: { jira: { projectKey: P } } }, CTX)).started, true);
});

test("blank optional inputs fall back to their defaults in every action that reads them", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const page = { context: { jira: { projectKey: P } } };
  const top = (await rovo.proposeAssignment({ ...page }, CTX)).proposedSector;
  assert.equal((await rovo.briefTeam({ ...page, sector: "" }, CTX)).sector, top, "brief-team: blank sector is the top sector");
  assert.equal((await rovo.briefTeam({ ...page, sector: "null" }, CTX)).sector, top);
  assert.equal((await rovo.proposeAssignment({ ...page, teamPod: "" }, CTX)).proposedSector, top, "propose-assignment: blank teamPod is 60%");
  assert.equal((await rovo.getDetections({ ...page, decision: " ", order: "" }, CTX)).order, "confidence");
  assert.match((await rovo.whatIf({ ...page, sector: "", pod: "undefined" }, CTX)).hypothetical, new RegExp(`^Sector ${top} searched at 70% POD`));
  assert.equal((await rovo.getNextSteps({ ...page, overdueHours: "" }, CTX)).overdueAfterHours, 3);
  assert.ok((await rovo.getHandover({ ...page, since: "  " }, CTX)).since);
  assert.equal((await rovo.planShift({ ...page, teams: "", teamNotes: "", hoursAvailable: "null" }, CTX)).teamsPlanned, 3);
  assert.equal((await rovo.planTeams({ ...page, teams: "undefined" }, CTX)).teamsPlanned, 3);
  // An assignee left blank is no assignee (the requester), not an error.
  assert.equal(rovo.isBlank(""), true);
  assert.equal(rovo.isBlank(" null "), true);
  assert.equal(rovo.isBlank("0"), false);
  assert.equal(rovo.isBlank(0), false);
  assert.deepEqual(rovo.cleanInputs({ a: "", b: "x", c: null, d: 0, context: { jira: { projectKey: "" } } }), { b: "x", d: 0, context: { jira: { projectKey: "" } } });
});

// ---------- 3. review first ----------

test("review first: only a report, or a photo moving a sector by 0.5 points or more; the largest change first", () => {
  const photo = (id, drop, confidence) => ({ id, decision: "pending", source: "drone detector", confidence, ifNotAPerson: { dropInPercentagePoints: drop } });
  const report = { id: "R-01", decision: "pending", source: "field report (clue)" };
  const items = [photo("D-01", 0.1, 0.06), photo("D-02", 0.7, 0.4), photo("D-03", 0.49, 0.95), photo("D-04", 1.2, 0.3), report];
  assert.deepEqual(mission.reviewFirstItems(items).map((d) => d.id), ["R-01", "D-04", "D-02"]);
  assert.deepEqual(mission.reviewFirstItems([photo("D-01", 0.1, 0.06), photo("D-03", 0.49, 0.95)]), []);
  assert.equal(mission.REVIEW_MOVES_MAP_PP, 0.5);
});

test("the page's Plan the shift gets the same review rule and the same teamAdvice as the agent", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  await mission.getMission(P);
  const { handler } = await import("../src/resolvers/index.js");
  const call = (functionKey, payload) => handler({ call: { functionKey, payload }, context: { extension: { project: { key: P } } } }, { principal: { accountId: ME } });
  const opts = { teams: 2, teamNotes: "Team A 4 people, Team B 2 people", hoursAvailable: 3 };
  const page = (await call("shiftPlan", opts)).data;
  const agent = await rovo.planShift({ projectKey: P, ...opts }, CTX);
  assert.deepEqual(page.reviewFirst, agent.reviewFirst);
  assert.deepEqual(page.reviewFirst, [], "at the start of training no photo moves a sector by half a point");
  assert.deepEqual(page.teamAdvice, agent.teamAdvice);
  const plan = (await call("planTeams", opts)).data;
  assert.deepEqual(plan.teamAdvice, agent.teamAdvice, "Plan several teams gets the same lines");
});

// ---------- 4. team sizes and hours ----------

test("team list parsing: names and sizes from plain words", () => {
  assert.deepEqual(parseTeamNotes("Team A 4 people, Team B 2 people"), [
    { name: "Team A", people: 4 },
    { name: "Team B", people: 2 },
  ]);
  assert.deepEqual(parseTeamNotes("Alpha (5); Bravo 3 searchers and Team 3"), [
    { name: "Alpha", people: 5 },
    { name: "Bravo", people: 3 },
    { name: "Team 3", people: null },
  ]);
  assert.deepEqual(parseTeamNotes("K9 team: 2\nGround 6 ppl"), [
    { name: "K9 team", people: 2 },
    { name: "Ground", people: 6 },
  ]);
  assert.deepEqual(parseTeamNotes(""), []);
  assert.deepEqual(parseTeamNotes("null"), []);
  // The list given as teams is read as the list.
  const c = teamCount({ teams: "Team A 4 people, Team B 2 people" });
  assert.equal(c.count, 2);
  assert.deepEqual(c.teams.map((t) => t.people), [4, 2]);
  // More teams listed than asked: the list wins, and it is said.
  const d = teamCount({ teams: 1, teamNotes: "A 3, B 3" });
  assert.equal(d.count, 2);
  assert.match(d.note, /names 2 teams/);
  // Seven listed: held at 6.
  assert.equal(teamCount({ teamNotes: "a 1, b 1, c 1, d 1, e 1, f 1, g 1" }).count, 6);
  assert.deepEqual(hoursFrom("6"), { hours: 6, given: true, note: null });
  assert.equal(hoursFrom("99").hours, ASSUMED.hours);
  assert.match(hoursFrom("99").note, /not 0.5 to 24 hours/);
});

test("expected POD: the coverage model 1 - e^(-W/S) with the stated assumptions", () => {
  // 2 searchers, 1 h, 0.1 km², no walk: 2 km of track, spacing 50 m, W/S = 20/50 = 0.4.
  const e = expectedPod({ people: 2, hours: 1, areaKm2: 0.1, travelKm: 0 });
  assert.ok(Math.abs(e.spacingM - 50) < 1e-9);
  assert.ok(Math.abs(e.pod - (1 - Math.exp(-0.4))) < 1e-12);
  assert.equal(e.capped, false);
  // The walk at 3 km/h comes out of the hours.
  const w = expectedPod({ people: 2, hours: 1, areaKm2: 0.1, travelKm: 1.5 });
  assert.equal(w.walkMinutes, 30);
  assert.ok(Math.abs(w.searchHours - 0.5) < 1e-12);
  // Held at the ceiling, with the time it takes to get there.
  const c = expectedPod({ people: 4, hours: 10, areaKm2: 0.1, travelKm: 0, podCap: 0.95 });
  assert.equal(c.pod, 0.95);
  assert.equal(c.capped, true);
  assert.ok(Math.abs(c.hoursToCap - (-Math.log(0.05) * 0.1e6) / 20 / 1000 / 4) < 1e-12);
  assert.ok(Math.abs(hoursToReach({ people: 2, pod: 0.95, areaKm2: 0.1 }) - 2 * c.hoursToCap) < 1e-12, "half the people, twice the time");
});

test("plan-shift with team sizes: the biggest team goes to the highest chance here now, numbers from the model, table unchanged, nothing written", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  await mission.getMission(P);
  const before = storeCopy(site);
  const plain = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  assert.equal(plain.teamAdvice, undefined, "no sizes or hours: no teamAdvice");
  const r = await rovo.planShift({ projectKey: P, teamNotes: "Team A 2 people, Team B 4 people", hoursAvailable: 1.5 }, CTX);
  assert.equal(r.error, undefined);
  assert.equal(r.teamsPlanned, 2, "two teams in the list");
  assert.equal(r.table, plain.table, "the fixed-column table is the same with or without team sizes");
  assert.equal(r.teamAdvice.length, r.plan.length + 1);
  assert.match(r.teamAdviceNote, /Quote the lines as given/);

  const area = sectorAreaKm2(training.grid, training.sectorsPerSide);
  const highest = [...r.plan].sort((a, b) => parseFloat(b.chanceHereNow) - parseFloat(a.chanceHereNow))[0];
  for (const [i, p] of r.plan.entries()) {
    const line = r.teamAdvice[i];
    const biggest = p.sector === highest.sector;
    const people = biggest ? 4 : 2;
    assert.ok(line.startsWith(`Pick ${i + 1}, ${p.sector}: send Team ${biggest ? "B (4" : "A (2"} people)`), line);
    if (biggest) assert.match(line, /the largest team, because/);
    const travelKm = distanceM(training.lkp, sectorCentre(training.grid, training.sectorsPerSide, p.sector)) / 1000;
    const e = expectedPod({ people, hours: 1.5, areaKm2: area, travelKm, podCap: training.params.podCap });
    const pc = (x) => `${Math.round(x * 1000) / 10}%`;
    assert.ok(line.includes(e.capped ? `reaches the 95% ceiling after about ${Math.round(e.hoursToCap * 10) / 10} h` : `Expected POD about ${pc(e.pod)}`), line);
    assert.ok(line.includes(`about ${e.walkMinutes} min on foot`), line);
    assert.ok(line.includes("of the last known point"), line);
  }
  const assumptions = r.teamAdvice.at(-1);
  assert.match(assumptions, /^Assumptions: sweep width 20 m per searcher/);
  assert.match(assumptions, /1\.5 h available;/);
  assert.match(assumptions, /The pick order and the table still use 60% POD per team\./);
  assert.match(r.writesToApprove[0].what, /\(team 1, Team [AB], [24] people\)/);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
  assert.equal(storeCopy(site), before, "nothing written");

  // Hours alone: travel and search time, and a prompt for sizes.
  const h = await rovo.planTeams({ projectKey: P, teams: 2, hoursAvailable: 3 }, CTX);
  assert.match(h.teamAdvice[0], /leaving \d+(\.\d)? h of searching\. Give the team's size for an expected POD\.$/);
  assert.match(h.teamAdvice.at(-1), /3 h available;/);
});

test("manifest: teamNotes and hoursAvailable on plan-teams and plan-shift, descriptions within 255 characters, prompt quotes teamAdvice", () => {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  for (const key of ["plan-teams", "plan-shift"]) {
    const block = text.split(`- key: ${key}\n`)[1].split("\n    - key: ")[0];
    assert.match(block, /teamNotes:/, key);
    assert.match(block, /hoursAvailable:/, key);
    assert.match(block, /teams:\n\s+title: [^\n]+\n\s+type: [^\n]+\n\s+required: false/, `${key}: teams is optional`);
  }
  for (const m of text.matchAll(/^\s+description: (.*)$/gm)) assert.ok(m[1].length <= 255, `${m[1].length}: ${m[1].slice(0, 60)}`);
  const prompt = text.split("prompt: |")[1].split("conversationStarters:")[0].replace(/\s+/g, " ");
  assert.match(prompt, /teamAdvice/);
  assert.match(prompt, /teamNotes/);
});
