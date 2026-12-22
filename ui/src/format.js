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

/**
 * A mission started from CalTopo or SARTopo segments (data.map.segments): each segment's outline as an
 * SVG path on the map's 0..1000 viewBox, its rings as map fractions (for hit tests), the point its
 * label sits on, and its bounding box. Null for a grid mission.
 */
export function segmentShapes(map) {
  if (!map?.segments?.length) return null;
  const f1 = (v) => (v * 1000).toFixed(1);
  return Object.fromEntries(
    map.segments.map((s) => {
      const polys = s.geometry.type === 'Polygon' ? [s.geometry.coordinates] : s.geometry.coordinates;
      const rings = polys.map((rs) => rs.map((ring) => ring.map(([lon, lat]) => toXY(map.grid, lat, lon))));
      const d = rings
        .flat()
        .map((r) => `M${r.map(([x, y]) => `${f1(x)} ${f1(y)}`).join(' L')} Z`)
        .join(' ');
      const outer = rings.map((rs) => rs[0]).flat();
      const xs = outer.map((p) => p[0]);
      const ys = outer.map((p) => p[1]);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      return [s.sector, { d, rings, centre: toXY(map.grid, s.centre.lat, s.centre.lon), box, areaKm2: s.areaKm2 }];
    }),
  );
}

const inRingXY = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** The segment under a point of the map (fractions 0..1), or null outside every segment. */
export function segmentAt(shapes, fx, fy) {
  for (const [label, s] of Object.entries(shapes)) {
    if (fx < s.box.x || fx > s.box.x + s.box.w || fy < s.box.y || fy > s.box.y + s.box.h) continue;
    if (s.rings.some(([outer, ...holes]) => inRingXY(fx, fy, outer) && !holes.some((h) => inRingXY(fx, fy, h)))) return label;
  }
  return null;
}

/** A segment name shortened to `max` characters with an ellipsis, for labels on the map. */
export const shortName = (name, max = 16) => (name.length > max ? `${name.slice(0, max - 1).trimEnd()}\u2026` : name);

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
    toReviewPhotos: data.detections.filter((x) => x.decision === 'pending' && x.source !== 'report').length,
    detections: data.detections.length,
    teamsOut: out.length,
    teamsBack: out.filter((s) => s.assignment.returned).length,
    tasksOpen: (data.tasks ?? []).filter((t) => t.open).length,
    searchedSectors: data.sectors.filter((s) => s.assignment?.status === 'searched').length,
    recalled: data.sectors.filter((s) => s.assignment?.status === 'recalled').length,
    sectors: data.sectors.length,
    leadsToVerify: leads.toVerify,
    leadsSearchedSince: leads.searchedSince,
    unsure: leads.unsure,
    overallPod: data.overallPod ?? 0,
    groundSearched: data.groundSearched ?? null,
  };
}

/**
 * The after-action report that counts at this point, or null. A report may be written while the search
 * runs; once the person is found, one from before the find no longer tells the whole mission, so it has
 * to be written again.
 */
export function reportInForce(data) {
  const r = data?.report ?? null;
  if (!r || !data.found?.at || !r.at) return r;
  return Date.parse(r.at) >= Date.parse(data.found.at) ? r : null;
}

/**
 * Where a mission stands, as the six stages a search runs through. Each stage is 'done', 'now'
 * (something there needs doing), 'todo', or 'skip' (the person was found before it happened), with a
 * short note of the figure behind it. Review, sending teams and recording results repeat for as long
 * as the search runs, so more than one of them can be 'now' at once.
 */
