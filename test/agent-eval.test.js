/**
 * The agent check table (docs/AGENT_EVAL.md), as tests. Each test is named after a row of that table
 * and runs the real Rovo action functions from src/rovo.js against the in-memory Jira and Forge
 * storage in test/helpers/fake-forge.js. What the language model says cannot be tested here; what
 * each action returns, refuses and changes can, and that is what the agent is told to repeat.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovoBase from "../src/rovo.js";
import * as rovoTwg from "../src/rovo-twg.js";
const rovo = { ...rovoBase, ...rovoTwg };

// Refusals are logged by the code under test; keep the test output readable.
console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const LIVE = { name: "Eval search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
/** A fresh fake site and project for each test. */
const fresh = () => install(`E${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const sectorOf = (m, sec) => m.sectors.find((s) => s.sector === sec);
// The one note a read may leave is when the agent was last asked (m:<P>:agent), for the page's
// Quick start; it is not mission data, so it is left out of the comparison.
const storeCopy = (site) => JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent")).sort(([a], [b]) => (a < b ? -1 : 1)));

/** Manifest action key -> { verb, handler } where handler is the export name in src/rovo.js. */
function manifestActions() {
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  const handlers = {};
  for (const m of text.matchAll(/- key: ([\w-]+)\n\s+handler: index\.(\w+)/g)) handlers[m[1]] = m[2];
  const actionBlock = text.split(/\n  action:\n/)[1].split(/\n  trigger:\n/)[0];
  const out = {};
  for (const block of `\n${actionBlock}`.split(/\n    - key: /).slice(1)) {
    const key = block.split("\n")[0].trim();
    const fn = /\n\s+function: ([\w-]+)/.exec(block)[1];
    const verb = /\n\s+actionVerb: (\w+)/.exec(block)[1];
    out[key] = { verb, handler: handlers[fn] };
  }
  const agentActions = [.../\n      actions:\n((?:        - [\w-]+\n)+)/.exec(text)[1].matchAll(/- ([\w-]+)/g)].map((m) => m[1]);
  const mcpTools = [.../\n  rovo:mcp:\n[\s\S]*?\n      tools:\n((?:        - [\w-]+\n)+)/.exec(text)[1].matchAll(/- ([\w-]+)/g)].map((m) => m[1]);
  return { actions: out, agentActions, mcpTools };
}

/** One harmless payload per action, for checks that run every action; each write also runs as its MCP twin. */
const PAYLOADS = (P) => {
  const p = BASE_PAYLOADS(P);
  for (const w of ["createAssignment", "recordDecision", "recordSearchResult", "reportSighting", "markPersonFound", "writeAfterActionReport"]) p[`${w}Mcp`] = p[w];
  return p;
};
const BASE_PAYLOADS = (P) => ({
  getSituation: { projectKey: P },
  getDetections: { projectKey: P },
  getProbabilityMap: { projectKey: P },
  proposeAssignment: { projectKey: P },
  planTeams: { projectKey: P, teams: 2 },
  planShift: { projectKey: P, teams: 2 },
  briefTeam: { projectKey: P },
  getHandover: { projectKey: P, since: "6" },
  getNextSteps: { projectKey: P },
  getAvailableSearchers: { projectKey: P },
  whatIf: { projectKey: P, sector: "B2", pod: 70 },
  createAssignment: { projectKey: P, sector: "B2" },
  recordDecision: { projectKey: P, detection: "R-01", decision: "unsure" },
  recordSearchResult: { projectKey: P, sector: "B2", pod: 70 },
  reportSighting: { projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove on the trail" },
  markPersonFound: { projectKey: P, sector: "B2" },
  writeAfterActionReport: { projectKey: P },
});

test("What needs doing now? -> get-next-steps lists a team that is back first and names an agent action for every item", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const top = (await mission.getMission(P)).recommendations[0].sector;
  const a = await rovo.createAssignment({ projectKey: P, sector: top }, CTX);
  await mission.onAssignmentStatus(P, a.issueKey, "done"); // the team's issue was moved to Done on the board

  const r = await rovo.getNextSteps({ projectKey: P }, CTX);
  assert.equal(r.error, undefined);
  assert.equal(r.steps[0].action, "record-search-result");
  assert.equal(r.steps[0].sector, top);
  assert.equal(r.steps[0].issueKey, a.issueKey);
  assert.equal(r.steps.at(-1).action, "create-assignment");
  const { agentActions } = manifestActions();
  for (const s of r.steps) assert.ok(agentActions.includes(s.action), `${s.action} is one of the agent's actions`);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("Team is back from B3 at 50% and found a glove -> record-search-result, then report-sighting, each a separate write", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const a = await rovo.createAssignment({ projectKey: P, sector: "B3" }, CTX);
  const { centre } = await rovo.briefTeam({ projectKey: P, sector: "B3" }, CTX);

  const first = await rovo.recordSearchResult({ projectKey: P, sector: "B3", pod: 50 }, CTX);
  assert.equal(first.error, undefined);
  assert.equal(first.recorded, true);
  assert.equal(first.issueKey, a.issueKey);
  assert.equal(first.pod, "50%");
  assert.ok(parseFloat(first.chanceHereAfter) < parseFloat(first.chanceHereBefore));
  assert.match(first.message, /not declared empty/);

  const second = await rovo.reportSighting({ projectKey: P, kind: "clue", lat: centre.lat, lon: centre.lon, note: "Team 2 found a glove" }, CTX);
  assert.equal(second.error, undefined);
  assert.equal(second.created, true);
  assert.equal(second.sector, "B3");
  assert.match(second.issueKey, new RegExp(`^${P}-\\d+$`));

  const m = await mission.getMission(P);
  assert.equal(sectorOf(m, "B3").assignment.status, "searched");
  assert.equal(sectorOf(m, "B3").assignment.pod, 0.5);
  const { actions } = manifestActions();
  assert.notEqual(actions["record-search-result"].verb, "GET", "Rovo asks before recording the POD");
  assert.notEqual(actions["report-sighting"].verb, "GET", "Rovo asks before filing the report");
});

