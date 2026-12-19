// Licence and detector shipping checks: the repo is AGPL-3.0 (the detector weights require it), the page
// links to its source, the manifest lets onnxruntime-web start, and the README matches what ships.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r/g, "");

test("LICENSE is the GNU AGPL v3 text and both package.json files say so", () => {
  assert.ok(read("LICENSE").trimStart().startsWith("GNU AFFERO GENERAL PUBLIC LICENSE"));
  assert.match(read("LICENSE"), /Version 3, 19 November 2007/);
  assert.equal(JSON.parse(read("package.json")).license, "AGPL-3.0-or-later");
  assert.equal(JSON.parse(read("ui/package.json")).license, "AGPL-3.0-or-later");
  assert.match(read("NOTICE"), /sightline-detector-v2-int8\.onnx/);
  assert.match(read("NOTICE"), /model-onnx-v2/);
});

test("manifest allows 'unsafe-eval' scripts for the in-browser detector", () => {
  const m = read("manifest.yml");
  const perms = m.slice(m.indexOf("\npermissions:"));
  assert.match(perms, /\n  content:\n    scripts:\n      - 'unsafe-eval'\n/);
});

test("the credits line links to the source code", () => {
  const brief = read("ui/src/Brief.jsx");
  assert.match(brief, /Source code \(AGPL-3\.0\)/);
  assert.match(read("ui/src/api.js"), /SOURCE_URL = 'https:\/\/github\.com\/Drivera0\/sightline-forge'/);
  // The credits line always renders now (a live mission has no basemap or photo credits).
  assert.doesNotMatch(brief, /if \(!data\.map\.basemap && !data\.attribution\) return null/);
});

test("the detector is mounted for live missions and the model ships in ui/dist", () => {
  const app = read("ui/src/App.jsx");
  assert.match(app, /import AnalysePhoto from '\.\/detect\/AnalysePhoto\.jsx'/);
  assert.match(app, /const canAnalyse = data\.kind === 'live' && !found/);
  assert.match(app, /call\('importDetections', \{ text: meta\.csv \}\)/);
  assert.ok(existsSync(new URL("../ui/dist/models/sightline-detector-v2-int8.onnx", import.meta.url)));
});

test("README matches what ships: detector weights reused, detector runs on live missions", () => {
  const readme = read("README.md");
  assert.ok(!readme.includes("training data and the basemap images only"));
  assert.ok(!readme.includes("Sightline does not run a detector itself"));
  assert.ok(!readme.includes("Person detection on new photos is not part of this app"));
  assert.match(readme, /## Licence/);
  assert.match(readme, /Checked live in Jira on Dec 18, 2026/);
  assert.ok(!read("docs/PRIVACY.md").includes("Person detection on new photos is not part of this app"));
});
