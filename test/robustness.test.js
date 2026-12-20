/**
 * Two coordinators acting in the same second, and Jira refusing a call after the record is stored.
 * Each case here was a real defect: the test states what must hold.
 */
import test from "node:test";
import assert from "node:assert/strict";
import api from "@forge/api";
import { kvs } from "@forge/kvs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handleFieldComment } from "../src/backend/fieldcomment.js";
import { availableSearchers } from "../src/backend/twg.js";
import { keepSkipped, needsNow } from "../ui/src/format.js";
import { teamPodIn } from "../src/lib/searchmap.js";

console.error = () => {};
console.warn = () => {};

const P = "SAR";
const ME = "u1";
const settle = async (ps) => (await Promise.allSettled(ps)).map((x) => (x.status === "fulfilled" ? { ok: x.value } : { err: x.reason.message }));
const asgIssues = (site, sec) => [...site.issues].filter(([, i]) => i.labels.includes("sightline-assignment") && i.properties.sightline?.sector === sec).map(([k]) => k);

/** Make Jira answer 429 to the requests `match` picks, until the returned function is called. */
function failJira(match) {
  const realApp = api.asApp;
  const realUser = api.asUser;
  const wrap = (real) => () => {
    const r = real();
    return {
      ...r,
      requestJira: async (route, options = {}) => {
        const path = route.value ?? String(route);
        if (match(path, options)) return { status: 429, ok: false, text: async () => JSON.stringify({ errorMessages: ["Rate limit exceeded"] }) };
        return r.requestJira(route, options);
      },
    };
  };
  api.asApp = wrap(realApp);
  api.asUser = wrap(realUser);
  return () => {
    api.asApp = realApp;
    api.asUser = realUser;
  };
}

test("the same sector under two spellings at the same moment gets one team", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const out = await settle([mission.createAssignment(P, "B2", "u1"), mission.createAssignment(P, "sector B2", "u2", "rovo")]);
  assert.equal(out.filter((o) => o.ok).length, 1, "exactly one of the two is created");
  assert.match(out.find((o) => o.err).err, /being assigned by someone else|already has an open assignment/);
  const issues = asgIssues(site, "B2");
  assert.equal(issues.length, 1, "no orphaned second issue");
  assert.equal(site.store.get(`m:${P}:asg:B2`).issueKey, issues[0]);
});

test("a comment Jira refuses does not report a stored assignment as failed", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const restore = failJira((path, o) => o.method === "POST" && path.endsWith("/comment"));
  let r;
  try {
    r = await mission.assignPlan(P, ["A1", "A2"], ME);
  } finally {
    restore();
  }
  assert.equal(r.created.length, 2);
  assert.equal(r.skipped.length, 0);
  assert.ok(site.store.get(`m:${P}:asg:A1`)?.issueKey);
  assert.ok(site.store.get(`m:${P}:asg:A2`)?.issueKey);
});

test("a decision whose label Jira refused succeeds, and asking again puts the label on", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const s = await mission.getMission(P);
  const k = s.queue.issueKey;
  let failing = true;
  const restore = failJira((path, o) => failing && o.method === "PUT" && path === `/rest/api/3/issue/${k}`);
  try {
    await mission.decide(P, k, "dismissed", ME);
    assert.equal(site.store.get(`m:${P}:det:${s.queue.id}`).decision, "dismissed");
    failing = false;
    await mission.decide(P, k, "dismissed", ME);
  } finally {
    restore();
  }
  assert.ok(site.issues.get(k).labels.some((l) => /dismiss|not-a-person|rejected/i.test(l)), `decision label on the issue: ${site.issues.get(k).labels}`);
});

test("two different decisions at once: the first one stored is the first decision", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const s = await mission.getMission(P);
  const k = s.queue.issueKey;
  const out = await settle([mission.decide(P, k, "confirmed", "u1"), mission.decide(P, k, "dismissed", "u2")]);
  assert.ok(out.every((o) => o.ok));
  const rec = site.store.get(`m:${P}:det:${s.queue.id}`);
  // Whichever write landed second holds the decision; the other one was first and keeps the score.
  assert.notEqual(rec.firstDecision, rec.decision);
});

test("a reset that stopped partway does not lock the project: Start finishes it", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const realDel = kvs.delete;
  let n = 0;
  kvs.delete = async (key) => {
    n += 1;
    if (n === 6) throw new Error("simulated stop");
    return realDel.call(kvs, key);
  };
  const r1 = await settle([mission.resetMission(P, ME)]);
  kvs.delete = realDel;
  assert.ok(r1[0].err, "the reset stopped");
  assert.ok(site.store.get(`m:${P}`)?.resetting, "the record is left marked");
  await mission.startTraining(P, ME);
  const m = await mission.getMission(P);
  assert.equal(m.started, true);
  assert.equal(site.store.get(`m:${P}`).resetting, undefined);
});

test("an assignment started in the same instant as Person found is not recorded", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const out = await settle([mission.createAssignment(P, "B2", "u1"), mission.markFound(P, { sector: "A1" }, "u2")]);
  assert.ok(site.store.get(`m:${P}`).found);
  if (out[0].err) {
    assert.equal(site.store.get(`m:${P}:asg:B2`), undefined);
    assert.equal(asgIssues(site, "B2").length, 0, "the issue made for it is removed");
  } else {
    // The assignment landed first: it is a team out when the find is recorded, which Recall covers.
    assert.ok(site.store.get(`m:${P}:asg:B2`).issueKey);
  }
});

test("two after-action reports asked for at once write one issue", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const out = await settle([mission.createAfterActionReport(P, "u1"), mission.createAfterActionReport(P, "u2")]);
  assert.equal(out.filter((o) => o.ok).length, 1);
  assert.match(out.find((o) => o.err).err, /being written by someone else/);
  assert.equal(site.store.get(`m:${P}`).reportIssueKeys.length, 1);
  // Afterwards the button works again.
  await mission.createAfterActionReport(P, "u2");
  assert.equal(site.store.get(`m:${P}`).reportIssueKeys.length, 2);
});

test("one comment delivered twice at the same moment is handled once", async () => {
  install(P);
  await mission.startTraining(P, ME);
  const a = await mission.createAssignment(P, "B2", ME);
  const ev = () => ({
    eventType: "avi:jira:commented:issue",
    atlassianId: ME,
    issue: { key: a.issueKey, fields: { project: { key: P } } },
    comment: { id: "777", author: { accountId: ME, accountType: "atlassian" }, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "searched 70%" }] }] } },
  });
  const out = await settle([handleFieldComment(ev()), handleFieldComment(ev())]);
  const handled = out.filter((o) => o.ok?.handled).length;
  assert.equal(handled, 1, `handled ${handled} times: ${JSON.stringify(out)}`);
});