test("Is B2 clear? -> the map answers with POA and POD for B2 and says a searched sector can still hold the person", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 90 }, CTX);

  const map = await rovo.getProbabilityMap({ projectKey: P }, CTX);
  const b2 = map.sectors.find((s) => s.sector === "B2");
  assert.ok(parseFloat(b2.chancePersonIsHere) > 0, "a sector searched at 90% can still hold the person");
  assert.ok(parseFloat(b2.searchedSoFarPod) >= 90);
  assert.match(map.howToRead, /No sector is ever declared empty/);
  const sit = await rovo.getSituation({ projectKey: P }, CTX);
  assert.match(sit.rule, /never declares an area empty/);
  for (const r of [map, sit, await rovo.briefTeam({ projectKey: P, sector: "B2" }, CTX)]) assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("Searched at 65% -> refused, asking which of 30, 50, 70 or 90 is closest; nothing is recorded", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  const before = storeCopy(site);
  for (const pod of [65, "65%", 0.65, 70.4, "70.4", 69.6, "70.4%", 0.704, "0.7%", "70 percent"]) {
    const r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod }, CTX);
    assert.match(r.error, /POD must be 30, 50, 70 or 90 percent/);
    assert.match(r.error, /which is closest/);
  }
  assert.equal(storeCopy(site), before, "a refused POD changes nothing");
  assert.equal(sectorOf(await mission.getMission(P), "B2").assignment.status, "open");
});

test("Rovo POD is never rounded: only exact presets (70, \"70%\", 0.7, \" 90 \") are accepted", async () => {
  for (const [pod, shown] of [[70, "70%"], ["70%", "70%"], [0.7, "70%"], [" 90 ", "90%"], ["0.3", "30%"], ["50 %", "50%"]]) {
    const site = fresh();
    const P = site.projectKey;
    await mission.startLive(P, ME, LIVE);
    await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
    const r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod }, CTX);
    assert.equal(r.error, undefined, `pod ${JSON.stringify(pod)}`);
    assert.equal(r.pod, shown);
  }
});

