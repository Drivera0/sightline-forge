/**
 * Segments from CalTopo or SARTopo: a real mission can start from a GeoJSON export of the team's
 * search segments, and every part of the app then works per segment. Grid missions are unchanged.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handleFieldComment } from "../src/backend/fieldcomment.js";
import { missionGeoJSON } from "../ui/src/geojson.js";
import { segmentShapes, segmentAt } from "../ui/src/format.js";
import { SAMPLE } from "../src/lib/sample-mission.js";
import {
  validateSegments,
  validateMissionInput,
  buildScenario,
  pointInGeometry,
  geometryAreaKm2,
  layoutOf,
  sectorAtPoint,
  sectorAreaKm2,
  mappedAreaKm2,
  LIMITS,
  SEGMENT_LIMITS,
} from "../src/lib/scenario.js";
import { initialState, sectorProbabilities, sectorLabels, resolveSector, sectorNamesText, cellsInSector, sectorOfCell, applyNegativeSearch } from "../src/lib/searchmap.js";
import { sectorKeyPart, sectorFromKeyPart } from "../src/lib/sectorkey.js";
import { compareStrategies } from "../src/lib/strategy.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const FIXTURE = readFileSync(new URL("./fixtures/caltopo-export.geojson", import.meta.url), "utf8");
const FX = { lat: 50.1, lon: -122.9 };
// Metres east and north of the fixture's origin to lat/lon, the same projection the fixture was drawn with.
const at = (x, y) => ({ lat: FX.lat + y / 111320, lon: FX.lon + x / (111320 * Math.cos((FX.lat * Math.PI) / 180)) });
const LKP = at(300, 300);
const FORM = { name: "Segment test mission", lat: LKP.lat, lon: LKP.lon, radiusM: 1000, priorScaleM: 400, segments: FIXTURE };

const sq = (lon0, lat0, d = 0.005) => [[lon0, lat0], [lon0 + d, lat0], [lon0 + d, lat0 + d], [lon0, lat0 + d], [lon0, lat0]];
const fc = (features) => ({ type: "FeatureCollection", features });
const poly = (title, ring, extra = {}) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { title, class: "Shape", ...extra } });

// ---------- validateSegments ----------

test("a CalTopo export: polygons become named segments, points and lines are left out with a note", () => {
  const r = validateSegments(FIXTURE);
  assert.deepEqual(r.segments.map((s) => s.label), ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]);
  assert.equal(r.segments[2].geometry.type, "MultiPolygon");
  assert.equal(r.segments[1].geometry.coordinates.length, 2, "the hole is kept");
  assert.ok(r.notes.some((n) => /Left out 1 point, 1 line: only polygons become segments/.test(n)), r.notes.join(" | "));
  // An object works as well as text, and nothing given means no segments.
  assert.equal(validateSegments(JSON.parse(FIXTURE)).segments.length, 3);
  assert.equal(validateSegments(null), null);
  assert.equal(validateSegments("   "), null);
});

test("names: title, then name, then Segment N; trimmed to 24 characters; duplicates get a number, ignoring case", () => {
  const r = validateSegments(
    fc([
      poly("  North   Ridge ", sq(-123, 49)),
      poly("north ridge", sq(-122.99, 49)),
      { ...poly(undefined, sq(-122.98, 49)), properties: { name: "From name" } },
      { ...poly(undefined, sq(-122.97, 49)), properties: {} },
      poly("A very long segment name that goes on", sq(-122.96, 49)),
      poly("A very long segment name that goes on and on", sq(-122.95, 49)),
    ]),
  );
  assert.deepEqual(
    r.segments.map((s) => s.label),
    ["North Ridge", "north ridge 2", "From name", "Segment 4", "A very long segment name", "A very long segment na 2"],
  );
  assert.ok(r.segments.every((s) => s.label.length <= SEGMENT_LIMITS.nameMax));
  assert.ok(r.notes.some((n) => /later one is "north ridge 2"/.test(n)));
});

test("readable errors for input that cannot be a search area", () => {
  assert.throws(() => validateSegments("{not json"), /not valid GeoJSON/);
  assert.throws(() => validateSegments({ type: "Polygon", coordinates: [] }), /FeatureCollection/);
  assert.throws(() => validateSegments(fc([{ type: "Feature", geometry: { type: "Point", coordinates: [-123, 49] }, properties: {} }])), /no polygons/);
  assert.throws(() => validateSegments(fc([poly("One", sq(-123, 49))])), /at least 2 segments/);
  assert.throws(() => validateSegments(fc(Array.from({ length: 41 }, (_, i) => poly(`S${i}`, sq(-123 + i * 0.001, 49, 0.001))))), /at most 40 segments; this file has 41/);
  assert.throws(() => validateSegments(fc([poly("A", sq(-123, 49)), poly("B", sq(-122.6, 49))])), /maps at most 20 km on a side/);
  // Two segments 14 km apart are one search area now (the limit was 10 km).
  assert.equal(validateSegments(fc([poly("A", sq(-123, 49)), poly("B", sq(-122.8, 49))])).segments.length, 2);
  assert.throws(() => validateSegments(fc([poly("A", sq(-123, 49)), poly("B", [[-123, 95], [-123, 49], [-122.99, 49], [-123, 95]])])), /not a valid longitude, latitude pair/);
  assert.throws(() => validateSegments(fc([poly("A", sq(-123, 49)), poly("Flat", [[-123, 49], [-122.99, 49], [-122.98, 49], [-123, 49]])])), /Segment "Flat" \(feature 2\) has no area/);
  assert.throws(() => validateSegments(fc([poly("A", sq(-123, 49)), poly("Short", [[-123, 49], [-122.99, 49]])])), /fewer than 3 points/);
});

test("an unclosed ring is closed, and very detailed outlines are thinned with a note", () => {
  const open = sq(-123, 49).slice(0, -1);
  const many = Array.from({ length: 2000 }, (_, k) => [-122.99 + 0.003 * Math.cos((2 * Math.PI * k) / 2000), 49.003 + 0.003 * Math.sin((2 * Math.PI * k) / 2000)]);
  const r = validateSegments(fc([poly("Open", open), poly("Round", [...many, many[0]])]));
  const ring0 = r.segments[0].geometry.coordinates[0];
  assert.deepEqual(ring0[0], ring0.at(-1));
  assert.ok(r.segments[1].geometry.coordinates[0].length <= SEGMENT_LIMITS.ringMaxVertices);
  assert.ok(r.notes.some((n) => /simplified/.test(n)));
  // The thinned circle keeps its area within a percent or so.
  assert.ok(Math.abs(geometryAreaKm2(r.segments[1].geometry) / (Math.PI * (0.003 * 111.32 * Math.cos((49.003 * Math.PI) / 180)) * (0.003 * 111.32)) - 1) < 0.02);
});

test("the last known point must be inside or within 1 km of the segments", () => {
  assert.equal(validateMissionInput(FORM).segments.length, 3);
  const near = at(-800, 300); // 800 m west of the segments
  assert.equal(validateMissionInput({ ...FORM, ...near }).segments.length, 3);
  const far = at(-3000, 300);
  assert.throws(() => validateMissionInput({ ...FORM, ...far }), /3\.0 km outside the segments/);
  // With segments the distance rings need not fit the search radius: the map covers the segments.
  assert.deepEqual(validateMissionInput({ ...FORM, radiusM: 500, rings: [100, 200, 400, 900] }).rings, [100, 200, 400, 900]);
});

// ---------- geometry ----------

test("point in polygon handles holes and MultiPolygons", () => {
  const [, lake, islands] = validateSegments(FIXTURE).segments;
  const inside = (g, x, y) => pointInGeometry(g.geometry, at(x, y).lat, at(x, y).lon);
  assert.equal(inside(lake, 700, 100), true);
  assert.equal(inside(lake, 900, 300), false, "inside the hole");
  assert.equal(inside(islands, 200, -200), true);
  assert.equal(inside(islands, 900, -200), true);
  assert.equal(inside(islands, 600, -200), false, "between the two parts");
  // Areas: 600 m squares, the hole of 200 m taken out, two 500 m squares.
  assert.ok(Math.abs(geometryAreaKm2(lake.geometry) - (0.36 - 0.04)) < 0.002);
  assert.ok(Math.abs(geometryAreaKm2(islands.geometry) - 0.5) < 0.002);
});

test("the segment grid: cells go to the segment holding their centre, and only segments hold the starting chance", () => {
  const scn = buildScenario(validateMissionInput(FORM));
  const L = layoutOf(scn);
  assert.equal(scn.sectorsPerSide, null);
  assert.deepEqual(sectorLabels(L), ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]);
  assert.equal(scn.cellSector.length, scn.grid.rows * scn.grid.cols);
  // Each cell's centre is in the segment it is counted in, and cells in no segment start at zero.
  const g = scn.grid;
  const kx = 111320 * Math.cos((g.originNW.lat * Math.PI) / 180);
  scn.cellSector.forEach((label, i) => {
    const lat = g.originNW.lat - ((Math.floor(i / g.cols) + 0.5) * g.cellM) / 111320;
    const lon = g.originNW.lon + (((i % g.cols) + 0.5) * g.cellM) / kx;
    if (label) assert.ok(pointInGeometry(scn.sectors.find((s) => s.label === label).geometry, lat, lon));
    else assert.equal(scn.prior[i], 0);
    assert.equal(sectorOfCell(g, L, i), label);
  });
  // The hole and the gap between the islands are in no segment.
  const hole = sectorAtPoint(scn, at(900, 300).lat, at(900, 300).lon);
  assert.equal(hole, null);
  // Inside the segments the prior holds 1 - outsidePrior; the rest is outside the map.
  const poa = sectorProbabilities(initialState(scn), scn.grid, L);
  const inside = Object.values(poa).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(inside - (1 - LIMITS.outsidePrior)) < 1e-12, String(inside));
  assert.ok(Math.abs(initialState(scn).outside - LIMITS.outsidePrior) < 1e-12);
  // The segment holding the last known point has the highest chance (distance prior).
  assert.equal(Object.entries(poa).sort((a, b) => b[1] - a[1])[0][0], "Seg 1 Ridge");
  // Real areas, and the map's whole searched area.
  assert.ok(Math.abs(sectorAreaKm2(scn.grid, L, "Seg 2 Lake shore") - 0.32) < 0.002);
  assert.ok(Math.abs(mappedAreaKm2(scn.grid, L) - (0.36 + 0.32 + 0.5)) < 0.005);
  // Every segment has cells, and the mapped square covers the segments.
  for (const s of scn.sectors) assert.ok(cellsInSector(scn.grid, L, s.label).length >= SEGMENT_LIMITS.minCellsPerSegment);
  assert.throws(() => cellsInSector(scn.grid, L, "A1"), /no sector A1/);
});

test("small segments get a finer grid, up to 80 cells on a side", () => {
  const segs = fc(
    Array.from({ length: 4 }, (_, i) => poly(`Tiny ${i + 1}`, sq(-123 + i * 0.03, 49, 0.0012))), // ~130 x 90 m each, spread 2.2 km
  );
  const scn = buildScenario(validateMissionInput({ ...FORM, lat: 49.0006, lon: -122.9994, segments: segs }));
  assert.ok(scn.grid.rows > 40 && scn.grid.rows <= 80, String(scn.grid.rows));
  for (const s of scn.sectors) assert.ok(scn.layout.cells[s.label].length >= 1);
});

test("distance rings shape the chance across segments too", () => {
  const scn = buildScenario(validateMissionInput({ ...FORM, rings: [100, 300, 600, 1200] }));
  const poa = sectorProbabilities(initialState(scn), scn.grid, layoutOf(scn));
  // The 1200 m ring reaches past this small map, so the map holds less than the usual 90%.
  const onMap = Object.values(poa).reduce((a, b) => a + b, 0);
  assert.ok(onMap > 0.3 && onMap <= 0.9 + 1e-9, String(onMap));
  assert.ok(poa["Seg 1 Ridge"] > poa["Seg 3 Islands"]);
});

test("grid missions keep their layout: no segment fields, 25 sectors A1 to E5", () => {
  const scn = buildScenario(validateMissionInput({ name: "Grid", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 }));
  assert.equal(scn.layout, undefined);
  assert.equal(layoutOf(scn), 5);
  assert.equal(sectorNamesText(5), "A1 to E5");
  assert.equal(sectorNamesText(4), "A1 to D4");
  assert.equal(resolveSector(5, " b2 "), "B2");
  assert.equal(resolveSector(5, "sector e5"), "E5");
  assert.equal(resolveSector(5, "F1"), null);
  assert.equal(resolveSector(4, "E1"), null, "the training mission's 4 x 4 grid has no row E");
});

test("a real mission keeps the layout it started with: 5 x 5 stored now, 4 x 4 for one started before", async () => {
  const site = install("LAY");
  const P = site.projectKey;
  await mission.startLive(P, "user-1", { name: "Layout", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 });
  const key = `m:${P}`;
  const stored = site.store.get(key);
  assert.equal(stored.geo.sectorsPerSide, 5, "the layout is stored with the mission");
  let m = await mission.getMission(P);
  assert.equal(m.sectors.length, 25);
  assert.equal(m.recommendations[0].sector, "C3");
  // A mission started before the layout was stored has no sectorsPerSide: it stays on 4 x 4, so its
  // recorded searches keep their squares.
  const { sectorsPerSide: _gone, ...oldGeo } = stored.geo;
  site.store.set(key, { ...stored, geo: oldGeo });
  m = await mission.getMission(P);
  assert.equal(m.sectors.length, 16);
  assert.ok(m.sectors.some((s) => s.sector === "D4") && !m.sectors.some((s) => s.sector === "E5"));
});

test("sector names resolve in any case, and errors list the segment names", () => {
  const L = layoutOf(buildScenario(validateMissionInput(FORM)));
  assert.equal(resolveSector(L, "seg 2 LAKE shore"), "Seg 2 Lake shore");
  assert.equal(resolveSector(L, "segment  Seg 1 Ridge"), "Seg 1 Ridge");
  assert.equal(resolveSector(L, "B2"), null);
  assert.equal(sectorNamesText(L), '"Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"');
});

test("segment names become storage keys one-to-one; grid labels are unchanged", () => {
  for (const name of ["A1", "Creek Bottom", "Ridge/North (east)", "x_0041y", "Lake: shore", "Café"]) {
    assert.equal(sectorFromKeyPart(sectorKeyPart(name)), name);
    assert.match(sectorKeyPart(name), /^[A-Za-z0-9._ #-]+$/);
  }
  assert.equal(sectorKeyPart("D4"), "D4");
  assert.equal(sectorKeyPart("Creek Bottom"), "Creek Bottom");
  assert.notEqual(sectorKeyPart("a_b"), sectorKeyPart("a/b"));
});

test("plan ids of named segments round-trip; grid plan ids are unchanged", () => {
  const named = mission.encodePlanId({ at: "2026-12-19T14:10:00Z", sectors: ["Seg 1 Ridge", "Seg 3 Islands"], chance: 0.2, named: true });
  assert.deepEqual(mission.decodePlanId(named).sectors, ["Seg 1 Ridge", "Seg 3 Islands"]);
  const grid = mission.encodePlanId({ at: "2026-12-19T14:10:00Z", sectors: ["C2"], chance: 0.1 });
  assert.equal(JSON.parse(Buffer.from(grid.slice(4), "base64url").toString()).g, undefined);
});

test("the strategy check runs on segments, each with its own search time", () => {
  const scn = { ...buildScenario(validateMissionInput(FORM)), waves: [], detections: [] };
  const r = compareStrategies(scn, { teams: 6, teamPod: 0.6 });
  assert.ok(r);
  // Every strategy is credited the way the ranking is (POD by segment size), so the first pick,
  // chosen as the best single search, is never beaten by another strategy's first pick.
  const first = Object.fromEntries(Object.entries(r.strategies ?? r.curves ?? {}).map(([k, v]) => [k, (v.foundBy ?? v)[0]]));
  assert.ok(Object.keys(first).length >= 2, JSON.stringify(Object.keys(r)));
  for (const [k, v] of Object.entries(first)) assert.ok(first.sightline >= v - 1e-9, `${k} ${v} beats sightline ${first.sightline}`);
});

// ---------- the map on the page ----------

test("the map's segment shapes hit-test like the backend", () => {
  const scn = buildScenario(validateMissionInput(FORM));
  const map = { grid: scn.grid, segments: scn.sectors.map((s) => ({ sector: s.label, areaKm2: s.areaKm2, centre: s.centre, geometry: s.geometry })) };
  const shapes = segmentShapes(map);
  assert.deepEqual(Object.keys(shapes), ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]);
  assert.match(shapes["Seg 2 Lake shore"].d, /^M[\d. ]+( L[\d. ]+)+ Z M/, "outer ring and hole");
  const xy = (x, y) => {
    const p = at(x, y);
    const kx = 111320 * Math.cos((scn.grid.originNW.lat * Math.PI) / 180);
    return [((p.lon - scn.grid.originNW.lon) * kx) / (scn.grid.cellM * scn.grid.cols), ((scn.grid.originNW.lat - p.lat) * 111320) / (scn.grid.cellM * scn.grid.rows)];
  };
  assert.equal(segmentAt(shapes, ...xy(300, 300)), "Seg 1 Ridge");
  assert.equal(segmentAt(shapes, ...xy(900, 300)), null);
  assert.equal(segmentAt(shapes, ...xy(1000, -250)), "Seg 3 Islands");
  assert.equal(segmentShapes({ grid: scn.grid, sectorsPerSide: 4 }), null);
});

// ---------- end to end ----------

test("a segment mission end to end: start, assign by name, record a search, the map moves, report and export use the names", async () => {
  const site = install("SEG");
  const P = site.projectKey;
  const started = await mission.startLive(P, ME, FORM);
  assert.equal(started.segments, 3);
  assert.ok(started.segmentNotes.some((n) => /Left out 1 point, 1 line/.test(n)));

  let m = await mission.getMission(P);
  assert.equal(m.map.sectorsPerSide, null);
  assert.deepEqual(m.map.segments.map((s) => s.sector), ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]);
  assert.deepEqual(m.sectors.map((s) => s.sector), ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]);
  assert.ok(Math.abs(m.areaKm2 - 1.18) < 0.01);
  assert.equal(m.recommendations[0].sector, "Seg 1 Ridge");
  const before = Object.fromEntries(m.sectors.map((s) => [s.sector, s.poa]));

  // A name that is no sector of this mission says which names are.
  await assert.rejects(mission.createAssignment(P, "B2", ME), /No sector "B2"\. Sectors are "Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"\./);

  // Any case works; the issue, its property and its storage key use the segment's own name.
  const a = await mission.createAssignment(P, "seg 1 ridge", ME);
  assert.equal(a.sector, "Seg 1 Ridge");
  const issue = site.issues.get(a.issueKey);
  assert.equal(issue.summary, "Search sector Seg 1 Ridge");
  assert.equal(issue.properties.sightline.sector, "Seg 1 Ridge");
  assert.match(site.text(a.issueKey), /about 0\.36 km² \(about 89 acres\), the segment as drawn in the CalTopo or SARTopo file/);
  assert.match(site.text(a.issueKey), /of the last known point/);
  assert.ok(site.store.get(`m:${P}:asg:Seg 1 Ridge`));

  // The team's result, found by name in another case, lowers the segment and raises the others.
  assert.deepEqual(await mission.resolveAssignment(P, "SEG 1 RIDGE"), { sector: "Seg 1 Ridge", issueKey: a.issueKey });
  await mission.completeAssignment(P, a.issueKey, 0.7, ME);
  m = await mission.getMission(P);
  const after = Object.fromEntries(m.sectors.map((s) => [s.sector, s.poa]));
  assert.ok(after["Seg 1 Ridge"] < before["Seg 1 Ridge"]);
  assert.ok(after["Seg 3 Islands"] > before["Seg 3 Islands"]);
  assert.ok(m.sectors.find((s) => s.sector === "Seg 1 Ridge").coverage > 0.6);

  // Reads by name: receipt, what-if, briefing, probability map, plan.
  assert.equal((await mission.receipt(P, "seg 2 lake shore")).sector, "Seg 2 Lake shore");
  assert.match((await mission.whatIf(P, "seg 3 islands", 70)).hypothetical, /Sector Seg 3 Islands searched at 70% POD/);
  await assert.rejects(mission.whatIf(P, "Nowhere", 70), /not a sector on this map\. Sectors are "Seg 1 Ridge"/);
  const brief = await mission.teamBriefing(P, "Seg 3 Islands");
  assert.equal(brief.areaKm2, 0.5);
  assert.match(brief.radioBriefing, /^Sector Seg 3 Islands\. Centre/);
  await assert.rejects(mission.teamBriefing(P, "Nowhere"), /No sector "Nowhere"/);
  const pm = await mission.probabilityMap(P);
  assert.equal(pm.sectorAreaKm2, undefined);
  assert.ok(pm.sectors.every((s) => s.areaKm2 > 0));
  const plan = await mission.planTeams(P, 2, { teamNotes: "Alpha 4 people, Bravo 2 people", hoursAvailable: 4 });
  assert.equal(plan.plan.length, 2);
  assert.ok(plan.teamAdvice.at(-1).includes("Segments differ in size"));
  const shift = await mission.shiftPlan(P, 2);
  assert.ok(shift);
  await mission.stressTest(P, 2);

  // Assign a plan by names, in any case.
  const ap = await mission.assignPlan(P, ["SEG 3 ISLANDS", "seg 2 lake shore"], ME);
  assert.deepEqual(ap.created.map((x) => x.sector), ["Seg 3 Islands", "Seg 2 Lake shore"]);

  // A report inside a segment is filed there; one outside every segment is refused with the names.
  const inLake = at(700, 100);
  const rep = await mission.reportSighting(P, ME, { kind: "clue", ...inLake, note: "jacket on the shore" });
  assert.equal(rep.sector, "Seg 2 Lake shore");
  await assert.rejects(mission.reportSighting(P, ME, { kind: "clue", ...at(900, 300), note: "in the lake" }), /not inside any search segment/);
  const imp = await mission.importDetections(P, ME, `lat,lon,confidence\n${inLake.lat},${inLake.lon},0.9\n${at(900, 300).lat},${at(900, 300).lon},0.8`);
  assert.equal(imp.created.length, 1);
  assert.deepEqual(imp.skipped.map((s) => s.reason), ["not inside any search segment"]);

  // The after-action report has the segments table with names and areas.
  const { issueKey } = await mission.createAfterActionReport(P, ME);
  const text = site.text(issueKey);
  for (const name of ["Seg 1 Ridge", "Seg 2 Lake shore", "Seg 3 Islands"]) assert.ok(text.includes(name), name);
  assert.match(text, /3 search segments imported from a CalTopo or SARTopo file, 1\.18 km² in all/);
  assert.match(text, /"Area"/);
  assert.doesNotMatch(text, /\bclear(ed)?\b/i);

  // The export puts the real outlines back, with chance and search so far.
  const gj = missionGeoJSON(await mission.getMission(P));
  const lake = gj.features.find((f) => f.properties.sector === "Seg 2 Lake shore");
  assert.equal(lake.properties.title, "Seg 2 Lake shore");
  assert.equal(lake.geometry.type, "Polygon");
  assert.equal(lake.geometry.coordinates.length, 2, "with its hole");
  assert.equal(gj.features.find((f) => f.properties.sector === "Seg 3 Islands").geometry.type, "MultiPolygon");
  assert.ok(gj.features.filter((f) => f.properties.sector).every((f) => typeof f.properties.poa === "number" && typeof f.properties.podSoFar === "number"));

  // Found by segment name, in any case.
  const f = await mission.markFound(P, { sector: "seg 3 islands" }, ME);
  assert.equal(f.sector, "Seg 3 Islands");
  const r = await mission.recallTeams(P, ME);
  assert.ok(r.recalled.length >= 1);
});

test("a field comment can assign a segment by name", async () => {
  const site = install("SEGC");
  const P = site.projectKey;
  await mission.startLive(P, ME, FORM);
  const rep = await mission.reportSighting(P, ME, { kind: "clue", ...at(100, 100), note: "boot print" });
  const r = await handleFieldComment({ issue: { key: rep.issueKey, fields: { project: { key: P } } }, comment: { body: "sightline assign seg 3 islands", author: { accountId: ME } } });
  assert.equal(r.did, "assign");
  assert.equal(r.sector, "Seg 3 Islands");
});

// ---------- the sample ----------

test("the sample mission starts from 8 to 12 sample segments, and every sample detection lands inside one", async () => {
  const fcSample = SAMPLE.form.segments;
  assert.ok(fcSample.features.length >= 8 && fcSample.features.length <= 12);
  assert.match(fcSample.name, /sample/i);
  assert.ok(fcSample.features.every((f) => f.properties.class === "Shape" && /sample/i.test(f.properties.description) && /not a real search plan/i.test(f.properties.description)));
  const scn = buildScenario(validateMissionInput(SAMPLE.form));
  assert.ok(scn.sectors.every((s) => s.areaKm2 > 0.2 && s.areaKm2 < 0.8), "about 60 to 120 acres, give or take");
  assert.ok(sectorAtPoint(scn, SAMPLE.form.lat, SAMPLE.form.lon));
  for (const row of mission.parseDetections(SAMPLE.detectionsCsv).rows) assert.ok(sectorAtPoint(scn, row.lat, row.lon), `${row.lat},${row.lon}`);

  const site = install("SMP");
  const out = await mission.startSample(site.projectKey, ME);
  assert.equal(out.imported.created.length, 8);
  assert.equal(out.imported.skipped.length, 0);
  const m = await mission.getMission(site.projectKey);
  assert.equal(m.map.segments.length, fcSample.features.length);
  assert.ok(m.detections.every((d) => m.sectors.some((s) => s.sector === d.sector)));
  // A searched segment drains: applying a search to its cells lowers it.
  const L = layoutOf(scn);
  const s0 = initialState(scn);
  const top = Object.entries(sectorProbabilities(s0, scn.grid, L)).sort((a, b) => b[1] - a[1])[0][0];
  const s1 = applyNegativeSearch(s0, cellsInSector(scn.grid, L, top).map((c) => [c, 0.7]));
  assert.ok(sectorProbabilities(s1, scn.grid, L)[top] < sectorProbabilities(s0, scn.grid, L)[top]);
});

test("a segment mission 18 km across builds: every segment has cells, areas are right and the chances sum to one", () => {
  // Sixteen segments of about 4.5 km in a 4 x 4 block, 18 km on a side: a wide-area search.
  const M = 111320;
  const side = 4500;
  const dLat = side / M;
  const dLon = side / (M * Math.cos((49.1 * Math.PI) / 180));
  const features = [];
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      const w = -123 + c * dLon;
      const n = 49.18 - r * dLat;
      features.push({ type: "Feature", properties: { title: `S${r * 4 + c + 1}` }, geometry: { type: "Polygon", coordinates: [[[w, n], [w + dLon, n], [w + dLon, n - dLat], [w, n - dLat], [w, n]]] } });
    }
  const t0 = Date.now();
  const scn = buildScenario(validateMissionInput({ name: "Wide area", lat: 49.1, lon: -122.88, radiusM: 1000, priorScaleM: 3000, segments: { type: "FeatureCollection", features } }));
  assert.ok(Date.now() - t0 < 3000, "builds quickly");
  const layout = layoutOf(scn);
  assert.equal(sectorLabels(layout).length, 16);
  for (const l of sectorLabels(layout)) {
    assert.ok(cellsInSector(scn.grid, layout, l).length >= SEGMENT_LIMITS.minCellsPerSegment, `${l} has cells`);
    assert.ok(Math.abs(sectorAreaKm2(scn.grid, layout, l) - 20.25) < 1.5, `${l} is about 20 km2: ${sectorAreaKm2(scn.grid, layout, l)}`);
  }
  const st = initialState(scn);
  const total = Object.values(sectorProbabilities(st, scn.grid, layout)).reduce((a, b) => a + b, 0) + st.outside;
  assert.ok(total > 0.999 && total < 1.001, "the chances sum to one");
  assert.ok(scn.grid.cols * scn.grid.cellM > 18000 && scn.grid.cols * scn.grid.cellM < 21000);
});
