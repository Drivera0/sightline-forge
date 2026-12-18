/** GeoJSON in: markers from CalTopo, SARTopo or a GIS tool read back as detections and clue reports. */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { missionGeoJSON } from "../ui/src/geojson.js";
import { parseGeoJsonPoints, toDetectionsCsv, clueReport, MAX_POINTS } from "../src/lib/geojson-in.js";

const ME = "user-1";

const marker = (lon, lat, props = {}) => ({ type: "Feature", id: `m-${lon}-${lat}`, geometry: { type: "Point", coordinates: [lon, lat] }, properties: { class: "Marker", "marker-color": "FF0000", "marker-symbol": "point", ...props } });

// Shaped like a CalTopo export: markers carry class "Marker" and a title; a track is a LineString
// with class "Shape"; folders have no geometry.
const caltopo = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", id: "f1", geometry: null, properties: { class: "Folder", title: "Clues" } },
    marker(-122.94, 49.37, { title: "Blue glove", description: "On the trail edge, left side" }),
    { type: "Feature", id: "t1", geometry: { type: "LineString", coordinates: [[-122.94, 49.37], [-122.95, 49.38]] }, properties: { class: "Shape", title: "Team 2 track" } },
    marker(-122.951, 49.372, { title: "Thermal hit", confidence: 0.82 }),
    marker(-122.952, 49.373, { name: "Possible person", confidence: 64 }),
    { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-122.9, 49.3], [-122.8, 49.3], [-122.8, 49.4], [-122.9, 49.3]]] }, properties: { title: "Segment A" } },
  ],
};

test("a CalTopo-like export: markers become clues and detections, the track and area are skipped with a reason", () => {
  const { points, skipped } = parseGeoJsonPoints(JSON.stringify(caltopo));
  assert.equal(points.length, 3);
  assert.deepEqual(points[0], { lat: 49.37, lon: -122.94, title: "Blue glove", description: "On the trail edge, left side", kind: "clue" });
  assert.equal(points[1].kind, "detection");
  assert.equal(points[1].confidence, 0.82);
  assert.equal(points[2].title, "Possible person", "name is the title when there is no title");
  assert.deepEqual(
    skipped.map((s) => s.index),
    [1, 3, 6],
  );
  assert.match(skipped[1].reason, /tracks and areas are not imported; only points/);
  assert.match(skipped[2].reason, /tracks and areas are not imported; only points/);
});

test("GeoJSON order is [lon, lat]: lat 49.37, lon -122.94 is read the right way round", () => {
  const { points } = parseGeoJsonPoints({ type: "Point", coordinates: [-122.94, 49.37, 812] });
  assert.equal(points.length, 1);
  assert.equal(points[0].lat, 49.37);
  assert.equal(points[0].lon, -122.94);
  assert.equal(points[0].kind, "clue");
  const one = parseGeoJsonPoints(JSON.stringify(marker(-122.94, 49.37, { title: "Pack" })));
  assert.deepEqual([one.points[0].lat, one.points[0].lon, one.points[0].title], [49.37, -122.94, "Pack"]);
});

test("out-of-range coordinates are rejected, including lat/lon written the wrong way round", () => {
  const fc = {
    type: "FeatureCollection",
    features: [marker(49.37, -122.94), marker(200, 10), marker("x", 10), marker(-122.94, 49.37, { confidence: 250 }), { type: "Feature", geometry: { type: "Point", coordinates: [5] } }],
  };
  const { points, skipped } = parseGeoJsonPoints(fc);
  assert.equal(points.length, 0);
  assert.equal(skipped.length, 5);
  assert.match(skipped[0].reason, /out of range/);
  assert.match(skipped[1].reason, /out of range/);
  assert.match(skipped[2].reason, /numbers/);
  assert.match(skipped[3].reason, /confidence/);
  assert.match(skipped[4].reason, /no coordinates/);
  assert.throws(() => parseGeoJsonPoints(""), /Paste GeoJSON/);
  assert.throws(() => parseGeoJsonPoints("{nope"), /not valid JSON/);
  assert.throws(() => parseGeoJsonPoints('{"type":"Topology"}'), /FeatureCollection/);
});