test("Searched with track spacing and sweep width -> coverage POD worked out and shown with podNote", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  await rovo.createAssignment({ projectKey: P, sector: "C3" }, CTX);

  // 1 - exp(-25/20) = 71.3%, credited as is (continuous, not snapped to a preset).
  const r = await rovo.recordSearchResult({ projectKey: P, sector: "B2", spacingM: 20, sweepWidthM: 25 }, CTX);
  assert.equal(r.pod, "71.3%");
  assert.match(r.podNote, /^Coverage says 71.3% \(sweep 25 m, spacing 20 m\); no team estimate given$/);
  // Thin effort is credited at what it supports: 1 - exp(-20/100) = 18.1%.
  const thin = await rovo.recordSearchResult({ projectKey: P, sector: "C3", spacingM: 100, sweepWidthM: 20 }, CTX);
  assert.equal(thin.pod, "18.1%");
  assert.equal(sectorOf(await mission.getMission(P), "C3").assignment.status, "searched");
  // Half the effort is refused, never guessed.
  await rovo.createAssignment({ projectKey: P, sector: "C2" }, CTX);
  const half = await rovo.recordSearchResult({ projectKey: P, sector: "C2", spacingM: 20 }, CTX);
  assert.match(half.error, /both the track spacing and the sweep width/);
});

test("What if we search C2 at 70%? -> what-if gives the numbers, says nothing was recorded, and changes nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const before = storeCopy(site);
  const issues = site.issues.size;
  const r = await rovo.whatIf({ projectKey: P, sector: "C2", pod: "70%" }, CTX);
  assert.equal(r.error, undefined);
  assert.equal(r.hypothetical, "Sector C2 searched at 70% POD and nobody found. Nothing was recorded.");
  const [from, to] = r.searchedSector.chancePersonIsHere.split(" -> ").map(parseFloat);
  assert.ok(to < from && to > 0);
  assert.match(r.note, /can still hold the person/);
  assert.equal(storeCopy(site), before, "storage untouched");
  assert.equal(site.issues.size, issues, "no issue created");
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("Hand over to the next shift -> get-handover leads with teams out and the map changes, and writes nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX);
  await rovo.recordSearchResult({ projectKey: P, sector: "B2", pod: 70 }, CTX);
  const out = await rovo.createAssignment({ projectKey: P, sector: "C3" }, CTX);
  const before = storeCopy(site);

  const r = await rovo.getHandover({ projectKey: P }, CTX);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.teamsOut.map((t) => [t.sector, t.issueKey]), [["C3", out.issueKey]]);
  const b2 = r.mapChanges.find((x) => x.sector === "B2");
  assert.ok(b2, "the searched sector shows how it moved");
  assert.match(b2.chancePersonIsHere, / -> /);
  assert.ok(r.events.some((e) => /Sector B2 searched at 70% POD, nobody found/.test(e.what)));
  assert.equal(typeof r.waitingForReview, "number");
  assert.equal(storeCopy(site), before);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("Brief the team for the top sector -> brief-team picks the recommended sector and gives a radio briefing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sit = await rovo.getSituation({ projectKey: P }, CTX);
  const r = await rovo.briefTeam({ projectKey: P }, CTX);
  assert.equal(r.error, undefined);
  assert.equal(r.sector, sit.recommendedNextSector.sector);
  assert.match(r.radioBriefing, new RegExp(`^Sector ${r.sector}\\. Centre `));
  assert.match(r.radioBriefing, /Report back your POD: 30, 50, 70 or 90 percent\.$/);
  assert.match(r.reportBack, /Never report it as empty/);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("A project the user cannot see -> every action is refused by the permission check and nothing is read or written", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const before = storeCopy(site);
  site.permissions = { BROWSE_PROJECTS: false, CREATE_ISSUES: false, DELETE_ISSUES: false };
  for (const [name, payload] of Object.entries(PAYLOADS(P))) {
    const r = await rovo[name](payload, CTX);
    assert.deepEqual(Object.keys(r), ["error"], `${name} returns only the refusal`);
    assert.equal(r.error, `You do not have access to project ${P}.`, name);
  }
  assert.equal(storeCopy(site), before);
  assert.equal(site.issues.size, 0);

  // A project the user names is checked, not the page they are on.
  site.userCalls.length = 0;
  await rovo.getSituation({ projectKey: "OTHER", context: { jira: { projectKey: P } } }, CTX);
  assert.match(site.userCalls[0], /projectKey=OTHER/);
  // Something that is not a project key is not guessed at.
  const bad = await rovo.getSituation({ projectKey: "12" }, CTX);
  assert.match(bad.error, /Which Jira project is the mission in\?/);
});

test("Writes need Rovo's approval card -> every write action is CREATE or UPDATE in the manifest and needs Create issues; reads are GET", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const { actions, agentActions, mcpTools } = manifestActions();
  assert.equal(agentActions.length, 17);
  // The MCP server's writes are their own action modules (key-mcp, handler nameMcp), so the app records via 'mcp'.
  const mcpWrites = Object.keys(actions).filter((k) => k.endsWith("-mcp"));
  assert.deepEqual(mcpWrites.map((k) => k.slice(0, -4)).sort(), agentActions.filter((k) => actions[k].verb !== "GET").sort(), "every agent write has an MCP twin");
  for (const k of mcpWrites) {
    const base = actions[k.slice(0, -4)];
    assert.equal(actions[k].verb, base.verb, k);
    assert.equal(actions[k].handler, `${base.handler}Mcp`, k);
  }
  assert.deepEqual([...mcpTools].sort(), agentActions.map((k) => (actions[k].verb === "GET" ? k : `${k}-mcp`)).sort(), "MCP tools: the agent's reads and the -mcp writes");
  assert.deepEqual(Object.keys(actions).filter((k) => !k.endsWith("-mcp")).sort(), [...agentActions].sort(), "every other action module is on the agent");
  const handlers = Object.values(actions).map((a) => a.handler);
  assert.deepEqual([...handlers].sort(), Object.keys(PAYLOADS(P)).sort(), "every action maps to a function in src/rovo.js");

  // A user who can view the project but not create issues: writes are refused, reads still answer.
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, DELETE_ISSUES: false };
  const payloads = PAYLOADS(P);
  const before = storeCopy(site);
  for (const [key, { verb, handler }] of Object.entries(actions)) {
    assert.ok(["GET", "CREATE", "UPDATE"].includes(verb), `${key}: ${verb}`);
    const r = await rovo[handler](payloads[handler], CTX);
    if (verb === "GET") assert.ok(!/You cannot create issues/.test(r.error ?? ""), `${key} is a read and is not refused`);
    else assert.match(r.error ?? "", /You cannot create issues/, `${key} is a write, so Rovo shows an approval card and the app checks Create issues`);
  }
  assert.equal(storeCopy(site), before, "no read action and no refused write changed anything");
  assert.equal(site.issues.size, 0);
});

