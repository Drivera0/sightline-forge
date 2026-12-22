/** Mission Brief: which panels the first screen shows as the steps happen, and the words it uses. */
import test from "node:test";
import assert from "node:assert/strict";
import { briefStep, briefPanels, newlyUnlocked, FOCUS_PANELS } from "../ui/src/focus.js";
import { briefCopy, statusParts, sectorFeatureWords, missionStages, reportInForce, popShift } from "../ui/src/format.js";

const GOS = ["review", "assign", "pod", "plan", "ask", "found", "report"];
const qsWith = (doneGos) => ({ steps: GOS.map((go) => ({ go, label: go, done: doneGos.includes(go), tip: go === "ask" })) });

test("the first screen is the map alone, and Start reviewing adds the Review card", () => {
  assert.deepEqual(briefPanels(qsWith([]), { hasQueue: true }), ["map-card"]);
  assert.deepEqual(briefPanels(qsWith([]), { hasQueue: true, reviewing: true }), ["map-card", "review-card"]);
});

test("the first review unlocks where to search next and Teams; the first assignment adds the to-do and the timeline", () => {
  const afterReview = briefPanels(qsWith(["review"]), { hasQueue: true });
  for (const id of ["review-card", "next-move", "teams-panel"]) assert.ok(afterReview.includes(id), id);
  assert.ok(!afterReview.includes("needs-now") && !afterReview.includes("insights"));
  const afterAssign = briefPanels(qsWith(["review", "assign"]), { hasQueue: true });
  for (const id of ["needs-now", "mission-record"]) assert.ok(afterAssign.includes(id), id);
  assert.ok(!afterAssign.includes("insights"));
  assert.ok(briefPanels(qsWith(["review", "assign", "pod", "plan"]), {}).includes("insights"));
});

test("a real mission with nothing to review starts with an assignment, never stuck on review", () => {
  const qs = qsWith([]);
  assert.equal(briefStep(qs, false).go, "assign");
  assert.ok(briefPanels(qs, { hasQueue: false }).includes("next-move"));
  assert.equal(briefStep(qs, true).go, "review");
});

test("the tip step never leads once a later step is done, and every step done means no brief step", () => {
  assert.equal(briefStep(qsWith(["review", "assign", "pod", "plan", "found"]), true).go, "report");
  assert.equal(briefStep(qsWith(GOS), true), null);
});

test("panels the user opened stay, and only page panels are listed", () => {
  const p = briefPanels(qsWith([]), { hasQueue: true, revealed: ["insights", "nope"] });
  assert.deepEqual(p, ["map-card", "insights"]);
  assert.ok(p.every((id) => FOCUS_PANELS.includes(id)));
});

test("newly unlocked panels are the ones not shown before; nothing is new on the first render", () => {
  assert.deepEqual(newlyUnlocked(null, ["map-card", "review-card"]), []);
  assert.deepEqual(newlyUnlocked(["map-card"], ["map-card", "review-card"]), ["review-card"]);
});

const mission = (over = {}) => ({
  kind: "training",
  detections: Array.from({ length: 35 }, (_, i) => ({ id: `D-${i}`, decision: "pending", source: "drone" })),
  queueIds: Array.from({ length: 35 }, (_, i) => `D-${i}`),
  sectors: [{ sector: "B3", poa: 0.11, assignment: null }],
  recommendations: [{ sector: "B3", poa: 0.11 }],
  ...over,
});

test("the brief says where, how to read the colours, what the drones found, and one job", () => {
  const c = briefCopy(mission(), { go: "review", mode: "dark", minutes: 15 });
  assert.match(c.context, /last seen at the triangle; the search has run 15 min\./);
  assert.match(c.context, /Brighter means more likely\./);
  assert.match(c.context, /Drones flagged 35 photos\./);
  // A real mission has no drone sweep: detections there were imported.
  const live = briefCopy(mission({ kind: "live" }), { go: "review", mode: "dark", minutes: 15 });
  assert.match(live.context, /35 imported detections are on the map\./);
  assert.doesNotMatch(live.context, /Drones/);
  assert.equal(c.job, "Your first job: check them.");
  assert.deepEqual(c.cta, { label: "Start reviewing (35)", act: "review" });
  assert.match(briefCopy(mission(), { go: "review", mode: "light" }).context, /Darker means more likely/);
});

test("after a review the brief offers the assignment, then the result", () => {
  const m = mission({ detections: [{ id: "D-1", decision: "dismissed", source: "drone" }], queueIds: [] });
  const a = briefCopy(m, { go: "assign" });
  assert.equal(a.job, "Next: send a team to B3, the most likely place left (11%).");
  assert.deepEqual(a.cta, { label: "Assign a team to B3", act: "assign", sector: "B3" });
  const out = { ...m, sectors: [{ sector: "B3", poa: 0.11, assignment: { status: "open", returned: false } }] };
  assert.equal(briefCopy(out, { go: "pod" }).cta.label, "Record B3's result");
});