test("confidence as a percentage is normalised to 0..1, and the point count is capped", () => {
  const { points } = parseGeoJsonPoints({ type: "FeatureCollection", features: [marker(1, 1, { confidence: 64 }), marker(1, 1, { confidence: 1 }), marker(1, 1, { confidence: 0 })] });
  assert.deepEqual(points.map((p) => p.confidence), [0.64, 1, 0]);
  assert.ok(points.every((p) => p.kind === "detection"));
  const many = { type: "FeatureCollection", features: Array.from({ length: MAX_POINTS + 3 }, (_, i) => marker(-122 - i / 1000, 49)) };
  const r = parseGeoJsonPoints(many);
  assert.equal(r.points.length, MAX_POINTS);
  assert.equal(r.skipped.length, 3);
  assert.match(r.skipped[0].reason, /more than 50/);
});

test("the detections CSV round-trips through mission.parseDetections", () => {
  const pts = [
    ...parseGeoJsonPoints(caltopo).points,
    { lat: 49.1, lon: -122.5, title: "Hit; frame 12", description: "red, moving\nslowly", kind: "detection", confidence: 0.5 },
  ];
  const csv = toDetectionsCsv(pts);
  const { rows, skipped } = mission.parseDetections(csv);
  assert.equal(skipped.length, 0);
  const dets = pts.filter((p) => p.kind === "detection");
  assert.equal(rows.length, dets.length, "only detection-kind points go into the CSV");
  rows.forEach((r, i) => {
    assert.equal(r.lat, dets[i].lat);
    assert.equal(r.lon, dets[i].lon);
    assert.equal(r.confidence, dets[i].confidence);
  });
  assert.equal(rows[0].note, "Thermal hit");
  assert.equal(rows[2].note, "Hit frame 12: red, moving slowly");
});

test("a clue becomes a report payload the sighting path accepts, even with no title", () => {
  assert.deepEqual(clueReport({ lat: 49.37, lon: -122.94, title: "Blue glove", description: "trail edge", kind: "clue" }), { kind: "clue", lat: 49.37, lon: -122.94, note: "Blue glove: trail edge" });
  assert.match(clueReport({ lat: 49.37, lon: -122.94, title: "", description: "", kind: "clue" }).note, /^Map marker at 49\.37000, -122\.94000$/);
});

test("the mission's own GeoJSON export re-imports to the points it exported", async () => {
  const site = install("GIN");
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  await mission.reportSighting(P, ME, { kind: "clue", lat: m.lkp.lat + 0.001, lon: m.lkp.lon - 0.001, note: "Wrapper by the creek" });
  m = await mission.getMission(P);
  const g = missionGeoJSON(m, new Date("2026-12-18T12:00:00Z"));
  const exported = g.features.filter((f) => f.geometry.type === "Point");
  assert.ok(exported.length >= 2);

  const { points, skipped } = parseGeoJsonPoints(JSON.stringify(g));
  assert.equal(points.length, Math.min(exported.length, MAX_POINTS));
  points.forEach((p, i) => {
    const [lon, lat] = exported[i].geometry.coordinates;
    assert.equal(p.lat, lat);
    assert.equal(p.lon, lon);
    assert.equal(p.title, exported[i].properties.title);
  });
  assert.ok(points.some((p) => p.title === "Last known point"));
  assert.equal(skipped.filter((s) => /tracks and areas/.test(s.reason)).length, m.sectors.length, "every sector polygon is skipped");

  // And a clue from it is filed through the report path.
  const report = clueReport(points.find((p) => /Wrapper by the creek/.test(p.description)));
  const r = await mission.reportSighting(P, ME, report);
  assert.match(r.id, /^R-/);
});