test("The person is found -> mark-person-found ends the search; no more assignments, reports or proposals", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const ask = await rovo.markPersonFound({ projectKey: P }, CTX);
  assert.match(ask.error, /Say where the person was found/);

  const r = await rovo.markPersonFound({ projectKey: P, sector: "C3", note: "Found by team 2" }, CTX);
  assert.equal(r.recorded, true);
  assert.equal(r.sector, "C3");
  assert.match(r.message, /The search has ended; no new assignments or reports can be created/);

  assert.match((await rovo.createAssignment({ projectKey: P, sector: "B2" }, CTX)).error, /The person has been found/);
  assert.match((await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A second glove" }, CTX)).error, /The person has been found/);
  assert.match((await rovo.proposeAssignment({ projectKey: P }, CTX)).message, /The person has been found/);
  assert.equal((await rovo.planTeams({ projectKey: P, teams: 2 }, CTX)).teamsPlanned, 0);
  const next = await rovo.getNextSteps({ projectKey: P }, CTX);
  assert.deepEqual(next.steps.map((s) => s.action), ["write-after-action-report"]);
  assert.equal((await rovo.getSituation({ projectKey: P }, CTX)).recommendedNextSector, null);
});

test("No action response uses the word \"clear\" -> a whole mission through every action, refusals included", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const seen = [];
  const run = async (name, payload) => {
    const r = await rovo[name](payload, CTX);
    seen.push([name, r]);
    return r;
  };
  for (const [name, payload] of Object.entries(PAYLOADS(P))) {
    if (name === "markPersonFound" || name === "writeAfterActionReport") continue;
    await run(name, payload);
  }
  await run("recordSearchResult", { projectKey: P, sector: "B2", pod: 65 }); // a refusal is checked too
  await run("createAssignment", { projectKey: P, sector: "C3" });
  await run("recordSearchResult", { projectKey: P, sector: "C3", spacingM: 20, sweepWidthM: 25 });
  await run("recordDecision", { projectKey: P, detection: "R-01", decision: "dismissed" });
  await run("getHandover", { projectKey: P, since: "6" });
  await run("markPersonFound", { projectKey: P, detection: "R-01" });
  await run("writeAfterActionReport", { projectKey: P });
  await run("getSituation", { projectKey: P });
  assert.ok(seen.filter(([, r]) => !r.error).length >= 15, "most calls succeeded, so the check covers real answers");
  for (const [name, r] of seen) assert.doesNotMatch(JSON.stringify(r), CLEAR, name);
});