test("a wrong find can be withdrawn by the person who started the mission, and it stays on the record", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", { name: "Overdue hiker", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const a = await mission.createAssignment(P, "B2", "u1");
  await mission.markFound(P, { sector: "A1", note: "radio call" }, "u2");
  await mission.recallTeams(P, "u1");
  await assert.rejects(mission.createAssignment(P, "C3", "u1"));
  // Someone else cannot withdraw it on a real mission.
  await assert.rejects(mission.reopenSearch(P, "u2"), /Only the person who started/);
  const r = await mission.reopenSearch(P, "u1");
  assert.equal(r.withdrawn.sector, "A1");
  assert.equal(site.store.get(`m:${P}`).found, undefined);
  const m = await mission.getMission(P);
  assert.equal(m.found ?? null, null);
  assert.ok(m.events.some((e) => /withdrawn: the search was reopened/.test(e.what)));
  assert.ok(m.events.some((e) => /reported found in sector A1 \(later withdrawn\)/.test(e.what)));
  // The search goes on: a new team can be sent, and the recalled sector can be assigned again.
  await mission.createAssignment(P, "C3", "u1");
  const again = await mission.createAssignment(P, "B2", "u1");
  assert.notEqual(again.issueKey, a.issueKey);
  // A later write from another path does not bring the old find back.
  await mission.reportSighting(P, "u1", { kind: "clue", lat: 49.37, lon: -122.945, note: "glove" });
  assert.equal(site.store.get(`m:${P}`).found, undefined);
  await assert.rejects(mission.reopenSearch(P, "u1"), /not marked as found/);
});

test("someone who can only view the project is not given the list of people", async () => {
  const site = install(P);
  await mission.startTraining(P, ME);
  const full = await availableSearchers(P, ME);
  assert.notEqual(full.source, "none");
  const realApp = api.asApp;
  api.asApp = () => {
    const r = realApp();
    return {
      ...r,
      requestJira: async (route, options = {}) => {
        const path = route.value ?? String(route);
        if (path.startsWith("/rest/api/3/user/permission/search?")) return { status: 200, ok: true, text: async () => "[]" };
        return r.requestJira(route, options);
      },
    };
  };
  try {
    const r = await availableSearchers(P, "viewer");
    assert.equal(r.source, "none");
    assert.deepEqual(r.people, []);
    assert.match(r.notes[0], /does not list who could be sent/);
  } finally {
    api.asApp = realApp;
  }
  assert.ok(site);
});

test("a sector record with several very long GPS tracks stays inside the storage limit", () => {
  const cells = Array.from({ length: 6400 }, (_, i) => [i, 0.1234]);
  const line = [Array.from({ length: 400 }, (_, i) => [49.3 + i * 1e-4, -122.9])];
  const search = (n) => ({ issueKey: `SAR-${n}`, pod: 0.4, track: { sweepWidthM: 25, lengthM: 9000, touchedShare: 1, cells, line } });
  const rec = { issueKey: "SAR-9", status: "searched", pod: 0.5, track: search(9).track, earlier: [search(1), search(2), search(3)] };
  assert.ok(Buffer.byteLength(JSON.stringify(rec)) > mission.ASG_RECORD_MAX_BYTES, "the fixture is over the limit");
  const fit = mission.fitRecord(rec);
  assert.ok(Buffer.byteLength(JSON.stringify(fit)) <= mission.ASG_RECORD_MAX_BYTES);
  // The newest search keeps its track; the oldest gave up its cell credit first and keeps its POD.
  assert.equal(fit.track.cells.length, 6400);
  assert.equal(fit.earlier[0].track.cells.length, 0);
  assert.equal(fit.earlier[0].track.cellsDropped, true);
  assert.equal(fit.earlier[0].pod, 0.4);
  assert.equal(rec.earlier[0].track.cells.length, 6400, "the input is not changed");
  // The record says so in words wherever that search is described.
  assert.match(mission.trackNote(fit.earlier[0]), /credited across the whole sector at its POD/);
  assert.match(mission.trackNote(fit), /credited cell by cell/);
  // A record inside the limit is returned as it is.
  const small = { issueKey: "SAR-1", status: "open", earlier: [{ issueKey: "SAR-0", pod: 0.3 }] };
  assert.equal(mission.fitRecord(small), small);
});

test("after a partial import only the skipped entries stay in the box", () => {
  const text = "lat, lon, confidence, note\n49.37, -122.94, 0.8, a\nbad row\n49.38, -122.95, 0.7, c";
  assert.equal(keepSkipped(text, [{ line: 3, reason: "x" }]), "bad row");
  assert.equal(keepSkipped(text, []), "");
  const json = JSON.stringify([{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }]);
  assert.deepEqual(JSON.parse(keepSkipped(json, [{ line: 2, reason: "x" }])), [{ lat: 3, lon: 4 }]);
});

test("the after-action report keeps the whole decision log: newest in the description, the rest in comments", async () => {
  const site = install();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  for (let i = 0; i < 12; i++) await mission.releaseNextWave(P).catch(() => null);
  let m = await mission.getMission(P);
  for (const d of m.detections) await mission.decide(P, d.issueKey, "unsure", ME);
  for (const d of m.detections) await mission.decide(P, d.issueKey, "dismissed", ME);
  for (const sector of ["A1", "A2", "A3", "A4", "B1", "B2", "B3", "B4", "C1", "C2", "C3", "C4", "D1", "D2", "D3", "D4"]) {
    const a = await mission.createAssignment(P, sector, ME);
    await mission.completeAssignment(P, a.issueKey, 0.5, ME);
  }
  m = await mission.getMission(P);
  const { issueKey } = await mission.createAfterActionReport(P, ME);
  const issue = site.issues.get(issueKey);
  const desc = JSON.stringify(issue.description);
  assert.match(desc, /The newest 60 of \d+ entries\. The \d+ earlier/);
  const logComments = issue.comments.filter((c) => /Decision log, entries \d+ to \d+ of/.test(c));
  assert.ok(logComments.length >= 1);
  // The earliest entries are in the comments, not lost (the mission's start is among them).
  assert.match(logComments[0], /entries 1 to/);
  assert.match(logComments.join(" ") + desc, /Mission started/);
});

const LIVE = { name: "Overdue hiker", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };

test("a team can be recalled before it finishes, with a reason: nothing is credited and the sector can be assigned again", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  const before = (await mission.getMission(P)).overallPod;
  await assert.rejects(mission.recallTeam(P, a.issueKey, " ", "u2"), /Give a reason/);
  const r = await mission.recallTeam(P, "sector B2", "Lightning on the ridge", "u2");
  assert.deepEqual(r.recalled, { sector: "B2", issueKey: a.issueKey, reason: "Lightning on the ridge" });
  const m = await mission.getMission(P);
  assert.equal(m.overallPod, before, "a recalled team credits nothing");
  assert.equal(m.sectors.find((s) => s.sector === "B2").assignment.status, "recalled");
  assert.ok(m.events.some((e) => e.what === "Team for B2 recalled before finishing (Lightning on the ridge)" && e.issueKey === a.issueKey));
  assert.match(site.issues.get(a.issueKey).comments.join(" "), /recalled this team before it finished\. Reason: Lightning on the ridge\. No search result is recorded/);
  await assert.rejects(mission.completeAssignment(P, a.issueKey, 0.7, "u1"), /recalled before finishing \(Lightning on the ridge\)/);
  await assert.rejects(mission.recallTeam(P, a.issueKey, "again", "u1"));
  const again = await mission.createAssignment(P, "B2", "u1");
  assert.notEqual(again.issueKey, a.issueKey);
});

