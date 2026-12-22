/** Replay of this session: the ring of map snapshots kept while the page is open. */
import test from "node:test";
import assert from "node:assert/strict";
import { pushSnapshot, replayData, snapshotId, snapshotOf, RING_MAX } from "../ui/src/replay.js";

const mission = (n, waves = 1) => ({
  events: Array.from({ length: n }, (_, i) => ({ at: `2026-12-18T10:${String(59 - i).padStart(2, "0")}:00Z`, what: `event ${n - i}` })),
  wavesReleased: waves,
  map: { p: [0.123456789, 0.2], missed: [1, 0.5] },
});

test("a poll with nothing new adds no snapshot", () => {
  const a = pushSnapshot(null, mission(1), { missionId: "m" });
  assert.equal(a.items.length, 1);
  assert.equal(pushSnapshot(a, mission(1), { missionId: "m" }), a);
  assert.equal(pushSnapshot(a, mission(2), { missionId: "m" }).items.length, 2);
  assert.equal(pushSnapshot(a, mission(1, 2), { missionId: "m" }).items.length, 2, "a new sweep wave is a new state");
});

test("snapshots keep the newest event's words and rounded cells", () => {
  const s = pushSnapshot(null, mission(3), { missionId: "m" }).items[0];
  assert.equal(s.what, "event 3");
  assert.equal(s.eventId, snapshotId(mission(3)));
  assert.deepEqual(s.cells, [0.12346, 0.2]);
});

test("the ring keeps the newest snapshots only, and starts over for another mission", () => {
  let r = null;
  for (let i = 1; i <= RING_MAX + 5; i++) r = pushSnapshot(r, mission(i), { missionId: "m" });
  assert.equal(r.items.length, RING_MAX);
  assert.equal(r.items.at(-1).what, `event ${RING_MAX + 5}`);
  assert.equal(pushSnapshot(r, mission(1), { missionId: "other" }).items.length, 1);
});

test("replaying shows the figures, teams, answers and tracks of that moment, not the live ones", () => {
  const then = {
    ...mission(1),
    lkp: { lat: 1, lon: 1 },
    sectors: [{ sector: "A1", poa: 0.4, coverage: 0, assignment: { issueKey: "X-1", status: "assigned", debrief: { clues: "c" } } }, { sector: "A2", poa: 0.6, coverage: 0, assignment: null }],
    detections: [{ id: "I-01", decision: "pending" }],
  };
  const now = {
    ...mission(3),
    lkp: { lat: 2, lon: 2 },
    lkpNow: { lat: 2, lon: 2 },
    found: { sector: "A2" },
    sectors: [{ sector: "A1", poa: 0.1, coverage: 0.7, assignment: { issueKey: "X-1", status: "searched", pod: 0.7 } }, { sector: "A2", poa: 0.9, coverage: 0, assignment: { issueKey: "X-2", status: "assigned" } }],
    detections: [{ id: "I-01", decision: "confirmed", confidence: 0.8 }, { id: "I-02", decision: "pending" }],
  };
  now.map = { ...now.map, p: [0.9, 0.1], tracks: [{ sector: "A1", issueKey: "X-1", line: [] }] };
  const snap = snapshotOf(then);
  assert.equal("debrief" in snap.sectors[0].assignment, false, "the bulk of a record is not kept");
  const r = replayData(now, JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(r.map.p, snap.cells);
  assert.deepEqual(r.map.tracks, []);
  assert.deepEqual(r.sectors.map((s) => [s.poa, s.coverage, s.assignment?.status ?? null]), [[0.4, 0, "assigned"], [0.6, 0, null]]);
  assert.deepEqual(r.detections, [{ id: "I-01", decision: "pending", confidence: 0.8 }], "a detection that had not arrived is left out");
  assert.equal(r.found, null);
  assert.equal(r.replaying, true, "so the map does not float the difference as if a search had moved it");
  assert.deepEqual([r.lkp, r.lkpNow], [{ lat: 1, lon: 1 }, null]);
  assert.equal(replayData(now, null), now, "live is untouched");
  assert.equal(replayData(now, { cells: [0.5, 0.5], missed: [1, 1] }).sectors, now.sectors, "an older snapshot changes only the cells");
});