export function missionStages(data, { training = false } = {}) {
  const c = statusCounts(data);
  const found = data.found ?? null;
  const report = reportInForce(data);
  const sweeping = (data.totalWaves ?? 0) > (data.wavesReleased ?? 0);
  const out = c.teamsOut + c.tasksOpen;
  const sent = out > 0 || c.searchedSectors + c.recalled > 0 || (data.tasks ?? []).length > 0;
  const before = (now, done) => (found ? (done ? 'done' : 'skip') : now ? 'now' : done ? 'done' : 'todo');
  return [
    { key: 'review', title: 'Review', note: c.toReview ? `${c.toReview} to check` : sweeping ? 'sweep running' : c.detections ? 'all checked' : 'nothing yet', state: before(c.toReview > 0, c.detections > 0 && c.toReview === 0) },
    { key: 'assign', title: 'Send teams', note: out ? `${out} out` : sent ? 'none out now' : 'none sent yet', state: before(out === 0 && !data.suspended, sent) },
    { key: 'search', title: 'Record results', note: c.teamsBack ? `${c.teamsBack} back, waiting` : `${c.searchedSectors} of ${c.sectors} sectors`, state: before(c.teamsBack > 0, c.searchedSectors > 0) },
    { key: 'found', title: 'Person found', note: found ? `in ${found.sector}` : 'not yet', state: found ? 'done' : 'todo' },
    { key: 'report', title: 'Report', note: report ? report.issueKey ?? 'written' : data.report ? 'write it again' : 'not written', state: report ? 'done' : found && out === 0 ? 'now' : 'todo' },
    { key: 'close', title: training ? 'Reset' : 'End mission', note: found ? (out > 0 ? 'after the recall' : report ? 'ready' : 'after the report') : 'after the find', state: found && report && out === 0 ? 'now' : 'todo' },
  ];
}

/**
 * "Needs you now": up to `max` things to act on, most urgent first, from the mission payload alone
 * (the same order as the backend's nextSteps): teams back waiting for their result, sectors with a
 * confirmed lead and no team, items waiting for review, then the next sector to search. First of all
 * come teams out that have not been heard from within the check-in interval.
 */
export function needsNow(data, max = 3, now = Date.now()) {
  if (!data?.started || data.found) return [];
  const items = [];
  // Searcher safety first: a team out that has not been heard from within the check-in interval.
  const every = data.checkInMin ?? 30;
  const quiet = (at) => (at ? Math.floor((now - Date.parse(at)) / 60000) : 0);
  for (const s of data.sectors) {
    const a = s.assignment;
    if (teamOut(a) && !a.returned && quiet(a.contactAt) >= every) items.push({ kind: 'contact', key: `contact-${s.sector}`, ref: s.sector, who: `the team in ${s.sector}`, issueKey: a.issueKey, minutes: quiet(a.contactAt), every });
  }
  for (const t of data.tasks ?? []) {
    if (t.open && quiet(t.contactAt) >= every) items.push({ kind: 'contact', key: `contact-${t.id}`, ref: t.id, who: `the team on task ${t.id}`, issueKey: t.issueKey, minutes: quiet(t.contactAt), every });
  }
  for (const s of data.sectors) {
    if (teamOut(s.assignment) && s.assignment.returned) items.push({ kind: 'result', key: `result-${s.sector}`, sector: s.sector, issueKey: s.assignment.issueKey });
  }
  const recs = data.recommendations ?? [];
  for (const r of recs) if (r.confirmedSighting) items.push({ kind: 'lead', key: `lead-${r.sector}`, sector: r.sector, poa: r.poa });
  const waiting = (data.queueIds ?? []).length;
  if (waiting) items.push({ kind: 'review', key: 'review', count: waiting, firstId: data.queueIds[0] });
  const top = recs[0];
  if (top && !top.confirmedSighting) items.push({ kind: 'assign', key: `assign-${top.sector}`, sector: top.sector, poa: top.poa, pos: top.pos });
  // Missed check-ins are all shown, on top of the usual few: one must never hide a team that is back.
  const alarms = items.filter((i) => i.kind === 'contact');
  return [...alarms, ...items.filter((i) => i.kind !== 'contact').slice(0, max)];
}

/**
 * After a partial import: the pasted text with only the entries that were skipped, so pressing Import
 * again cannot file the ones that already went in a second time. `skipped` carries 1-based entry numbers.
 */
export function keepSkipped(text, skipped) {
  const src = String(text ?? '').trim();
  const lines = new Set((skipped ?? []).map((s) => s.line));
  if (!lines.size) return '';
  if (src.startsWith('[') || src.startsWith('{')) {
    try {
      const data = JSON.parse(src);
      const list = Array.isArray(data) ? data : data.detections;
      return JSON.stringify(list.filter((_d, i) => lines.has(i + 1)), null, 1);
    } catch {
      return src;
    }
  }
  return src.split(/\r?\n/).filter((_l, i) => lines.has(i + 1)).join('\n');
}