test("brief words never call an area clear", () => {
  for (const go of [...GOS, undefined]) {
    const c = briefCopy(mission(), { go, sweeping: true, minutes: 5 });
    assert.doesNotMatch(`${c.context} ${c.job} ${c.cta?.label ?? ""}`, /\bclear(ed)?\b/i, String(go));
  }
});

test("the status sentence reads as plain parts", () => {
  const c = { toReview: 35, toReviewPhotos: 35, detections: 36, teamsOut: 0, teamsBack: 0, searchedSectors: 1, recalled: 0, sectors: 16, leadsToVerify: 0, leadsSearchedSince: 0, unsure: 0, overallPod: 0.27 };
  assert.deepEqual(
    statusParts(c, { minutes: 15 }).map((p) => p.text),
    ["15 min in", "nobody out", "27% search effort", "35 photos to check"],
  );
  const busy = { ...c, teamsOut: 2, teamsBack: 1, toReview: 3, toReviewPhotos: 1, leadsToVerify: 1 };
  const parts = statusParts(busy, { minutes: 70 });
  assert.deepEqual(parts.map((p) => p.text), ["1 h 10 min in", "2 teams out, 1 back", "27% search effort", "3 to check", "1 lead to verify"]);
  assert.equal(parts[1].tone, "warn");
  assert.equal(statusParts({ ...c, tasksOpen: 1 }, { minutes: 15 })[1].text, "1 task open");
  assert.equal(statusParts({ ...c, teamsOut: 2, tasksOpen: 2 }, { minutes: 15 })[1].text, "2 teams out, 2 tasks open");
  assert.equal(statusParts({ ...c, tasksOpen: 1 }, { minutes: 90, found: { sector: "C2" } }).find((p) => p.key === "teams").text, "1 task still open");
  const done = statusParts({ ...c, teamsOut: 1 }, { minutes: 90, found: { sector: "C2" } }).map((p) => p.text);
  assert.deepEqual(done, ["found after 1 h 30 min", "1 team still out", "27% search effort", "found in C2"]);
});

test("the hover line names a feature that runs through a sector", () => {
  const grid = { originNW: { lat: 1, lon: 0 }, cellM: 100, cols: 40, rows: 40 };
  const M = 111320;
  const at = (fx, fy) => [1 - (fy * 4000) / M, (fx * 4000) / (M * Math.cos(Math.PI / 180))];
  // A trail straight down column 2 (fx 0.3), a creek in the last column only.
  const features = [
    { kind: "trail", points: [at(0.3, 0.05), at(0.3, 0.95)] },
    { kind: "drainage", points: [at(0.9, 0.1), at(0.9, 0.4)] },
  ];
  assert.equal(sectorFeatureWords(grid, 4, features, "C2"), "trail runs through it");
  assert.equal(sectorFeatureWords(grid, 4, features, "A4"), "creek runs through it");
  assert.equal(sectorFeatureWords(grid, 4, features, "D4"), "");
  assert.equal(sectorFeatureWords(grid, 4, [], "C2"), "");
});

test("the brief says when the top pick is tied, and when more chance lies off the map", () => {
  const sectors = ["B2", "B3", "C2", "C3"].map((s) => ({ sector: s, poa: 0.113, assignment: null }));
  const m = mission({ detections: [], queueIds: [], sectors, recommendations: [{ sector: "B2", poa: 0.113, tiedSectors: ["B2", "B3", "C2", "C3"] }], outside: 0.29 });
  const a = briefCopy(m, { go: "assign" });
  assert.equal(a.job, "Your first job: send a team to B2, one of 4 sectors level as the best place to search (11% each).");
  assert.match(a.context, /29% of the chance lies outside the map, more than in any sector/);
  // A sector that already has a team is not counted as level.
  const taken = { ...m, sectors: sectors.map((s, i) => (i ? { ...s, assignment: { status: "open" } } : s)), recommendations: [{ sector: "B2", poa: 0.113 }], outside: 0.05 };
  const b = briefCopy(taken, { go: "assign" });
  assert.match(b.job, /the most likely place left/);
  assert.doesNotMatch(b.context, /outside the map/);
});

test("the brief never calls a pick the most likely place when it is not (R33)", () => {
  // After D-22 is confirmed, C3 leads on the sighting while B3 is likelier.
  const sectors = [{ sector: "C3", poa: 0.08, assignment: null }, { sector: "B3", poa: 0.1, assignment: null }];
  const lead = briefCopy(mission({ detections: [{ id: "D-22", decision: "person" }], queueIds: [], sectors, recommendations: [{ sector: "C3", poa: 0.08, confirmedSighting: true }] }), { go: "assign" });
  assert.equal(lead.job, "Next: send a team to C3 to check the confirmed sighting there.");
  // Ranked first by the chance a team finds them, but not the likeliest sector.
  const pos = briefCopy(mission({ detections: [], queueIds: [], sectors, recommendations: [{ sector: "C3", poa: 0.08 }] }), { go: "assign" });
  assert.match(pos.job, /C3, where a team is most likely to find them \(8% likely here\)/);
  assert.doesNotMatch(pos.job, /most likely place/);
});

