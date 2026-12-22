/**
 * Replay of this session: each time the map changes while this page is open, a snapshot of the map's
 * cells, the sectors' figures and teams, and the detections' answers is kept in sessionStorage (a ring
 * of the last RING_MAX), so the scrubber under the map can play the map back. It covers only what this tab saw, never the whole mission.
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

/** A team's record without its bulk (the walked path, the debrief, earlier searches): the map labels need the rest. */
const slim = (a) => {
  if (!a) return null;
  const { track, debrief, earlier, ...rest } = a;
  return rest;
};

/** One snapshot from a mission payload: the cells, and what the map draws over them at that moment. */
export function snapshotOf(data, now = Date.now()) {
  return {
    eventId: snapshotId(data),
    at: data?.events?.[0]?.at ?? new Date(now).toISOString(),
    what: data?.events?.[0]?.what ?? 'Page opened',
    cells: squeeze(data?.map?.p),
    missed: squeeze(data?.map?.missed),
    sectors: (data?.sectors ?? []).map((s) => ({ sector: s.sector, poa: s.poa, coverage: s.coverage, assignment: slim(s.assignment) })),
    decisions: Object.fromEntries((data?.detections ?? []).map((d) => [d.id, d.decision])),
    tracks: (data?.map?.tracks ?? []).map((t) => t.issueKey ?? t.sector),
    marks: { lkp: data?.lkp ?? null, lkpNow: data?.lkpNow ?? null, ipp: data?.ipp ?? null, found: data?.found ?? null },
  };
}

/**
 * The payload as the map showed it at a snapshot: its cells, each sector's chance, search and team, the
 * detections that had arrived with the answer they had, and the tracks recorded by then. A snapshot kept
 * by an older version of the page has only the cells, and changes only those.
 */
export function replayData(data, snap) {
  if (!snap) return data;
  const map = { ...data.map, p: snap.cells, missed: snap.missed };
  if (!snap.sectors) return { ...data, map };
  const then = Object.fromEntries(snap.sectors.map((s) => [s.sector, s]));
  return {
    ...data,
    ...snap.marks,
    replaying: true,
    map: { ...map, tracks: (data.map.tracks ?? []).filter((t) => snap.tracks.includes(t.issueKey ?? t.sector)) },
    sectors: data.sectors.map((s) => ({ ...s, ...then[s.sector] })),
    detections: data.detections.filter((d) => d.id in snap.decisions).map((d) => ({ ...d, decision: snap.decisions[d.id] })),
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