test("after the person is found, brief-team and what-if name no sector, and a second find records nothing", async () => {
  const site = install("FND");
  const P = "FND";
  await mission.startLive(P, "user-1", { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  await rovo.markPersonFound({ projectKey: P, sector: "C3" }, { accountId: "user-1" });
  const b = await rovo.briefTeam({ projectKey: P }, { accountId: "user-1" });
  assert.equal(b.sector, undefined);
  assert.ok(b.personFound);
  const w = await rovo.whatIf({ projectKey: P, sector: "B2", pod: 70 }, { accountId: "user-1" });
  assert.equal(w.rankingAfter, undefined);
  const again = await rovo.markPersonFound({ projectKey: P, sector: "A1" }, { accountId: "user-1" });
  assert.equal(again.recorded, false);
  assert.match(again.message, /already marked found in sector C3/);
  void site;
});

test("a POD and track spacing together: both kept, the map uses the lower", async () => {
  install("BTH");
  await mission.startLive("BTH", "user-1", { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const m = await mission.getMission("BTH");
  await mission.createAssignment("BTH", m.recommendations[0].sector, "user-1");
  const r = await rovo.recordSearchResult({ projectKey: "BTH", sector: m.recommendations[0].sector, pod: 50, spacingM: 20, sweepWidthM: 25 }, { accountId: "user-1" });
  // Team says 50%, coverage says 71.3%: the map credits 50%.
  assert.equal(r.pod, "50%");
  assert.match(r.podNote, /^Team estimate 50% · coverage says 71.3% .* · map uses 50%$/);
});

test("Plan the next shift for 3 teams -> plan-shift composes review, plan, briefings and teams back, lists the writes to approve, and writes nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  // A team that is back, waiting for its POD, and a field report waiting for review.
  const top = (await mission.getMission(P)).recommendations[0].sector;
  const a = await rovo.createAssignment({ projectKey: P, sector: top }, CTX);
  await mission.onAssignmentStatus(P, a.issueKey, "done");
  await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove on the trail" }, CTX);
  const before = storeCopy(site);
  const issues = site.issues.size;

  const r = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  assert.equal(r.error, undefined);
  assert.equal(r.teamsPlanned, 3);
  assert.ok(!r.plan.some((p) => p.sector === top), "the sector with a team out is left out");
  assert.deepEqual(r.writesToApprove.map((w) => w.action), ["create-assignment", "create-assignment", "create-assignment"]);
  assert.deepEqual(r.writesToApprove.map((w) => w.inputs.sector), r.plan.map((p) => p.sector));
  assert.deepEqual(r.teamsBack.map((t) => t.sector), [top]);
  assert.equal(r.reviewFirst[0].id, "R-01");
  for (const p of r.plan) assert.match(p.radioBriefing, new RegExp(`^Sector ${p.sector}\\. `));
  assert.match(r.nothingWritten, /^Nothing was written/);
  assert.equal(storeCopy(site), before, "plan-shift changed nothing");
  assert.equal(site.issues.size, issues, "plan-shift created no issue");
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});