test("once the person is found the brief leads with the report, whatever steps were skipped", () => {
  assert.equal(briefStep(qsWith(["review", "assign", "found"]), true).go, "report");
  assert.equal(briefStep(qsWith(["found"]), false).go, "report");
  assert.equal(briefStep(qsWith(["review", "assign", "found", "report"]), true), null);
});

test("the stage tracker marks what needs doing now, and walks to the end after a find", () => {
  const sec = (sector, assignment = null) => ({ sector, poa: 0.1, coverage: 0, assignment });
  const base = { started: true, detections: [{ decision: "pending", source: "drone" }], sectors: [sec("A1"), sec("A2")], tasks: [], totalWaves: 0, wavesReleased: 0 };
  const states = (d, o) => Object.fromEntries(missionStages(d, o).map((s) => [s.key, s.state]));
  // Fresh mission: a photo to check and no team sent.
  assert.deepEqual(states(base), { review: "now", assign: "now", search: "todo", found: "todo", report: "todo", close: "todo" });
  // A team is back: its result is what needs doing.
  const back = { ...base, detections: [{ decision: "dismissed", source: "drone" }], sectors: [sec("A1", { status: "assigned", returned: true }), sec("A2")] };
  assert.deepEqual(states(back), { review: "done", assign: "done", search: "now", found: "todo", report: "todo", close: "todo" });
  // Found with a team still out: recall first, so neither the report nor the close is up yet.
  const found = { ...back, found: { sector: "A1" } };
  assert.equal(states(found).report, "todo");
  assert.equal(missionStages(found).find((s) => s.key === "close").note, "after the recall");
  // Found, nobody out: the report is next; with the report written, closing is next.
  const home = { ...found, sectors: [sec("A1", { status: "searched", pod: 0.5 }), sec("A2")] };
  assert.deepEqual(states(home), { review: "done", assign: "done", search: "done", found: "done", report: "now", close: "todo" });
  const done = { ...home, report: { issueKey: "X-9" } };
  assert.equal(states(done).close, "now");
  assert.equal(missionStages(done, { training: true }).find((s) => s.key === "close").title, "Reset");
  // A stage the find made unnecessary is marked skipped, not done.
  assert.equal(states({ ...base, found: { sector: "A1" } }).review, "skip");
  // Status tiles carry a label and a value beside the sentence text.
  const p = statusParts({ toReview: 2, toReviewPhotos: 2, teamsOut: 1, teamsBack: 0, tasksOpen: 0, overallPod: 0.09, leadsToVerify: 0 }, { minutes: 70 });
  assert.deepEqual(p.map((x) => x.label), ["Mission clock", "Teams", "Search effort", "To check"]);
  assert.deepEqual(p.map((x) => x.value), ["1 h 10 min", "1 team out", "9%", "2 photos"]);
});

test("a report written before the find does not count as the final one", () => {
  const found = { sector: "B2", at: "2026-12-21T19:00:00.000Z" };
  const early = { issueKey: "X-1", at: "2026-12-21T18:00:00.000Z" };
  const late = { issueKey: "X-2", at: "2026-12-21T19:05:00.000Z" };
  assert.equal(reportInForce({ found: null, report: early }), early, "while the search runs, any report counts");
  assert.equal(reportInForce({ found, report: early }), null);
  assert.equal(reportInForce({ found, report: late }), late);
  assert.equal(reportInForce({ found, report: null }), null);
  const data = (report) => ({ started: true, found, report, sectors: [], detections: [], recommendations: [], queueIds: [] });
  const stage = (report, key) => missionStages(data(report)).find((s) => s.key === key);
  assert.deepEqual([stage(early, "report").state, stage(early, "report").note], ["now", "write it again"]);
  assert.equal(stage(early, "close").state, "todo");
  assert.equal(stage(late, "report").state, "done");
  assert.equal(stage(late, "close").state, "now");
});

test("a popover slides back onto the page instead of being cut off at its edge", () => {
  assert.equal(popShift(100, 340, 882), 0, "it fits: left where it is");
  assert.equal(popShift(735, 340, 882), -201, "past the right edge: its right side ends 8 px inside");
  assert.equal(popShift(200, 340, 360), -188, "a phone: it still fits, 8 px inside");
  assert.equal(popShift(200, 350, 360), -192, "wider than the room: the left edge wins, so each line can be read from its start");
  assert.equal(popShift(-20, 340, 882), 28, "past the left edge");
});
