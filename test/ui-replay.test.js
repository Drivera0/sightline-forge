/** Replay of this session: the ring of map snapshots kept while the page is open. */
import test from "node:test";
import assert from "node:assert/strict";
import { pushSnapshot, snapshotId, RING_MAX } from "../ui/src/replay.js";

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
