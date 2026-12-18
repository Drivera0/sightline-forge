/** The GeoJSON export a team can load into CalTopo, SARTopo or a GIS tool. */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { missionGeoJSON } from "../ui/src/geojson.js";

const ME = "user-1";
const fresh = () => install("GEO");

test("the export has every sector as a closed polygon around the map, with POA, POD and assignment", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  let m = await mission.getMission(P);
  const sent = m.recommendations[0].sector;
  await mission.createAssignment(P, sent, ME);
  m = await mission.getMission(P);
  const g = missionGeoJSON(m, new Date("2026-12-18T12:00:00Z"));
  assert.equal(g.type, "FeatureCollection");
  const polys = g.features.filter((f) => f.geometry.type === "Polygon");
  assert.equal(polys.length, m.sectors.length);
  for (const f of polys) {
    const ring = f.geometry.coordinates[0];
    assert.equal(ring.length, 5);
    assert.deepEqual(ring[0], ring[4], "closed ring");
    for (const [lon, lat] of ring) assert.ok(Math.abs(lat - m.lkp.lat) < 0.2 && Math.abs(lon - m.lkp.lon) < 0.3, "near the search area, lon before lat");
  }
  const sumPoa = polys.reduce((a, f) => a + f.properties.poa, 0);
  assert.ok(sumPoa > 0.5 && sumPoa <= 1);
  const assigned = polys.find((f) => f.properties.sector === sent);
  assert.match(assigned.properties.description, /team out/);
  // The LKP sits inside the polygon of its own sector.
  const lkpSector = polys.find((f) => {
    const xs = f.geometry.coordinates[0].map((c) => c[0]);
    const ys = f.geometry.coordinates[0].map((c) => c[1]);
    return m.lkp.lon >= Math.min(...xs) && m.lkp.lon <= Math.max(...xs) && m.lkp.lat >= Math.min(...ys) && m.lkp.lat <= Math.max(...ys);
  });
  assert.ok(lkpSector);
  assert.equal(g.features.filter((f) => f.geometry.type === "Point").length, m.detections.length + 1);
  assert.doesNotMatch(JSON.stringify(g), /\bclear(ed)?\b/i);
});