/** Words for a sector's team. The last team's own result, said as such: it is not the sector's searched-so-far figure. */
export function teamWords(a, pctFn = pct, found = null) {
  if (!a) return 'no team yet';
  if (a.status === 'searched') return `last team searched ${pctFn(a.pod)}`;
  if (a.status === 'recalled') return 'recalled';
  if (found) return 'team still out';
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

/** Plural helper: "1 team", "3 teams". */
const nWord = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The status line as one sentence of parts ("15 min in · nobody out · 27% search effort · 35 photos to
 * check"). Each part has a `key` (what its popover explains and where it jumps) and a `tone`. Built
 * from statusCounts(data) only, so the numbers are the ones the old chips showed.
 */
export function statusParts(c, { minutes = null, found = null, missing = null, sweeping = false } = {}) {
  const parts = [];
  if (minutes != null) parts.push({ key: 'clock', text: found ? `found after ${duration(minutes)}` : `${duration(minutes)} in`, label: found ? 'Found after' : 'Mission clock', value: duration(minutes) });
  // How long since the person was last seen, when the mission was given that time. Shown whether or
  // not the terrain loads, so it never depends on the map.
  if (!found && missing != null) parts.push({ key: 'missing', text: `last seen ${duration(missing)} ago`, label: 'Last seen', value: `${duration(missing)} ago` });
  let teams;
  if (found && c.teamsOut > 0) teams = `${nWord(c.teamsOut, 'team')} still out`;
  else if (c.teamsOut === 0) teams = 'nobody out';
  else teams = `${nWord(c.teamsOut, 'team')} out${c.teamsBack ? `, ${c.teamsBack} back` : ''}`;
  // A route or containment team is out too, though it holds no sector.
  const tasks = c.tasksOpen ?? 0;
  if (tasks > 0) teams = c.teamsOut === 0 ? `${nWord(tasks, 'task')} ${found ? 'still ' : ''}open` : `${teams}, ${nWord(tasks, 'task')} open`;
  parts.push({ key: 'teams', text: teams, label: 'Teams', value: teams, tone: c.teamsBack > 0 || (found && c.teamsOut + tasks > 0) ? 'warn' : '' });
  parts.push({ key: 'searched', text: `${pct(c.overallPod)} search effort`, label: 'Search effort', value: pct(c.overallPod) });
  if (!found) {
    const photos = c.toReviewPhotos ?? c.toReview;
    const noun = c.toReview === 0 ? null : photos === c.toReview ? (c.toReview === 1 ? 'photo' : 'photos') : photos === 0 ? (c.toReview === 1 ? 'report' : 'reports') : null;
    parts.push({ key: 'review', text: c.toReview === 0 ? (sweeping ? 'nothing to check yet' : 'nothing to check') : `${c.toReview}${noun ? ` ${noun}` : ''} to check`, label: 'To check', value: c.toReview === 0 ? 'none' : `${c.toReview}${noun ? ` ${noun}` : ''}`, tone: c.toReview > 0 ? 'info' : '' });
  }
  if (!found && c.leadsToVerify > 0) parts.push({ key: 'leads', text: `${nWord(c.leadsToVerify, 'lead')} to verify`, label: 'Leads to verify', value: String(c.leadsToVerify), tone: 'lead' });
  if (found) parts.push({ key: 'found', text: `found in ${found.sector}`, label: 'Found in', value: found.sector, tone: 'lead' });
  return parts;
}

/**
 * Which features of the starting map run through a sector ("trail runs through it"), for the map's
 * hover line. A feature counts when one of its points, or the midpoint of one of its segments, is in
 * the sector. `features` is data.map.scenarioFeatures ([{ kind, points: [[lat, lon]] }]).
 */
export function sectorFeatureWords(grid, n, features, sector) {
  if (!features?.length || !n) return '';
  const b = sectorBox(n, sector);
  const inside = ([fx, fy]) => fx >= b.x && fx < b.x + b.w && fy >= b.y && fy < b.y + b.w;
  const kinds = [];
  for (const f of features) {
    const xy = (f.points ?? []).map(([lat, lon]) => toXY(grid, lat, lon));
    // Sample each segment, so a long straight stretch that crosses a sector with no point in it counts.
    const along = (a, p) => Array.from({ length: 17 }, (_, k) => [a[0] + ((p[0] - a[0]) * k) / 16, a[1] + ((p[1] - a[1]) * k) / 16]);
    const hit = xy.some(inside) || xy.slice(1).some((p, i) => along(xy[i], p).some(inside));
    if (hit && !kinds.includes(f.kind)) kinds.push(f.kind);
  }
  const name = { trail: 'trail', drainage: 'creek', creek: 'creek' };
  const words = kinds.map((k) => name[k] ?? k);
  if (!words.length) return '';
  return words.length === 1 ? `${words[0]} runs through it` : `${words.join(' and ')} run through it`;
}

/**
 * The Mission Brief's words, built from the mission: a context line (where the person was last seen,
 * how to read the colours, what the drones found) and the one job to do now with its button.
 * `go` is the step the brief leads with (briefStep in focus.js); `cta.act` names what the button does.
 * Never says an area is empty: it speaks of chance and of how well ground was searched.
 */
/** 1st, 2nd, 3rd, 4th ... */
export const ordinal = (n) => {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
};

/**
 * What the team searches so far were worth against the same searches sent out in map order
 * (src/lib/outcome.js): the two figures and one plain sentence. Null before the first search.
 */
export function outcomeWords(outcome) {
  if (!outcome) return null;
  const n = outcome.searches;
  const where = outcome.gridSectors.length <= 3 ? outcome.gridSectors.join(', ') : `${outcome.gridSectors[0]} to ${outcome.gridSectors[Math.min(outcome.gridSectors.length, new Set(outcome.gridSectors).size) - 1]}`;
  const ahead = outcome.teamChance - outcome.gridChance;
  const times = outcome.gridChance > 0.0005 ? outcome.teamChance / outcome.gridChance : null;
  return {
    yours: outcome.teamChance,
    grid: outcome.gridChance,
    top: outcome.topChance ?? null,
    where,
    searches: n,
    verdict:
      ahead > 0.005
        ? times && times >= 1.5
          ? `${times >= 10 ? Math.round(times) : times.toFixed(1)} times the chance for the same effort`
          : `${pct(ahead)} more chance for the same effort`
        : ahead < -0.005
          ? 'map order would have scored higher so far'
          : 'level with map order so far',
  };
}

export function briefCopy(data, { go, mode = 'light', minutes = 0, reviewing = false, sweeping = false } = {}) {
  const pending = (data.queueIds ?? []).length;
  const photos = data.detections.filter((d) => d.source !== 'report').length;
  const reports = data.detections.length - photos;
  const best = data.recommendations?.[0] ?? null;
  const out = data.sectors.find((s) => teamOut(s.assignment));
  const context = [
    `The person was last seen at the triangle${minutes > 0 ? `; the search has run ${duration(minutes)}` : ''}.`,
    mode === 'dark' ? 'Brighter means more likely.' : 'Darker means more likely.',
  ];
  if (photos && data.kind !== 'training') context.push(`${nWord(photos, 'imported detection')} ${photos === 1 ? 'is' : 'are'} on the map${reports ? `, and ${nWord(reports, 'field report')} came in` : ''}.`);
  else if (photos) context.push(`Drones ${sweeping ? 'have flagged' : 'flagged'} ${nWord(photos, 'photo')}${sweeping ? ' so far' : ''}${reports ? `, and ${nWord(reports, 'field report')} came in` : ''}.`);
  else if (reports) context.push(`${nWord(reports, 'field report')} came in.`);
  else if (sweeping) context.push('Drones are flying the area now; flagged photos will appear here.');
  else context.push('No photos or reports yet.');

  const first = !data.detections.some((d) => d.decision !== 'pending') && !data.sectors.some((s) => s.assignment);
  const lead = first ? 'Your first job' : data.radio && !data.found ? 'Meanwhile' : 'Next';
  // Training only: a team that reached a confirmed person radios in. The radio call has its own banner
  // with Mark person found (App.jsx); the guide keeps its own next step, so a walkthrough is never cut
  // short. The one change: never ask for a "nobody found" result from the team that radioed, so the
  // guide offers the next assignment instead.
  const radioed = data.radio && !data.found ? data.radio.sector : null;
  if (radioed) context.push(`The team in ${radioed} has radioed in: see the radio call above.`);
  if (radioed && go === 'pod' && (!out || out.sector === radioed)) go = 'assign';
  let job;
  let cta = null;
  switch (go) {
    case 'review':
      if (reviewing) job = 'For each photo: is it a person? Answer with the buttons or the keys P, N and U.';
      else {
        job = `${lead}: check ${pending === 1 ? 'it' : 'them'}.`;
        cta = { label: `Start reviewing (${pending})`, act: 'review' };
      }
      break;
    case 'assign': {
      // The pick is ranked by the chance a team finds the person there, with a confirmed sighting first, so
      // the words say which of those it is: never "most likely" for a sector that is not the likeliest.
      // Ties come from the ranking itself (tiedSectors), so the headline agrees with the table.
      const open = data.sectors.filter((s) => !s.assignment);
      const topPoa = Math.max(0, ...open.map((s) => s.poa ?? 0));
      const tiedN = best?.tiedSectors?.length > 1 ? best.tiedSectors.length : 0;
      const likeliest = best && pct(best.poa) === pct(topPoa);
      job = !best
        ? `${lead}: send a team out.`
        : best.confirmedSighting
          ? `${lead}: send a team to ${best.sector} to check the confirmed sighting there.`
          : tiedN
            ? `${lead}: send a team to ${best.sector}, one of ${nWord(tiedN, 'sector')} level as the best place to search (${pct(best.poa)} each).`
            : likeliest
              ? `${lead}: send a team to ${best.sector}, the most likely place left (${pct(best.poa)}).`
              : `${lead}: send a team to ${best.sector}, where a team is most likely to find them (${pct(best.poa)} likely here).`;
      const topAll = Math.max(0, ...data.sectors.map((s) => s.poa ?? 0));
      if (best && data.outside > topAll) {
        context.push(`${pct(data.outside)} of the chance lies outside the map, more than in any sector: a wider search radius may be worth it.`);
      }
      cta = best ? { label: `Assign a team to ${best.sector}`, act: 'assign', sector: best.sector } : { label: 'Choose where to search', act: 'assign' };
      break;
    }
    case 'pod':
      job = out ? `A team is searching ${out.sector}. When they are back, record how thoroughly they searched.` : 'When a team is back, record how thoroughly it searched.';
      cta = { label: out ? `Record ${out.sector}'s result` : 'Record a result', act: 'pod', sector: out?.sector };
      break;
    case 'plan':
      job = 'More than one team? Let Sightline pick their sectors together.';
      cta = { label: 'Plan several teams', act: 'plan' };
      break;
    case 'ask':
      job = 'Not sure what comes next? The to-do list and the Rovo coordinator give the same answer.';
      cta = { label: 'What needs doing now?', act: 'ask' };
      break;
    case 'found':
      job = 'When a team finds the person, mark it here to stop the search.';
      cta = { label: 'Mark person found', act: 'found' };
      break;
    case 'report':
      job = 'The person is found. Write the after-action report for the record.';
      cta = { label: 'Write the after-action report', act: 'report' };
      break;
    default:
      job = data.found ? 'The person is found and the report is written. The issues stay in Jira as the record.' : 'Every panel is in the full console.';
  }
  return { context: context.join(' '), job, cta };
}

/**
 * How far sideways (px) a popover must move to stay on the page: left when it would run past the right
 * edge, but never so far that its own left edge is cut. 0 when it fits where it is.
 */
export function popShift(left, width, pageWidth, gap = 8) {
  const over = left + width - (pageWidth - gap);
  const shift = over > 0 ? -over : 0;
  return left + shift < gap ? gap - left : shift;
}
