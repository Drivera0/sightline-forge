/**
 * Replay of this session: each time the map changes while this page is open, a snapshot of the map's
 * cells is kept in sessionStorage (a ring of the last RING_MAX), so the scrubber under the map can
 * play the probability surface back. It covers only what this tab saw, never the whole mission.
 *
 * Plain JS (no JSX) so the ring logic is testable in node.
 */

export const RING_MAX = 24;

/** Five decimals of a per-cell probability (about 1/1600 each) is plenty for a picture and keeps a snapshot small. */
const squeeze = (arr) => Array.from(arr ?? [], (v) => Math.round(v * 1e5) / 1e5);

/**
 * What identifies one state of the map: the newest event, how many events there are and how many
 * sweep waves have flown. A poll that brings nothing new gives the same id, so it adds no snapshot.
 */
export function snapshotId(data) {
  const e = data?.events?.[0];
  return `${e?.at ?? ''}|${data?.events?.length ?? 0}|${data?.wavesReleased ?? 0}`;
}

/** One snapshot from a mission payload: { eventId, at, what, cells, missed }. */
export function snapshotOf(data, now = Date.now()) {
  return {
    eventId: snapshotId(data),
    at: data?.events?.[0]?.at ?? new Date(now).toISOString(),
    what: data?.events?.[0]?.what ?? 'Page opened',
    cells: squeeze(data?.map?.p),
    missed: squeeze(data?.map?.missed),
  };
}

/**
 * The ring after this payload: unchanged when its id is the newest one already kept, otherwise with
 * the snapshot added and the oldest dropped past `max`. A ring from another mission is started over.
 */
export function pushSnapshot(ring, data, { max = RING_MAX, missionId = '' } = {}) {
  const kept = ring && ring.missionId === missionId ? ring.items : [];
  const id = snapshotId(data);
  if (kept.length && kept[kept.length - 1].eventId === id) return ring.missionId === missionId ? ring : { missionId, items: kept };
  return { missionId, items: [...kept, snapshotOf(data)].slice(-max) };
}

const KEY = 'sightline.replay';
// Storage can be blocked or full inside a Forge iframe: then the replay lasts for this render only.
export function readRing() {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}
export function writeRing(ring) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(ring));
  } catch {
    // Full or blocked: keep the newest half and try once more, else give up quietly.
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify({ ...ring, items: ring.items.slice(-Math.ceil(ring.items.length / 2)) }));
    } catch {
      /* the replay is a nicety; the page works without it */
    }
  }
}
