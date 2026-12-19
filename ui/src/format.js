/** Formatting and small helpers shared by the views. */

/** Whole percent; one decimal only under 10%, where the difference between sectors matters. */
export const pct = (x) => {
  const v = x * 100;
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}%`;
};

/** Always one decimal, the same rounding the backend uses in the text it writes (e.g. plan reasons). */
export const pct1 = (x) => `${Math.round(x * 1000) / 10}%`;

/**
 * The toast after the map moves, for the sector whose chance moved most. When both values round
 * to the same shown number, "went from 7.7% to 7.7%" reads like a bug, so say it barely changed.
 */
export const mapMovedText = (sector, from, to) => {
  const a = pct(from);
  const b = pct(to);
  if (a === b) return `Map barely changed: ${sector} stays at ${b}.`;
  return `Map updated: chance the person is in ${sector} went from ${a} to ${b}.`;
};

export const coord =(v) => v.toFixed(5);

/** Whole minutes as "2 h 30 min" or "45 min", the wording of the found banner. */
export const duration = (minutes) => {
  const mins = Math.max(0, Math.round(minutes ?? 0));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
};

export function ago(iso, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const M_PER_DEG_LAT = 111320;
const mPerDegLon = (lat) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/** Position on the map as fractions 0..1 from the north-west corner. Same projection as the backend. */
export function toXY(grid, lat, lon) {
  const east = (lon - grid.originNW.lon) * mPerDegLon(grid.originNW.lat);
  const south = (grid.originNW.lat - lat) * M_PER_DEG_LAT;
  return [east / (grid.cellM * grid.cols), south / (grid.cellM * grid.rows)];
}
export function toLatLon(grid, fx, fy) {
  return {
    lat: grid.originNW.lat - (fy * grid.cellM * grid.rows) / M_PER_DEG_LAT,
    lon: grid.originNW.lon + (fx * grid.cellM * grid.cols) / mPerDegLon(grid.originNW.lat),
  };
}
export const sectorAt = (n, fx, fy) =>
  String.fromCharCode(65 + Math.min(n - 1, Math.floor(fy * n))) + String(Math.min(n - 1, Math.floor(fx * n)) + 1);
export const sectorBox = (n, label) => {
  const r = label.charCodeAt(0) - 65;
  const c = Number(label.slice(1)) - 1;
  return { x: c / n, y: r / n, w: 1 / n };
};

/** Words and colour class for a decision, by source. */
export function decisionInfo(d) {
  const report = d.source === 'report';
  return {
    pending: { text: 'Needs review', cls: 'review' },
    confirmed: { text: report ? 'Credible lead' : 'Person', cls: 'lead' },
    dismissed: { text: report ? 'Not credible' : 'Not a person', cls: '' },
    unsure: { text: 'Unsure', cls: 'unsure' },
  }[d.decision];
}
export const DECISION_VAR = { pending: '--review', confirmed: '--lead', dismissed: '--dismiss', unsure: '--unsure' };

const AVATAR = ['#0c66e4', '#1f845a', '#8270db', '#c9460b', '#227d9b', '#943d73'];
export const avatarColor = (id = '') => AVATAR[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
export const initials = (name) =>
  (name ?? '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** A team is out when it has an assignment that is neither searched nor recalled. */
export const teamOut = (a) => !!a && a.status !== 'searched' && a.status !== 'recalled';

/**
 * The numbers in the header status line, from the mission payload. Nothing new is worked out: each
 * count is the same rule the old stat cards used.
 */
export function statusCounts(data) {
  const count = (d) => data.detections.filter((x) => x.decision === d).length;
  const out = data.sectors.filter((s) => teamOut(s.assignment));
  const leads = data.leads ?? { toVerify: count('confirmed'), searchedSince: 0, unsure: count('unsure') };
  return {
    toReview: count('pending'),
    detections: data.detections.length,
    teamsOut: out.length,
    teamsBack: out.filter((s) => s.assignment.returned).length,
    searchedSectors: data.sectors.filter((s) => s.assignment?.status === 'searched').length,
    recalled: data.sectors.filter((s) => s.assignment?.status === 'recalled').length,
    sectors: data.sectors.length,
    leadsToVerify: leads.toVerify,
    leadsSearchedSince: leads.searchedSince,
    unsure: leads.unsure,
    overallPod: data.overallPod ?? 0,
  };
}

/**
 * "Needs you now": up to `max` things to act on, most urgent first, from the mission payload alone
 * (the same order as the backend's nextSteps): teams back waiting for their result, sectors with a
 * confirmed lead and no team, items waiting for review, then the next sector to search. Overdue teams
 * need the assignment times, which the payload does not carry; the full to-do list has them.
 */
export function needsNow(data, max = 3) {
  if (!data?.started || data.found) return [];
  const items = [];
  for (const s of data.sectors) {
    if (teamOut(s.assignment) && s.assignment.returned) items.push({ kind: 'result', key: `result-${s.sector}`, sector: s.sector, issueKey: s.assignment.issueKey });
  }
  const recs = data.recommendations ?? [];
  for (const r of recs) if (r.confirmedSighting) items.push({ kind: 'lead', key: `lead-${r.sector}`, sector: r.sector, poa: r.poa });
  const waiting = (data.queueIds ?? []).length;
  if (waiting) items.push({ kind: 'review', key: 'review', count: waiting, firstId: data.queueIds[0] });
  const top = recs[0];
  if (top && !top.confirmedSighting) items.push({ kind: 'assign', key: `assign-${top.sector}`, sector: top.sector, poa: top.poa, pos: top.pos });
  return items.slice(0, max);
}

/** Words for a sector's team, as the map labels say it. */
export function teamWords(a, pctFn = pct) {
  if (!a) return 'no team yet';
  if (a.status === 'searched') return `searched ${pctFn(a.pod)}`;
  if (a.status === 'recalled') return 'recalled';
  return a.returned ? 'team back, result needed' : 'team out';
}

/** A reviewFirst line's map effect, parsed from the resolver's `why` ("Not a person moves C2 from 9.2% to 9.1%, ..."). */
const EFFECT = /^Not a person moves (\S+) from ([\d.]+)% to ([\d.]+)%/;

/**
 * The shift plan's "Review first" list. Items whose Not a person call has the same effect are one
 * line ("D-27, D-26, D-30: each “Not a person” moves C2 from 9.2% to 9.1%"). When even the largest
 * change is under half a percentage point (and every item is a photo), it says so: reviewing now would
 * barely move the map.
 */
export function groupReviewFirst(items) {
  const groups = [];
  let largest = null; // largest drop in percentage points among items with a parsed effect
  let allPhotos = true; // a field report has no such effect: marked credible, it reorders the map
  for (const d of items) {
    const m = EFFECT.exec(d.why ?? '');
    if (!m) allPhotos = false;
    if (m) {
      const drop = Number(m[2]) - Number(m[3]);
      largest = largest == null ? drop : Math.max(largest, drop);
    }
    const key = m ? m[0] : `id:${d.id}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(d);
    else groups.push({ key, effect: m ? m[0].replace(/^Not a person/, '“Not a person”') : null, items: [d] });
  }
  return { groups, barely: allPhotos && largest != null && largest < 0.5 };
}