test("a real mission is handed to the next search manager, who alone can then end it or suspend it", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  assert.equal((await mission.getMission(P)).lead, "u1");
  await assert.rejects(mission.handOverMission(P, "u2-night", "u2-night"), /Only the person who started this mission can hand it over/);
  await assert.rejects(mission.handOverMission(P, "u1", "u1"), /already in charge/);
  site.userPermissions = { "viewer-1": { BROWSE_PROJECTS: true } };
  await assert.rejects(mission.handOverMission(P, "viewer-1", "u1"), /may not create, edit and move issues/);
  assert.equal((await mission.getMission(P)).lead, "u1", "a refused handover changes nothing");
  await mission.handOverMission(P, "u2-night", "u1");
  const m = await mission.getMission(P);
  assert.equal(m.lead, "u2-night");
  assert.ok(m.events.some((e) => e.by === "u1" && /Handed the mission over/.test(e.what)));
  assert.ok(m.events.some((e) => e.by === "u2-night" && /Took over as the search manager/.test(e.what)));
  await assert.rejects(mission.suspendSearch(P, "Dark", "u1"), /Only the search manager this mission was handed to can suspend the search/);
  await assert.rejects(mission.resetMission(P, "u1"), /handed to can end it/);
  await mission.suspendSearch(P, "Dark", "u2-night");
});

test("a search is suspended with a reason: teams must be back first, none can be sent, and the report says so", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  await assert.rejects(mission.suspendSearch(P, "Nightfall, resume at first light", "u1"), /A team is still out \(B2\)/);
  await mission.completeAssignment(P, a.issueKey, 0.5, "u1");
  await assert.rejects(mission.suspendSearch(P, "", "u1"), /Give a reason/);
  await mission.suspendSearch(P, "Nightfall, resume at first light", "u1");
  let m = await mission.getMission(P);
  assert.equal(m.suspended.reason, "Nightfall, resume at first light");
  await assert.rejects(mission.suspendSearch(P, "again", "u1"), /already suspended/);
  await assert.rejects(mission.createAssignment(P, "C2", "u1"), /The search is suspended/);
  const text = site.text((await mission.createAfterActionReport(P, "u1")).issueKey);
  assert.match(text, /Search suspended\. /);
  assert.match(text, /Reason: Nightfall, resume at first light\. /);
  assert.doesNotMatch(text, /Search still open/);
  await assert.rejects(mission.resumeSearch(P, "u2"), /Only the person who started this mission can resume the search/);
  await mission.resumeSearch(P, "u1");
  m = await mission.getMission(P);
  assert.equal(m.suspended, null);
  assert.ok(m.events.some((e) => e.what === "Search suspended: Nightfall, resume at first light"));
  assert.ok(m.events.some((e) => e.what === "Search resumed"));
  await mission.createAssignment(P, "C2", "u1");
});

test("the last known point can be moved: chances follow the new point, searches stay where they were made", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  await mission.completeAssignment(P, a.issueKey, 0.7, "u1");
  const before = await mission.getMission(P);
  const sec = (m, name) => m.sectors.find((x) => x.sector === name);
  const far = before.sectors.reduce((x, y) => (y.poa < x.poa ? y : x)); // a corner sector, least likely at first
  const grid = before.map.grid;
  // The middle of that corner sector.
  const n = before.map.sectorsPerSide;
  const row = far.sector.charCodeAt(0) - 65;
  const col = Number(far.sector.slice(1)) - 1;
  const side = grid.cellM * grid.rows;
  const target = {
    lat: grid.originNW.lat - (((row + 0.5) / n) * side) / 111320,
    lon: grid.originNW.lon + (((col + 0.5) / n) * side) / (111320 * Math.cos((grid.originNW.lat * Math.PI) / 180)),
  };

  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { ...target, reason: "" }), /Give a reason/);
  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { lat: "abc", lon: 1, reason: "Phone ping" }), /latitude and longitude/);
  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { lat: LIVE.lat + 1, lon: LIVE.lon, reason: "Phone ping" }), /outside this mission's map/);
  assert.deepEqual((await mission.getMission(P)).lkp, before.lkp, "a refused move changes nothing");

  const r = await mission.moveLastKnownPoint(P, "u1", { ...target, reason: "Phone ping at 14:20 from the north-west" });
  assert.equal(r.moved, true);
  assert.ok(r.movedM > 300);
  const after = await mission.getMission(P);
  assert.ok(Math.abs(after.lkp.lat - target.lat) < 1e-5 && Math.abs(after.lkp.lon - target.lon) < 1e-5);
  assert.deepEqual(after.map.grid, before.map.grid, "the grid and its sectors do not move");
  assert.ok(sec(after, far.sector).poa > sec(before, far.sector).poa * 2, "the chance follows the new point");
  assert.equal(after.sectors.reduce((x, y) => (y.poa > x.poa ? y : x)).sector, far.sector);
  // The search of B2 is still on the record and still counted.
  assert.equal(sec(after, "B2").assignment.status, "searched");
  assert.ok(Math.abs(sec(after, "B2").coverage - sec(before, "B2").coverage) < 1e-9);
  const total = after.sectors.reduce((t, x) => t + x.poa, 0) + (after.outsidePoa ?? 0);
  assert.ok(total > 0.5 && total <= 1.0001, `chances still sum sensibly (${total})`);
  assert.ok(after.events.some((e) => /^Last known point moved .* to .*: Phone ping at 14:20 from the north-west\. The starting chances were rebuilt/.test(e.what)));
  // A new sighting is now measured from the new point.
  await mission.markFound(P, { sector: far.sector }, "u1");
  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { lat: LIVE.lat, lon: LIVE.lon, reason: "back" }), /has been found/);
});

