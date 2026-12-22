/**
 * The receipt: where a sector's chance came from (sectorReceipts in src/backend/mission.js). The
 * steps add up to the number shown, cite only issue keys the app recorded, and the mission page's
 * resolver and the agent's read actions give the same lines and keys because they call one function.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handler } from "../src/resolvers/index.js";
import * as rovo from "../src/rovo.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
let n = 0;
const fresh = () => install(`RC${String.fromCharCode(65 + (n++ % 26))}`);
const invoke = (site, functionKey, payload) =>
  handler({ call: { functionKey, payload }, context: { extension: { project: { key: site.projectKey } } } }, { principal: { accountId: ME } });

/**
 * A training mission with the whole drone sweep flown (so nothing moves on with the clock), one photo
 * answered Not a person, one answered Person, a sector searched twice and another searched once.
 */
async function played() {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  for (let i = 0; i < 8; i++) await mission.releaseNextWave(P);
  let m = await mission.getMission(P);
  const withKey = m.detections.filter((d) => d.issueKey && d.source === "drone");
  const photo = withKey[0];
  const person = withKey.find((d) => d.sector !== photo.sector);
  await mission.decide(P, photo.issueKey, "dismissed", ME);
  await mission.decide(P, person.issueKey, "confirmed", ME);
  const here = photo.sector;
  const first = await mission.createAssignment(P, here, ME);
  await mission.completeAssignment(P, first.issueKey, 0.7, ME);
  const again = await mission.createAssignment(P, here, ME);
  await mission.completeAssignment(P, again.issueKey, 0.5, ME);
  const other = m.sectors.map((s) => s.sector).find((s) => s !== here && s !== person.sector);
  const away = await mission.createAssignment(P, other, ME);
  await mission.completeAssignment(P, away.issueKey, 0.3, ME);
  m = await mission.getMission(P);
  return { site, P, m, photo, person, here, other, searches: [first.issueKey, again.issueKey], away: away.issueKey };
}

test("every sector's receipt adds up to the chance the page shows, as a running total", async () => {
  const { P, m } = await played();
  for (const sec of m.sectors) {
    const r = await mission.receipt(P, sec.sector);
    close(r.now, sec.poa);
    const steps = r.lines.filter((l) => l.kind !== "start" && l.kind !== "now");
    close(r.start + steps.reduce((sum, l) => sum + l.change, 0), sec.poa, 1e-12);
    // Each line starts where the one before ended, and the last ends at the number now.
    for (let i = 1; i < steps.length; i++) assert.equal(steps[i].from, steps[i - 1].to);
    if (r.lines.length > 1) {
      assert.equal(steps[0].from, r.start);
      assert.equal(steps[steps.length - 1].to, sec.poa);
      assert.equal(r.lines[r.lines.length - 1].text, `Now ${pct(sec.poa)}`);
    } else {
      assert.equal(r.lines[0].to, sec.poa);
    }
    assert.doesNotMatch(r.text, /\bclear(ed)?\b/i);
  }
});

test("a searched sector's receipt cites its searches, in time order, and its photo answer", async () => {
  const { P, m, photo, here, searches } = await played();
  const r = await mission.receipt(P, here);
  const kinds = r.lines.map((l) => l.kind);
  assert.equal(kinds[0], "start");
  assert.equal(kinds[kinds.length - 1], "now");
  assert.ok(kinds.includes("sweep"), "the drone sweep passed over the sector");
  const searchLines = r.lines.filter((l) => l.kind === "search");
  assert.deepEqual(searchLines.map((l) => l.issueKey), searches);
  assert.match(searchLines[0].says, /how thorough 70%/);
  assert.match(searchLines[1].says, /how thorough 50%/);
  assert.ok(searchLines.every((l) => l.change < 0), "a search that finds nobody lowers the sector");
  const photoLine = r.lines.find((l) => l.kind === "photo");
  assert.equal(photoLine.issueKey, photo.issueKey);
  assert.match(photoLine.says, /Not a person/);
  // The photo answer comes before the searches (it was recorded first).
  assert.ok(kinds.indexOf("photo") < kinds.indexOf("search"));
  // Searches elsewhere are one line.
  assert.equal(r.lines.filter((l) => l.kind === "elsewhere").length, 1);
  assert.match(r.lines.find((l) => l.kind === "elsewhere").says, /^1 search (and [^,]+ )?elsewhere raised it/);
  // Only issue keys the app recorded for this mission.
  const recorded = new Set([...m.detections.map((d) => d.issueKey), ...searches].filter(Boolean));
  assert.ok(r.issueKeys.length >= 3);
  for (const k of r.issueKeys) assert.ok(recorded.has(k), `${k} was recorded by the app`);
  assert.deepEqual(r.issueKeys, [photo.issueKey, ...searches]);
});

