/**
 * Faults found by walking every screen of a fresh install as a judge would (Dec 21), each kept fixed here.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handleFieldComment } from "../src/backend/fieldcomment.js";
import { readTried, writeTried } from "../ui/src/focus.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
let n = 0;
const fresh = () => install(`J${String.fromCharCode(65 + (n++ % 26))}`);
let cid = 5000;
const comment = (P, issueKey, text) => ({
  atlassianId: ME,
  issue: { key: issueKey, fields: { project: { key: P } } },
  comment: { id: String(cid++), author: { accountId: ME, accountType: "atlassian" }, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});

test("the assign reply Sightline suggests works as written on a map with named segments", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startSample(P, ME);
  const { issueKey } = await mission.createAssignment(P, "East Slope", ME);
  const r = await handleFieldComment(comment(P, issueKey, "assign Cedar Flats"));
  assert.equal(r.did, "assign");
  assert.equal(r.sector, "Cedar Flats");
  const before = (await mission.getMission(P)).sectors.filter((s) => s.assignment).length;
  for (const words of ["assign someone to this please", "assign Cedar", "assign it to Cedar Flats"]) {
    assert.notEqual((await handleFieldComment(comment(P, issueKey, words))).did, "assign", words);
  }
  assert.equal((await mission.getMission(P)).sectors.filter((s) => s.assignment).length, before);
});

test("what-if ranks a confirmed lead first, as the page does, and does not call a tie a new top pick", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startSample(P, ME);
  const m = await mission.getMission(P);
  const lead = m.detections[0];
  await mission.decide(P, lead.issueKey, "confirmed", ME);
  const top = (await mission.getMission(P)).recommendations[0];
  assert.equal(top.confirmedSighting, true);
  const other = m.sectors.find((s) => s.sector !== top.sector).sector;
  const w = await mission.whatIf(P, other, 70);
  assert.equal(w.rankingAfter[0].sector, top.sector, "searching elsewhere leaves the lead first");
  assert.equal(w.topChanges, false);
  for (const s of m.sectors) {
    const x = await mission.whatIf(P, s.sector, 70);
    if (x.topTied) assert.equal(x.topChanges, false, s.sector);
    else assert.equal(x.topChanges, x.rankingAfter[0].sector !== x.rankingNow[0].sector, s.sector);
  }
});

test("the plan check gives the approval time on the reader's clock, and says UTC when it has none", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startSample(P, ME);
  const plan = await mission.planTeams(P, 2);
  await mission.assignPlan(P, plan.plan.map((p) => p.sector), ME);
  assert.match((await mission.checkPlan(P)).says, /approved at \d\d:\d\d UTC/);
  assert.match((await mission.checkPlan(P, "America/Vancouver")).says, /approved at \d\d:\d\d(?! UTC)/);
  assert.match((await mission.checkPlan(P, "Not/AZone")).says, /UTC/);
});

test("an incomplete search can be recorded from the issue panel: it asks for the share searched", () => {
  const src = readFileSync(new URL("../src/frontend/issue-panel.jsx", import.meta.url), "utf8");
  assert.match(src, /completed: false, \.\.\.\(covered \? \{ covered: Number\(covered\.value\) \}/);
  assert.match(src, /isDisabled=\{!!busy \|\| needShare\}/);
});

test("quick start steps kept in the browser belong to one mission", () => {
  const store = new Map();
  globalThis.window = { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) } };
  try {
    writeTried("m1", "todo");
    writeTried("m1", "plan");
    assert.deepEqual(readTried("m1"), { plan: true, todo: true });
    assert.deepEqual(readTried("m2"), { plan: false, todo: false }, "a new mission starts without them");
    assert.deepEqual(readTried(null), { plan: false, todo: false });
  } finally {
    delete globalThis.window;
  }
});