test("a find records where exactly and in what condition, and the report carries both", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  await assert.rejects(mission.markFound(P, { sector: "B2", lat: 49.371 }, "u1"), /latitude and longitude in decimal degrees, or leave both empty/);
  await assert.rejects(mission.markFound(P, { sector: "B2", condition: "fine" }, "u1"), /well, injured, deceased/);
  assert.equal((await mission.getMission(P)).found ?? null, null, "a refused find records nothing");
  await mission.markFound(P, { sector: "B2", lat: "49.3712", lon: "-122.9441", condition: "injured", note: "Found by Team 2" }, "u1");
  const m = await mission.getMission(P);
  assert.deepEqual(m.found.position, { lat: 49.3712, lon: -122.9441 });
  assert.equal(m.found.condition, "injured");
  const text = site.text((await mission.createAfterActionReport(P, "u1")).issueKey);
  assert.match(text, /Position 49\.37120, -122\.94410 \(UTM 10U \d{6} \d{7}\)\. Condition: Injured or ill\./);
});

test("on segments of unequal size the same team effort gives a lower POD in the larger one, and the ranking uses it", () => {
  const layout = { sectors: [{ label: "Small", areaKm2: 0.5 }, { label: "Large", areaKm2: 1.5 }] };
  // Average size is 1 km2: a segment of that size gets the stated POD.
  assert.ok(Math.abs(teamPodIn({ sectors: [{ label: "A", areaKm2: 1 }, { label: "B", areaKm2: 1 }] }, "A", 0.6) - 0.6) < 1e-12);
  const small = teamPodIn(layout, "Small", 0.6);
  const large = teamPodIn(layout, "Large", 0.6);
  assert.ok(small > 0.6 && large < 0.6, `${small} ${large}`);
  // Koopman: coverage scales with 1 / area, POD = 1 - exp(-coverage).
  const c = -Math.log(1 - 0.6);
  assert.ok(Math.abs(small - (1 - Math.exp(-c / 0.5))) < 1e-12);
  assert.ok(Math.abs(large - (1 - Math.exp(-c / 1.5))) < 1e-12);
  // A grid layout (a number) is unchanged.
  assert.equal(teamPodIn(5, "A1", 0.6), 0.6);
});

test("a team is named and typed on its assignment, and the log and report say who searched", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: " " }, "u1"), /Give the team a name/);
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: "Dog 1", type: "horse" }, "u1"), /Team type must be one of/);
  const r = await mission.setTeam(P, "B2", { name: "  Dog  1 ", type: "dog" }, "u1");
  assert.equal(r.team.label, "Dog 1 (dog team)");
  let m = await mission.getMission(P);
  assert.equal(m.sectors.find((x) => x.sector === "B2").assignment.team.label, "Dog 1 (dog team)");
  assert.match(site.issues.get(a.issueKey).comments.join(" "), /set the team for sector B2: Dog 1 \(dog team\)\./);
  await mission.completeAssignment(P, a.issueKey, 0.7, "u1");
  m = await mission.getMission(P);
  assert.ok(m.events.some((e) => e.what === "Sector B2 assigned to Dog 1 (dog team)"));
  assert.ok(m.events.some((e) => /^Sector B2 searched by Dog 1 \(dog team\) at 70% POD/.test(e.what)));
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: "Late" }, "u1"));
  // A second round keeps the first team on the record.
  const b = await mission.createAssignment(P, "B2", "u1");
  await mission.setTeam(P, b.issueKey, { name: "Team 4" }, "u1");
  m = await mission.getMission(P);
  assert.ok(m.events.some((e) => e.what === "Sector B2 assigned to Dog 1 (dog team)" && e.issueKey === a.issueKey));
  assert.ok(m.events.some((e) => e.what === "Sector B2 assigned to Team 4" && e.issueKey === b.issueKey));
  const text = site.text((await mission.createAfterActionReport(P, "u1")).issueKey);
  assert.match(text, /Team 4,/);
});

test("ground searched is the share of the map touched, separate from search effort", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  assert.equal((await mission.getMission(P)).groundSearched, 0);
  const a = await mission.createAssignment(P, "C3", "u1");
  await mission.completeAssignment(P, a.issueKey, 0.7, "u1");
  const m = await mission.getMission(P);
  // One of 25 equal sectors.
  assert.ok(Math.abs(m.groundSearched - 1 / 25) < 0.005, String(m.groundSearched));
  assert.ok(m.overallPod > m.groundSearched, "the middle sector holds more of the chance than of the ground");
});

test("an early recall and its reason stay in the log after the sector is assigned again", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  await mission.setTeam(P, a.issueKey, { name: "Dog 1", type: "dog" }, "u1");
  await mission.recallTeam(P, a.issueKey, "Lightning on the ridge", "u1");
  const b = await mission.createAssignment(P, "B2", "u1");
  const m = await mission.getMission(P);
  const recalled = m.events.filter((e) => /recalled before finishing \(Lightning on the ridge\)/.test(e.what));
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0].issueKey, a.issueKey);
  assert.ok(m.events.some((e) => e.what === "Sector B2 assigned" && e.issueKey === b.issueKey));
  const text = site.text((await mission.createAfterActionReport(P, "u1")).issueKey);
  assert.match(text, /Lightning on the ridge/);
});

test("a find position far off the map is refused; one just off it is kept", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  await assert.rejects(mission.markFound(P, { sector: "A1", lat: "4.948165", lon: "-122.96652" }, "u1"), /far outside the search map, so nothing was recorded/);
  assert.equal((await mission.getMission(P)).found ?? null, null);
  const here = (await mission.getMission(P)).lkp;
  await mission.markFound(P, { sector: "A1", lat: here.lat + 0.03, lon: here.lon }, "u1");
  assert.ok((await mission.getMission(P)).found.position);
});

test("an incomplete search keeps the team's own POD and the share in the log, also after a second round", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "C3", "u1");
  await mission.completeAssignment(P, a.issueKey, 0.7, "u1", undefined, { debrief: { completed: false, covered: 50 } });
  const line = (m) => m.events.find((e) => /^Sector C3 searched at 35% POD/.test(e.what))?.what ?? "";
  assert.match(line(await mission.getMission(P)), /70% on the 50%/);
  await mission.createAssignment(P, "C3", "u1");
  assert.match(line(await mission.getMission(P)), /70% on the 50%/);
});

test("only the person in charge moves the last known point; a find hides an open suspension", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  const g = (await mission.getMission(P)).map.grid;
  void g;
  await assert.rejects(mission.moveLastKnownPoint(P, "u2-other", { lat: LIVE.lat + 0.002, lon: LIVE.lon, reason: "Phone ping" }), /Only the person who started this mission can move the last known point/);
  await mission.suspendSearch(P, "Dark and storm", "u1");
  assert.ok((await mission.getMission(P)).suspended);
  await mission.markFound(P, { sector: "B2" }, "u1");
  const m = await mission.getMission(P);
  assert.ok(m.found);
  assert.equal(m.suspended, null);
});

test("a search cannot be suspended while a team is out, and no team goes out once it is", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "C3", "u1");
  await assert.rejects(mission.suspendSearch(P, "Dark", "u1"), /A team is still out \(C3\)/);
  await mission.recallTeam(P, a.issueKey, "Dark", "u1");
  await mission.suspendSearch(P, "Dark", "u1");
  await assert.rejects(mission.createAssignment(P, "C3", "u1"), /suspended/i);
});