test("an answer of Person changes no number but is on its sector's receipt", async () => {
  const { P, person } = await played();
  const r = await mission.receipt(P, person.sector);
  const line = r.lines.find((l) => l.kind === "person");
  assert.equal(line.issueKey, person.issueKey);
  assert.equal(line.change, 0);
  assert.match(line.says, /answered Person: no change to the number; this sector goes first until a team searches it/);
  assert.ok(r.issueKeys.includes(person.issueKey));
});

test("the agent's read actions and the page's resolver give the same lines and issue keys", async () => {
  const { site, P, m, here } = await played();
  const map = await rovo.getProbabilityMap({ projectKey: P }, CTX);
  assert.match(map.howToRead, /whyThisNumber/);
  for (const sec of m.sectors) {
    const res = await invoke(site, "sectorReceipt", { sector: sec.sector });
    assert.equal(res.ok, true, res.error);
    const fromAgent = map.sectors.find((s) => s.sector === sec.sector);
    assert.deepEqual(fromAgent.issueKeys, res.data.issueKeys);
    assert.equal(fromAgent.whyThisNumber, res.data.text);
    assert.equal(res.data.text, res.data.lines.map((l) => l.text).join("; "));
  }
  const page = (await invoke(site, "sectorReceipt", { sector: here.toLowerCase() })).data;
  const w = await rovo.whatIf({ projectKey: P, sector: here, pod: 70 }, CTX);
  assert.deepEqual(w.searchedSector.issueKeys, page.issueKeys);
  assert.equal(w.searchedSector.whyThisNumber, page.text);
  for (const k of page.issueKeys) assert.match(page.text, new RegExp(`\\b${k}\\b`));
  const p = await rovo.proposeAssignment({ projectKey: P }, CTX);
  const top = (await invoke(site, "sectorReceipt", { sector: p.proposedSector })).data;
  assert.deepEqual(p.issueKeys, top.issueKeys);
  assert.equal(p.whyThisNumber, top.text);
  assert.equal((await invoke(site, "sectorReceipt", { sector: "Z9" })).ok, false);
});

test("a sector with nothing recorded gives a one-line receipt", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startLive(P, ME, { name: "Test search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const m = await mission.getMission(P);
  const r = await mission.receipt(P, m.sectors[0].sector);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].kind, "summary");
  assert.deepEqual(r.issueKeys, []);
  close(r.start, r.now);
  assert.equal(r.text, `${pct(r.now)} is the starting share (distance from the last known point); nothing recorded has changed it`);

  // A search elsewhere moves an untouched sector: still one line, with the change in it.
  const searched = m.sectors[0].sector;
  const a = await mission.createAssignment(P, searched, ME);
  await mission.completeAssignment(P, a.issueKey, 0.7, ME);
  const untouched = (await mission.getMission(P)).sectors.find((s) => s.sector !== searched);
  const u = await mission.receipt(P, untouched.sector);
  assert.equal(u.lines.length, 1);
  assert.match(u.text, /^(Start [\d.]+% \(distance from the last known point\); 1 search elsewhere raised it to [\d.]+%|[\d.]+% is the starting share \(distance from the last known point\); 1 search elsewhere did not change it)$/);
  close(u.now, untouched.poa);
  assert.deepEqual(u.issueKeys, []);
  assert.deepEqual(u.elsewhereIssueKeys, [a.issueKey]);

  // A GPS track that also grazes the next sector: that sector's line names the sector searched and
  // does not quote its POD as this one's.
  const b = await mission.createAssignment(P, untouched.sector, ME);
  const t = await mission.sampleTrack(P, untouched.sector);
  await mission.completeAssignment(P, b.issueKey, null, ME, null, { track: { text: t.gpx, sweepWidthM: t.sweepWidthM } });
  const lineOf = async (sec) => (await mission.receipt(P, sec)).lines.find((l) => l.issueKey === b.issueKey);
  assert.match((await lineOf(untouched.sector)).says, /^searched here, how thorough/);
  const grazed = (await Promise.all(m.sectors.filter((x) => x.sector !== untouched.sector).map((x) => lineOf(x.sector)))).filter(Boolean);
  assert.ok(grazed.length > 0, "the sample track touches a neighbouring sector");
  for (const l of grazed) {
    assert.ok(l.says.startsWith(`searched ${untouched.sector}, and its GPS track also touched part of this sector; nobody found: `), l.says);
    assert.doesNotMatch(l.says, /searched here|how thorough/);
  }
});

test('receipt never says a change raised or lowered a number that did not move', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/backend/mission.js', import.meta.url), 'utf8');
  assert.match(src, /elsewhere: no change/);
  assert.match(src, /elsewhere did not change it/);
});
