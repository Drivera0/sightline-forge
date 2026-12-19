/**
 * plan-shift: the Search Coordinator plans the next shift in one read by composing the existing
 * reads (review impact, planTeams, teamBriefing, nextSteps). Checks that it matches those reads, that
 * it writes nothing, that it is refused like every action, and its teams bounds. Also the Insights >
 * Agent log data: every write made through the Rovo agent, from getMission.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";
import { agentLog } from "../src/backend/accountability.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const LIVE = { name: "Shift search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
let n = 0;
const fresh = () => install(`S${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
const storeCopy = (site) => JSON.stringify([...site.store].filter(([k]) => !k.endsWith(":agent")).sort(([a], [b]) => (a < b ? -1 : 1)));

test("plan-shift is the composition of the existing reads: review impact top 3, planTeams, briefings", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const r = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  assert.equal(r.error, undefined);

  // At the start of training every pending photo moves its sector by under half a percentage point:
  // nothing is listed, and a plain line says how many are waiting.
  const byImpact = await rovo.getDetections({ projectKey: P, decision: "pending", order: "impact" }, CTX);
  assert.ok(byImpact.detections.every((d) => d.ifNotAPerson && d.ifNotAPerson.dropInPercentagePoints < 0.5));
  assert.deepEqual(r.reviewFirst, []);
  assert.equal(r.pendingReviewCount, byImpact.count);
  const largest = Math.max(...byImpact.detections.map((d) => d.ifNotAPerson.dropInPercentagePoints));
  assert.equal(
    r.reviewNote,
    `None of the ${byImpact.count} detections or reports waiting would move any sector's chance by 0.5 percentage points or more (the largest is ${largest} points). Review them in the Review queue's order, most confident first, when someone is free.`,
  );
  assert.ok(r.summary.startsWith(r.reviewNote), r.summary);

  // The to-do list names the same basis, so the two read as consistent.
  const todo = await rovo.getNextSteps({ projectKey: P }, CTX);
  const reviewStep = todo.steps.find((x) => x.action === "record-decision");
  if (reviewStep) {
    assert.equal(reviewStep.order, "most confident first");
    assert.match(reviewStep.what, /most confident first/);
  }

  const planned = await mission.planTeams(P, 2);
  assert.deepEqual(
    r.plan.map((p) => p.sector),
    planned.plan.map((p) => p.sector),
  );
  assert.deepEqual(
    r.plan.map((p) => p.chanceFoundByPlanSoFar),
    planned.plan.map((p) => pct(p.cumulativePos)),
  );
  for (const p of r.plan) assert.equal(p.radioBriefing, (await mission.teamBriefing(P, p.sector)).radioBriefing);
  assert.equal(r.assumedTeamPod, "60%");
  assert.ok(r.summary.includes(`Send 2 teams to ${r.plan.map((p) => p.sector).join(", ")}`), r.summary);
  assert.equal(r.note, "Training mission: no real person is missing.");
});

test("plan-shift writes nothing and never proposes a decision or a POD", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  await mission.getMission(P); // release due waves first, so the comparison sees only plan-shift
  const before = storeCopy(site);
  const issues = site.issues.size;
  const r = await rovo.planShift({ projectKey: P }, CTX);
  assert.equal(storeCopy(site), before);
  assert.equal(site.issues.size, issues);
  assert.equal(r.teamsAsked, 3, "3 teams when none is given");
  assert.ok(r.writesToApprove.length > 0);
  for (const [i, w] of r.writesToApprove.entries()) {
    assert.equal(w.n, i + 1);
    assert.equal(w.action, "create-assignment");
    assert.deepEqual(Object.keys(w.inputs).sort(), ["planId", "projectKey", "sector"]);
    assert.equal(w.inputs.projectKey, P);
  }
  assert.ok(!JSON.stringify(r.writesToApprove).includes("record-decision"));
  assert.ok(!JSON.stringify(r.writesToApprove).includes("record-search-result"));
  assert.match(r.nothingWritten, /Nothing was written/);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("team count: plan-shift and plan-teams accept 1 to 6, hold anything else at the nearest end and say so, blank means 3; nothing written", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const before = storeCopy(site);
  const cases = [
    [0, 1, "Planned 1 team, the fewest Sightline plans (asked for 0)."],
    [-1, 1, "Planned 1 team, the fewest Sightline plans (asked for -1)."],
    [7, 6, "Planned 6 teams, the most Sightline plans at once (asked for 7)."],
    [9, 6, "Planned 6 teams, the most Sightline plans at once (asked for 9)."],
    [2.5, 3, "Planned 3 teams (asked for 2.5, rounded)."],
    ["lots", 3, '"lots" is not a number of teams, so Sightline planned 3, the default.'],
  ];
  for (const [teams, planned, note] of cases) {
    for (const r of [await rovo.planShift({ projectKey: P, teams }, CTX), await rovo.planTeams({ projectKey: P, teams }, CTX)]) {
      assert.equal(r.error, undefined, String(teams));
      assert.equal(r.teamsPlanned, planned, String(teams));
      assert.equal(r.teamsNote, note, String(teams));
    }
    const shift = await rovo.planShift({ projectKey: P, teams }, CTX);
    assert.ok(shift.summary.startsWith(note), shift.summary);
    assert.ok((await rovo.planTeams({ projectKey: P, teams }, CTX)).message.startsWith(note));
  }
  // Blank, whitespace, "null" and missing all mean 3 in both, with no note.
  for (const teams of [undefined, "", "  ", "null", null]) {
    for (const r of [await rovo.planShift({ projectKey: P, teams }, CTX), await rovo.planTeams({ projectKey: P, teams }, CTX)]) {
      assert.equal(r.teamsPlanned, 3, JSON.stringify(teams));
      assert.equal(r.teamsNote, undefined);
    }
  }
  assert.equal((await rovo.planShift({ projectKey: P, teams: 1 }, CTX)).teamsPlanned, 1);
  assert.equal((await rovo.planShift({ projectKey: P, teams: "6" }, CTX)).teamsPlanned, 6);
  assert.equal(storeCopy(site), before);
});

test("plan-shift is refused for a user who cannot browse the project, and reads nothing", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  site.permissions = { BROWSE_PROJECTS: false, CREATE_ISSUES: false, DELETE_ISSUES: false };
  const r = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  assert.deepEqual(r, { error: `You do not have access to project ${P}.` });
  // A viewer without Create issues may still plan: it is a read.
  site.permissions = { BROWSE_PROJECTS: true, CREATE_ISSUES: false, DELETE_ISSUES: false };
  assert.equal((await rovo.planShift({ projectKey: P, teams: 2 }, CTX)).teamsPlanned, 2);
});

test("plan-shift after the person is found plans nothing and proposes no writes", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  await rovo.markPersonFound({ projectKey: P, sector: "C3" }, CTX);
  const r = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  assert.ok(r.personFound);
  assert.deepEqual(r.writesToApprove, []);
  assert.equal(r.plan, undefined);
  assert.doesNotMatch(JSON.stringify(r), CLEAR);
});

test("the page's Plan the shift resolver returns the same plan as the agent", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const fromAgent = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  const fromPage = await mission.shiftPlan(P, 3);
  assert.deepEqual(fromPage, fromAgent);
});

// ---------- Insights > Agent log ----------

test("agent log: getMission lists every write made through the Rovo agent, newest first, and none made in the page", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const empty = (await mission.getMission(P)).agentLog;
  assert.deepEqual(empty.entries, []);
  assert.equal(empty.viaRovo, 0);

  const recs = (await mission.getMission(P)).recommendations;
  const viaRovo = recs[0].sector;
  const inPage = recs[1].sector;
  await mission.createAssignment(P, inPage, ME); // made in the page: not in the agent log
  const a = await rovo.createAssignment({ projectKey: P, sector: viaRovo }, CTX);
  await rovo.recordSearchResult({ projectKey: P, sector: viaRovo, pod: 70 }, CTX);
  const rep = await rovo.reportSighting({ projectKey: P, kind: "clue", lat: LIVE.lat, lon: LIVE.lon, note: "A glove" }, CTX);
  await rovo.recordDecision({ projectKey: P, detection: rep.id, decision: "unsure" }, CTX);

  const log = (await mission.getMission(P)).agentLog;
  assert.equal(log.viaRovo, 4);
  assert.equal(log.entries.length, 4);
  assert.deepEqual(new Set(log.entries.map((e) => e.kind)), new Set(["assignment", "searchResult", "sighting", "decision"]));
  for (const e of log.entries) {
    assert.equal(e.by, ME, "the person who approved it in Rovo");
    assert.ok(e.at && e.issueKey, e.kind);
  }
  for (let i = 1; i < log.entries.length; i++) assert.ok(log.entries[i - 1].at >= log.entries[i].at, "newest first");
  const asg = log.entries.find((e) => e.kind === "assignment");
  assert.equal(asg.issueKey, a.issueKey);
  assert.equal(asg.what, `Assigned a team to sector ${viaRovo}`);
  assert.equal(log.entries.find((e) => e.kind === "searchResult").what, `Recorded sector ${viaRovo} searched at 70% POD, nobody found`);
  assert.ok(!log.entries.some((e) => e.what.includes(`sector ${inPage}`)), "the page's assignment is not in the agent log");
  assert.ok(log.lines.length > 0);
  assert.doesNotMatch(JSON.stringify(log), CLEAR);
});

test("agent log: earlier rounds, the find and the report through Rovo are listed; records with no channel are not", () => {
  const rows = agentLog({
    mission: {
      startedAt: "2026-12-01T00:00:00Z",
      startedBy: ME,
      found: { at: "2026-12-01T05:00:00Z", by: "u2", sector: "C3", detectionId: "R-02", issueKey: "X-9", via: "rovo" },
      report: { at: "2026-12-01T06:00:00Z", by: ME, issueKey: "X-10", via: "rovo" },
    },
    decisions: { "D-01": { decision: "dismissed", decidedAt: "2026-12-01T01:00:00Z", decidedBy: ME, issueKey: "X-1" } },
    assignments: {
      B2: {
        issueKey: "X-5",
        status: "open",
        createdAt: "2026-12-01T04:00:00Z",
        createdBy: ME,
        earlier: [{ issueKey: "X-3", pod: 0.5, createdAt: "2026-12-01T02:00:00Z", createdBy: ME, via: "rovo", searchedAt: "2026-12-01T03:00:00Z", searchedBy: "u2", searchedVia: "rovo" }],
      },
    },
  });
  assert.deepEqual(
    rows.map((r) => [r.kind, r.issueKey, r.by]),
    [
      ["afterActionReport", "X-10", ME],
      ["found", "X-9", "u2"],
      ["searchResult", "X-3", "u2"],
      ["assignment", "X-3", ME],
    ],
  );
  assert.equal(rows[1].what, "Marked the person found in sector C3 (R-02)");
  assert.equal(rows[2].what, "Recorded sector B2 searched at 50% POD, nobody found");
  assert.deepEqual(agentLog({}), []);
});

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("plan rows give today's chance and the chance if earlier teams find nobody, labelled apart", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  const today = Object.fromEntries(m.sectors.map((s) => [s.sector, pct(s.poa)]));
  for (const r of [await rovo.planTeams({ projectKey: P, teams: 3 }, CTX), await rovo.planShift({ projectKey: P, teams: 3 }, CTX)]) {
    assert.equal(r.plan.length, 3);
    for (const p of r.plan) {
      assert.equal(p.chanceHereNow, today[p.sector], `chanceHereNow for ${p.sector} is the map's figure`);
      assert.equal(p.chancePersonIsHere, undefined, "the ambiguous key is gone");
    }
    // The first pick has no earlier team, so both figures agree; later picks rank by the conditional one.
    assert.equal(r.plan[0].chanceHereIfEarlierFindNobody, r.plan[0].chanceHereNow);
    assert.ok(r.plan.slice(1).some((p) => p.chanceHereIfEarlierFindNobody !== p.chanceHereNow));
    assert.match(r.plan[1].reason, new RegExp(`${esc(r.plan[1].chanceHereNow)} chance the person is there now, ${esc(r.plan[1].chanceHereIfEarlierFindNobody)} if the team before it find nobody`));
  }
  const shift = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  assert.match(shift.howToReadPlan, /assume the earlier teams find nobody/);
  assert.match(shift.writesToApprove[0].what, /chance the person is there now/);
  // The radio briefing quotes today's chance, the same figure as chanceHereNow.
  for (const p of shift.plan) assert.ok(p.radioBriefing.includes(p.chanceHereNow), `${p.sector}: ${p.radioBriefing}`);
});

test("review first: a field report is listed first and photos that do not move the map are left out", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  await mission.getMission(P);
  await rovo.reportSighting({ projectKey: P, kind: "clue", lat: 49.37, lon: -122.945, note: "A glove on the trail" }, CTX);
  const r = await rovo.planShift({ projectKey: P, teams: 2 }, CTX);
  const byImpact = await rovo.getDetections({ projectKey: P, decision: "pending", order: "impact" }, CTX);
  assert.equal(r.reviewNote, undefined);
  assert.ok(r.reviewFirst[0].source.startsWith("field report"), "the report comes first");
  for (const d of r.reviewFirst.slice(1)) {
    const ref = byImpact.detections.find((x) => x.id === d.id);
    assert.ok(ref.ifNotAPerson.dropInPercentagePoints >= 0.5, `${d.id} moves the map by half a point or more`);
    assert.ok(d.why.startsWith(ref.ifNotAPerson.says), d.id);
  }
  // A photo that moves its sector by under half a point (for example 0.1 points) is never listed,
  // however confident: at the start of training that is every photo, so only the report is listed.
  const small = byImpact.detections.filter((d) => d.ifNotAPerson && d.ifNotAPerson.dropInPercentagePoints < 0.5).map((d) => d.id);
  assert.ok(small.length > 0);
  assert.ok(!r.reviewFirst.some((d) => small.includes(d.id)), "a photo that barely moves the map is never listed");
  assert.deepEqual(r.reviewFirst.map((d) => d.source.startsWith("field report")), [true]);
  assert.ok(r.reviewFirst.length <= 3);
  assert.ok(r.summary.startsWith(`Review ${r.reviewFirst.map((d) => d.id).join(", ")} first (${r.pendingReviewCount} are waiting in all).`), r.summary);
});

test("an assignment made through Rovo says the user asked the Search Coordinator and approved it, not that it proposed", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const a = await rovo.createAssignment({ projectKey: P, sector }, CTX);
  const text = site.issues.get(a.issueKey).comments.join("\n");
  assert.ok(text.includes(`asked the Search Coordinator (Rovo) to assign sector ${sector} and approved it in Rovo.`), text);
  assert.doesNotMatch(text, /proposal/);
});

test("plan table: fixed headers, conditional column only from pick 2, the same table in plan-teams and plan-shift", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const teams = await rovo.planTeams({ projectKey: P, teams: 3 }, CTX);
  const shift = await rovo.planShift({ projectKey: P, teams: 3 }, CTX);
  const header = "| Pick | Sector | Chance here now | Chance here if earlier teams find nobody | Chance this team finds them |";
  for (const r of [teams, shift]) {
    const lines = r.table.split("\n");
    assert.equal(lines[0], header);
    assert.equal(lines[1], "| --- | --- | --- | --- | --- |");
    assert.equal(lines.length, 2 + r.plan.length);
    r.plan.forEach((p, i) => {
      const cells = lines[2 + i].split("|").slice(1, -1).map((c) => c.trim());
      assert.equal(cells.length, 5);
      assert.equal(cells[0], String(i + 1));
      assert.equal(cells[1], p.sector);
      assert.equal(cells[2], p.chanceHereNow);
      // Pick 1 has no earlier team: its conditional cell is a dash, never a number.
      assert.equal(cells[3], i === 0 ? "—" : p.chanceHereIfEarlierFindNobody);
      assert.equal(cells[4], p.chanceThisTeamFindsThemIfEarlierFindNobody);
    });
    // Only "Chance here now" may be called POA; no header says POA.
    assert.ok(!/POA/.test(lines[0]));
    assert.match(r.tableNote, /Only "Chance here now" is the sector's POA/);
    assert.match(r.tableNote, /from pick 2 on, the last two columns assume the earlier teams find nobody/);
    assert.ok(!CLEAR.test(r.table + r.tableNote));
  }
  assert.equal(teams.table, shift.table, "the agent gets the same table from both actions");
  // No plan, no table.
  assert.equal(mission.planTable([]), null);
  // The prompt and both action descriptions tell the agent to show the table as given.
  const text = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8").replace(/\r/g, "");
  const prompt = text.split("prompt: |")[1].split("conversationStarters:")[0].replace(/\s+/g, " ");
  assert.equal(prompt.match(/table field shown exactly as given|Show its table field exactly as given/g).length, 2);
  assert.match(prompt, /never call any figure POA except "Chance here now"/);
  for (const key of ["plan-teams", "plan-shift"]) {
    const desc = text.split(`- key: ${key}\n`)[1].split("description: ")[1].split("\n")[0];
    assert.match(desc, /exactly as given/, key);
    assert.match(desc, /Chance here now/, key);
  }
});