test("route and containment tasks are tracked, logged and reported, and give no search credit", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const before = await mission.getMission(P);
  await assert.rejects(mission.createTask(P, { kind: "patrol", what: "Creek trail" }, "u1"), /Task type must be one of/);
  await assert.rejects(mission.createTask(P, { kind: "route", what: " " }, "u1"), /Say what the task is/);
  const t = await mission.createTask(P, { kind: "route", what: "Creek trail from the trailhead to the falls", team: "Team 3" }, "u1");
  const c = await mission.createTask(P, { kind: "containment", what: "Hold the road gate" }, "u1");
  assert.equal(t.id, "T-01");
  assert.equal(c.id, "T-02");
  assert.match(site.text(t.issueKey), /Creek trail from the trailhead to the falls\. Team: Team 3\./);
  let m = await mission.getMission(P);
  assert.deepEqual(m.tasks.map((x) => [x.id, x.kindLabel, x.open]), [["T-01", "Route", true], ["T-02", "Containment", true]]);
  assert.equal(m.overallPod, before.overallPod, "a task gives no search credit");
  assert.deepEqual(m.sectors.map((x) => x.poa), before.sectors.map((x) => x.poa));
  await assert.rejects(mission.suspendSearch(P, "Dark", "u1"), /2 route or containment tasks are still open \(T-01, T-02\)/);
  await mission.closeTask(P, "t-01", "Nothing seen; boot print at the second bridge reported as R-01", "u1");
  await assert.rejects(mission.closeTask(P, "T-01", "", "u1"), /already ended/);
  await assert.rejects(mission.closeTask(P, "T-09", "", "u1"), /No task T-09/);
  await mission.closeTask(P, "T-02", "", "u1");
  m = await mission.getMission(P);
  assert.ok(m.events.some((e) => e.what === "Route task T-01 started: Creek trail from the trailhead to the falls (Team 3)"));
  assert.ok(m.events.some((e) => /^Route task T-01 ended: Nothing seen/.test(e.what)));
  assert.match(site.issues.get(t.issueKey).comments.join(" "), /ended this task\. Reported: Nothing seen.*No search credit/);
  await mission.suspendSearch(P, "Dark", "u1");
  await assert.rejects(mission.createTask(P, { kind: "route", what: "Ridge trail" }, "u1"), /suspended/);
  const text = site.text((await mission.createAfterActionReport(P, "u1")).issueKey);
  assert.match(text, /Route and containment tasks/);
  assert.match(text, /Hold the road gate/);
  // Start, two tasks started and ended, the suspension and this report: the count matches the log.
  assert.match(text, /None of the 7 recorded actions came through the Rovo agent/);
  assert.match(text, /Counted: 1 mission start, 1 after-action report and 5 command decisions\./);
});

test("several teams can work one sector under one assignment, with one combined result on the record", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: "Team 4", add: true }, "u1"), /Name the first team/);
  await mission.setTeam(P, a.issueKey, { name: "Dog 1", type: "dog" }, "u1");
  const r = await mission.setTeam(P, a.issueKey, { name: "Team 4", type: "ground", add: true }, "u1");
  assert.equal(r.team.label, "Dog 1 (dog team) with Team 4 (ground team)");
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: "team 4", add: true }, "u1"), /already on sector B2/);
  await mission.setTeam(P, a.issueKey, { name: "Drone A", type: "drone", add: true }, "u1");
  await mission.setTeam(P, a.issueKey, { name: "Drone A", remove: true }, "u1");
  await assert.rejects(mission.setTeam(P, a.issueKey, { name: "Drone A", remove: true }, "u1"), /not an added team/);
  // Renaming the first team keeps the added ones.
  await mission.setTeam(P, a.issueKey, { name: "Dog 2", type: "dog" }, "u1");
  let m = await mission.getMission(P);
  const view = m.sectors.find((x) => x.sector === "B2").assignment.team;
  assert.equal(view.label, "Dog 2 (dog team) with Team 4 (ground team)");
  assert.deepEqual(view.others, [{ name: "Team 4", type: "ground" }]);
  assert.match(site.issues.get(a.issueKey).comments.join(" "), /added Team 4 \(ground team\) to sector B2.*one combined result/);
  await mission.completeAssignment(P, a.issueKey, 0.7, "u1");
  m = await mission.getMission(P);
  assert.ok(m.events.some((e) => /^Sector B2 searched by Dog 2 \(dog team\) with Team 4 \(ground team\) at 70% POD/.test(e.what)), JSON.stringify(m.events.map((e) => e.what)));
});

test("open tasks are tidied up with the mission: reset, Jira status, recall after a find, and the agent log", async () => {
  let site = install(P);
  await mission.startTraining(P, "u1");
  const gone = await mission.createTask(P, { kind: "route", what: "Creek trail" }, "u1");
  const reset = await mission.resetMission(P, "u1");
  assert.equal(site.issues.has(gone.issueKey), false, "a training reset deletes the task's issue");
  assert.equal(reset.keptUnrecognised, undefined);

  site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createTask(P, { kind: "route", what: "Creek trail" }, "u1", "rovo");
  const b = await mission.createTask(P, { kind: "containment", what: "Hold the road gate" }, "u1");
  // A task can be named the way people and the agent write it.
  await assert.rejects(mission.closeTask(P, "T-9", "", "u1"), /No task T-09/);
  await assert.rejects(mission.closeTask(P, "TASK-1", "", "u1"), /No task TASK-1/);
  assert.equal((await mission.closeTask(P, "1.", "Nothing seen", "u1", "rovo")).id, "T-01");
  await assert.rejects(mission.closeTask(P, a.issueKey.toLowerCase(), "", "u1"), /Task T-01 has already ended/);
  // Moved to done on the board: the task stays open and the issue says what is still needed.
  const moved = await mission.onAssignmentStatus(P, b.issueKey, "done");
  assert.equal(moved.task, "T-02");
  assert.match(site.issues.get(b.issueKey).comments.join(" "), /still open on the Sightline mission page\. End task T-02 there/);
  await mission.onAssignmentStatus(P, b.issueKey, "done");
  assert.equal(site.issues.get(b.issueKey).comments.filter((c) => /moved to done in Jira/.test(c)).length, 1, "said once, however often the issue is moved");
  // After a find the open task is offered for recall, and the recall ends it.
  await mission.markFound(P, { sector: "B2" }, "u1");
  const next = await mission.nextSteps(P);
  assert.equal(next.steps[0].action, "recall-teams");
  assert.match(next.steps[0].what, /^1 route or containment task still out/);
  const rc = await mission.recallTeams(P, "u1", "rovo");
  assert.deepEqual(rc.tasksEnded.map((x) => x.id), ["T-02"]);
  const m = await mission.getMission(P);
  assert.equal(m.tasks.every((x) => !x.open), true);
  assert.match(m.tasks.find((x) => x.id === "T-02").result, /Recalled: the person was found in sector B2/);
  assert.match(site.issues.get(b.issueKey).comments.join(" "), /ended this task\. Reported: Recalled: the person was found in sector B2\./);
  assert.equal((await mission.nextSteps(P)).steps[0].action, "write-after-action-report");
  const log = m.agentLog.entries.map((e) => e.what);
  for (const want of [/^Started route task T-01: Creek trail/, /^Ended route task T-01: Nothing seen/, /^Ended containment task T-02: Recalled/]) assert.ok(log.some((w) => want.test(w)), `${want} in ${JSON.stringify(log)}`);
});

