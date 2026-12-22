/** The mission page's status line and "Needs you now" queue, worked out from the getMission payload. */
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { statusCounts, needsNow, teamWords, mapMovedText } from "../ui/src/format.js";

const sector = (s, poa, assignment = null) => ({ sector: s, poa, coverage: 0, assignment });
const det = (id, decision) => ({ id, decision, source: "drone" });

const base = () => ({
  started: true,
  found: null,
  overallPod: 0.12,
  leads: { toVerify: 1, searchedSince: 2, unsure: 3 },
  sectors: [
    sector("A1", 0.1, { issueKey: "T-1", status: "open", pod: null, returned: true }),
    sector("A2", 0.2, { issueKey: "T-2", status: "open", pod: null, returned: false }),
    sector("B1", 0.3, { issueKey: "T-3", status: "searched", pod: 0.7, returned: false }),
    sector("B2", 0.4, { issueKey: "T-4", status: "recalled", pod: null, returned: false }),
  ],
  detections: [det("I-1", "pending"), det("I-2", "pending"), det("I-3", "confirmed"), det("I-4", "unsure")],
  queueIds: ["I-1", "I-2"],
  recommendations: [{ sector: "B2", poa: 0.4, pos: 0.2, coverage: 0, confirmedSighting: false }],
});

test("status counts use the same rules as the old stat cards", () => {
  const c = statusCounts(base());
  assert.equal(c.toReview, 2);
  assert.equal(c.detections, 4);
  assert.equal(c.teamsOut, 2, "searched and recalled teams are not out");
  assert.equal(c.teamsBack, 1);
  assert.equal(c.searchedSectors, 1);
  assert.equal(c.recalled, 1);
  assert.equal(c.leadsToVerify, 1);
  assert.equal(c.leadsSearchedSince, 2);
  assert.equal(c.unsure, 3);
  assert.equal(c.overallPod, 0.12);
});

test("needs-you-now puts a returned team first, then review, then the next sector, at most three", () => {
  const items = needsNow(base());
  assert.deepEqual(items.map((i) => i.kind), ["result", "review", "assign"]);
  assert.equal(items[0].sector, "A1");
  assert.equal(items[1].count, 2);
  assert.equal(items[2].sector, "B2");
});

test("a confirmed lead with no team comes before review and is not repeated as the next sector", () => {
  const d = base();
  d.sectors[0].assignment.returned = false;
  d.recommendations = [{ sector: "B2", poa: 0.4, pos: 0.2, coverage: 0, confirmedSighting: true }];
  assert.deepEqual(needsNow(d).map((i) => i.kind), ["lead", "review"]);
});

test("nothing is queued once the person is found or before a mission starts", () => {
  assert.deepEqual(needsNow({ ...base(), found: { sector: "A1" } }), []);
  assert.deepEqual(needsNow({ started: false }), []);
});

test("team words never call a sector clear or empty", () => {
  const words = [null, { status: "open" }, { status: "open", returned: true }, { status: "searched", pod: 0.5 }, { status: "recalled" }].map((a) => teamWords(a));
  assert.deepEqual(words, ["no team yet", "team out", "team back, result needed", "last team searched 50%", "recalled"]);
  // The map label shows the sector's searched-so-far figure, the same one as the panel beside it, never the last team's alone.
  const mapView = readFileSync(new URL("../ui/src/MapView.jsx", import.meta.url), "utf8");
  assert.equal(mapView.includes("searched ${pct(s.assignment.pod)}"), false);
  assert.equal(mapView.split("`searched ${pct(s.coverage)}`").length - 1, 2);
  const panels = readFileSync(new URL("../ui/src/panels.jsx", import.meta.url), "utf8");
  assert.ok(panels.includes("{s.sector} · {pct(s.coverage)}"), "the Teams page chips use the same figure");
  for (const w of words) assert.doesNotMatch(w, /clear|empty/i);
});

test("the map-moved toast never says a value went from 7.7% to 7.7%", () => {
  assert.equal(mapMovedText("C3", 0.0771, 0.0768), "Map barely changed: C3 stays at 7.7%.");
  assert.equal(mapMovedText("C3", 0.077, 0.041), "Map updated: chance the person is in C3 went from 7.7% to 4.1%.");
  assert.equal(mapMovedText("B2", 0.231, 0.228), "Map barely changed: B2 stays at 23%.");
  assert.doesNotMatch(mapMovedText("A1", 0.5, 0.1), /clear/i);
});
