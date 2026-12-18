/**
 * The one-click sample real mission: its CSV must parse, every detection must land inside the
 * search radius, and starting it through the real path (startLive, then importDetections) must
 * create one detection issue per row.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { SAMPLE } from "../src/lib/sample-mission.js";
import { distanceM, validateMissionInput } from "../src/lib/scenario.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const EXPECTED = 8;

test("the sample form is a valid real mission that names no real person", () => {
  const geo = validateMissionInput(SAMPLE.form);
  assert.equal(geo.name, SAMPLE.form.name);
  assert.match(SAMPLE.form.name, /sample/i);
  assert.match(SAMPLE.form.name, /no real person/i);
  assert.doesNotMatch(SAMPLE.detectionsCsv + SAMPLE.form.name, /\bclear(ed)?\b/i);
});

test("the sample CSV parses into every row, all inside the search radius", () => {
  const { rows, skipped } = mission.parseDetections(SAMPLE.detectionsCsv);
  assert.equal(skipped.length, 0);
  assert.equal(rows.length, EXPECTED);
  assert.ok(rows.length <= 50);
  for (const r of rows) {
    assert.ok(distanceM(SAMPLE.form, r) < SAMPLE.form.radiusM, `line ${r.line} is ${distanceM(SAMPLE.form, r)} m out`);
    assert.ok(r.confidence > 0 && r.confidence <= 1);
    assert.ok(r.note.length > 0);
  }
});

test("starting the sample goes through startLive and importDetections and creates one issue per row", async () => {
  const site = install("SMP");
  const P = site.projectKey;
  // The same two calls startSample makes.
  const started = await mission.startLive(P, ME, SAMPLE.form);
  const r = await mission.importDetections(P, ME, SAMPLE.detectionsCsv);
  assert.equal(started.started, true);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.created.length, EXPECTED);
  assert.deepEqual(r.created.map((c) => c.id), Array.from({ length: EXPECTED }, (_, i) => `I-${String(i + 1).padStart(2, "0")}`));
  const detectionIssues = [...site.issues.values()].filter((i) => i.labels.includes("sightline-detection"));
  assert.equal(detectionIssues.length, EXPECTED);
  for (const i of detectionIssues) assert.ok(i.labels.includes("sightline-mission"));

  const m = await mission.getMission(P);
  assert.equal(m.kind, "live");
  assert.equal(m.detections.filter((d) => d.id.startsWith("I-")).length, EXPECTED);
  assert.equal(m.queue.id, "I-01", "the most confident sample detection is reviewed first");

  // If the integrator has pasted startSample into mission.js, it must behave the same way.
  if (typeof mission.startSample === "function") {
    const s2 = install("SMQ");
    const out = await mission.startSample(s2.projectKey, ME);
    assert.equal(out.started, true);
    assert.equal(out.imported.created.length, EXPECTED);
  }
});