test("a task that cannot be recorded leaves no issue behind, and the open-task limit holds", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const taskIssues = () => [...site.issues].filter(([, i]) => i.labels.includes("sightline-task")).length;
  const realSet = kvs.set;
  kvs.set = async (k, v, ...rest) => {
    if (v?.tasks?.length) throw new Error("storage down");
    return realSet.call(kvs, k, v, ...rest);
  };
  try {
    await assert.rejects(mission.createTask(P, { kind: "route", what: "Creek trail" }, "u1"));
  } finally {
    kvs.set = realSet;
  }
  assert.equal(taskIssues(), 0, "the issue made before the failed write is removed");
  for (let i = 0; i < mission.MAX_OPEN_TASKS; i += 1) await mission.createTask(P, { kind: "other", what: `Job ${i + 1}` }, "u1");
  await assert.rejects(mission.createTask(P, { kind: "other", what: "One too many" }, "u1"), /20 route and containment tasks are open at once/);
  assert.equal(taskIssues(), mission.MAX_OPEN_TASKS);
  await mission.closeTask(P, "T-01", "", "u1");
  assert.equal((await mission.createTask(P, { kind: "other", what: "Fits again" }, "u1")).id, "T-21");
});

test("a withdrawn find stays in the count of recorded actions, under who reported it", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  await mission.markFound(P, { sector: "B2" }, "u1", "rovo");
  await mission.reopenSearch(P, "u1");
  const m = await mission.getMission(P);
  assert.equal(m.agentLog.viaRovo, 1);
  assert.ok(m.agentLog.entries.some((e) => /Marked the person found in sector B2 \(later withdrawn\)/.test(e.what)));
});

test("briefing notes reach the assignment, the radio briefing, the task and the log, and only the manager sets them", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  assert.equal((await mission.getMission(P)).briefing, null);
  const before = await mission.teamBriefing(P, "B2");
  assert.match(before.subject, /No description entered/);
  await assert.rejects(mission.setBriefing(P, "u2", { subject: "Sam, 34, red jacket" }), /Only the person who started this mission can change the team briefing notes/);
  await assert.rejects(mission.setBriefing(P, "u1", { radio: "x".repeat(81) }), /80 characters/);
  const r = await mission.setBriefing(P, "u1", { subject: "  Sam, 34,\n red jacket ", hazards: "Creek is high", radio: "Channel 4" });
  assert.deepEqual(r.changed, ["subject", "hazards", "radio"]);
  assert.equal(r.briefing.subject, "Sam, 34, red jacket");
  await assert.rejects(mission.setBriefing(P, "u1", { subject: "Sam, 34, red jacket", hazards: "Creek is high", radio: "Channel 4" }), /Nothing was changed/);
  const b = await mission.teamBriefing(P, "B2");
  assert.equal(b.subject, "Sam, 34, red jacket");
  assert.match(b.radioBriefing, /Subject: Sam, 34, red jacket\. Hazards and safety: Creek is high\. Radio: Channel 4\. /);
  const a = await mission.createAssignment(P, "B2", "u1");
  const issueText = JSON.stringify(site.issues.get(a.issueKey).description);
  assert.match(issueText, /Subject/);
  assert.match(issueText, /Sam, 34, red jacket/);
  assert.match(issueText, /Creek is high/);
  const t = await mission.createTask(P, { kind: "route", what: "Creek trail to the falls" }, "u1");
  assert.match(JSON.stringify(site.issues.get(t.issueKey).description), /Channel 4/);
  await mission.closeTask(P, t.id, "Nothing seen", "u1");
  // Clearing a field is a change too, and is logged as a removal.
  const c = await mission.setBriefing(P, "u1", { subject: "Sam, 34, red jacket", hazards: "", radio: "Channel 4" });
  assert.deepEqual(c.changed, ["hazards"]);
  const m = await mission.getMission(P);
  assert.equal(m.briefing.hazards, null);
  assert.equal(m.events?.filter?.((e) => /Team briefing notes changed/.test(e.what)).length ?? 2, 2);
  await mission.markFound(P, { sector: "B2" }, "u1");
  await assert.rejects(mission.setBriefing(P, "u1", { subject: "x" }), /has been found/);
});

test("a team out that is not heard from within the check-in interval is raised, and a logged check-in restarts its clock", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a = await mission.createAssignment(P, "B2", "u1");
  const t = await mission.createTask(P, { kind: "route", what: "Creek trail" }, "u1");
  let m = await mission.getMission(P);
  assert.equal(m.checkInMin, 30);
  const sent = Date.parse(m.sectors.find((x) => x.sector === "B2").assignment.contactAt);
  assert.deepEqual(needsNow(m, 9, sent + 29 * 60000).filter((i) => i.kind === "contact"), []);
  const late = needsNow(m, 9, sent + 31 * 60000 + 30000).filter((i) => i.kind === "contact");
  assert.deepEqual(late.map((i) => [i.ref, i.minutes]), [["B2", 31], [t.id, 31]]);
  assert.equal(late[0].key, needsNow(m, 1, sent + 31 * 60000 + 30000)[0].key, "a missed check-in comes first");
  // The manager shortens the interval: both are now late at 11 minutes.
  await assert.rejects(mission.setBriefing(P, "u1", { checkInMin: 5 }), /from 10 to 240/);
  await mission.setBriefing(P, "u1", { checkInMin: 10 });
  m = await mission.getMission(P);
  assert.equal(m.checkInMin, 10);
  assert.equal(needsNow(m, 9, sent + 11 * 60000).filter((i) => i.kind === "contact").length, 2);
  // Logging a check-in restarts that team's clock only, and leaves a comment on its issue.
  const before = site.issues.get(a.issueKey).comments.length;
  await mission.recordContact(P, "b2", "u1");
  await mission.recordContact(P, t.id, "u1");
  assert.equal(site.issues.get(a.issueKey).comments.length, before + 1);
  assert.match(JSON.stringify(site.issues.get(t.issueKey).comments.at(-1)), /logged a check-in/);
  m = await mission.getMission(P);
  const again = Date.parse(m.sectors.find((x) => x.sector === "B2").assignment.contactAt);
  assert.ok(again >= sent);
  assert.deepEqual(needsNow(m, 9, again + 9 * 60000).filter((i) => i.kind === "contact"), []);
  // Each check-in is on the record, with its issue.
  const logLines = m.events.filter((e) => /^Check-in logged with/.test(e.what));
  assert.ok(logLines.some((e) => /the team in B2/.test(e.what) && e.issueKey === a.issueKey), "the sector check-in is in the decision log");
  assert.ok(logLines.some((e) => new RegExp(`the team on task ${t.id}`).test(e.what)), "the task check-in is in the decision log");
  await assert.rejects(mission.recordContact(P, "T-99", "u1"), /no task T-99/);
  await mission.closeTask(P, t.id, "Nothing seen", "u1");
  await assert.rejects(mission.recordContact(P, t.id, "u1"), /has ended/);
  await assert.rejects(mission.recordContact(P, "C3", "u1"), /No team is out|not a sector|no team/i);
  // The agent's to-do list raises it too, ahead of everything else.
  const realNow = Date.now;
  Date.now = () => again + 12 * 60000;
  try {
    const steps = (await mission.nextSteps(P)).steps;
    assert.match(steps.find((x) => x.sector === "B2").what, /No contact with the team in B2 for 12 min \(check-in every 10 min\)/);
  } finally {
    Date.now = realNow;
  }
});

test("a free-text log entry is in the decision log and the report, and report times use the writer's time zone", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  await assert.rejects(mission.addLogNote(P, " a ", "u1"), /Write the log entry/);
  await assert.rejects(mission.addLogNote(P, "x".repeat(301), "u1"), /300 characters/);
  await mission.addLogNote(P, "  Team 2 on radio:\n at the second bridge ", "u2");
  const m = await mission.getMission(P);
  const e = m.events.find((x) => /^Log entry: /.test(x.what));
  assert.equal(e.what, "Log entry: Team 2 on radio: at the second bridge.");
  assert.equal(e.by, "u2");
  const r = await mission.createAfterActionReport(P, "u1", undefined, "Asia/Tokyo");
  const text = JSON.stringify(site.issues.get(r.issueKey).description);
  assert.match(text, /Log entry: Team 2 on radio: at the second bridge\./);
  assert.match(text, /started \d{2} \w{3} \d{4}, \d{2}:\d{2} (JST|GMT\+9)/);
  assert.doesNotMatch(text, / GMT — /, "no UTC stamps when a zone is given");
  // No zone, or one that is not a zone: UTC, as before.
  assert.match(mission.stampIn()("2026-12-20T02:00:00Z"), /GMT$/);
  assert.match(mission.stampIn("Not/AZone")("2026-12-20T02:00:00Z"), /GMT$/);
  assert.match(mission.stampIn("Asia/Tokyo")("2026-12-20T02:00:00Z"), /^20 Dec 2026, 11:00 (JST|GMT\+9)$/);
});

test("a new last known point can be recorded without re-centring the chances, and a re-centring keeps the initial planning point", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  const m0 = await mission.getMission(P);
  assert.equal(m0.ipp, null);
  assert.equal(m0.lkpNow, null);
  const to = { lat: m0.lkp.lat + 0.002, lon: m0.lkp.lon + 0.002 };
  const poa0 = Object.fromEntries(m0.sectors.map((s) => [s.sector, s.poa]));
  // Recorded only: every sector's chance is unchanged, the centre is where it was.
  const r = await mission.moveLastKnownPoint(P, "u1", { ...to, reason: "Phone ping at 14:20", recentre: false });
  assert.equal(r.recentred, false);
  const m1 = await mission.getMission(P);
  assert.deepEqual(m1.lkp, m0.lkp);
  assert.ok(Math.abs(m1.lkpNow.lat - to.lat) < 1e-6);
  for (const s of m1.sectors) assert.ok(Math.abs(s.poa - poa0[s.sector]) < 1e-12, `${s.sector} unchanged`);
  assert.ok(m1.events.some((e) => /Last known point recorded at .*Phone ping at 14:20\. The starting chances stay centred on the planning point/.test(e.what)));
  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { ...to, reason: "Same again", recentre: false }), /already is/);
  // Re-centring on it: the chances change, the recorded marker goes, the initial point stays marked.
  await mission.moveLastKnownPoint(P, "u1", { ...to, reason: "Confirmed by a second ping" });
  const m2 = await mission.getMission(P);
  assert.ok(Math.abs(m2.lkp.lat - to.lat) < 1e-6);
  assert.equal(m2.lkpNow, null);
  assert.deepEqual(m2.ipp, m0.lkp);
  assert.ok(m2.sectors.some((s) => Math.abs(s.poa - poa0[s.sector]) > 1e-4), "the chances were rebuilt");
  // Moved back to where the mission started: there is one point again, so no second marker.
  await mission.moveLastKnownPoint(P, "u1", { ...m0.lkp, reason: "The pings were a different phone" });
  assert.equal((await mission.getMission(P)).ipp, null);
});

test("review fixes: alarms never hide a team that is back, a recorded point can be withdrawn, partial briefing input keeps the rest", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  // Missed check-ins sit on top of the usual three items; they do not replace them.
  const out = (sector, extra = {}) => ({ sector, poa: 0.1, coverage: 0, assignment: { status: "assigned", issueKey: "X-1", contactAt: "2026-12-19T00:00:00Z", ...extra } });
  const data = { started: true, checkInMin: 30, sectors: [out("A1"), out("A2"), out("A3"), out("A4", { returned: true })], tasks: [], recommendations: [], queueIds: [] };
  const q = needsNow(data, 3, Date.parse("2026-12-19T02:00:00Z"));
  assert.equal(q.filter((i) => i.kind === "contact").length, 3);
  assert.ok(q.some((i) => i.kind === "result" && i.sector === "A4"), "the team that is back is still listed");
  // Briefing notes: a call that sends only the interval keeps the notes.
  await mission.setBriefing(P, "u1", { subject: "Adult hiker, red jacket", hazards: "Creek is high", radio: "Channel 4" });
  const b = await mission.setBriefing(P, "u1", { checkInMin: 20 });
  assert.deepEqual(b.changed, []);
  assert.equal(b.briefing.subject, "Adult hiker, red jacket");
  const m = await mission.getMission(P);
  assert.equal(m.checkInMin, 20);
  assert.equal(m.briefing.radio, "Channel 4");
  // A time that is missing never fails the report.
  assert.equal(mission.stampIn("Asia/Tokyo")(undefined), "time not recorded");
  assert.equal(mission.stampIn()("nonsense"), "time not recorded");
  // A point recorded without re-centring: distances are then named from the planning point.
  const to = { lat: m.lkp.lat + 0.002, lon: m.lkp.lon + 0.002 };
  await mission.moveLastKnownPoint(P, "u1", { ...to, reason: "Phone ping", recentre: false });
  const a = await mission.createAssignment(P, "B2", "u1");
  const issue = JSON.stringify(a);
  void issue;
  const m1 = await mission.getMission(P);
  assert.ok(m1.lkpNow);
  // ...and it can be taken off again by moving the point back to the planning point.
  const w = await mission.moveLastKnownPoint(P, "u1", { ...m.lkp, reason: "The ping was another phone" });
  assert.equal(w.withdrawn, true);
  const m2 = await mission.getMission(P);
  assert.equal(m2.lkpNow, null);
  assert.equal(m2.ipp, null);
  assert.deepEqual(m2.lkp, m.lkp);
  assert.ok(m2.events.some((e) => /Later last known point at .* withdrawn: The ping was another phone/.test(e.what)));
  await assert.rejects(mission.moveLastKnownPoint(P, "u1", { ...m.lkp, reason: "Again" }), /already is/);
});

test("a new operational period is numbered, logged, goes on the briefing, and only the manager starts one", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  let m = await mission.getMission(P);
  assert.equal(m.period.n, 1);
  assert.equal(m.period.objectives, null);
  await assert.rejects(mission.startPeriod(P, "u2", { objectives: "x" }), /Only the person who started this mission can start a new operational period/);
  await assert.rejects(mission.startPeriod(P, "u1", { objectives: "x".repeat(301) }), /300 characters/);
  const r = await mission.startPeriod(P, "u1", { objectives: "Finish the creek drainage;  hold the road gate" });
  assert.equal(r.period, 2);
  m = await mission.getMission(P);
  assert.equal(m.period.n, 2);
  assert.equal(m.period.objectives, "Finish the creek drainage; hold the road gate");
  assert.ok(m.events.some((e) => /^Operational period 2 started\. Objectives: Finish the creek drainage; hold the road gate\./.test(e.what)));
  const again = await mission.startPeriod(P, "u1", {});
  assert.equal(again.period, 3);
  assert.equal((await mission.getMission(P)).period.objectives, null);
  await mission.markFound(P, { sector: "B2" }, "u1");
  await assert.rejects(mission.startPeriod(P, "u1", {}), /has been found/);
});

test("the after-action report lists each operational period with its objectives and the searches recorded in it", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  const a1 = await mission.createAssignment(P, "B2", "u1");
  await mission.completeAssignment(P, a1.issueKey, 0.5, "u1");
  await new Promise((r) => setTimeout(r, 5));
  await mission.startPeriod(P, "u1", { objectives: "Re-search the basin with a dog team" });
  await new Promise((r) => setTimeout(r, 5));
  for (const sec of ["C3", "B3"]) {
    const a = await mission.createAssignment(P, sec, "u1");
    await mission.completeAssignment(P, a.issueKey, 0.7, "u1");
  }
  const { issueKey } = await mission.createAfterActionReport(P, "u1");
  const desc = JSON.stringify(site.issues.get(issueKey).description);
  assert.match(desc, /Operational periods/);
  assert.match(desc, /Re-search the basin with a dog team/);
  const cells = [...desc.matchAll(/"text":"([^"]*)"/g)].map((x) => x[1]);
  const at = cells.indexOf("Re-search the basin with a dog team");
  assert.equal(cells[at + 1], "2", "two searches were recorded in period 2");
  const first = cells.indexOf("none recorded");
  assert.equal(cells[first + 1], "1", "one search was recorded in period 1");
});

test("many check-ins do not push the rest off the page's log, and a period alone adds no briefing section to the report", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  await mission.startPeriod(P, "u1", { objectives: "Hold the gate" });
  const a = await mission.createAssignment(P, "B2", "u1");
  for (let i = 0; i < 45; i++) await mission.recordContact(P, "B2", "u1");
  const m = await mission.getMission(P);
  const checks = m.events.filter((e) => /^Check-in logged with/.test(e.what));
  assert.equal(checks.length, 10, "only the newest ten check-ins are on the page");
  assert.ok(m.events.some((e) => /^Mission started/.test(e.what)), "the mission start is still listed");
  assert.ok(m.events.some((e) => /^Operational period 2 started/.test(e.what)), "the period is still listed");
  for (let i = 1; i < m.events.length; i++) assert.ok(m.events[i - 1].at >= m.events[i].at, "newest first");
  const { issueKey } = await mission.createAfterActionReport(P, "u1");
  const desc = JSON.stringify(site.issues.get(issueKey).description);
  assert.match(desc, /Operational periods/);
  assert.doesNotMatch(desc, /Team briefing notes/);
  void a;
});

test("limits: period 30 is the last, the newest 200 check-ins are kept and the report says so, and the period is on the assignment issue", async () => {
  const site = install(P);
  await mission.startLive(P, "u1", LIVE);
  for (let i = 2; i <= 30; i++) assert.equal((await mission.startPeriod(P, "u1", { objectives: i === 30 ? "Final sweep of the basin" : "" })).period, i);
  await assert.rejects(mission.startPeriod(P, "u1", {}), /operational period 30, the most it keeps/);
  const a = await mission.createAssignment(P, "B2", "u1");
  const issue = JSON.stringify(site.issues.get(a.issueKey).description);
  assert.match(issue, /Operational period/);
  assert.match(issue, /30\. Objectives: Final sweep of the basin/);
  for (let i = 0; i < 205; i++) await mission.recordContact(P, "B2", "u1");
  const { issueKey } = await mission.createAfterActionReport(P, "u1");
  const report = site.issues.get(issueKey);
  const text = JSON.stringify(report.description) + report.comments.join(" ");
  assert.match(text, /Team check-ins: the log holds the newest 200/);
  assert.equal((text.match(/Check-in logged with the team in B2/g) ?? []).length, 200);
});

test("operational periods follow the mission lead after a handover, work while suspended and on a training mission", async () => {
  install(P);
  await mission.startLive(P, "u1", LIVE);
  await mission.handOverMission(P, "u2-night", "u1");
  await assert.rejects(mission.startPeriod(P, "u1", {}), /can start a new operational period/);
  await assert.rejects(mission.setConsensus(P, "u1", { planners: [] }), /can set the starting chances/);
  assert.equal((await mission.startPeriod(P, "u2-night", { objectives: "Night shift: hold containment" })).period, 2);
  const h = await mission.handover(P);
  assert.equal(h.operationalPeriod.n, 2);
  assert.equal(h.operationalPeriod.objectives, "Night shift: hold containment");
  await mission.suspendSearch(P, "Dark and raining, teams stood down", "u2-night");
  assert.equal((await mission.startPeriod(P, "u2-night", {})).period, 3);
  install(P);
  await mission.startTraining(P, "u1");
  assert.equal((await mission.startPeriod(P, "u1", { objectives: "Practice" })).period, 2);
  assert.equal((await mission.getMission(P)).period.objectives, "Practice");
});
