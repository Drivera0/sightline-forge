/**
 * Mission state and the operations behind every button and every agent action.
 *
 * Two kinds of mission share one engine:
 *   training  a replay of a real drone sweep (bundled HERIDAL photos on a simulated flight path)
 *   live      a real search: the manager enters the last known point and search area, the team
 *             reports sightings and clues, and sector searches feed the map
 *
 * Storage layout (Forge Key-Value Store), one mission per Jira project:
 *   m:<PROJECT>                 mission record: kind, name, geometry input, start, waves released
 *   m:<PROJECT>:det:<ID>        one detection or field report: issue key, decision, who, when
 *   m:<PROJECT>:asg:<SECTOR>    one sector assignment: issue key, status, POD when searched, and the
 *                               earlier searches of the same sector (`earlier`)
 * Each decision has its own key, so two people deciding at once never overwrite each other.
 * The probability map is not stored: it is recomputed from these records on every read, so it always
 * matches what the team has actually decided.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import training from '../data/training-mission.js';
import {
  initialState,
  applyNegativeSearch,
  recordMissed,
  cellsInSector,
  sectorLabels,
  sectorOfCell,
  rankSectors,
  sectorProbabilities,
  sectorCoverage,
  capLook,
  reviewLooks,
  planTeams as planSectors,
  TIE_TOLERANCE,
  resolveSector,
  sectorNamesText,
} from '../lib/searchmap.js';
import { sectorKeyPart } from '../lib/sectorkey.js';
import { compareStrategies } from '../lib/strategy.js';
import { fragility, groupFragility, cheapestSearch, questionsThatChangeThePlan, planOn, DOUBT_FACTOR, PROBE_PEOPLE } from '../lib/sensitivity.js';
import { crossCheckPod, podNote } from '../lib/coverage.js';
import { parseTrack, trackCredit, sectorSummary, sampleTrackGpx } from '../lib/track.js';
import { SAMPLE } from '../lib/sample-mission.js';
import { teamCount, hoursFrom, expectedPod, ASSUMED, DEFAULT_TEAMS } from '../lib/teams.js';
import { lpbBasis } from '../lib/lpb.js';
import { searchOutcome, foundStory, radioCall } from '../lib/outcome.js';
import { LIMITS, buildScenario, validateMissionInput, validateConsensus, validateWalk, cellDistancesM, cellAt, distanceM, bearing, sectorCentre, sectorAreaKm2, layoutOf, isSegmentLayout, sectorAtPoint, mappedAreaKm2, segmentNotes } from '../lib/scenario.js';
import * as jira from './jira.js';
import { checkAccessAs } from './access.js';
import { utmText } from '../lib/coords.js';
import { agentAccountability, accountabilitySection, agentLog } from './accountability.js';
import { readHeldBack, heldBackKey } from './heldback.js';

const LABEL = 'sightline';
const LABEL_TRAINING = 'sightline-training';
const LABEL_LIVE = 'sightline-mission';
const LABEL_DETECTION = 'sightline-detection';
const LABEL_REPORT = 'sightline-report';
const LABEL_ASSIGNMENT = 'sightline-assignment';
const LABEL_AAR = 'sightline-after-action';
const LABEL_VERIFY = 'sightline-verify';
const LABEL_TASK = 'sightline-task';
const DECISION_LABELS = {
  confirmed: 'sightline-confirmed',
  dismissed: 'sightline-dismissed',
  unsure: 'sightline-unsure',
};
export const DECISIONS = Object.keys(DECISION_LABELS);
export const PROPERTY = 'sightline';
export const TEAM_POD_DEFAULT = 0.6;
export const POD_CHOICES = [0.3, 0.5, 0.7, 0.9];
export const MAX_PLAN_TEAMS = 6;
const MAX_LINKS = 10;
const FOUND_MESSAGE = 'The person has been found. Start a new mission to search again.';
export const EARLIER_MISSION_MESSAGE = 'This issue belongs to an earlier Sightline mission in this project, not the one running now. It is kept as part of that record. Nothing was changed.';

const missionKey = (p) => `m:${p}`;
const detKey = (p, id) => `m:${p}:det:${id}`;
// A segment name is free text, so it is encoded for the key; grid labels (A1 .. D4) stay as they are.
const asgKey = (p, s) => `m:${p}:asg:${sectorKeyPart(s)}`;
/** "No sector "X". Sectors are A1 to D4." with the mission's own sector names. */
const noSector = (input, L) => new Error(`No sector "${input}". Sectors are ${sectorNamesText(L)}.`);

const trainingDetections = new Map(training.detections.map((d) => [d.id, d]));
// Photos with no person label in HERIDAL that show a person anyway (D-05, D-13 to D-21) or are too
// unclear to rule one out (D-02, D-12), checked by eye. The dataset's labels are left as published;
// these photos are kept out of the training score, so a right answer is never marked wrong.
const LABEL_IN_DOUBT = new Set(['D-02', 'D-05', 'D-12', 'D-13', 'D-14', 'D-15', 'D-16', 'D-17', 'D-18', 'D-19', 'D-20', 'D-21']);
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

// ---------- storage ----------

async function listByPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newToken = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Write `value` under `key` only if nothing is stored there yet. The storage itself makes the check
 * (keyPolicy FAIL_IF_EXISTS), so of two writers racing for the same key exactly one succeeds.
 * True if this call wrote the value, false if the key was already taken.
 */
/** For Jira calls made after the record is stored: the write stands, so a failure is logged, not thrown. */
const softJira = (what) => (e) => (console.warn(`${what} not written to Jira: ${e?.message ?? e}`), null);

/** Does this storage error say the key is taken? Forge: "Provided key already exists and cannot be overwritten". */
const isKeyTaken = (e) => /already[ _]exists/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`);

async function claimKey(key, value) {
  try {
    await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    // Taken when we asked. Its holder may have let go since, so a look at the key now can find nothing:
    // the storage's own answer decides, and the caller tries again.
    if (isKeyTaken(e)) return false;
    // Any other wording: if the key now holds a value, it was taken.
    if ((await kvs.get(key)) !== undefined) return false;
    throw e;
  }
}

/**
 * Take a short claim (a lock) on `key`. Returns a token when held, or null when someone else holds a
 * live claim. `live(held)` says whether a stored claim still counts; by default one younger than
 * `ttlMs`. A claim that no longer counts (its holder failed before letting go) is taken over.
 */
async function takeClaim(key, ttlMs, extra = {}, live = (held) => Date.now() - Date.parse(held.at) < ttlMs) {
  const token = newToken();
  const value = { ...extra, token, at: new Date().toISOString() };
  if (await claimKey(key, value)) return token;
  const held = await kvs.get(key);
  if (held && live(held)) return null;
  // Delete only a stale claim that was seen. With nothing there, the holder let go a moment ago, and a
  // delete could remove the claim someone else has just taken.
  if (held) await kvs.delete(key);
  return (await claimKey(key, value)) ? token : null;
}

/** Let go of a claim, only if this caller still holds it. Never throws: a claim expires on its own. */
async function dropClaim(key, token) {
  try {
    if ((await kvs.get(key))?.token === token) await kvs.delete(key);
  } catch (e) {
    console.warn(`claim cleanup failed: ${e?.message ?? e}`);
  }
}

const lockKey = (p) => `${missionKey(p)}:lock`;
const MISSION_LOCK_MS = 10000;

/**
 * Run `fn` while holding the mission's write lock. Every write of the mission record, and every
 * write of a record that a new issue depends on, happens under it, so two writers can never read
 * the same copy and the later one drop the earlier one's change (a sweep wave landing on top of
 * Person found, for example). Waits a few seconds for the lock, then gives up with a plain message.
 */
async function withMissionLock(projectKey, fn) {
  let token = null;
  for (let i = 0; i < 60 && !token; i += 1) {
    token = await takeClaim(lockKey(projectKey), MISSION_LOCK_MS);
    if (!token) await sleep(40 + Math.random() * 80);
  }
  if (!token) throw new Error('Sightline is saving another change to this mission right now. Try again in a moment.');
  try {
    return await fn();
  } finally {
    await dropClaim(lockKey(projectKey), token);
  }
}

/** Is `rec` the mission with this id, still running (not being reset)? */
const isCurrent = (rec, missionId) => !!rec && !rec.resetting && missionIdOf(rec) === missionId;

/**
 * The record to store when `next` replaces `latest`. Some fields only ever grow, whatever copy a
 * writer started from: `found` is kept once set (only Reset removes it, by deleting the record), the
 * sweep counter never goes back, and the report and import id lists never lose an id.
 */
function stickyMerge(latest, next) {
  const union = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])];
  return {
    ...next,
    ...(latest.found ? { found: latest.found } : {}),
    wavesReleased: Math.max(latest.wavesReleased ?? 0, next.wavesReleased ?? 0),
    ...(latest.reportIds || next.reportIds ? { reportIds: union(latest.reportIds, next.reportIds) } : {}),
    ...(latest.importIds || next.importIds ? { importIds: union(latest.importIds, next.importIds) } : {}),
    ...(latest.reportIssueKeys || next.reportIssueKeys ? { reportIssueKeys: union(latest.reportIssueKeys, next.reportIssueKeys) } : {}),
  };
}

/**
 * Under the mission lock: re-read the mission record and, only if it is still the mission `missionId`
 * (not ended, reset or replaced meanwhile), run `fn(latest)`. `fn` may write other records and may
 * return `{ mission: newRecord }` to replace the mission record (merged with stickyMerge).
 * Returns `{ current: false }` when the mission is no longer the one given, else `{ current: true, ...fn's result }`.
 */
async function inMission(projectKey, missionId, fn) {
  return withMissionLock(projectKey, async () => {
    const latest = await kvs.get(missionKey(projectKey));
    if (!isCurrent(latest, missionId)) return { current: false };
    const out = (await fn(latest)) ?? {};
    if (out.mission) {
      out.mission = stickyMerge(latest, out.mission);
      await kvs.set(missionKey(projectKey), out.mission);
    }
    return { current: true, ...out };
  });
}

/**
 * Store the record of an issue the app has just created, only if its mission is still running. If
 * the mission was reset or ended while the issue was being created, nothing is stored and the new
 * issue (made by the app moments ago, recorded nowhere) is deleted, so a late write can never bring
 * a reset mission's data back. The issue is also deleted when the mission lock could not be had, so
 * that trying again does not leave two. Once `write` has begun the issue is kept, whatever happens:
 * the record may already name it. Returns the result of `inMission` if the record was stored.
 */
async function recordNewIssue(projectKey, mission, issueKey, write) {
  let begun = false;
  let r;
  try {
    r = await inMission(projectKey, missionIdOf(mission), (latest) => {
      begun = true;
      return write(latest);
    });
  } catch (e) {
    if (!begun) await jira.deleteIssue(issueKey).catch((x) => console.warn(`could not delete ${issueKey}, which was never recorded: ${x.message}`));
    throw e;
  }
  if (r.current) return r;
  await jira.deleteIssue(issueKey).catch((e) => console.warn(`could not delete ${issueKey} after the mission ended: ${e.message}`));
  throw new Error('The mission was reset or ended while Sightline was creating this issue, so it was removed again. Nothing was recorded.');
}

/**
 * Read a mission and all its records. Records are fetched by key, not by a storage query: queries
 * can lag a few seconds behind writes, and a decision must show on the map the moment it is made.
 * The keys are known: released drone detections, the report ids the mission record lists, and the
 * sectors (16 on the training mission, 25 on a real one).
 */
async function load(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  // A mission being reset reads as no mission: its records are being deleted.
  if (!mission || mission.resetting) return { mission: null, decisions: {}, assignments: {} };
  const scn = scenarioOf(mission);
  // Reports are listed on the mission record. A storage query also finds any filed before that list
  // existed; it may lag a few seconds, which is why it is only a backstop.
  const queried = (await listByPrefix(`${missionKey(projectKey)}:det:R-`)).map((r) => r.key.split(':det:')[1]);
  const reportIds = [...new Set([...(mission.reportIds ?? []), ...queried])];
  const importedQueried = (await listByPrefix(`${missionKey(projectKey)}:det:I-`)).map((r) => r.key.split(':det:')[1]);
  const importIds = [...new Set([...(mission.importIds ?? []), ...importedQueried])];
  // Waves whose time has passed count as flown in every read, even before their issues exist (see wavesVisible).
  const detIds = [...scn.waves.slice(0, wavesVisible(mission, scn.waves.length)).flatMap((w) => w.detections), ...importIds, ...reportIds];
  const sectors = sectorLabels(layoutOf(scn));
  const [dets, asgs] = await Promise.all([
    Promise.all(detIds.map((id) => kvs.get(detKey(projectKey, id)))),
    Promise.all(sectors.map((sec) => kvs.get(asgKey(projectKey, sec)))),
  ]);
  const decisions = Object.fromEntries(detIds.map((id, i) => [id, dets[i]]).filter(([, v]) => v));
  const assignments = Object.fromEntries(sectors.map((sec, i) => [sec, asgs[i]]).filter(([, v]) => v));
  return { mission, decisions, assignments };
}

// ---------- scenario: the mission's geometry ----------

const scenarioCache = new Map();
/** Grid, prior, sectors and (for training) sweep waves of a mission. */
const LEGACY_SECTORS_PER_SIDE = 4;

function scenarioOf(mission) {
  if (mission.kind !== 'live') return { ...training, kind: 'training', lkpWord: 'last known point' };
  const cacheKey = JSON.stringify(mission.geo);
  if (!scenarioCache.has(cacheKey)) {
    // A mission keeps the sector layout it started with: 4 x 4 for missions started before the layout
    // was stored with the mission (Dec 19, 2026), the stored value after.
    const geo = { ...mission.geo, sectorsPerSide: mission.geo.sectorsPerSide ?? LEGACY_SECTORS_PER_SIDE };
    // Distances are measured from where the chances are centred. Once a later point has been recorded
    // without re-centring, that centre is the planning point, and is called so.
    scenarioCache.set(cacheKey, { ...buildScenario(geo), kind: 'live', simulatedPath: false, waves: [], detections: [], lkpWord: mission.geo.lkpNow ? 'planning point' : 'last known point' });
  }
  return scenarioCache.get(cacheKey);
}

/**
 * Where a detection or report is and what it is. Training detections come from the bundle; field
 * reports carry their own details in their record.
 */
/** Review order: field reports first, then detections by confidence; a detection with no confidence last. */
const reviewRank = (d) => d.confidence ?? (d.source === 'report' ? 1.01 : -1);

function detailOf(id, rec) {
  const t = trainingDetections.get(id);
  if (t) return { source: 'drone', ...t };
  // A detection imported from any detector's output: reviewed like a drone detection, with no photo
  // in the app (the detector's own link, if given, is in the note and on the issue).
  if (rec?.imported) return { source: 'drone', id, frame: id, imported: true, ...rec.imported };
  const r = rec?.report;
  if (!r) return null;
  return { source: 'report', id, ...r, cells: [] };
}

/**
 * Is a team still out on this assignment? 'searched' (result recorded) and 'recalled' (called back
 * after the person was found, no result) both close it.
 */
export const isTeamOut = (a) => !!a && a.status !== 'searched' && a.status !== 'recalled';
/** How a recalled assignment reads: called back early with a reason, or after the person was found. */
const recalledWords = (a) => (a?.recallReason ? `recalled before finishing (${a.recallReason})` : 'recalled after the person was found');
/** Who is in charge of a real mission: whoever it was last handed to, else the person who started it. */
export const leadOf = (m) => m?.lead?.accountId ?? m?.startedBy ?? null;
/** The error for someone who is not in charge of a real mission, or null when they may go ahead. */
const notInCharge = (m, accountId, what) =>
  m?.kind === 'live' && leadOf(m) && accountId !== leadOf(m)
    ? new Error(m.lead ? `Only the search manager this mission was handed to can ${what}.` : `Only the person who started this mission can ${what}.`)
    : null;
/** The open suspension of a mission ({ at, by, reason }), or null while the search is on. */
export const suspendedOf = (m) => {
  const last = (m?.suspendLog ?? []).at(-1);
  return last && !last.resumedAt ? last : null;
};
const SUSPENDED_MESSAGE = 'The search is suspended, so no team can be sent. Resume the search first (More, Resume the search).';
const reasonText = (v, what, max = 300) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (t.length < 3) throw new Error(`Give a reason for ${what} (a few words are enough). It goes on the record.`);
  if (t.length > max) throw new Error(`Keep the reason to ${max} characters or fewer (${t.length} given).`);
  return t;
};

/** A mission's id: set when it starts; a mission started before ids existed uses its start time. */
const missionIdOf = (mission) => mission?.id ?? mission?.startedAt ?? null;

/**
 * Does this Sightline issue belong to the mission running now? The stored record decides: the app
 * writes an issue's key into its record when it creates the issue, so the issue must be the one its
 * record points at (or, for an assignment, one of the sector's earlier assignments). The issue
 * property alone is never enough: anyone who may edit an issue can write an issue property, so a
 * property naming a detection or sector of this mission does not make an issue part of it. Every
 * property Sightline writes also carries the mission's id (`missionId`); one naming another mission
 * is refused even when the ids (R-01, I-01, which restart with every mission) collide.
 * @param {object|null} mission the current mission record
 * @param {object} prop the issue's Sightline property
 * @param {object|null|undefined} rec the stored record the issue maps to (detection or assignment)
 * @param {string} issueKey
 */
export function issueInMission(mission, prop, rec, issueKey) {
  if (!mission || !prop || !rec || !issueKey) return false;
  if (prop.missionId && prop.missionId !== missionIdOf(mission)) return false;
  if (rec.issueKey === issueKey) return true;
  return (rec.earlier ?? []).some((x) => x.issueKey === issueKey);
}

/** Is this issue the sector's current assignment (not an earlier one)? */
const isCurrentAssignment = (rec, issueKey) => !!rec && rec.issueKey === issueKey;

/** The issue property for a new Sightline issue of this mission. */
const propFor = (mission, fields) => ({ ...fields, missionId: missionIdOf(mission) });

/**
 * The coverage cross-check fields of a search result, only when they were recorded: the team's own
 * POD estimate (podTeam), the POD from track spacing and sweep width (podCoverage) and that effort.
 * `pod` stays the POD the map credits: the lower of the two when both exist (src/lib/coverage.js).
 */
function crossCheckOf(a) {
  if (!a || a.podCoverage == null) return {};
  return { podTeam: a.podTeam ?? null, podCoverage: a.podCoverage, effort: a.effort ?? null };
}
/** The share of the sector an incomplete search covered and the team's POD on that part, when given. */
const shareOf = (a) => (a?.covered != null ? { covered: a.covered, ...(a.podPart != null ? { podPart: a.podPart } : {}) } : {});
/** What an early recall leaves on the record, so it survives the sector being assigned again. */
const recallOf = (a) =>
  a?.status === 'recalled' ? { status: 'recalled', recalledAt: a.recalledAt ?? null, recalledBy: a.recalledBy ?? null, ...(a.recallReason ? { recallReason: a.recallReason } : {}), ...(a.recalledVia ? { recalledVia: a.recalledVia } : {}) } : {};
/** " (Team estimate 70% · coverage says 71.3% (sweep 25 m, spacing 20 m) · map uses 70%)", or "". */
const podNoteSuffix = (a) => {
  // An incomplete search is credited across the sector at the team's POD times the share searched.
  const share = a?.podPart != null && a?.covered != null ? `${pct(a.podPart)} on the ${pct(a.covered)} of the sector that was searched` : null;
  const n = trackNote(a) ?? podNote(a ? { pod: a.podPart ?? a.pod, ...crossCheckOf(a) } : null);
  const all = [share, n].filter(Boolean).join('; ');
  return all ? ` (${all})` : '';
};
/** Why an incomplete search needs the share searched; a GPS track measures it and needs no figure. */
export const NEED_SHARE_MESSAGE = 'An incomplete search needs the share of the sector that was searched (for example 50%), so the map credits only that part. Ask the team, or record their GPS track instead.';
/** The longest clues or not-covered text a team's debrief can hold. */
export const DEBRIEF_TEXT_MAX = 500;
/**
 * A team's debrief when its result is recorded (the debrief half of the ICS 204): whether the search
 * was completed, clues found, and areas not covered or hazards. All optional; `completed` defaults to
 * true. Text is trimmed and its whitespace runs collapsed. Returns null when nothing beyond the
 * default was given, so a plain POD click stores exactly what it always did. An incomplete search
 * still counts with the POD the team gives for the part it searched.
 */
export function normalizeDebrief({ completed, clues, notCovered, covered } = {}) {
  const text = (v, label) => {
    if (v == null) return '';
    if (typeof v !== 'string') throw new Error(`${label} must be text.`);
    const t = v.replace(/\s+/g, ' ').trim();
    if (t.length > DEBRIEF_TEXT_MAX) throw new Error(`${label} must be at most ${DEBRIEF_TEXT_MAX} characters (${t.length} given).`);
    return t;
  };
  let done = true;
  if (completed != null && completed !== '') {
    const c = typeof completed === 'string' ? completed.trim().toLowerCase() : completed;
    if (c === true || c === 'true') done = true;
    else if (c === false || c === 'false') done = false;
    else throw new Error('completed must be true or false.');
  }
  const cl = text(clues, 'Clues found');
  const nc = text(notCovered, 'Not covered or hazards');
  // The share of the sector an incomplete search covered: a percent (5 to 95) or the same as a fraction.
  let share = null;
  if (!done && covered != null && covered !== '') {
    const n = Number(String(covered).replace('%', ''));
    const f = n > 1 ? n / 100 : n;
    if (!Number.isFinite(f) || f < 0.05 || f > 0.95) throw new Error('The share of the sector searched must be between 5 and 95 percent.');
    share = Math.round(f * 100) / 100;
  }
  if (done && !cl && !nc) return null;
  return { completed: done, ...(share != null ? { covered: share } : {}), ...(cl ? { clues: cl } : {}), ...(nc ? { notCovered: nc } : {}) };
}
const endStop = (t) => (/[.!?]$/.test(t) ? t : `${t}.`);
/** "Incomplete search: the POD covers only the part searched. Clues found: ... Not covered or hazards: ...", or "". */
export function debriefText(d) {
  if (!d) return '';
  return [
    d.completed === false ? (d.covered != null ? `Incomplete search: about ${pct(d.covered)} of the sector was searched, and the map credits the sector in that proportion.` : 'Incomplete search: the POD covers only the part searched.') : '',
    d.clues ? `Clues found: ${endStop(d.clues)}` : '',
    d.notCovered ? `Not covered or hazards: ${endStop(d.notCovered)}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
const debriefOf = (a) => (a?.debrief ? { debrief: a.debrief } : {});
/** A search recorded from the team's GPS track: credit per cell along the path (src/lib/track.js). */
const trackOf = (a) => (a?.track ? { track: a.track } : {});
/** A sector's record must stay well inside the storage limit for one value (240 KiB). */
/** Decision log entries written in the after-action report's description; earlier ones go in comments. */
const AAR_LOG_INLINE = 60;
const AAR_LOG_PER_COMMENT = 80;
export const ASG_RECORD_MAX_BYTES = 180000;
/**
 * Keep a sector's record inside the storage limit. Each GPS track holds a credit for every cell it
 * touched, and a sector searched again keeps its earlier searches, so several long tracks on one
 * large segment can outgrow one value. When that happens the oldest tracks give up their cell-by-cell
 * credit (and then their drawn line): that search is then credited across the whole sector at its
 * recorded POD, as a search with no track is. The newest search always keeps its track.
 */
export function fitRecord(rec) {
  const size = (r) => Buffer.byteLength(JSON.stringify(r), 'utf8');
  if (!rec?.earlier?.length || size(rec) <= ASG_RECORD_MAX_BYTES) return rec;
  const earlier = rec.earlier.map((e) => ({ ...e }));
  const out = { ...rec, earlier };
  for (const step of ['cells', 'line']) {
    for (const e of earlier) {
      if (size(out) <= ASG_RECORD_MAX_BYTES) return out;
      if (e.track?.[step]?.length) e.track = { ...e.track, [step]: [], ...(step === 'cells' ? { cellsDropped: true } : {}) };
    }
  }
  return out;
}
const km1 = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
/** "GPS track: 2.4 km walked, sweep width 25 m, 58% of the sector's cells covered", or null. */
export const trackNote = (a) =>
  a?.track ? `GPS track: ${km1(a.track.lengthM)} walked, sweep width ${a.track.sweepWidthM} m, ${Math.round(a.track.touchedShare * 100)}% of the sector's cells covered; ${a.track.cellsDropped ? 'credited across the whole sector at its POD (its cell-by-cell detail was dropped to keep the sector record within storage limits)' : 'credited cell by cell'}` : null;
/** The kinds of team that can be sent, as they read in the record. */
export const TEAM_TYPES = { ground: 'ground team', dog: 'dog team', drone: 'drone team', vehicle: 'vehicle team', boat: 'boat team', other: 'other resource' };
/** "Dog 1 (dog team)" for a team's name and type, or "" when the team was not named. */
const oneTeam = (t) => `${t.name}${t.type ? ` (${TEAM_TYPES[t.type]})` : ''}`;
/** Up to this many teams can work one sector together, under one assignment and one combined result. */
export const MAX_TEAMS_PER_SECTOR = 6;
export const teamLabel = (t) => (t?.name ? [t, ...(t.others ?? [])].map(oneTeam).join(' with ') : '');
const teamOf = (a) => (a?.team ? { team: a.team } : {});
/** Every completed search on a sector's record, oldest first: earlier rounds, then the current one. */
function searchesOf(a) {
  const current = a.status === 'searched' ? [{ issueKey: a.issueKey, pod: a.pod, ...crossCheckOf(a), ...shareOf(a), ...debriefOf(a), ...trackOf(a), ...teamOf(a), searchedBy: a.searchedBy, searchedAt: a.searchedAt, searchedVia: a.searchedVia }] : [];
  return [...(a.earlier ?? []), ...current].filter((x) => x.pod > 0);
}
/** Every team sent to a sector, oldest first: who assigned it, when, and through what. */
function dispatchesOf(a) {
  return [...(a.earlier ?? []), a].map((x) => ({ issueKey: x.issueKey, createdBy: x.createdBy, createdAt: x.createdAt, via: x.via, ...teamOf(x) }));
}
/** How an action reached Sightline, for the decision log: nothing for the Sightline page itself. */
// How each channel reads in comments and the decision log. 'rovo' is a Rovo agent action (Rovo chat
// shows an approval card before each write); 'mcp' is a write an outside MCP client made in an earlier
// build (the MCP server is read-only now). That client confirmed in its own way, so it is never called "approved".
export const viaPhrase = (via) =>
  via === 'rovo' ? ' through the Rovo agent' : via === 'mcp' ? ' through an outside MCP client' : via === 'comment' ? ' from a field team comment' : '';
const channelNote = (via) =>
  via === 'mcp' ? ' (requested through an outside MCP client; that client decides how to confirm)' : viaPhrase(via) ? ` (${viaPhrase(via).trim()})` : '';
const lastSearchedAt = (a) => searchesOf(a ?? {}).reduce((m, x) => (x.searchedAt > m ? x.searchedAt : m), '');
/**
 * A confirmed detection or credible lead still to be verified: no team has searched its sector since
 * it was confirmed. Once one has, the lead is handled and its sector is ranked on its numbers.
 */
const leadActive = (d, assignments) => d.decision === 'confirmed' && !(lastSearchedAt(assignments[d.sector]) > (d.decidedAt ?? ''));
/** Chance that the searching so far would have found the person, wherever the starting map put them. */
const overallPodOf = (prior, missed) => prior.reduce((sum, v, i) => sum + v * (1 - missed[i]), 0);

/** Rebuild the probability map from the mission's records. */
function computeMap(mission, scn, decisions, assignments) {
  const { grid, params } = scn;
  const sectorsPerSide = layoutOf(scn); // a number (grid squares) or a segment layout: see searchmap.js
  let state = initialState(scn);
  let missed = Array(state.p.length).fill(1);
  // Every look, in the order it is applied, so the plan-sensitivity checks (src/lib/sensitivity.js)
  // can replay the same map with one look changed.
  const looks = [];
  // Every look is independent of the others, so they combine as products of miss probabilities:
  // a cell looked at with pod_1..pod_n has cumulative POD 1 - (1-pod_1)...(1-pod_n). capLook then
  // holds each cell at the mission's POD ceiling, so repeated searches never push a cell past it.
  const apply = (cells, meta = { kind: 'wave' }) => {
    if (cells.length === 0) return;
    looks.push({ ...meta, cells });
    const credited = capLook(missed, cells, params.podCap ?? 1);
    state = applyNegativeSearch(state, credited);
    missed = recordMissed(missed, credited);
  };
  for (const wave of scn.waves.slice(0, mission.wavesReleased)) apply(wave.cells);
  // A dismissed drone detection means a reviewer looked at the photo of those cells and saw nobody,
  // so they count as searched at the review POD. The sweep gave those cells no credit from that
  // photo (they were held for review), so this is not a second count of the flight. It is counted
  // once per photo and cell: several dismissed detections in one photo that share a cell are one
  // look at it, not several. A dismissed field report gives no search credit: nobody searched the
  // ground because of it. Neither does a dismissed imported detection: the app holds one point from
  // another tool, not the footprint of a photo, so it cannot say what ground the reviewer looked at.
  const reviewPod = Math.min(params.reviewPod, params.podCap);
  const dismissedDrone = Object.entries(decisions)
    .filter(([, d]) => d.decision === 'dismissed')
    .map(([id, d]) => detailOf(id, d))
    .filter((det) => det?.source === 'drone' && !det.imported);
  for (const look of reviewLooks(dismissedDrone, reviewPod)) apply(look, { kind: 'review' });
  // Every recorded team search of a sector counts, including earlier rounds of a sector that has
  // since been assigned again.
  for (const [sector, a] of Object.entries(assignments)) {
    for (const done of searchesOf(a)) {
      // A GPS track credits the cells the team walked through (and any it crossed outside the
      // sector), each at its own POD; a typed POD credits the whole sector evenly.
      const cells = done.track?.cells?.length ? done.track.cells.map(([c, pod]) => [c, pod]) : cellsInSector(grid, sectorsPerSide, sector).map((c) => [c, done.pod]);
      apply(cells, {
        kind: 'search',
        sector,
        ref: done.issueKey ?? null,
        pod: done.pod,
        podTeam: done.podTeam ?? null,
        podCoverage: done.podCoverage ?? null,
        searchedAt: done.searchedAt ?? null,
      });
    }
  }
  return { state, missed, grid, sectorsPerSide, looks };
}

function releasedIds(mission, scn, decisions) {
  const drone = scn.waves.slice(0, mission.wavesReleased).flatMap((w) => w.detections);
  const imported = Object.entries(decisions)
    .filter(([, r]) => r.imported)
    .sort((a, b) => (a[1].imported.importedAt < b[1].imported.importedAt ? -1 : a[1].imported.importedAt > b[1].imported.importedAt ? 1 : a[0] < b[0] ? -1 : 1))
    .map(([id]) => id);
  const reports = Object.entries(decisions)
    .filter(([, r]) => r.report)
    .sort((a, b) => (a[1].report.reportedAt < b[1].report.reportedAt ? -1 : 1))
    .map(([id]) => id);
  return [...drone, ...imported, ...reports];
}

/**
 * Everything about a mission at this moment, computed once and shared by the UI, agent and report.
 * Any drone sweep waves that are due by now are released first, so every reader (the mission page,
 * the issue panel, Rovo, a second user) sees the sweep move on even when no mission page is open.
 */
async function snapshot(projectKey, { release = false } = {}) {
  // Releasing a wave creates issues, so only callers that may create issues ask for it (the mission
  // page of someone with Create issues, write actions, and the hourly scheduled trigger).
  if (release) await releaseDueWaves(projectKey);
  const { mission: stored, decisions, assignments } = await load(projectKey);
  if (!stored) return null;
  // A sweep wave whose time has passed is on the map and in the lists of every read, Rovo's read-only
  // actions included, with nothing written: its coverage and detections come from the scenario. Only
  // its Jira issues wait for the next read that may create issues (or the scheduled trigger); until
  // then those detections have no issue key and are reported as "issue being created".
  const visible = wavesVisible(stored, scenarioOf(stored).waves.length);
  const mission = visible === stored.wavesReleased ? stored : { ...stored, wavesReleased: visible };
  const scn = scenarioOf(mission);
  const map = computeMap(mission, scn, decisions, assignments);
  const poa = sectorProbabilities(map.state, map.grid, map.sectorsPerSide);
  const coverage = sectorCoverage(map.missed, scn.prior, map.grid, map.sectorsPerSide);
  const detections = releasedIds(mission, scn, decisions)
    .map((id) => {
      const det = detailOf(id, decisions[id]);
      if (!det) return null;
      const rec = decisions[id] ?? {};
      const fromLkp = { distanceM: distanceM(scn.lkp, det), bearing: bearing(scn.lkp, det).word };
      return {
        id,
        source: det.source,
        kind: det.kind ?? 'detection',
        note: det.note ?? null,
        sector: det.sector,
        confidence: det.confidence ?? null,
        lat: det.lat,
        lon: det.lon,
        fromLkp,
        issueKey: rec.issueKey ?? null,
        decision: rec.decision ?? 'pending',
        decidedBy: rec.decidedBy ?? null,
        decidedAt: rec.decidedAt ?? null,
        firstDecision: rec.firstDecision ?? null,
        reportedBy: det.reportedBy ?? null,
        reportedAt: det.reportedAt ?? null,
        // The channel each action came through: 'rovo', 'comment', or null for the Sightline page.
        reportedVia: det.via ?? null,
        decidedVia: rec.decidedAt ? (rec.via ?? null) : null,
      };
    })
    .filter(Boolean);
  // A confirmed person or credible lead puts its sector first, until a team has searched that sector
  // after the confirmation. From then on the sector is ranked on its numbers like any other.
  const confirmedSectors = new Set(detections.filter((d) => leadActive(d, assignments)).map((d) => d.sector));
  const openSectors = Object.entries(assignments)
    .filter(([, a]) => isTeamOut(a))
    .map(([s]) => s);
  const ranked = rankFor({ scn, map, openSectors, confirmedSectors }, TEAM_POD_DEFAULT);
  const events = [
    ...detections
      .filter((d) => d.reportedAt)
      .map((d) => ({ at: d.reportedAt, by: d.reportedBy, what: `${d.id} reported (${d.kind}) in sector ${d.sector}${channelNote(d.reportedVia)}`, issueKey: d.issueKey })),
    ...detections.filter((d) => d.decidedAt).map((d) => ({ at: d.decidedAt, by: d.decidedBy, what: `${d.id} ${d.decision}${channelNote(d.decidedVia)}`, issueKey: d.issueKey })),
    ...Object.entries(assignments).flatMap(([s, a]) => [
      ...dispatchesOf(a).map((x) => ({ at: x.createdAt, by: x.createdBy, what: `Sector ${s} assigned${x.team ? ` to ${teamLabel(x.team)}` : ''}${x.via === 'rovo' ? ' (asked through the Search Coordinator in Rovo, approved in Rovo)' : x.via === 'mcp' ? channelNote('mcp') : ''}`, issueKey: x.issueKey })),
      ...searchesOf(a).map((x) => ({ at: x.searchedAt, by: x.searchedBy, what: `Sector ${s} searched${x.team ? ` by ${teamLabel(x.team)}` : ''} at ${pct(x.pod)} POD${podNoteSuffix(x)}, nobody found${channelNote(x.searchedVia)}${x.debrief ? `. Debrief: ${debriefText(x.debrief)}` : ''}`, issueKey: x.issueKey })),
      ...[...(a.earlier ?? []), a].filter((x) => x.status === 'recalled' && x.recalledAt).map((x) => ({ at: x.recalledAt, by: x.recalledBy ?? null, what: `Team for ${s} ${recalledWords(x)}${channelNote(x.recalledVia)}`, issueKey: x.issueKey })),
    ]),
    ...(mission.report ? [{ at: mission.report.at, by: mission.report.by, what: `After-action report written${channelNote(mission.report.via)}`, issueKey: mission.report.issueKey }] : []),
    ...(mission.found
      ? [
          {
            at: mission.found.at,
            by: mission.found.by,
            what: `Person found in sector ${mission.found.sector}${mission.found.detectionId ? ` (${mission.found.detectionId})` : ''}${channelNote(mission.found.via)}${mission.found.note ? `: ${mission.found.note}` : ''}`,
            issueKey: mission.found.issueKey ?? null,
          },
        ]
      : []),
    // A find that was withdrawn stays on the record.
    ...(mission.leadLog ?? []).flatMap((h) => [
      { at: h.at, by: h.by ?? null, what: 'Handed the mission over to the next search manager', issueKey: null },
      { at: h.at, by: h.to, what: 'Took over as the search manager in charge', issueKey: null },
    ]),
    ...(mission.suspendLog ?? []).flatMap((x) => [
      { at: x.at, by: x.by ?? null, what: `Search suspended: ${x.reason}`, issueKey: null },
      ...(x.resumedAt ? [{ at: x.resumedAt, by: x.resumedBy ?? null, what: 'Search resumed', issueKey: null }] : []),
    ]),
    ...(mission.tasks ?? []).flatMap((t) => [
      { at: t.createdAt, by: t.createdBy ?? null, what: `${TASK_KINDS[t.kind]} task ${t.id} started: ${t.what}${t.team ? ` (${t.team})` : ''}${channelNote(t.via)}`, issueKey: t.issueKey },
      ...(t.closedAt ? [{ at: t.closedAt, by: t.closedBy ?? null, what: `${TASK_KINDS[t.kind]} task ${t.id} ended${t.result ? `: ${t.result}` : ''}${channelNote(t.closedVia)}`, issueKey: t.issueKey }] : []),
    ]),
    ...(mission.reopenLog ?? []).flatMap((r) => [
      { at: r.foundAt, by: r.foundBy ?? null, what: `Person reported found in sector ${r.sector} (later withdrawn)`, issueKey: null },
      { at: r.at, by: r.by, what: `Find in sector ${r.sector} withdrawn: the search was reopened`, issueKey: null },
    ]),
    // Changes to the starting map are decisions too: who changed it and when stays on the record.
    ...(mission.lkpLog ?? []).map((x) => ({
      at: x.at,
      by: x.by ?? null,
      what: x.withdrawn ? `Later last known point at ${x.from.lat.toFixed(5)}, ${x.from.lon.toFixed(5)} withdrawn: ${x.reason}. The planning point is the last known point again${channelNote(x.via)}` : x.recentred === false ? `Last known point recorded at ${x.to.lat.toFixed(5)}, ${x.to.lon.toFixed(5)}, ${km(distanceM(x.from, x.to))} ${bearing(x.from, x.to).word} of the point before: ${x.reason}. The starting chances stay centred on the planning point${channelNote(x.via)}` : `Last known point moved ${km(distanceM(x.from, x.to))} ${bearing(x.from, x.to).word} to ${x.to.lat.toFixed(5)}, ${x.to.lon.toFixed(5)}: ${x.reason}. The starting chances were rebuilt around it and every recorded search reapplied${channelNote(x.via)}`,
      issueKey: null,
    })),
    ...(mission.contactLog ?? []).map((x) => ({ at: x.at, by: x.by ?? null, what: `${endStop(`Check-in logged with ${x.who}`)}${channelNote(x.via)}`, issueKey: x.issueKey ?? null, checkIn: true })),
    ...(mission.notes ?? []).map((n) => ({ at: n.at, by: n.by ?? null, what: `Log entry: ${endStop(n.text)}${channelNote(n.via)}`, issueKey: null })),
    ...(mission.periods ?? []).map((x, i) => ({ at: x.at, by: x.by ?? null, what: `${endStop(`Operational period ${i + 2} started${x.objectives ? `. Objectives: ${x.objectives}` : ''}`)}${channelNote(x.via)}`, issueKey: null })),
    ...(mission.briefingLog ?? []).map((b) => ({
      at: b.at,
      by: b.by ?? null,
      what: `Team briefing notes changed (${b.fields.map((f) => f.replace('subject', 'subject description').replace('radio', 'radio channel')).join(', ')}). They go on every assignment and task issued from then on${channelNote(b.via)}`,
      issueKey: null,
    })),
    ...(mission.travelLog ?? []).map((t) => ({
      at: t.at,
      by: t.by,
      what: t.basis === 'walk' ? 'Starting map set to follow walking time over the terrain' : 'Starting map set back to straight-line distance',
      issueKey: null,
    })),
    ...(mission.consensusLog ?? []).map((c) => ({
      at: c.at,
      by: c.by,
      what: `Starting chances set from the ratings of ${c.planners?.length ?? 0} planner${c.planners?.length === 1 ? '' : 's'}`,
      issueKey: null,
    })),
    ...(mission.startedAt ? [{ at: mission.startedAt, by: mission.startedBy, what: `Mission started: ${mission.name ?? scn.name}${channelNote(mission.startedVia)}`, issueKey: null }] : []),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  const overallPod = overallPodOf(scn.prior, map.missed);
  const teamsSent = Object.values(assignments).reduce((sum, a) => sum + dispatchesOf(a).length, 0);
  // What the team searches so far were worth on the starting map, against the same searches sent out
  // in map order (src/lib/outcome.js). Null until a team search is recorded.
  const labels = sectorLabels(map.sectorsPerSide);
  const outcome = searchOutcome({
    prior: scn.prior,
    sectorPrior: sectorProbabilities({ p: scn.prior }, map.grid, map.sectorsPerSide),
    labels,
    searches: map.looks
      .filter((l) => l.kind === 'search')
      .sort((a, b) => ((a.searchedAt ?? '') < (b.searchedAt ?? '') ? -1 : 1))
      .map((l) => ({ sector: l.sector, pod: l.pod, cells: l.cells })),
    podCap: scn.params.podCap ?? 1,
  });
  const f = mission.found;
  // Training only: a team out in the sector of a confirmed, truly labelled person radios in after a short wait.
  const radio =
    scn.kind === 'training' && !f
      ? radioCall({
          teams: Object.entries(assignments).filter(([, a]) => isTeamOut(a)).map(([sector, a]) => ({ sector, sentAt: a.createdAt })),
          confirmed: detections.filter((d) => d.decision === 'confirmed' && trainingDetections.get(d.id)?.truePerson === true),
          now: Date.now(),
        })
      : null;
  const found = f
    ? {
        at: f.at,
        by: f.by ?? null,
        sector: f.sector,
        detectionId: f.detectionId ?? null,
        issueKey: f.issueKey ?? null,
        note: f.note ?? null,
        ...(f.position ? { position: f.position } : {}),
        ...(f.condition ? { condition: f.condition } : {}),
        minutesFromStart: Math.max(0, Math.round((Date.parse(f.at) - Date.parse(mission.startedAt)) / 60000)),
        teamsSent,
        overallPod,
        // Which team reached the sector, against the team map order would have sent there.
        story: foundStory({
          foundSector: f.sector,
          foundAt: f.at,
          dispatches: Object.entries(assignments).flatMap(([sector, a]) => dispatchesOf(a).map((x) => ({ sector, at: x.createdAt }))),
          labels,
        }),
      }
    : null;
  // Drone detections from waves flown by now whose Jira issue is not created yet.
  const awaitingIssue = detections.filter((d) => d.source === 'drone' && !d.issueKey).length;
  return { projectKey, mission, storedWavesReleased: stored.wavesReleased, awaitingIssue, scn, decisions, assignments, map, poa, coverage, detections, ranked, events, openSectors, confirmedSectors, overallPod, teamsSent, found, outcome, radio };
}

/** Distance in metres from the last known point to each sector's centre: the tie-break for the ranking. */
function lkpDistances(scn, map) {
  return Object.fromEntries(sectorLabels(map.sectorsPerSide).map((s) => [s, distanceM(scn.lkp, sectorCentre(map.grid, map.sectorsPerSide, s))]));
}

/**
 * The ranking of sectors for the next team at `teamPod`: by the chance a team finds the person there
 * (POS, allowing for the POD ceiling), ties by distance from the last known point, then name; a
 * sector holding an active confirmed lead goes first. Sectors with a team out are left out.
 */
function rankFor({ scn, map, openSectors, confirmedSectors }, teamPod) {
  const ranked = rankSectors(map.state, map.missed, scn.prior, map.grid, map.sectorsPerSide, {
    teamPod,
    exclude: openSectors,
    podCap: scn.params.podCap ?? 1,
    distance: lkpDistances(scn, map),
  }).map((r) => {
    const centre = sectorCentre(map.grid, map.sectorsPerSide, r.sector);
    return {
      ...r,
      teamPod: r.teamPod ?? teamPod,
      confirmedSighting: confirmedSectors.has(r.sector),
      fromLkp: { distanceM: distanceM(scn.lkp, centre), bearing: bearing(scn.lkp, centre).word, word: scn.lkpWord },
      centre,
    };
  });
  // A confirmed sighting outranks the probability ranking: the person was probably seen there. The
  // sort is stable, so the rest keep the ranking's order, tie-breaks included.
  ranked.sort((a, b) => Number(b.confirmedSighting) - Number(a.confirmedSighting));
  return ranked;
}

/**
 * When a sector's chance of a find ties with others (within 0.05 percentage points), why it is listed
 * where it is, for example "Tied with 3 other sectors (chances of a find within 0.05 percentage
 * points); nearer to the last known point." Null when there is no tie. `list` is the full ranking the item comes from.
 */
export function tieNote(r, list) {
  if (!r?.tiedWith) return null;
  const group = list.filter((x) => x.tieGroup === r.tieGroup);
  const i = group.findIndex((x) => x.sector === r.sector);
  // Same rounding as rankSectors: to the nearest 10 m.
  const d = (x) => Math.round((x?.fromLkp?.distanceM ?? 0) / 10);
  const nearer = (a, b) => d(a) < d(b);
  let why;
  if (i <= 0) why = nearer(r, group[1]) ? 'nearer to the last known point' : 'as near to the last known point as the next one, so listed by name';
  else if (nearer(group[i - 1], r)) why = 'listed after the ones nearer to the last known point';
  else why = 'as near to the last known point as the one before it, so listed by name';
  return `Tied with ${r.tiedWith} other sector${r.tiedWith === 1 ? '' : 's'} (chances of a find within 0.05 percentage points); ${why}.`;
}

function reasonFor(r, list) {
  const parts = [];
  if (r.confirmedSighting) parts.push(`${r.sector} holds a detection reviewed as a person or a field report judged a credible lead.`);
  parts.push(
    `${pct(r.poa)} chance the person is in ${r.sector} (${km(r.fromLkp.distanceM)} ${r.fromLkp.bearing} of the ${r.fromLkp.word ?? 'last known point'}); searched so far to ${pct(r.coverage)} POD.`,
  );
  parts.push(`A team searching it at ${pct(r.teamPod)} POD would find them with ${pct(r.pos)} probability.`);
  const tie = list ? tieNote(r, list) : null;
  if (tie) parts.push(tie);
  return parts.join(' ');
}

// ---------- reads for the UI ----------

/**
 * Training only: how the team's review compares with the dataset's labels. The label of a detection
 * is kept on the server and is part of this answer only once someone has decided on it, so the score
 * never gives away an answer before the review.
 */
function scorecardOf(scn, detections) {
  if (scn.kind !== 'training') return null;
  // Scored on each detection's first Person / Not a person call (see decide).
  const labelled = detections.filter((d) => d.source === 'drone' && trainingDetections.get(d.id)?.truePerson !== undefined);
  const drone = labelled
    .filter((d) => !LABEL_IN_DOUBT.has(d.id))
    .map((d) => ({ ...d, changedTo: d.firstDecision && d.firstDecision !== d.decision ? d.decision : null, decision: d.firstDecision ?? d.decision }));
  const truth = (d) => trainingDetections.get(d.id).truePerson;
  const decided = drone.filter((d) => d.decision === 'confirmed' || d.decision === 'dismissed');
  const n = (pred) => decided.filter(pred).length;
  const found = n((d) => d.decision === 'confirmed' && truth(d));
  const missed = n((d) => d.decision === 'dismissed' && truth(d));
  const falseAlarms = n((d) => d.decision === 'confirmed' && !truth(d));
  const rightlyDismissed = n((d) => d.decision === 'dismissed' && !truth(d));
  return {
    decided: decided.length,
    correct: found + rightlyDismissed,
    found,
    missed,
    falseAlarms,
    rightlyDismissed,
    unsure: labelled.filter((d) => d.decision === 'unsure').length,
    // Decided, but left out of the score because the dataset's label is in doubt.
    notScored: labelled.filter((d) => LABEL_IN_DOUBT.has(d.id) && (d.decision === 'confirmed' || d.decision === 'dismissed')).length,
    changedAfterLabel: drone.filter((d) => d.changedTo).length,
    precision: found + falseAlarms ? found / (found + falseAlarms) : null,
    recall: found + missed ? found / (found + missed) : null,
    // Ids of decided detections whose label differs from the decision, to go back and look.
    mistakes: decided.filter((d) => (d.decision === 'confirmed') !== truth(d)).map((d) => ({ id: d.id, issueKey: d.issueKey, decision: d.decision, person: truth(d) })),
    // A published human reference (not measured on these exact photos): an average person searching by eye.
    detectorRecall: scn.params.detectorRecall,
    baseline: { precision: 0.59, recall: 0.68, secondsPerPhoto: 33, source: 'Pyrrö, Naseri and Jung 2021 (arXiv:2111.09406), quoting an average human on photos like these' },
  };
}

/**
 * For each pending photo detection: what "Not a person" would do to its sector's chance, using the
 * same review credit the map applies. Shown on the review card so a reviewer sees what the call moves.
 */
function withReviewImpact(s) {
  const reviewPod = Math.min(s.scn.params.reviewPod, s.scn.params.podCap);
  const { grid, sectorsPerSide } = s.map;
  return (d) => {
    if (d.decision !== 'pending' || d.source !== 'drone') return d;
    if (s.decisions[d.id]?.imported) return d; // dismissing an imported detection does not move the map
    const cells = detailOf(d.id, s.decisions[d.id])?.cells ?? [];
    if (!cells.length) return d;
    const credited = capLook(s.map.missed, cells.map((c) => [c, reviewPod]), s.scn.params.podCap ?? 1);
    const after = sectorProbabilities(applyNegativeSearch(s.map.state, credited), grid, sectorsPerSide);
    return { ...d, ifNotAPerson: { sector: d.sector, poaNow: s.poa[d.sector], poaAfter: after[d.sector] } };
  };
}

/**
 * Everything the mission page shows. `release` lets this read release any due sweep waves (which
 * creates issues): the page resolver sets it only for someone who may create issues.
 */
export async function getMission(projectKey, { release = true } = {}) {
  const s = await snapshot(projectKey, { release });
  if (!s) return { started: false, trainingName: training.name, totalWaves: training.waves.length };
  const { mission, scn, detections, assignments, map, poa, coverage } = s;
  const heldBack = await readHeldBack(projectKey, mission.startedAt);
  const pendingList = detections.filter((d) => d.decision === 'pending' && d.issueKey).sort((a, b) => reviewRank(b) - reviewRank(a));
  const next = pendingList[0];
  const queue = next
    ? {
        id: next.id,
        issueKey: next.issueKey,
        source: next.source,
        kind: next.kind,
        note: next.note,
        confidence: next.confidence,
        sector: next.sector,
        crop: trainingDetections.get(next.id)?.crop ? `data:image/jpeg;base64,${trainingDetections.get(next.id).crop}` : null,
        remaining: pendingList.length,
        highConfidence: pendingList.filter((d) => (d.confidence ?? 1) >= 0.5).length,
      }
    : null;
  return {
    started: true,
    kind: scn.kind,
    name: mission.name ?? scn.name,
    queue,
    simulatedPath: !!scn.simulatedPath,
    attribution: scn.kind === 'training' ? scn.attribution : null,
    lkp: scn.lkp,
    // The point the mission started from, once the chances have been re-centred away from it; and a
    // later known point that was recorded without re-centring them.
    ipp: mission.kind === 'live' && mission.geo?.moved && distanceM({ lat: mission.geo.lat, lon: mission.geo.lon }, mission.geo.moved) >= 1 ? { lat: mission.geo.lat, lon: mission.geo.lon } : null,
    lkpNow: mission.kind === 'live' && mission.geo?.lkpNow ? mission.geo.lkpNow : null,
    // A real mission's consensus starting chances, if the planners set them: who rated, who set it and when.
    consensus: mission.geo?.consensus ? { planners: mission.geo.consensus.planners, setBy: mission.geo.consensus.setBy, setAt: mission.geo.consensus.setAt } : null,
    // Whether the starting map follows walking time over the terrain (real missions), who set it and when.
    lastSeenAt: mission.geo?.lastSeenAt ?? null,
    travel: mission.geo?.walk ? { basis: 'walk', setBy: mission.geo.walk.setBy, setAt: mission.geo.walk.setAt } : null,
    areaKm2: mappedAreaKm2(map.grid, map.sectorsPerSide),
    startedAt: mission.startedAt,
    // What every team is told before it leaves: the subject's description, hazards, radio channel.
    briefing: briefingOf(mission),
    period: periodOf(mission),
    // Minutes a team may go unheard before the page raises it.
    checkInMin: checkInMinOf(mission),
    // Set once someone marks the person found; null while the search is still on.
    found: s.found,
    // Who is in charge of a real mission, and the open suspension ({ at, by, reason }) or null.
    lead: leadOf(mission),
    suspended: mission.found ? null : suspendedOf(mission),
    // Route and containment tasks: tracked beside the sector searches; they never change the map.
    tasks: (mission.tasks ?? []).map((t) => ({ id: t.id, kind: t.kind, kindLabel: TASK_KINDS[t.kind], what: t.what, team: t.team ?? null, issueKey: t.issueKey, open: !t.closedAt, createdAt: t.createdAt, closedAt: t.closedAt ?? null, result: t.result ?? null, ...(t.closedAt ? {} : { contactAt: contactAtOf(t) }) })),
    // Confirmed sightings and credible leads: those no team has searched since they were confirmed
    // (the same rule that puts a sector first), and those whose sector a team has searched since.
    leads: (() => {
      const confirmed = detections.filter((d) => d.decision === 'confirmed');
      const toVerify = confirmed.filter((d) => leadActive(d, assignments)).length;
      return { toVerify, searchedSince: confirmed.length - toVerify, unsure: detections.filter((d) => d.decision === 'unsure').length };
    })(),
    // The latest after-action report issue, or null.
    report: mission.report ? { issueKey: mission.report.issueKey, at: mission.report.at } : null,
    // Quick start, kept across reloads: when several teams were first planned at once (ISO time or
    // null), and when the agent last made a write in this mission that a person approved (ISO time or
    // null). Read actions write nothing, so asking the agent a question is not recorded here.
    plannedAt: mission.plannedAt ?? null,
    agentAskedAt: agentLog({ mission, decisions: s.decisions, assignments })[0]?.at ?? null,
    // Waves whose issues exist (the page keeps reading while this is behind), and waves flown by now.
    wavesReleased: s.storedWavesReleased,
    wavesVisible: mission.wavesReleased,
    awaitingIssue: s.awaitingIssue,
    totalWaves: scn.waves.length,
    outside: map.state.outside,
    sectors: sectorLabels(map.sectorsPerSide).map((sec) => ({
      sector: sec,
      ...(isSegmentLayout(map.sectorsPerSide) ? { areaKm2: sectorAreaKm2(map.grid, map.sectorsPerSide, sec) } : {}),
      poa: poa[sec],
      coverage: coverage[sec],
      assignment: assignments[sec] ? { issueKey: assignments[sec].issueKey, status: assignments[sec].status, pod: assignments[sec].pod ?? null, ...(assignments[sec].status === 'searched' ? crossCheckOf(assignments[sec]) : {}), ...(assignments[sec].status === 'searched' && assignments[sec].track ? { track: { lengthM: assignments[sec].track.lengthM, sweepWidthM: assignments[sec].track.sweepWidthM, touchedShare: assignments[sec].track.touchedShare } } : {}), ...(assignments[sec].team ? { team: { name: assignments[sec].team.name, type: assignments[sec].team.type ?? null, label: teamLabel(assignments[sec].team), others: (assignments[sec].team.others ?? []).map((o) => ({ name: o.name, type: o.type ?? null })) } } : {}), returned: isTeamOut(assignments[sec]) && !!assignments[sec].returnedAt, ...(isTeamOut(assignments[sec]) && !assignments[sec].returnedAt ? { contactAt: contactAtOf(assignments[sec]) } : {}) } : null,
    })),
    detections: detections.map(withReviewImpact(s)).map(({ fromLkp, ...d }) =>
      // In training, the label shows next to a detection once someone has decided on it.
      scn.kind === 'training' && d.source === 'drone' && (d.decision === 'confirmed' || d.decision === 'dismissed') && trainingDetections.get(d.id)?.truePerson !== undefined
        ? LABEL_IN_DOUBT.has(d.id)
          ? { ...d, labelInDoubt: true }
          : { ...d, labelledPerson: trainingDetections.get(d.id).truePerson }
        : d,
    ),
    scorecard: scorecardOf(scn, detections),
    // Raw map for the interactive view: per-cell probability and the share of each cell's starting
    // probability that searches so far would have missed. Rounded to keep the response small.
    map: {
      grid: map.grid,
      sectorsPerSide: isSegmentLayout(map.sectorsPerSide) ? null : map.sectorsPerSide,
      // A mission started from CalTopo or SARTopo segments: each segment's outline (GeoJSON geometry,
      // [lon, lat]), its area and its centre, so the map draws the segments instead of grid squares.
      ...(isSegmentLayout(map.sectorsPerSide)
        ? { segments: map.sectorsPerSide.sectors.map((x) => ({ sector: x.label, areaKm2: x.areaKm2, centre: x.centre, geometry: x.geometry })) }
        : {}),
      p: map.state.p.map((v) => Number(v.toPrecision(4))),
      missed: map.missed.map((v) => Math.round(v * 1000) / 1000),
      basemap: scn.kind === 'training' ? 'seymour' : null,
      // Every search recorded from a GPS track: the path walked (thinned, [lat, lon]), to draw on the map.
      tracks: Object.entries(assignments).flatMap(([sec, a]) => searchesOf(a).filter((x) => x.track?.line).map((x) => ({ sector: sec, issueKey: x.issueKey ?? null, pod: x.pod, line: x.track.line }))),
      // Training only: the features the scenario author raised the starting map near, and what that
      // assumption is (shown under the map, and drawn on it).
      scenarioFeatures: scn.kind === 'training' ? (scn.scenarioFeatures ?? []).map((f) => ({ kind: f.kind, label: f.label, points: f.points })) : [],
      priorNote: scn.kind === 'training' ? (scn.priorNote ?? null) : null,
    },
    // Chance that the searching done so far would have found the person, wherever the starting map
    // put them. It can never reach 100%: some probability is outside the map.
    overallPod: s.overallPod,
    // Share of the map's ground that any recorded search has touched, however thoroughly. A different
    // question from overallPod: a little ground can hold much of the chance.
    groundSearched: (() => {
      let inSector = 0;
      let searched = 0;
      s.map.missed.forEach((v, i) => {
        if (sectorOfCell(s.map.grid, s.map.sectorsPerSide, i) === null) return; // ground between drawn segments is not in the search
        inSector++;
        if (v < 1) searched++;
      });
      return inSector ? searched / inSector : 0;
    })(),
    // The team searches so far against the same searches in map order; null before the first one.
    outcome: s.outcome,
    // Training only: a simulated radio call from a team that reached a confirmed person; else null.
    radio: s.radio,
    queueIds: pendingList.map((d) => d.id),
    recommendations: s.ranked.slice(0, 3).map((r) => ({ sector: r.sector, poa: r.poa, pos: r.pos, coverage: r.coverage, confirmedSighting: r.confirmedSighting, tiedWith: r.tiedWith, tiedSectors: r.tiedWith ? s.ranked.filter((x) => x.tieGroup === r.tieGroup).map((x) => x.sector) : [], tieNote: r.confirmedSighting ? null : tieNote(r, s.ranked), reason: reasonFor(r, s.ranked) })),
    // The newest 40 entries, plus at most the newest 10 check-ins: routine radio checks must not push
    // assignments, results and decisions off the page. The report carries every entry.
    events: [...s.events.filter((e) => !e.checkIn).slice(0, 40), ...s.events.filter((e) => e.checkIn).slice(0, 10)].sort((a, b) => (a.at < b.at ? 1 : -1)),
    // Insights > Agent log: every write made through the Rovo agent (who approved it, when, what it
    // changed, the issue), and the channel counts the after-action report's accountability section uses.
    agentLog: (() => {
      const records = { mission, decisions: s.decisions, assignments };
      const acc = agentAccountability(records);
      // heldBack: writes the agent asked for that a rule in the code stopped (src/backend/heldback.js).
      return { entries: agentLog(records).slice(0, 100), total: acc.total, viaRovo: acc.viaRovo, viaMcp: acc.viaMcp, lines: acc.lines, heldBack };
    })(),
  };
}

/** Photo crop of one drone detection as a data URI, or null (field reports have no photo). */
export function getCrop(id) {
  const det = trainingDetections.get(String(id));
  return det?.crop ? `data:image/jpeg;base64,${det.crop}` : null;
}

/** What the issue panel needs for one issue. */
export async function getIssueView(projectKey, issueKey) {
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (!prop) return { kind: 'none' };
  if (prop.kind === 'report-document') return { kind: 'document' };
  const s = await snapshot(projectKey);
  if (!s) return { kind: 'stale' };
  // An issue from an ended mission must not show the running mission's numbers.
  const rec = prop.kind === 'assignment' ? s.assignments[prop.sector] : s.decisions[prop.id];
  if ((prop.kind === 'detection' || prop.kind === 'report' || prop.kind === 'assignment') && !issueInMission(s.mission, prop, rec, issueKey)) {
    return { kind: 'stale', earlierMission: true };
  }
  if (prop.kind === 'detection' || prop.kind === 'report') {
    const d = s.detections.find((x) => x.id === prop.id);
    if (!d) return { kind: 'stale' };
    return {
      ...d,
      kind: 'detection',
      reportKind: d.source === 'report' ? d.kind : null,
      crop: trainingDetections.get(d.id)?.crop ? `data:image/jpeg;base64,${trainingDetections.get(d.id).crop}` : null,
      frame: trainingDetections.get(d.id)?.frame ?? null,
      reviewPod: Math.min(s.scn.params.reviewPod, s.scn.params.podCap),
      simulatedPath: !!s.scn.simulatedPath,
      attribution: s.scn.kind === 'training' ? s.scn.attribution : null,
    };
  }
  if (prop.kind === 'assignment' && !isCurrentAssignment(rec, issueKey)) {
    // An earlier assignment of a sector that has since been assigned again: its own stored result,
    // read only. The buttons belong to the sector's current assignment, so none are offered here.
    const x = (rec.earlier ?? []).find((e) => e.issueKey === issueKey) ?? {};
    const searched = x.pod > 0;
    return {
      kind: 'assignment',
      sector: prop.sector,
      status: searched ? 'searched' : 'recalled',
      earlier: true,
      currentIssueKey: rec.issueKey,
      returned: false,
      recalledAt: null,
      pod: searched ? x.pod : null,
      ...(searched ? crossCheckOf(x) : {}),
      podNote: searched ? podNote({ pod: x.pod, ...crossCheckOf(x) }) : null,
      ...(searched ? debriefOf(x) : {}),
      searchedBy: x.searchedBy ?? null,
      searchedAt: x.searchedAt ?? null,
      coverage: s.coverage[prop.sector],
      poa: s.poa[prop.sector],
      podChoices: [],
    };
  }
  if (prop.kind === 'assignment') {
    const a = s.assignments[prop.sector] ?? {};
    return {
      kind: 'assignment',
      sector: prop.sector,
      status: a.status ?? 'open',
      // Moved to done in Jira before anyone recorded the team's POD.
      returned: isTeamOut(a) && !!a.returnedAt,
      recalledAt: a.status === 'recalled' ? (a.recalledAt ?? null) : null,
      pod: a.pod ?? null,
      ...(a.status === 'searched' ? crossCheckOf(a) : {}),
      podNote: a.status === 'searched' ? podNote({ pod: a.pod, ...crossCheckOf(a) }) : null,
      ...(a.status === 'searched' ? debriefOf(a) : {}),
      searchedBy: a.searchedBy ?? null,
      searchedAt: a.searchedAt ?? null,
      coverage: s.coverage[prop.sector],
      poa: s.poa[prop.sector],
      podChoices: POD_CHOICES,
    };
  }
  return { kind: 'none' };
}

// ---------- reads for the Rovo agent: compact, numeric, with plain-language reasons ----------

const NO_MISSION = 'No mission is running in this project. Open the project\'s Sightline mission page (under More in the project menu) and start the training mission, or a real mission from a last known point.';

/**
 * A detection's issue for the agent: its key, or for a detection from a wave flown by now whose Jira
 * issue is not created yet, issueKey null and a plain "issue being created".
 */
export const ISSUE_BEING_CREATED = 'issue being created';
const issueOf = (d) => (d.issueKey ? { issueKey: d.issueKey } : { issueKey: null, issue: ISSUE_BEING_CREATED });

const notStarted = (projectKey) => ({
  started: false,
  message: `No Sightline mission is running in project ${projectKey}. Start one from the project's Sightline mission page (a training mission, or a real mission from a last known point).`,
});

const foundForAgent = (f) => ({
  sector: f.sector,
  at: f.at,
  detection: f.detectionId,
  issueKey: f.issueKey,
  note: f.note,
  minutesAfterMissionStart: f.minutesFromStart,
  teamsSent: f.teamsSent,
  searchedSoFarOverallPod: pct(f.overallPod),
});

export async function situation(projectKey) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  const count = (dec) => s.detections.filter((d) => d.decision === dec).length;
  const top = s.ranked[0];
  return {
    started: true,
    mission: s.mission.name ?? s.scn.name,
    kind: s.scn.kind,
    // Route and containment tasks still open. They give no search credit on the map.
    openTasks: openTasksOf(s.mission).map((t) => ({ id: t.id, type: t.kind, what: t.what, team: t.team ?? null, issueKey: t.issueKey })),
    note:
      s.scn.kind === 'training'
        ? 'Training mission: real aerial test photos on a simulated flight path. No real person is missing.'
        : 'Real mission entered by the search manager.',
    ...(s.scn.kind === 'training' && s.scn.priorNote ? { startingMap: s.scn.priorNote } : {}),
    // A real mission whose starting map follows walking time: say so, so a drop in an uphill sector can be explained.
    ...(s.scn.params?.walk
      ? { startingMap: `The starting map measures distance from the last known point as walking time over the terrain, not in a straight line (set on the mission page at ${s.mission.geo.walk.setAt}). Ground that is slow to reach on foot holds less chance than its straight-line distance would give. This is a model (Tobler's hiking function, off path): it knows nothing of vegetation, water, injury or darkness. It can be switched back to distance under the map.` }
      : {}),
    ...lastSeenWords(s.mission),
    lastKnownPoint: s.mission.geo?.lkpNow ?? s.scn.lkp,
    ...(s.mission.geo?.lkpNow ? { planningPoint: s.scn.lkp, planningPointNote: 'The last known point is a later point recorded without re-centring the map. Distances and the starting chances are still measured from the planning point, where the mission started.' } : {}),
    droneSweep: s.scn.waves.length
      ? `${s.mission.wavesReleased} of ${s.scn.waves.length} waves flown${s.awaitingIssue ? `; issue being created for ${s.awaitingIssue} new detection${s.awaitingIssue === 1 ? '' : 's'}` : ''}`
      : 'none',
    detections: { total: s.detections.length, needsReview: count('pending'), person: count('confirmed'), notAPerson: count('dismissed'), unsure: count('unsure') },
    confirmedSightings: s.detections.filter((d) => d.decision === 'confirmed').map((d) => ({ id: d.id, issueKey: d.issueKey, sector: d.sector, lat: d.lat, lon: d.lon })),
    highestConfidencePending: s.detections
      .filter((d) => d.decision === 'pending')
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      .slice(0, 5)
      .map((d) => ({ id: d.id, ...issueOf(d), sector: d.sector, confidence: d.confidence })),
    assignments: Object.entries(s.assignments).map(([sector, a]) => ({ sector, issueKey: a.issueKey, status: a.status, pod: a.pod ?? null, ...(a.status === 'searched' && podNote({ pod: a.pod, ...crossCheckOf(a) }) ? { podCrossCheck: podNote({ pod: a.pod, ...crossCheckOf(a) }) } : {}) })),
    probabilityOutsideMappedArea: pct(s.map.state.outside),
    teamsSent: s.teamsSent,
    searchedSoFarOverallPod: pct(s.overallPod),
    personFound: s.found
      ? { ...foundForAgent(s.found), message: 'The person has been marked found. The search is over; no new assignments or reports can be created in this mission.' }
      : null,
    recommendedNextSector: top && !s.found ? { sector: top.sector, reason: reasonFor(top, s.ranked) } : null,
    // Which recorded team searches the plan rests on: only those that change the plan if their POD was overstated.
    ...(() => {
      if (s.found || !top) return {};
      const ins = insightsOf(s, { questions: false });
      const slim = (x) => ({ sector: x.sector, issueKey: x.issueKey, verifyWrite: x.verifyWrite });
      return {
        fragility: ins.fragility.map((f) => ({ says: f.says, sectors: f.sectors, ...(f.searches.length === 1 ? slim(f) : {}), searches: f.searches.map(slim) })),
        ...(ins.fragilityLine ? { fragilityLine: ins.fragilityLine } : {}),
      };
    })(),
    trainingScore: (() => {
      const sc = scorecardOf(s.scn, s.detections);
      if (!sc || !sc.decided) return null;
      return {
        decided: sc.decided,
        correct: sc.correct,
        labelledPeopleConfirmed: sc.found,
        labelledPeopleDismissed: sc.missed,
        falseAlarms: sc.falseAlarms,
        ...(sc.notScored ? { decidedButNotScored: sc.notScored } : {}),
        precision: sc.precision == null ? null : pct(sc.precision),
        recall: sc.recall == null ? null : pct(sc.recall),
        humanBaseline: 'About 59% precision and 68% recall for an average human searching whole photos by eye (Pyrrö, Naseri and Jung 2021 (arXiv:2111.09406), quoting an average human on photos like these); a reference point, not a like-for-like test',
        note: 'Training only. Labels of detections nobody has decided on are not shown.',
      };
    })(),
    rule: 'Sightline never declares an area empty. It reports how thoroughly each sector has been searched (POD).',
  };
}

/**
 * Detections for the agent. Each pending photo detection carries `ifNotAPerson`: what a "Not a person"
 * decision would do to its sector's chance, from the same withReviewImpact the review card uses, so
 * the agent quotes the page's numbers. `order: 'impact'` puts the largest drop first.
 */
export async function detectionList(projectKey, decision, order) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  const want = decision && String(decision).trim().toLowerCase() !== 'all' ? String(decision).trim().toLowerCase() : null;
  if (want && !DECISIONS.concat('pending').includes(want)) throw new Error(`decision must be one of pending, confirmed, dismissed, unsure, all`);
  const orderBy = order ? String(order).trim().toLowerCase() : 'confidence';
  if (!['impact', 'confidence'].includes(orderBy)) throw new Error('order must be impact or confidence');
  const drop = (d) => (d.ifNotAPerson ? d.ifNotAPerson.poaNow - d.ifNotAPerson.poaAfter : -1);
  const byConfidence = (a, b) => (b.confidence ?? 0) - (a.confidence ?? 0);
  const list = s.detections
    .filter((d) => !want || d.decision === want)
    .map(withReviewImpact(s))
    .sort(orderBy === 'impact' ? (a, b) => drop(b) - drop(a) || byConfidence(a, b) : byConfidence)
    .slice(0, 40)
    .map((d) => ({
      id: d.id,
      ...issueOf(d),
      source: d.source === 'drone' ? 'drone detector' : `field report (${d.kind})`,
      note: d.note,
      confidence: d.confidence,
      sector: d.sector,
      location: `${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}`,
      fromLastKnownPoint: `${km(d.fromLkp.distanceM)} ${d.fromLkp.bearing}`,
      decision: d.decision,
      ...(d.ifNotAPerson
        ? {
            ifNotAPerson: {
              sector: d.ifNotAPerson.sector,
              chanceHereNow: pct(d.ifNotAPerson.poaNow),
              chanceHereAfter: pct(d.ifNotAPerson.poaAfter),
              dropInPercentagePoints: Math.round((d.ifNotAPerson.poaNow - d.ifNotAPerson.poaAfter) * 1000) / 10,
              says: `Not a person moves ${d.ifNotAPerson.sector} from ${pct(d.ifNotAPerson.poaNow)} to ${pct(d.ifNotAPerson.poaAfter)}`,
            },
          }
        : {}),
    }));
  return {
    mission: s.mission.name ?? s.scn.name,
    count: list.length,
    order: orderBy,
    detections: list,
    ...(list.some((d) => d.issue === ISSUE_BEING_CREATED)
      ? { issueNote: 'Detections marked "issue being created" are from drone sweep waves flown by now; their Jira issues are created the next time the mission page is opened by someone who can create issues, or by the scheduled trigger. They are on the map already.' }
      : {}),
    ...(list.some((d) => d.ifNotAPerson)
      ? { howToRead: 'ifNotAPerson is what deciding "Not a person" on that photo would do to its sector\'s chance (POA), the same figures the review card shows. Quote them as given. A larger drop means the decision moves the map more.' }
      : {}),
  };
}

export async function probabilityMap(projectKey) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  const receipts = Object.fromEntries(sectorReceipts(s).map((r) => [r.sector, r]));
  return {
    mission: s.mission.name ?? s.scn.name,
    // Grid sectors are equal squares; segments each carry their own area below.
    ...(isSegmentLayout(s.map.sectorsPerSide) ? { sectorsAreSegments: 'Sectors are the search segments drawn in CalTopo or SARTopo, each with its own area.' } : { sectorAreaKm2: Number(sectorAreaKm2(s.map.grid, s.map.sectorsPerSide).toFixed(3)) }),
    probabilityOutsideMappedArea: pct(s.map.state.outside),
    sectors: sectorLabels(s.map.sectorsPerSide)
      .map((sec) => ({
        sector: sec,
        ...(isSegmentLayout(s.map.sectorsPerSide) ? { areaKm2: Number(sectorAreaKm2(s.map.grid, s.map.sectorsPerSide, sec).toFixed(3)) } : {}),
        chancePersonIsHere: pct(s.poa[sec]),
        searchedSoFarPod: pct(s.coverage[sec]),
        openAssignment: s.openSectors.includes(sec) ? s.assignments[sec].issueKey : null,
        ...receiptForAgent(receipts[sec]),
        _poa: s.poa[sec],
      }))
      .sort((a, b) => b._poa - a._poa)
      .map(({ _poa, ...x }) => x),
    howToRead:
      'chancePersonIsHere is the probability of area (POA). searchedSoFarPod is the cumulative probability of detection from flights, photo reviews and team searches. No sector is ever declared empty. ' +
      RECEIPT_HOW_TO_READ,
  };
}

// ---------- the receipt: where a sector's number came from ----------

/** How the agent reads a receipt. */
export const RECEIPT_HOW_TO_READ =
  'whyThisNumber is where the chance came from, step by step, the same lines the mission page shows when the number is clicked; issueKeys are the Jira issues the app recorded for those steps. Quote the keys when asked why.';
/** A receipt as the agent gets it: the lines in one string and the issue keys behind them. */
export const receiptForAgent = (r) => (r ? { whyThisNumber: r.text, issueKeys: r.issueKeys } : {});

/**
 * The receipt for one sector: where its chance came from. See sectorReceipts.
 * @param {object} s a mission snapshot
 * @param {string} sector
 */
export function sectorReceipt(s, sector) {
  return sectorReceipts(s, [sector])[0];
}

/**
 * Where each sector's chance came from, built only from the records the app wrote (no new storage):
 * the starting share, then each recorded event that touched the sector, oldest first (drone sweep
 * passes over it, team searches with how thorough they were, photos answered Not a person, and
 * answers that change no number: Person, or Not a person on a field report), then one line for
 * everything elsewhere, then the number now. Pure. The mission page's popover (resolver
 * sectorReceipt) and the agent's read actions both call this, so they cite the same issue keys.
 *
 * Each step's change is what it did at the moment it happened: the map is replayed from the records
 * up to that step, the same way computeMap builds it. So the start plus every change is the number
 * now. The lines are a running total (each line's "to" is the next line's "from"); changes from
 * searches elsewhere are added up in their own line instead of between the sector's own steps.
 * @param {object} s a mission snapshot
 * @param {string[]} [sectors] which sectors; every sector by default
 */
export function sectorReceipts(s, sectors = Object.keys(s.poa)) {
  const { mission, scn, decisions, assignments } = s;
  const { grid, sectorsPerSide } = s.map;
  const startMs = Date.parse(mission.startedAt);
  const startIso = mission.startedAt ?? '';
  const sectorsOf = (cells) => new Set(cells.map((c) => sectorOfCell(grid, sectorsPerSide, Array.isArray(c) ? c[0] : c)));
  // Every recorded event, with when it happened. Sweep passes are timed from the mission's start.
  const events = [];
  scn.waves.slice(0, mission.wavesReleased).forEach((w, i) => {
    events.push({ kind: 'sweep', at: Number.isFinite(startMs) ? new Date(startMs + i * WAVE_SPACING_MS).toISOString() : startIso, wave: i, touches: sectorsOf(w.cells) });
  });
  for (const [id, r] of Object.entries(decisions)) {
    if (r.decision !== 'dismissed' && r.decision !== 'confirmed') continue;
    const det = detailOf(id, r);
    if (!det) continue;
    const base = { at: r.decidedAt ?? startIso, id, issueKey: r.issueKey ?? null, sector: det.sector };
    if (r.decision === 'confirmed') events.push({ ...base, kind: 'person', lead: leadActive({ ...r, sector: det.sector }, assignments) });
    else if (det.source === 'drone') events.push({ ...base, kind: 'photo', touches: sectorsOf(det.cells ?? []) });
    else events.push({ ...base, kind: 'report' });
  }
  for (const [sec, a] of Object.entries(assignments)) {
    const rounds = [...(a.earlier ?? []).map((x, i) => ({ x, ref: `e${i}` })), ...(a.status === 'searched' ? [{ x: a, ref: 'c' }] : [])];
    for (const { x, ref } of rounds.filter(({ x }) => x.pod > 0)) {
      events.push({ kind: 'search', at: x.searchedAt ?? startIso, sector: sec, ref: `${sec}:${ref}`, issueKey: x.issueKey ?? null, pod: x.pod, touches: x.track?.cells?.length ? new Set([sec, ...sectorsOf(x.track.cells).values()].filter(Boolean)) : new Set([sec]) });
    }
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  // Replay: the map from the records included so far, built by computeMap itself.
  let waves = 0;
  const photos = new Set();
  const searches = new Set();
  const poaSoFar = () => {
    const decisionsThen = Object.fromEntries(Object.entries(decisions).map(([id, r]) => [id, r.decision === 'dismissed' && !photos.has(id) ? { ...r, decision: undefined } : r]));
    const assignmentsThen = Object.fromEntries(
      Object.entries(assignments).map(([sec, a]) => [
        sec,
        {
          ...a,
          earlier: (a.earlier ?? []).filter((x, i) => !(x.pod > 0) || searches.has(`${sec}:e${i}`)),
          status: a.status === 'searched' && !searches.has(`${sec}:c`) ? 'open' : a.status,
        },
      ]),
    );
    const m = computeMap({ ...mission, wavesReleased: waves }, scn, decisionsThen, assignmentsThen);
    return sectorProbabilities(m.state, m.grid, m.sectorsPerSide);
  };
  const first = poaSoFar();
  let before = first;
  const steps = events.map((e) => {
    if (e.kind === 'person' || e.kind === 'report') return { e, before, after: before };
    if (e.kind === 'sweep') waves = e.wave + 1;
    else if (e.kind === 'photo') photos.add(e.id);
    else searches.add(e.ref);
    const after = poaSoFar();
    const step = { e, before, after };
    before = after;
    return step;
  });

  const basis0 = scn.kind === 'training' ? 'distance from the last known point, trail and creek' : scn.params?.consensus ? `consensus of ${scn.params.consensus.planners} planner${scn.params.consensus.planners === 1 ? '' : 's'}, distance from the last known point within each sector` : scn.params?.rings ? (scn.params.ringSource ? lpbBasis(scn.params.ringSource) : 'distance rings from the last known point') : 'distance from the last known point';
  const basis1 = scn.params?.walk ? `${basis0}, with distance measured as walking time over the terrain` : basis0;
  const basis = scn.params?.segments ? `${basis1}, over the segments` : basis1;
  const moved = (from, to) => (pct(from) === pct(to) ? 'no change' : `${pct(from)} to ${pct(to)}`);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return sectors.map((sector) => {
    const start = first[sector];
    const now = s.poa[sector];
    const own = [];
    const away = { searches: 0, photos: 0, passes: 0, change: 0, issueKeys: [] };
    let sweep = null;
    for (const { e, before: b, after: a } of steps) {
      const change = a[sector] - b[sector];
      if (e.kind === 'person' || e.kind === 'report') {
        if (e.sector === sector) own.push({ e, change: 0 });
      } else if (e.touches.has(sector)) {
        if (e.kind !== 'sweep') own.push({ e, change });
        else if (sweep) (sweep.change += change), sweep.passes++;
        else own.push((sweep = { e, change, passes: 1 }));
      } else {
        away.change += change;
        if (e.kind === 'search') away.searches++;
        else if (e.kind === 'photo') away.photos++;
        else away.passes++;
        if (e.issueKey && !away.issueKeys.includes(e.issueKey)) away.issueKeys.push(e.issueKey);
      }
    }
    const awayParts = [
      away.searches ? plural(away.searches, 'search', 'searches') : null,
      away.photos ? `${plural(away.photos, 'photo', 'photos')} answered Not a person` : null,
      away.passes ? plural(away.passes, 'drone pass', 'drone passes') : null,
    ].filter(Boolean);
    const awayWords = awayParts.length > 1 ? `${awayParts.slice(0, -1).join(', ')} and ${awayParts[awayParts.length - 1]}` : awayParts[0];
    const awayVerb = away.change >= 0 ? 'raised' : 'lowered';
    const line = (kind, says, { issueKey = null, from = null, to = null, change = 0 } = {}) => ({ kind, issueKey, says, text: issueKey ? `${issueKey} ${says}` : says, from, to, change });
    let lines;
    if (!own.length) {
      // Nothing recorded in this sector: one line.
      lines = [
        awayParts.length
          ? line('summary', pct(start) === pct(now) ? `${pct(now)} is the starting share (${basis}); ${awayWords} elsewhere did not change it` : `Start ${pct(start)} (${basis}); ${awayWords} elsewhere ${awayVerb} it to ${pct(now)}`, { from: start, to: now, change: now - start })
          : line('summary', `${pct(now)} is the starting share (${basis}); nothing recorded has changed it`, { from: start, to: now, change: 0 }),
      ];
    } else {
      lines = [line('start', `Start ${pct(start)} (${basis})`, { to: start })];
      const pending = [];
      const chained = (kind, says, change, issueKey = null) => pending.push({ kind, says, change, issueKey });
      for (const { e, change, passes } of own) {
        const key = e.issueKey;
        if (e.kind === 'sweep') chained('sweep', (f, t) => `Drone sweep, ${plural(passes, 'pass', 'passes')} over it: ${moved(f, t)}`, change);
        // Another sector's search, whose GPS track also crossed cells of this one: its POD is not this sector's.
        else if (e.kind === 'search' && e.sector !== sector) chained('search', (f, t) => `${key ? '' : 'A team '}searched ${e.sector}, and its GPS track also touched part of this sector; nobody found: ${moved(f, t)}`, change, key);
        else if (e.kind === 'search') chained('search', (f, t) => `${key ? '' : 'A team '}searched here, how thorough ${pct(e.pod)}, nobody found: ${moved(f, t)}`, change, key);
        else if (e.kind === 'photo') chained('photo', (f, t) => `${key ? '' : 'A '}photo answered Not a person: ${moved(f, t)}`, change, key);
        else if (e.kind === 'report') chained('report', () => `${key ? '' : 'A '}report answered Not a person: no change (nobody searched the ground for it)`, 0, key);
        else chained('person', () => `${key ? '' : 'A detection '}answered Person: no change to the number${e.lead ? '; this sector goes first until a team searches it' : ''}`, 0, key);
      }
      if (awayParts.length) chained('elsewhere', (f, t) => (pct(f) === pct(t) ? `${awayWords} elsewhere: no change` : `${awayWords} elsewhere ${awayVerb} it: ${moved(f, t)}`), away.change);
      // A running total: each line starts where the one before ended. It ends at the number now (up to
      // floating-point rounding in the last bits), and the last line ends at exactly that.
      let run = start;
      pending.forEach((p, i) => {
        const from = run;
        run = i === pending.length - 1 ? now : run + p.change;
        lines.push(line(p.kind, p.says(from, run), { issueKey: p.issueKey, from, to: run, change: run - from }));
      });
      lines.push(line('now', `Now ${pct(now)}`, { from: now, to: now }));
    }
    const issueKeys = [...new Set(lines.map((l) => l.issueKey).filter(Boolean))];
    return { sector, start, now, lines, issueKeys, elsewhereIssueKeys: away.issueKeys, text: lines.map((l) => l.text).join('; ') };
  });
}

/** The receipt for one sector, for the mission page's popover (the same function the agent's reads use). */
export async function receipt(projectKey, sectorIn) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  const sector = resolveSector(s.map.sectorsPerSide, sectorIn);
  if (!sector) throw new Error(`"${sectorIn}" is not a sector on this map. Sectors are ${sectorNamesText(s.map.sectorsPerSide)}.`);
  return sectorReceipt(s, sector);
}

/** The next two sectors after the first of a ranking, each with its reason, for the agent to quote. */
const alternativesOf = (ranked) => ranked.slice(1, 3).map((r) => ({ sector: r.sector, reason: reasonFor(r, ranked) }));

export async function proposal(projectKey, teamPod) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) return { message: FOUND_MESSAGE, personFound: foundForAgent(s.found) };
  const tp = Number.isFinite(teamPod) && teamPod > 0 && teamPod <= 0.95 ? teamPod : TEAM_POD_DEFAULT;
  // Ranked again at the team's own POD: near the POD ceiling the chance of a find is not simply POA x POD.
  const ranked = tp === TEAM_POD_DEFAULT ? s.ranked : rankFor(s, tp);
  const [first] = ranked;
  if (!first) return { message: 'Every sector already has an open assignment. Record the results of those searches first.' };
  return {
    mission: s.mission.name ?? s.scn.name,
    proposedSector: first.sector,
    reason: reasonFor(first, ranked),
    ...receiptForAgent(sectorReceipt(s, first.sector)),
    ...(first.tiedWith ? { tiedWith: first.tiedWith } : {}),
    centre: `${first.centre.lat.toFixed(5)}, ${first.centre.lon.toFixed(5)}`,
    alternatives: alternativesOf(ranked),
    sectorsWithOpenAssignments: s.openSectors,
    nextStep: `To dispatch a team, ask to create the assignment for sector ${first.sector}. A person must approve it.`,
  };
}

/**
 * Where to send several teams at once. Sectors with a team already out are left alone; a sector
 * holding an active confirmed lead goes first; the rest follow the ranking (chance of a find, ties
 * nearer the last known point first). Each later pick's numbers assume the teams before it find
 * nobody; that raises them but does not reorder the picks. Creates nothing.
 */
export async function planTeams(projectKey, teams, { teamNotes = null, hoursAvailable = null } = {}) {
  const s = await snapshot(projectKey);
  if (!s) throw new Error(NO_MISSION);
  const teamPod = TEAM_POD_DEFAULT;
  if (s.found) return { teamPod, plan: [], message: FOUND_MESSAGE };
  // The same team-count rule as plan-shift: 1 to 6, blank means 3, out of range held at the end and said.
  const tc = teamCount({ teams, teamNotes });
  const count = tc.count;
  const leads = s.ranked.filter((r) => r.confirmedSighting).map((r) => r.sector);
  const picks = planSectors(s.map.state, s.map.missed, s.scn.prior, s.map.grid, s.map.sectorsPerSide, {
    teams: count,
    teamPod,
    exclude: s.openSectors,
    first: leads,
    podCap: s.scn.params.podCap ?? 1,
    distance: lkpDistances(s.scn, s.map),
  });
  const plan = picks.map((p, i) => {
    const centre = sectorCentre(s.map.grid, s.map.sectorsPerSide, p.sector);
    const where = `${km(distanceM(s.scn.lkp, centre))} ${bearing(s.scn.lkp, centre).word} of the ${s.scn.lkpWord ?? 'last known point'}`;
    const lead = leads.includes(p.sector);
    const opening = lead
      ? `${p.sector} holds a confirmed sighting or credible lead, so it goes first`
      : i === 0
        ? `${p.sector} is the sector where a team is most likely to find the person right now`
        : `If the ${i === 1 ? 'team' : 'teams'} before it find nobody, ${p.sector} is the next most likely place for a team to find the person`;
    // Today's chance (the map as it is now) and, for later picks, the chance once the teams before it
    // find nobody. Briefings and the map show the first; the order comes from the chance of a find.
    const poaNow = s.poa[p.sector] ?? p.poa;
    const today = s.ranked.find((r) => r.sector === p.sector);
    const tie = !lead && today ? tieNote(today, s.ranked) : null;
    const before = i === 1 ? 'team' : 'teams';
    const chance =
      i === 0
        ? `${pct(poaNow)} chance the person is there (${where})`
        : `${pct(poaNow)} chance the person is there now, ${pct(p.poa)} if the ${before} before it find nobody (${where})`;
    const reason =
      `${opening}: ${chance}, searched so far to ${pct(p.coverage)} POD, ` +
      `so a team at ${pct(p.teamPod ?? teamPod)} POD has a ${pct(p.pos)} chance of finding them${i === 0 ? '' : ` if the ${before} before it find nobody`}, which brings the plan to ${pct(p.cumulativePos)} overall.` +
      (tie ? ` ${i === 0 ? '' : 'Today: '}${tie}` : '');
    // poa and pos are conditional on the earlier picks finding nobody (equal to today's for the first pick).
    return { sector: p.sector, poaNow, poa: p.poa, coverage: p.coverage, pos: p.pos, cumulativePos: p.cumulativePos, tiedWith: p.tiedWith ?? 0, reason };
  });
  const hrs = hoursFrom(hoursAvailable);
  const sized = tc.teams.some((t) => t.people);
  const advice = plan.length && (sized || hrs.given) ? teamAdviceFor(s, plan, tc.teams, hrs) : null;
  const teamsNote = [tc.note, hrs.note].filter(Boolean).join(' ') || null;
  return {
    teamPod,
    plan,
    planTime: planTimeOf(s),
    teamsAsked: tc.asked,
    teamsCounted: count,
    ...(isSegmentLayout(s.map.sectorsPerSide) ? { segmentMission: true } : {}),
    ...(teamsNote ? { teamsNote } : {}),
    ...(advice ? { teamAdvice: advice.lines, teamFor: advice.teamFor } : {}),
    ...(plan.length < count
      ? { message: plan.length ? `Only ${plan.length} sector${plan.length === 1 ? ' is' : 's are'} free: every other sector already has a team out.` : 'Every sector already has a team out. Record the results of those searches first.' }
      : {}),
  };
}

/** Chance a team at `pod` finds the person in `sector`, on the map as it is now (POD ceiling allowed for). */
function posAt(s, sector, pod) {
  const { grid, sectorsPerSide } = s.map;
  const credited = capLook(s.map.missed, cellsInSector(grid, sectorsPerSide, sector).map((c) => [c, pod]), s.scn.params.podCap ?? 1);
  return credited.reduce((sum, [i, p]) => sum + s.map.state.p[i] * p, 0);
}

const ONE_PLACE = (x) => `${Math.round(x * 10) / 10}`;

/**
 * Trade-off lines for a plan when the user gave team sizes or the hours they have: which team goes
 * where (the biggest team to the sector with the highest chance here now), the POD each team can
 * expect there from the coverage model (src/lib/teams.js, assumptions stated in the last line), the
 * chance of a find that gives on today's map, and the walk from the last known point. Every number
 * comes from here; the plan's order and its table are unchanged. Returns { lines, teamFor }.
 */
function teamAdviceFor(s, plan, teams, hrs) {
  const segments = isSegmentLayout(s.map.sectorsPerSide);
  const podCap = s.scn.params.podCap ?? 1;
  // Biggest team first (unknown sizes last), to the picks by chance here now (plan order breaks ties).
  const bySize = teams.map((t, i) => ({ ...t, i })).sort((a, b) => (b.people ?? -1) - (a.people ?? -1) || a.i - b.i);
  const byPoa = plan.map((p, i) => ({ p, i })).sort((a, b) => b.p.poaNow - a.p.poaNow || a.i - b.i);
  const teamFor = {};
  byPoa.forEach(({ p }, k) => (teamFor[p.sector] = bySize[k] ?? null));
  const sizes = teams.map((t) => t.people).filter(Boolean);
  const biggest = sizes.length ? Math.max(...sizes) : null;
  const smallest = sizes.length ? Math.min(...sizes) : null;
  const lines = plan.map((p, i) => {
    const areaKm2 = sectorAreaKm2(s.map.grid, s.map.sectorsPerSide, p.sector);
    const t = teamFor[p.sector];
    const centre = sectorCentre(s.map.grid, s.map.sectorsPerSide, p.sector);
    const travelM = distanceM(s.scn.lkp, centre);
    const travel = `${p.sector}'s centre is ${km(travelM)} ${bearing(s.scn.lkp, centre).word} of the ${s.scn.lkpWord ?? 'last known point'}`;
    const who = t ? `${t.name}${t.people ? ` (${t.people} ${t.people === 1 ? 'person' : 'people'})` : ''}` : 'a team';
    const rank = byPoa.findIndex((x) => x.p.sector === p.sector);
    const why =
      t?.people && sizes.length > 1 && biggest !== smallest
        ? t.people === biggest
          ? `, the largest team, because ${p.sector} has the highest chance here now of the picks (${pct(p.poaNow)})`
          : `, because ${p.sector} is number ${rank + 1} of the picks by chance here now (${pct(p.poaNow)})`
        : '';
    if (!t?.people) {
      const e = expectedPod({ people: 1, hours: hrs.hours, areaKm2, travelKm: travelM / 1000, podCap });
      return `Pick ${i + 1}, ${p.sector}: ${who}. ${travel}: about ${e.walkMinutes} min on foot, leaving ${ONE_PLACE(e.searchHours)} h of searching. Give the team's size for an expected POD.`;
    }
    const e = expectedPod({ people: t.people, hours: hrs.hours, areaKm2, travelKm: travelM / 1000, podCap });
    const other = t.people === biggest ? smallest : biggest;
    const o = other && other !== t.people ? expectedPod({ people: other, hours: hrs.hours, areaKm2, travelKm: travelM / 1000, podCap }) : null;
    let podText;
    let alt = '';
    if (e.capped) {
      // A small sector or a long shift: the team reaches the mission's POD ceiling before time is up.
      const spare = Math.max(0, e.searchHours - e.hoursToCap);
      podText = `Expected POD reaches the ${pct(podCap)} ceiling after about ${ONE_PLACE(e.hoursToCap)} h of searching (of ${ONE_PLACE(e.searchHours)} h), leaving about ${ONE_PLACE(spare)} h for another sector`;
      if (o) alt = o.capped ? ` A team of ${other} would need about ${ONE_PLACE(o.hoursToCap)} h to reach it.` : ` A team of ${other} would reach about ${pct(o.pod)} in the same time.`;
    } else {
      const effort = e.trackKm > 0 ? ` (${t.people} × ${ASSUMED.searchKmh} km/h × ${ONE_PLACE(e.searchHours)} h = ${ONE_PLACE(e.trackKm)} km of track over ${areaKm2.toFixed(2)} km², tracks about ${Math.round(e.spacingM)} m apart)` : ' (the walk in uses all the hours)';
      podText = `Expected POD about ${pct(e.pod)} in ${ONE_PLACE(e.searchHours)} h of searching${effort}`;
      if (o) alt = o.capped ? ` A team of ${other} would reach the ${pct(podCap)} ceiling after about ${ONE_PLACE(o.hoursToCap)} h.` : ` A team of ${other} there would reach about ${pct(o.pod)}.`;
    }
    return (
      `Pick ${i + 1}, ${p.sector}: send ${who}${why}. ${podText}, so about ${pct(posAt(s, p.sector, e.pod))} chance this team finds the person on today's map.${alt} ` +
      `${travel}: about ${e.walkMinutes} min on foot, counted out of the ${ONE_PLACE(hrs.hours)} h.`
    );
  });
  lines.push(
    `Assumptions: sweep width ${ASSUMED.sweepWidthM} m per searcher (a planning figure; use the team's own when known), ${ASSUMED.searchKmh} km of search track per searcher per hour, ` +
      `walking ${ASSUMED.walkKmh} km/h straight from the last known point, ${ONE_PLACE(hrs.hours)} h available${hrs.given ? '' : ' (assumed; give the hours to change it)'}; POD = 1 - e^(-W/S). ` +
      `${segments ? "Segments differ in size, so each pick's expected POD uses that segment's own area; a bigger team still goes where the chance here now is highest. " : "Every sector is the same size, so a bigger team goes where the chance here now is highest. "}The pick order and the table still use ${pct(TEAM_POD_DEFAULT)} POD per team${segments ? ' in a segment of average size (more in a smaller segment, less in a larger one)' : ''}.`,
  );
  return { lines, teamFor: Object.fromEntries(Object.entries(teamFor).map(([k, v]) => [k, v ? { name: v.name, people: v.people } : null])) };
}

/**
 * A planTeams item as the agent and the page read it. chanceHereNow is today's POA (what the map and
 * the radio briefing show); chanceHereIfEarlierFindNobody is a conditional chance, true only once the
 * teams before it find nobody, so it is never shown or quoted as the sector's POA. The order comes
 * from the chance of a find, not from either figure.
 */
export function planRow(p, i) {
  return {
    team: i + 1,
    sector: p.sector,
    chanceHereNow: pct(p.poaNow),
    chanceHereIfEarlierFindNobody: pct(p.poa),
    searchedSoFarPod: pct(p.coverage),
    chanceThisTeamFindsThemIfEarlierFindNobody: pct(p.pos),
    chanceFoundByPlanSoFar: pct(p.cumulativePos),
    ...(p.tiedWith ? { tiedWith: p.tiedWith } : {}),
    reason: p.reason,
  };
}

/**
 * The plan as a ready-made markdown table for the agent to show exactly as given, so a model never
 * renames a column or calls a conditional figure the sector's POA. Headers are fixed. The first pick has
 * no earlier team, so its conditional column shows "—"; its find chance is the plain one.
 */
export const PLAN_TABLE_HEADERS = ['Pick', 'Sector', 'Chance here now', 'Chance here if earlier teams find nobody', 'Chance this team finds them'];
export const PLAN_TABLE_NOTE =
  'Only "Chance here now" is the sector\'s POA (the figure on the map and in the radio briefing); from pick 2 on, the last two columns assume the earlier teams find nobody.';

export function planTable(rows) {
  if (!rows?.length) return null;
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [
    line(PLAN_TABLE_HEADERS),
    line(PLAN_TABLE_HEADERS.map(() => '---')),
    ...rows.map((r, i) => line([String(i + 1), r.sector, r.chanceHereNow, i === 0 ? '—' : r.chanceHereIfEarlierFindNobody, r.chanceThisTeamFindsThemIfEarlierFindNobody])),
  ].join('\n');
}

export const PLAN_HOW_TO_READ =
  'Teams are listed in order of priority: a sector holding a confirmed lead first, then the sectors where a team is most likely to find the person (chance of a find, which allows for how much each sector has already been searched; ties go to the sector nearer the last known point). ' +
  'chanceHereNow is the chance the person is in that sector today, the figure the map and the radio briefing show. ' +
  'chanceHereIfEarlierFindNobody and chanceThisTeamFindsThemIfEarlierFindNobody assume the earlier teams find nobody; that raises the numbers but does not change the order. ' +
  'Because picks go by chance of a find, a pick can have a lower chance here today than a sector left out when that sector has already been searched close to the POD ceiling, or when a confirmed lead is sent first. ' +
  'chanceFoundByPlanSoFar is the running chance the person is found by the plan up to that team.';

// ---------- writes ----------

async function startMission(projectKey, accountId, record) {
  const running = 'A mission is already running in this project. End or reset it first.';
  let existing = await kvs.get(missionKey(projectKey));
  if (existing?.resetting) {
    // A reset that stopped partway (a timeout, a failed delete) left the record marked: finish it first.
    await resetMission(projectKey, existing.startedBy ?? accountId);
    existing = await kvs.get(missionKey(projectKey));
  }
  if (existing) throw new Error(running);
  const issueTypeId = await jira.pickIssueType(projectKey);
  // Created only if no mission record exists, checked by the storage itself: two people pressing
  // Start at once get one mission.
  const created = await claimKey(missionKey(projectKey), {
    ...record,
    // Written into every issue this mission creates, so an issue from an ended mission is never
    // mistaken for one of this mission's.
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    startedAt: new Date().toISOString(),
    startedBy: accountId,
    wavesReleased: 0,
    issueTypeId,
  });
  if (!created) throw new Error(running);
}

export async function startTraining(projectKey, accountId) {
  await startMission(projectKey, accountId, { kind: 'training', name: training.name });
  return releaseNextWave(projectKey);
}

/** Start a real mission from the last known point and search area the manager entered. */
export async function startLive(projectKey, accountId, input) {
  const valid = validateMissionInput(input);
  // The grid layout is stored with the mission, so a later change of the default never moves the
  // sectors of a mission already running.
  const { lastSeenHoursAgo, ...rest } = valid;
  const geo = rest.segments ? rest : { ...rest, sectorsPerSide: LIMITS.sectorsPerSide };
  // Stored as a time, so "how long missing" keeps counting while the mission runs.
  if (lastSeenHoursAgo != null) geo.lastSeenAt = new Date(Date.now() - lastSeenHoursAgo * 3600e3).toISOString();
  // Segments from CalTopo or SARTopo: build the map once now, so a file that cannot be mapped is
  // refused here rather than on the first read.
  if (geo.segments) buildScenario(geo);
  await startMission(projectKey, accountId, { kind: 'live', name: geo.name, geo });
  const notes = geo.segments ? segmentNotes(input.segments) : [];
  return { started: true, ...(geo.segments ? { segments: geo.segments.length, segmentNotes: notes } : {}) };
}

/**
 * Set a real mission's starting chances from the planners' consensus (see validateConsensus). Can be
 * set again later, for example at a new operational period: the map is recomputed from the new
 * starting chances with every search, photo answer and report recorded so far applied to it, so
 * nothing recorded is lost. Who set it, when, and each planner's ratings stay on the mission record.
 */
export async function setConsensus(projectKey, accountId, input) {
  const { mission } = await load(projectKey);
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.kind !== 'live') throw new Error('The training mission has fixed starting chances. Start a real mission to use a consensus.');
  if (mission.found) throw new Error('The person has been found; the starting chances can no longer change.');
  // The starting chances move every recommendation, so they are the search manager's call.
  const refusedConsensus = notInCharge(mission, accountId, 'set the starting chances');
  if (refusedConsensus) throw refusedConsensus;
  const { planners, shares, outside } = validateConsensus(input, sectorLabels(layoutOf(scenarioOf(mission))));
  const at = new Date().toISOString();
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found) throw new Error('The person has been found; the starting chances can no longer change.');
    const history = [...(latest.consensusLog ?? []), { at, by: accountId, planners: planners.map((p) => p.planner) }].slice(-20);
    return { mission: { ...latest, geo: { ...latest.geo, consensus: { planners, shares, ...(outside != null ? { outside } : {}), setBy: accountId, setAt: at } }, consensusLog: history } };
  });
  if (!r.current) throw new Error('This mission ended while the ratings were being saved. Nothing was changed.');
  return { set: true, at, shares, ...(outside != null ? { outside } : {}) };
}

/**
 * Make a real mission's starting map follow walking time over the terrain, or go back to straight-line
 * distance ({ off: true }). The mission page computes the walking minutes to each map cell from public
 * elevation data (the server never fetches terrain) and sends them here; they are checked and stored
 * with the mission. Like a consensus, it can be changed at any time before the person is found: the map
 * is recomputed from the new starting map with every search, photo answer and report so far applied.
 */
/**
 * How long ago the person was last seen, for the agent; and, when the page has sent walking times over
 * the terrain, how much of the map could have been walked to in that time. An upper bound on walking:
 * it says where a person on foot cannot yet be, never where they are.
 */
function lastSeenWords(mission, now = Date.now()) {
  const at = mission?.geo?.lastSeenAt;
  if (!at || mission.found) return {};
  const min = Math.max(0, Math.round((now - Date.parse(at)) / 60000));
  const h = Math.floor(min / 60);
  const ago = h ? `${h} h ${min % 60} min` : `${min} min`;
  const tenths = mission.geo?.walk?.tenths;
  let reach = '';
  if (Array.isArray(tenths) && tenths.length) {
    // Of the ground that can be walked to at all (cells with no route are left out of both counts).
    const known = tenths.filter((t) => t != null && t >= 0);
    const inside = known.filter((t) => t / 10 <= min).length;
    const pct = known.length ? Math.round((inside / known.length) * 100) : 0;
    reach =
      pct >= 100
        ? ' On foot over this terrain, all of the map is within reach in that time.'
        : ` On foot over this terrain, about ${pct}% of the map is within reach in that time; the rest is further than a walk of ${ago}. That is a limit on walking, not where the person is.`;
  }
  return { lastSeen: `Last seen ${ago} ago (entered when the mission started).${reach}` };
}

/**
 * Move the last known point when new evidence comes in (a confirmed sighting, a phone ping, a clue).
 * The grid and its sectors stay where the mission started them, so every recorded search keeps the
 * ground it covered; the starting chances are rebuilt around the new point and every search and
 * review is reapplied on top. The point must be on the map: the map itself cannot grow. Walking
 * times were measured from the old point, so they are dropped (the page can measure them again).
 */
export async function moveLastKnownPoint(projectKey, accountId, input, via) {
  const { mission } = await load(projectKey);
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.kind !== 'live') throw new Error('The training mission has a fixed starting map. Start a real mission to move the last known point.');
  if (mission.found) throw new Error('The person has been found; the starting map can no longer change.');
  // Moving the point rebuilds the whole starting map, so it is the search manager's call.
  const refusedLkp = notInCharge(mission, accountId, 'move the last known point');
  if (refusedLkp) throw refusedLkp;
  const lat = Number(input?.lat);
  const lon = Number(input?.lon);
  if (input?.lat == null || input?.lat === '' || input?.lon == null || input?.lon === '' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Give the new last known point as latitude and longitude in decimal degrees, for example 49.3712, -122.9430.');
  }
  const why = reasonText(input?.reason, 'moving the last known point', 500);
  const scn0 = scenarioOf(mission);
  const to = { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  if (cellAt(scn0.grid, to.lat, to.lon) < 0) {
    throw new Error(`That point is outside this mission's map (${km(distanceM(scn0.lkp, to))} from the current last known point). The map cannot grow during a mission. Write the after-action report, end this mission, and start a new one around the new point.`);
  }
  // recentre: false records the new point and leaves the starting chances centred where they are
  // (the initial planning point), as search practice keeps it. The default rebuilds them round the point.
  const recentre = input?.recentre !== false;
  const movedM = distanceM(recentre ? scn0.lkp : mission.geo.lkpNow ?? scn0.lkp, to);
  // Moving the point back onto the planning point takes a later recorded point off the map.
  const withdraw = recentre && !!mission.geo.lkpNow && movedM < 1;
  if (movedM < 1 && !withdraw) throw new Error('That is where the last known point already is.');
  const at = new Date().toISOString();
  let hadWalk = false;
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found) throw new Error('The person has been found; the starting map can no longer change.');
    const { walk: oldWalk, ...geo } = latest.geo;
    hadWalk = !!oldWalk;
    const from = scenarioOf(latest).lkp;
    if (withdraw) {
      const { lkpNow: gone, ...keep } = latest.geo;
      if (!gone) throw new Error('That is where the last known point already is.');
      return { mission: { ...latest, geo: keep, lkpLog: [...(latest.lkpLog ?? []), { at, by: accountId ?? null, from: gone, to, reason: why, withdrawn: true, ...(via ? { via } : {}) }].slice(-20) } };
    }
    const entry = { at, by: accountId ?? null, from: recentre ? from : latest.geo.lkpNow ?? from, to, reason: why, ...(recentre ? {} : { recentred: false }), ...(via ? { via } : {}) };
    const log = [...(latest.lkpLog ?? []), entry].slice(-20);
    // Recorded only: the map's centre, the walking times and the planners' ratings all stay as they are.
    if (!recentre) return { mission: { ...latest, geo: { ...latest.geo, lkpNow: to }, lkpLog: log } };
    const { lkpNow: _was, ...rest } = geo;
    return { mission: { ...latest, geo: { ...rest, moved: to }, lkpLog: log } };
  });
  if (!r.current) throw new Error('This mission ended while the last known point was being moved. Nothing was changed.');
  if (withdraw) return { moved: true, withdrawn: true, at, to, movedM: 0, notes: ['The later point was withdrawn. The planning point is the last known point again; nothing else on the map changed.'] };
  if (!recentre) return { moved: true, recentred: false, at, to, movedM: Math.round(movedM), bearing: bearing(mission.geo.lkpNow ?? scn0.lkp, to).word, notes: ['The starting chances stay centred on the planning point. Nothing on the map changed but the marker.'] };
  const notes = [
    'The sectors did not move, and every recorded search and review still counts where it was made.',
    ...(hadWalk ? ['Walking times were measured from the old point, so the map is back on straight-line distance until they are measured again.'] : []),
    ...(mission.geo.consensus ? ['The starting chances your planners set still apply to each sector. Set them again if the new point changes their view.'] : []),
  ];
  return { moved: true, at, to, movedM: Math.round(movedM), bearing: bearing(scn0.lkp, to).word, notes };
}

/** The lines a team needs before it leaves: who it is looking for, the hazards, the radio channel. */
/** Minutes a team may go without radio contact before the page raises it. The manager can change it. */
export const CHECK_IN = { min: 10, max: 240, def: 30 };
export const checkInMinOf = (mission) => (Number.isFinite(mission?.checkInMin) ? mission.checkInMin : CHECK_IN.def);
export const BRIEFING_FIELDS = { subject: ['subject description', 500], hazards: ['hazards', 300], radio: ['radio channel', 80] };
const briefingOf = (mission) => {
  const b = mission?.briefing;
  return b && (b.subject || b.hazards || b.radio) ? { subject: b.subject || null, hazards: b.hazards || null, radio: b.radio || null, setAt: b.setAt ?? null } : null;
};
/** Table rows for an assignment or task issue, and one spoken line for the radio. Empty when nothing is set. */
const briefingRows = (mission) => {
  const b = briefingOf(mission);
  const p = (mission?.periods ?? []).length ? periodOf(mission) : null;
  const period = p ? [['Operational period', `${p.n}${p.objectives ? `. Objectives: ${p.objectives}` : ''}`]] : [];
  if (!b) return period;
  return [...period, ...(b.subject ? [['Subject', b.subject]] : []), ...(b.hazards ? [['Hazards and safety', b.hazards]] : []), ...(b.radio ? [['Radio', b.radio]] : [])];
};
const briefingSpoken = (mission) => briefingRows(mission).map(([k, v]) => `${k}: ${endStop(v)} `).join('');

/**
 * Sets the subject description, hazards and radio channel that go on every assignment and task
 * issued from then on, and into the radio briefing. Issues already created keep what they said.
 */
export async function setBriefing(projectKey, accountId, input, via) {
  const { mission } = await load(projectKey);
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.found) throw new Error('The person has been found; no more teams are briefed.');
  const refused = notInCharge(mission, accountId, 'change the team briefing notes');
  if (refused) throw refused;
  const next = {};
  for (const [key, [label, max]] of Object.entries(BRIEFING_FIELDS)) {
    if (input?.[key] === undefined) continue; // not sent: keep what the notes say now
    const text = String(input[key] ?? '').replace(/\s+/g, ' ').trim();
    if (text.length > max) throw new Error(`Keep the ${label} to ${max} characters or fewer (it is ${text.length}).`);
    next[key] = text;
  }
  let every = null;
  if (input?.checkInMin != null && String(input.checkInMin).trim() !== '') {
    every = Number(input.checkInMin);
    if (!Number.isInteger(every) || every < CHECK_IN.min || every > CHECK_IN.max) throw new Error(`The check-in interval must be a whole number of minutes from ${CHECK_IN.min} to ${CHECK_IN.max}.`);
  }
  const at = new Date().toISOString();
  let changed = [];
  let saved = {};
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found) throw new Error('The person has been found; no more teams are briefed.');
    const was = latest.briefing ?? {};
    saved = Object.fromEntries(Object.keys(BRIEFING_FIELDS).map((k) => [k, next[k] ?? was[k] ?? '']));
    changed = Object.keys(BRIEFING_FIELDS).filter((k) => (was[k] ?? '') !== saved[k]);
    const everyChanged = every != null && every !== checkInMinOf(latest);
    if (!changed.length && !everyChanged) throw new Error('The briefing notes already say that. Nothing was changed.');
    const entry = { at, by: accountId, via: via ?? null, fields: [...changed.map((k) => (saved[k] ? k : `${k} removed`)), ...(everyChanged ? [`check-in every ${every} min`] : [])] };
    return { mission: { ...latest, ...(everyChanged ? { checkInMin: every } : {}), briefing: { ...saved, setBy: accountId, setAt: at }, briefingLog: [...(latest.briefingLog ?? []), entry].slice(-20) } };
  });
  if (!r.current) throw new Error('This mission ended while the briefing notes were being changed. Nothing was changed.');
  return { set: true, at, changed, briefing: briefingOf({ briefing: { ...saved, setAt: at } }) };
}

/** When a team out was last heard from: its last logged check-in, else when it was sent. */
const contactAtOf = (rec) => rec.contactAt ?? rec.createdAt;

/**
 * Logs that a team out was heard from (a radio check-in): a sector's team by sector name or
 * assignment issue, a route or containment task by its number. It restarts that team's check-in
 * clock and leaves a comment on its issue. It records no search result.
 */
export async function recordContact(projectKey, ref, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  const given = String(ref ?? '').trim().toUpperCase();
  const at = new Date().toISOString();
  const comment = (issueKey) =>
    jira
      .addComment(issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]), jira.adf.text(` logged a check-in with this team${viaPhrase(via) ?? ''}. Its check-in clock starts again.`))])
      .catch(softJira('check-in comment'));
  // Check-ins are kept with the mission (the newest MAX_CHECK_INS), so the decision log and the report show them.
  const withCheckIn = (m, who, issueKey) => [...(m.contactLog ?? []), { at, by: accountId ?? null, who, issueKey: issueKey ?? null, ...(via ? { via } : {}) }].slice(-MAX_CHECK_INS);
  const task = /^T-\d+$/.test(given) ? (mission.tasks ?? []).find((t) => t.id === given) : null;
  if (/^T-\d+$/.test(given)) {
    if (!task) throw new Error(`There is no task ${given} on this mission.`);
    if (task.closedAt) throw new Error(`Task ${given} has ended, so there is no team to check in with.`);
    const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
      const i = (latest.tasks ?? []).findIndex((t) => t.id === given && !t.closedAt);
      if (i < 0) return { skip: true };
      const tasks = [...latest.tasks];
      tasks[i] = { ...tasks[i], contactAt: at, contactBy: accountId ?? null };
      return { mission: { ...latest, tasks, contactLog: withCheckIn(latest, `the team on task ${given}`, tasks[i].issueKey) } };
    });
    if (!r.current) throw new Error(NO_MISSION);
    if (r.skip) throw new Error(`Task ${given} has ended, so there is no team to check in with.`);
    await comment(task.issueKey);
    return { logged: true, at, task: given, issueKey: task.issueKey };
  }
  const { issueKey, sector } = await resolveAssignment(projectKey, ref);
  const w = await inMission(projectKey, missionIdOf(mission), async (m) => {
    const latest = await kvs.get(asgKey(projectKey, sector));
    if (!isTeamOut(latest) || latest.issueKey !== issueKey) return { skip: true };
    if (latest.returnedAt) return { refuse: `The team for sector ${sector} is back. Record how thoroughly they searched instead.` };
    await kvs.set(asgKey(projectKey, sector), { ...latest, contactAt: at, contactBy: accountId ?? null });
    return { mission: { ...m, contactLog: withCheckIn(m, `the team in ${sector}`, issueKey) } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (w.skip) throw new Error(`No team is out on sector ${sector} any more. Refresh to see what was recorded.`);
  if (w.refuse) throw new Error(w.refuse);
  await comment(issueKey);
  return { logged: true, at, sector, issueKey };
}

/**
 * Operational periods: a long search is run in periods (a shift, a day), each with its own objectives.
 * Period 1 starts with the mission; the search manager starts each later one. The current period and
 * its objectives go on every assignment and task issued in it, and each start is in the decision log.
 */
export const MAX_PERIODS = 30;
/** Check-ins kept with the mission; each also stays as a comment on the team's issue. */
export const MAX_CHECK_INS = 200;
export const periodOf = (mission) => {
  const list = mission?.periods ?? [];
  const last = list[list.length - 1];
  return { n: list.length + 1, startedAt: last?.at ?? mission?.startedAt ?? null, objectives: last?.objectives || null };
};
export async function startPeriod(projectKey, accountId, input, via) {
  const { mission } = await load(projectKey);
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.found) throw new Error('The person has been found; there is no new operational period to start.');
  const refused = notInCharge(mission, accountId, 'start a new operational period');
  if (refused) throw refused;
  const objectives = String(input?.objectives ?? '').replace(/\s+/g, ' ').trim();
  if (objectives.length > 300) throw new Error(`Keep the objectives to 300 characters or fewer (${objectives.length} given).`);
  const at = new Date().toISOString();
  let n = 0;
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found) throw new Error('The person has been found; there is no new operational period to start.');
    const list = latest.periods ?? [];
    if (list.length + 1 >= MAX_PERIODS) throw new Error(`This mission is in operational period ${MAX_PERIODS}, the most it keeps.`);
    n = list.length + 2;
    return { mission: { ...latest, periods: [...list, { at, by: accountId ?? null, objectives, ...(via ? { via } : {}) }] } };
  });
  if (!r.current) throw new Error('This mission ended while the operational period was being started. Nothing was changed.');
  return { started: true, at, period: n, objectives: objectives || null };
}

/** Free-text entries a mission keeps in its log: radio traffic, a phone call, anything worth a time stamp. */
export const MAX_LOG_NOTES = 100;
export async function addLogNote(projectKey, text, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  const note = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (note.length < 3) throw new Error('Write the log entry (a few words are enough).');
  if (note.length > 300) throw new Error(`Keep a log entry to 300 characters or fewer (${note.length} given).`);
  const at = new Date().toISOString();
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if ((latest.notes ?? []).length >= MAX_LOG_NOTES) return { full: true };
    return { mission: { ...latest, notes: [...(latest.notes ?? []), { at, by: accountId ?? null, text: note, ...(via ? { via } : {}) }] } };
  });
  if (!r.current) throw new Error(NO_MISSION);
  if (r.full) throw new Error(`This mission holds ${MAX_LOG_NOTES} free-text log entries, the most it keeps. Write the after-action report to put them on a Jira issue, and add further notes as comments there.`);
  return { added: true, at, text: note };
}

export async function setTravelBasis(projectKey, accountId, input) {
  const { mission } = await load(projectKey);
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.kind !== 'live') throw new Error('The training mission has a fixed starting map. Start a real mission to use walking time.');
  if (mission.found) throw new Error('The person has been found; the starting map can no longer change.');
  const off = input?.off === true;
  const scn0 = scenarioOf(mission);
  const grid = scn0.grid;
  const walk = off ? null : validateWalk(input, grid.rows * grid.cols, cellDistancesM(scn0), grid.cellM);
  const at = new Date().toISOString();
  const r = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found) throw new Error('The person has been found; the starting map can no longer change.');
    const { walk: _old, ...geo } = latest.geo;
    const history = [...(latest.travelLog ?? []), { at, by: accountId, basis: off ? 'distance' : 'walk' }].slice(-20);
    return { mission: { ...latest, geo: off ? geo : { ...geo, walk: { tenths: walk.tenths, setBy: accountId, setAt: at } }, travelLog: history } };
  });
  if (!r.current) throw new Error('This mission ended while the starting map was being changed. Nothing was changed.');
  return { set: true, at, basis: off ? 'distance' : 'walk' };
}

/** How long a claim on a sweep wave lasts. Longer than creating one wave's issues takes. */
const WAVE_CLAIM_MS = 40000;
/**
 * The sweep runs on the server's clock: wave 1 is released when the mission starts and wave n+1 is
 * due WAVE_SPACING_MS × n after the start (the same spacing the mission page used to pace it).
 */
export const WAVE_SPACING_MS = 2200;
/**
 * A read that finds several overdue waves releases them in order, but starts no new wave after this
 * long, so the read itself finishes within about 15 seconds. The rest wait for the next read.
 */
const RELEASE_START_CUTOFF_MS = 10000;

/**
 * How many sweep waves count as flown for reading: those released (issues created) and those whose
 * time has passed. Pure, writes nothing. None after the person is found: the sweep stopped then.
 */
export function wavesVisible(mission, totalWaves, now = Date.now()) {
  const released = mission?.wavesReleased ?? 0;
  if (!mission || mission.found) return released;
  return Math.max(released, wavesDue(mission, totalWaves, now));
}

/** How many waves should have been released by `now`, from the mission's start time. */
export function wavesDue(mission, totalWaves, now = Date.now()) {
  const start = Date.parse(mission?.startedAt);
  if (!totalWaves || !Number.isFinite(start)) return 0;
  return Math.min(totalWaves, 1 + Math.max(0, Math.floor((now - start) / WAVE_SPACING_MS)));
}

/**
 * Release every sweep wave that is due by now, oldest first. Called on every read; a no-op for live
 * missions, finished sweeps, and once the person is found. Another reader already creating a wave
 * holds its claim: this read then stops and shows what exists. Failures are logged, never thrown, so
 * a Jira hiccup does not break the read (the wave is retried on the next one).
 */
async function releaseDueWaves(projectKey) {
  const began = Date.now();
  try {
    for (;;) {
      const mission = await kvs.get(missionKey(projectKey));
      if (!mission || mission.found) return;
      const total = scenarioOf(mission).waves.length;
      if (mission.wavesReleased >= wavesDue(mission, total)) return;
      if (Date.now() - began > RELEASE_START_CUTOFF_MS) return;
      const r = await releaseNextWave(projectKey);
      if (r.waiting || r.done) return;
    }
  } catch (e) {
    console.warn(`sweep wave release failed for ${projectKey}: ${e.message}`);
  }
}

/** Release the next drone sweep wave: its coverage goes on the map and its detections become issues. */
export async function releaseNextWave(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  const scn = scenarioOf(mission);
  // Once the person is found the sweep stops: no more waves, no more detection issues.
  if (mission.found || mission.wavesReleased >= scn.waves.length) return { done: true, wavesReleased: mission.wavesReleased };
  const wave = scn.waves[mission.wavesReleased];
  // Every read can release a due wave (see releaseDueWaves), so several may try at once. A releaser
  // claims the wave in a record of its own (never by rewriting the mission record, which other writes
  // share). The claim is created only if no live claim exists, checked by the storage itself, so
  // another releaser waits instead of creating the same issues again. A claim left on an earlier wave
  // does not count.
  const waveClaim = `${missionKey(projectKey)}:waveclaim`;
  const token = await takeClaim(waveClaim, WAVE_CLAIM_MS, { wave: wave.wave }, (held) => held.wave === wave.wave && Date.now() - Date.parse(held.at) < WAVE_CLAIM_MS);
  if (!token) return { done: false, wavesReleased: mission.wavesReleased, waiting: true };
  try {
    // Another releaser may have finished this wave between our read and the claim.
    const now = await kvs.get(missionKey(projectKey));
    if (!isCurrent(now, missionIdOf(mission))) return { done: true, wavesReleased: mission.wavesReleased, created: [] };
    if (now.found || now.wavesReleased !== mission.wavesReleased) return { done: !!now.found || now.wavesReleased >= scn.waves.length, wavesReleased: now.wavesReleased, created: [] };
    const created = [];
    // Three at a time keeps well inside the resolver time limit and Jira's rate limits.
    for (let i = 0; i < wave.detections.length; i += 3) {
      const batch = wave.detections.slice(i, i + 3);
      // Every issue of the batch finishes (or is cleaned up) before a failure is passed on.
      const done = await Promise.allSettled(batch.map((id) => createDetectionIssue(projectKey, mission, id, wave.wave)));
      const failed = done.find((x) => x.status === 'rejected');
      if (failed) throw failed.reason;
      created.push(...done.map((x) => x.value));
    }
    // Advance the counter only once the issues exist, under the mission lock on the latest copy of the
    // record (a field report or Person found may have been recorded meanwhile; stickyMerge keeps
    // them). If a batch failed above, the same wave is retried next time and detections that already
    // have an issue are skipped. A mission reset or ended meanwhile is not brought back.
    const r = await inMission(projectKey, missionIdOf(mission), (latest) => {
      const { releasing, ...rest } = latest;
      return { mission: { ...rest, wavesReleased: Math.max(latest.wavesReleased, mission.wavesReleased + 1) } };
    });
    if (!r.current) return { done: true, wavesReleased: mission.wavesReleased, created };
    return { done: r.mission.wavesReleased >= scn.waves.length, wavesReleased: r.mission.wavesReleased, created };
  } finally {
    await dropClaim(waveClaim, token);
  }
}

const kindLabel = (mission) => (mission.kind === 'live' ? LABEL_LIVE : LABEL_TRAINING);

async function createDetectionIssue(projectKey, mission, id, waveNumber) {
  const { issueTypeId } = mission;
  const existing = await kvs.get(detKey(projectKey, id));
  if (existing?.issueKey) return existing.issueKey; // already created by an earlier or parallel run
  const d = trainingDetections.get(id);
  const conf = Math.round(d.confidence * 100);
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId,
    summary: `Detection ${d.id}: possible person, ${conf}% confidence, sector ${d.sector}`,
    labels: [LABEL, LABEL_TRAINING, LABEL_DETECTION],
    properties: { [PROPERTY]: propFor(mission, { kind: 'detection', id: d.id, sector: d.sector, mission: 'training' }) },
    description: {
      type: 'doc',
      version: 1,
      content: [
        jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Real HERIDAL photo on a simulated flight path; no real search.')),
        jira.adf.p(
          jira.adf.text(
            `The drone detector flagged a possible person in sweep wave ${waveNumber}, photo ${d.frame}, ` +
              `at ${d.lat.toFixed(5)}, ${d.lon.toFixed(5)} (sector ${d.sector}), with ${conf}% confidence.`,
          ),
        ),
        jira.adf.p(jira.adf.text('Open the Sightline panel on this issue (View app actions → Sightline) to confirm, dismiss, or mark it unsure.')),
      ],
    },
  });
  const recorded = await recordNewIssue(projectKey, mission, issueKey, async () => {
    // A parallel run may have created and recorded the same detection meanwhile: keep the first.
    const now = await kvs.get(detKey(projectKey, id));
    if (now?.issueKey && now.issueKey !== issueKey) return { duplicateOf: now.issueKey };
    await kvs.set(detKey(projectKey, id), { ...(now ?? {}), issueKey });
    return {};
  });
  if (recorded.duplicateOf) {
    // The app made this issue a moment ago and recorded it nowhere: remove the duplicate.
    await jira.deleteIssue(issueKey).catch((e) => console.warn(`duplicate ${issueKey} not deleted: ${e.message}`));
    return recorded.duplicateOf;
  }
  try {
    await jira.attachJpeg(issueKey, `${d.id}-${d.frame}.jpg`, d.crop);
  } catch (e) {
    // The panel shows the crop from the app bundle, so a failed attachment is not fatal.
    console.warn(`attachment failed for ${issueKey}: ${e.message}`);
  }
  return issueKey;
}

/** A searcher or member of the public reports a sighting or a clue at a location. */
/**
 * The middle of a sector named in words (any letter case), for a report that gives the sector and no
 * exact position. On a segment mission it is the segment's own middle point, which lies inside it.
 */
export async function sectorMiddle(projectKey, sectorText) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  const scn = scenarioOf(mission);
  const layout = layoutOf(scn);
  const want = String(sectorText ?? '').trim().toLowerCase();
  const sector = sectorLabels(layout).find((l) => l.toLowerCase() === want);
  if (!sector) throw new Error(`"${String(sectorText ?? '').trim().slice(0, 40)}" is not a sector on this map. Sectors are ${sectorNamesText(layout)}.`);
  const c = sectorCentre(scn.grid, layout, sector);
  return { sector, lat: c.lat, lon: c.lon };
}

/** At most 80 characters, cut at a word and marked when cut. */
function shortTitle(text) {
  // One line (a Jira title takes no line breaks), cut by whole characters so an emoji is never split.
  const chars = Array.from(String(text).replace(/\s+/g, ' ').trim());
  const s = chars.join('');
  if (chars.length <= 80) return s;
  const cut = chars.slice(0, 79).join('');
  const at = cut.lastIndexOf(' ');
  return `${(at > 40 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '')}…`;
}

export async function reportSighting(projectKey, accountId, { kind, lat, lon, note, title }, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (mission.found) throw new Error(FOUND_MESSAGE);
  const scn = scenarioOf(mission);
  const k = kind === 'clue' ? 'clue' : 'sighting';
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) throw new Error('Give the location as latitude and longitude numbers.');
  const cell = cellAt(scn.grid, la, lo);
  if (cell < 0) throw new Error('That location is outside the mapped search area.');
  const text = String(note ?? '').trim();
  if (text.length < 3 || text.length > 500) throw new Error('Describe what was seen or found in 3 to 500 characters.');
  const sector = sectorAtPoint(scn, la, lo);
  if (!sector) throw new Error(`That location is not inside any search segment. Segments are ${sectorNamesText(layoutOf(scn))}.`);

  // Allocate the next report id: its record is created only if the id is free, checked by the
  // storage itself, so two reports filed at once never share an id. It is listed on the mission
  // record (how reads find it) once its issue exists.
  const at = new Date().toISOString();
  const report = { kind: k, lat: la, lon: lo, sector, note: text, reportedBy: accountId, reportedAt: at, ...(via ? { via } : {}) };
  const id = await claimNextId(projectKey, mission, 'R', (mission.reportIds?.length ?? 0) + 1, { report });
  const fromLkp = `${km(distanceM(scn.lkp, report))} ${bearing(scn.lkp, report).word} of the ${scn.lkpWord ?? 'last known point'}`;
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId: mission.issueTypeId,
    // The issue title carries what was seen, never a note about where the report was placed.
    summary: `Report ${id}: ${k} in sector ${sector}: ${shortTitle(String(title ?? '').trim() || text)}`,
    labels: [LABEL, kindLabel(mission), LABEL_REPORT],
    properties: { [PROPERTY]: propFor(mission, { kind: 'report', id, sector, mission: mission.kind }) },
    description: {
      type: 'doc',
      version: 1,
      content: [
        ...(mission.kind === 'training' ? [jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Practice report, no real search.'))] : []),
        jira.adf.p(jira.adf.strong(k === 'clue' ? 'Clue reported: ' : 'Sighting reported: '), jira.adf.text(text)),
        jira.adf.p(jira.adf.text(`Location ${la.toFixed(5)}, ${lo.toFixed(5)}, sector ${sector}, ${fromLkp}.`)),
        jira.adf.p(jira.adf.text('Reported by '), accountId ? jira.adf.mention(accountId) : jira.adf.text('a team member'), jira.adf.text('. Open the Sightline panel on this issue (View app actions → Sightline), or the mission page, to mark it credible, not credible, or unsure.')),
      ],
    },
  }).catch(async (e) => {
    await kvs.delete(detKey(projectKey, id)); // no issue, so no report: free the id
    throw e;
  });
  await recordNewIssue(projectKey, mission, issueKey, async (latest) => {
    await kvs.set(detKey(projectKey, id), { report, issueKey });
    return { mission: { ...latest, reportIds: [...new Set([...(latest.reportIds ?? []), id])] } };
  }).catch(async (e) => {
    await kvs.delete(detKey(projectKey, id)).catch(() => {});
    throw e;
  });
  return { id, issueKey, sector };
}

/**
 * Claim the next free report or import id (R-03, I-12), starting from number `n`, by creating its
 * record with `value`. The record is created only if the id is free (checked by the storage itself)
 * and only while the mission is running, so an id is never handed out twice and a reset mission
 * gets no new records.
 */
async function claimNextId(projectKey, mission, prefix, n, value) {
  return withMissionLock(projectKey, async () => {
    if (!isCurrent(await kvs.get(missionKey(projectKey)), missionIdOf(mission))) throw new Error(NO_MISSION);
    for (let i = n; ; i += 1) {
      const id = `${prefix}-${String(i).padStart(2, '0')}`;
      if (await claimKey(detKey(projectKey, id), value)) return id;
    }
  });
}

const MAX_IMPORT = 50;


/**
 * Parse detections pasted from any detector: CSV with lat, lon, confidence and an optional note
 * (a header row is optional), or a JSON array of objects with those fields. Confidence may be 0-1
 * or a percentage. Returns rows and the lines that could not be read.
 */
export function parseDetections(text) {
  const src = String(text ?? '').trim();
  if (!src) throw new Error('Paste detections first: one per line as lat, lon, confidence, note.');
  let raw = [];
  if (src.startsWith('[') || src.startsWith('{')) {
    let data;
    try {
      data = JSON.parse(src);
    } catch {
      throw new Error('That looks like JSON but it does not parse.');
    }
    const list = Array.isArray(data) ? data : data.detections;
    if (!Array.isArray(list)) throw new Error('JSON must be an array of detections, or an object with a "detections" array.');
    raw = list.map((d, i) => ({ line: i + 1, lat: d.lat ?? d.latitude, lon: d.lon ?? d.lng ?? d.longitude, confidence: d.confidence ?? d.conf ?? d.score, note: d.note ?? d.label ?? d.url ?? '' }));
  } else {
    raw = src
      .split(/\r?\n/)
      .map((l, i) => ({ l: l.trim(), i }))
      .filter(({ l }) => l && !l.startsWith('#'))
      .filter(({ l }, k) => !(k === 0 && /[a-z]/i.test(l.split(/[,;\t]/)[0])))
      .map(({ l, i }) => {
        const [lat, lon, confidence, ...rest] = l.split(/[,;\t]/).map((x) => x.trim());
        return { line: i + 1, lat, lon, confidence, note: rest.join(', ') };
      });
  }
  // Only a header row, a comment or plain text: say so instead of reporting "created 0".
  if (!raw.length) throw new Error('No detections found in that text. Paste one per line as lat, lon, confidence, note.');
  const rows = [];
  const skipped = [];
  for (const r of raw) {
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    let conf = r.confidence === undefined || r.confidence === '' ? null : Number(String(r.confidence).replace('%', ''));
    if (conf !== null && conf > 1) conf /= 100;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      skipped.push({ line: r.line, reason: 'latitude and longitude must be numbers' });
      continue;
    }
    if (conf !== null && !(conf >= 0 && conf <= 1)) {
      skipped.push({ line: r.line, reason: 'confidence must be between 0 and 1, or a percentage' });
      continue;
    }
    rows.push({ line: r.line, lat, lon, confidence: conf, note: String(r.note ?? '').slice(0, 300) });
  }
  return { rows, skipped };
}

/**
 * Import detections from any detector into a real mission. Each becomes a detection issue that a
 * person reviews like a drone detection; dismissing one removes it from the queue and gives no search credit (the app has a point, not a photo footprint).
 */
export async function importDetections(projectKey, accountId, text) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (mission.found) throw new Error(FOUND_MESSAGE);
  if (mission.kind !== 'live') throw new Error('The training mission has its own detections. Start a real mission to import a detector\'s output.');
  const scn = scenarioOf(mission);
  const { rows, skipped } = parseDetections(text);
  if (rows.length > MAX_IMPORT) throw new Error(`Import at most ${MAX_IMPORT} detections at a time; this has ${rows.length}.`);
  const inside = [];
  for (const r of rows) {
    const cell = cellAt(scn.grid, r.lat, r.lon);
    const sector = cell < 0 ? null : sectorAtPoint(scn, r.lat, r.lon);
    if (cell < 0) skipped.push({ line: r.line, reason: 'outside the mapped search area' });
    else if (!sector) skipped.push({ line: r.line, reason: 'not inside any search segment' });
    else inside.push({ ...r, cell, sector });
  }
  const started = Date.now();
  const created = [];
  let n = (mission.importIds?.length ?? 0) + 1;
  for (const r of inside) {
    if (Date.now() - started > 17000) {
      skipped.push({ line: r.line, reason: 'Sightline ran out of time before this one. Import the rest again.' });
      continue;
    }
    const at = new Date().toISOString();
    const imported = { lat: r.lat, lon: r.lon, confidence: r.confidence, note: r.note || null, sector: r.sector, cells: [r.cell], importedBy: accountId, importedAt: at };
    // The id's record is created only if the id is free (see claimNextId).
    const id = await claimNextId(projectKey, mission, 'I', n, { imported });
    n = Number(id.slice(2)) + 1;
    const conf = r.confidence == null ? 'confidence not given' : `${Math.round(r.confidence * 100)}% confidence`;
    const fromLkp = `${km(distanceM(scn.lkp, r))} ${bearing(scn.lkp, r).word} of the ${scn.lkpWord ?? 'last known point'}`;
    try {
      const issueKey = await jira.createIssue({
        projectKey,
        issueTypeId: mission.issueTypeId,
        summary: `Detection ${id}: possible person, ${conf}, sector ${r.sector}`,
        labels: [LABEL, LABEL_LIVE, LABEL_DETECTION],
        properties: { [PROPERTY]: propFor(mission, { kind: 'detection', id, sector: r.sector, mission: 'live' }) },
        description: {
          type: 'doc',
          version: 1,
          content: [
            jira.adf.p(jira.adf.strong('Imported detection. '), jira.adf.text(`Location ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}, sector ${r.sector}, ${fromLkp}; ${conf}.`)),
            ...(r.note ? [jira.adf.p(jira.adf.strong('From the detector: '), jira.adf.text(r.note))] : []),
            jira.adf.p(jira.adf.text('Imported by '), accountId ? jira.adf.mention(accountId) : jira.adf.text('a team member'), jira.adf.text('. Review it on the Sightline mission page or in the Sightline panel: Person, Not a person, or Unsure.')),
          ],
        },
      });
      // Stored and listed on the mission record together, under the mission lock.
      await recordNewIssue(projectKey, mission, issueKey, async (latest) => {
        await kvs.set(detKey(projectKey, id), { imported, issueKey });
        return { mission: { ...latest, importIds: [...new Set([...(latest.importIds ?? []), id])] } };
      });
      created.push({ id, issueKey, sector: r.sector });
    } catch (e) {
      await kvs.delete(detKey(projectKey, id)).catch(() => {});
      skipped.push({ line: r.line, reason: `the issue could not be created: ${e.message}` });
    }
  }
  return { created, skipped };
}

/** Start the one-click sample real mission: the same startLive and importDetections as any real mission, with sample input. */
export async function startSample(projectKey, accountId) {
  const started = await startLive(projectKey, accountId, SAMPLE.form);
  const imported = await importDetections(projectKey, accountId, SAMPLE.detectionsCsv);
  return { ...started, imported };
}

/** Record a decision on a detection or report. `issueKey` must be the detection's issue. */
export async function decide(projectKey, issueKey, decision, accountId, via) {
  if (!DECISION_LABELS[decision]) throw new Error(`Unknown decision "${decision}"`);
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (prop?.kind !== 'detection' && prop?.kind !== 'report') throw new Error('This issue is not a Sightline detection or report.');
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error('This issue belongs to a mission that has ended or was reset.');
  const key = detKey(projectKey, prop.id);
  const prev = await kvs.get(key);
  // The issue must be the one the app recorded for this detection when it created it. Ids (R-01,
  // I-01, D-07) restart with every mission, and an issue property can be written by anyone who may
  // edit the issue, so the property alone never decides: an old issue, or an issue someone gave a
  // copied property, must never write over the record of the mission running now.
  if (!issueInMission(mission, prop, prev, issueKey)) {
    throw new Error(prev?.issueKey || prop.missionId !== missionIdOf(mission) ? EARLIER_MISSION_MESSAGE : `This ${prop.kind} is not part of the current mission.`);
  }
  const decisionLabels = () =>
    jira.updateLabels(
      issueKey,
      [DECISION_LABELS[decision]],
      Object.values(DECISION_LABELS).filter((l) => l !== DECISION_LABELS[decision]),
    );
  if (prev.decision === decision) {
    // Asked again for the decision already stored: put the label back in case Jira refused it the first time.
    await decisionLabels().catch(softJira('decision label'));
    return getIssueView(projectKey, issueKey);
  }
  const at = new Date().toISOString();
  // The training score counts the first Person / Not a person call: the label shows right after it,
  // so a changed call afterwards is kept on the record but cannot improve the score.
  // Read under the lock: of two people deciding at once, the first one's call is the first decision.
  let before = prev.decision ?? null;
  // The record keeps the issue key the app stored; the key given by the caller is never written.
  // Written under the mission lock, so a decision racing a Reset cannot leave a record behind.
  const w = await inMission(projectKey, missionIdOf(mission), async () => {
    const cur = await kvs.get(key);
    if (cur?.issueKey !== prev.issueKey) throw new Error(EARLIER_MISSION_MESSAGE);
    before = cur.decision ?? null;
    const firstDecision = cur.firstDecision ?? (decision === 'confirmed' || decision === 'dismissed' ? decision : undefined);
    await kvs.set(key, { ...cur, decision, decidedBy: accountId, decidedAt: at, ...(firstDecision ? { firstDecision } : {}), via: via ?? null });
  });
  if (!w.current) throw new Error('This issue belongs to a mission that has ended or was reset.');

  const det = detailOf(prop.id, prev);
  const reviewPod = Math.min(scenarioOf(mission).params.reviewPod, scenarioOf(mission).params.podCap);
  const isReport = det.source === 'report';
  const effect = {
    confirmed: isReport
      ? `Marked as a credible lead. Sector ${det.sector} moves to the top of the search recommendations.`
      : `Marked as a person. Sector ${det.sector} is flagged as a confirmed sighting for a ground team to verify and moves to the top of the recommendations; the map keeps its probability there.`,
    dismissed: isReport
      ? 'Marked as not credible. The map does not change: nobody searched the ground because of this report.'
      : det.imported
        ? 'Marked as not a person. The map does not change: this detection came from another tool as a single point, so no ground is counted as searched because of it.'
        : `Marked as not a person. The cells around it now count as reviewed at ${pct(reviewPod)} POD, and the map moves probability elsewhere.`,
    unsure: 'Marked unsure. It stays held for review: no search credit and no lead until someone decides.',
  }[decision];
  // The decision is stored: what follows keeps the Jira issue in step, and a failure there is logged.
  await Promise.all([
    decisionLabels().catch(softJira('decision label')),
    jira.addComment(issueKey, [
      jira.adf.p(
        jira.adf.strong('Sightline decision: '),
        ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
        jira.adf.text(` set ${prop.id} to ${decision}${viaPhrase(via)}.`),
      ),
      jira.adf.p(jira.adf.text(effect)),
      ...(before && before !== decision ? [jira.adf.p(jira.adf.text(`Previous decision: ${before}.`))] : []),
    ], { asApp: via === 'comment' }).catch(softJira('decision comment')),
    // The issue follows the decision through the project's own workflow where it can: decided
    // issues are done, an unsure one is still being worked on.
    jira.transitionToCategory(issueKey, decision === 'unsure' ? 'indeterminate' : 'done'),
  ]);
  return getIssueView(projectKey, issueKey);
}

/** Find a detection's issue by its id (D-07, R-02) or issue key. */
export async function resolveDetectionIssue(projectKey, ref) {
  const r = String(ref ?? '').trim().toUpperCase();
  if (new RegExp(`^${projectKey}-\\d+$`).test(r)) return r;
  let rec = await kvs.get(detKey(projectKey, r));
  // A detection from a wave flown by now whose issue is still being created: this is a write, so
  // create the due issues first, then look again.
  if (!rec?.issueKey && trainingDetections.has(r)) {
    await releaseDueWaves(projectKey);
    rec = await kvs.get(detKey(projectKey, r));
  }
  if (!rec?.issueKey) throw new Error(`No detection or report "${ref}" in this mission.`);
  return rec.issueKey;
}

const ASSIGN_CLAIM_MS = 30000;

/**
 * Assign a team to a sector. Two people (or "Assign all" and a Rovo approval) can ask for the same
 * sector at the same moment; a short claim record, created only if none exists (checked by the
 * storage itself), lets only one of them create the issue. The loser gets a plain message instead of
 * a second assignment.
 */
export async function createAssignment(projectKey, sector, accountId, via, assignee, opts = {}) {
  // The claim is on the sector as the map names it, so "B2" from the page and "sector B2" from the
  // agent race for the same claim.
  const m0 = await kvs.get(missionKey(projectKey));
  const sec = (m0 && !m0.resetting && resolveSector(layoutOf(scenarioOf(m0)), sector)) || String(sector ?? '').trim().toUpperCase();
  const claimKey = `${asgKey(projectKey, sec)}:claim`;
  const busyMsg = `Sector ${sec} is being assigned by someone else right now. Refresh to see it.`;
  const token = await takeClaim(claimKey, ASSIGN_CLAIM_MS);
  if (!token) throw new Error(busyMsg);
  try {
    return await createAssignmentClaimed(projectKey, sector, accountId, via, assignee, opts);
  } finally {
    // The claim expires on its own; a failed cleanup must not turn a created assignment into an error.
    await dropClaim(claimKey, token);
  }
}

/**
 * `opts.verify`: a verification search of a sector already searched (the plan rests on that search,
 * see stressTest): labelled sightline-verify and linked to the earlier assignment. `opts.planId`: the
 * plan this assignment belongs to (from plan-shift, plan-teams or Assign all); the plan is recorded
 * for the plan watcher (checkPlan) once the assignment exists.
 */
async function createAssignmentClaimed(projectKey, sector, accountId, via, assignee, { verify = false, planId = null } = {}) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (mission.found) throw new Error(FOUND_MESSAGE);
  if (suspendedOf(mission)) throw new Error(SUSPENDED_MESSAGE);
  const scn = scenarioOf(mission);
  const sec = resolveSector(layoutOf(scn), sector);
  if (!sec) throw noSector(sector, layoutOf(scn));
  const existing = await kvs.get(asgKey(projectKey, sec));
  if (isTeamOut(existing)) {
    throw new Error(`Sector ${sec} already has an open assignment: ${existing.issueKey}`);
  }
  const s = await snapshot(projectKey);
  // A verification search re-checks the latest recorded search of this sector.
  const verified = verify ? searchesOf(existing ?? {}).at(-1) ?? null : null;
  if (verify && !verified) throw new Error(`Sector ${sec} has no recorded search to verify, so nothing was created. Create a plain assignment instead.`);
  const r = s.ranked.find((x) => x.sector === sec);
  const poa = s.poa[sec];
  const coverage = s.coverage[sec];
  const centre = sectorCentre(scn.grid, layoutOf(scn), sec);
  // What the team should look at: this sector's detections and reports that nobody has decided yet.
  const toReview = s.detections
    .filter((d) => d.sector === sec && d.issueKey && (d.decision === 'pending' || d.decision === 'unsure'))
    .sort((a, b) => Number(a.decision !== 'pending') - Number(b.decision !== 'pending') || reviewRank(b) - reviewRank(a))
    .slice(0, MAX_LINKS);
  const confirmedHere = s.detections.filter((d) => d.sector === sec && d.decision === 'confirmed');
  const fromLkp = { distanceM: distanceM(scn.lkp, centre), bearing: bearing(scn.lkp, centre).word };
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId: mission.issueTypeId,
    summary: verified ? `Verify search of sector ${sec}` : `Search sector ${sec}${existing ? ' (again)' : ''}`,
    labels: [LABEL, kindLabel(mission), LABEL_ASSIGNMENT, ...(verified ? [LABEL_VERIFY] : [])],
    properties: { [PROPERTY]: propFor(mission, { kind: 'assignment', sector: sec, mission: mission.kind, ...(verified ? { verifies: verified.issueKey ?? null } : {}) }) },
    description: {
      type: 'doc',
      version: 1,
      content: [
        ...(mission.kind === 'training' ? [jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Practice assignment, no real search.'))] : []),
        jira.adf.p(jira.adf.strong(`Search sector ${sec}. `), jira.adf.text(`Centre ${centre.lat.toFixed(5)}, ${centre.lon.toFixed(5)}; about ${sectorAreaKm2(scn.grid, layoutOf(scn), sec).toFixed(2)} km².`)),
        ...(verified
          ? [jira.adf.p(jira.adf.strong('Verification search. '), jira.adf.text(`The plan rests on the earlier search of ${sec}${verified.issueKey ? ` (${verified.issueKey})` : ''}, recorded at ${pct(verified.pod)} POD. Search it again and record your own POD, so the plan does not lean on one report.`))]
          : []),
        jira.adf.p(jira.adf.text(r ? reasonFor(r) : `When assigned: ${pct(poa)} chance the person is in sector ${sec}; searched so far to ${pct(coverage)} POD.`)),
        jira.adf.p(jira.adf.text('When the team is back, open the Sightline panel on this issue (View app actions → Sightline) and record how thoroughly they searched (POD). If they found the person, call it in and mark the person found on the Sightline mission page.')),
        // The fields of a field team's assignment briefing (as on an ICS 204 assignment list), so the
        // issue can be read out over the radio or printed for the team.
        ADF.heading(3, 'Team briefing (ICS 204 fields)'),
        ADF.table(
          ['Field', 'Value'],
          [
            ['Division / sector', `${sec}: centre ${centre.lat.toFixed(5)}, ${centre.lon.toFixed(5)}, about ${Math.round(fromLkp.distanceM)} m ${fromLkp.bearing} of the ${scn.lkpWord ?? 'last known point'}`],
            ['Area', `about ${sectorAreaKm2(scn.grid, layoutOf(scn), sec).toFixed(2)} km²${isSegmentLayout(layoutOf(scn)) ? ` (about ${Math.round(sectorAreaKm2(scn.grid, layoutOf(scn), sec) * 247.105)} acres), the segment as drawn in the CalTopo or SARTopo file` : ''}`],
            ['Work assignment', `Search sector ${sec} for the missing person${toReview.length ? `. Check the ${toReview.length} undecided detection${toReview.length > 1 ? 's' : ''} and report${toReview.length > 1 ? 's' : ''} linked to this issue first` : ''}.`],
            ...briefingRows(mission),
            ['Probability when assigned', `${pct(poa)} chance the person is here; searched so far to ${pct(coverage)} POD${r ? `; a team at ${pct(r.teamPod)} POD has a ${pct(r.pos)} chance of a find` : ''}`],
            ['Special instructions', confirmedHere.length ? `A confirmed sighting or credible lead is in this sector (${confirmedHere.map((d) => d.id).join(', ')}). Search it first.` : 'None from Sightline. Add the search manager\'s own instructions in a comment.'],
            ['Report back', 'Record how thoroughly the team searched (30, 50, 70 or 90% POD) in the Sightline panel on this issue, or tell the Search Coordinator in Rovo. Do not report a sector as empty: report the POD.'],
          ],
        ),
        // The debrief half of the ICS 204: what the team reports on return. Recorded with the POD.
        ADF.heading(3, 'Debrief (on return)'),
        ADF.table(
          ['Report', 'How'],
          [
            ['Completed or incomplete', 'Say whether the whole sector was searched. Incomplete: record the POD for the part they searched.'],
            ['How thoroughly searched', 'POD 30, 50, 70 or 90%.'],
            ['Clues found', 'List them with the result, and report each one with Report a sighting so it becomes its own issue.'],
            ['Areas not covered or hazards', 'Parts of the sector not searched, and any hazards for the next team.'],
          ],
        ),
      ],
    },
  });
  const at = new Date().toISOString();
  // A sector that is searched again keeps its earlier searches on the record: they still count on
  // the map and stay in the decision log.
  const earlier = existing
    ? [
        ...(existing.earlier ?? []),
        { issueKey: existing.issueKey, pod: existing.pod, ...crossCheckOf(existing), ...shareOf(existing), ...recallOf(existing), ...debriefOf(existing), ...trackOf(existing), ...teamOf(existing), searchedBy: existing.searchedBy, searchedAt: existing.searchedAt, createdBy: existing.createdBy, createdAt: existing.createdAt, ...(existing.via ? { via: existing.via } : {}), ...(existing.searchedVia ? { searchedVia: existing.searchedVia } : {}) },
      ]
    : [];
  // Stored under the mission lock, only while this mission is still running (see recordNewIssue).
  // Checked again under the lock: a find recorded while the issue was being created stops the assignment.
  let foundMeanwhile = false;
  let suspendedMeanwhile = false;
  await recordNewIssue(projectKey, mission, issueKey, async (latest) => {
    if (latest.found) {
      foundMeanwhile = true;
      return;
    }
    if (suspendedOf(latest)) {
      suspendedMeanwhile = true;
      return;
    }
    await kvs.set(asgKey(projectKey, sec), fitRecord({
      issueKey,
      status: 'open',
      createdBy: accountId,
      ...(assignee ? { assignee } : {}),
      createdAt: at,
      poaAtAssign: poa,
      ...(via ? { via } : {}),
      ...(earlier.length ? { earlier } : {}),
    }));
  });
  if (foundMeanwhile) {
    await jira.deleteIssue(issueKey).catch((e) => console.warn(`could not delete ${issueKey} after the find: ${e.message}`));
    throw new Error(FOUND_MESSAGE);
  }
  if (suspendedMeanwhile) {
    await jira.deleteIssue(issueKey).catch((e) => console.warn(`could not delete ${issueKey} after the search was suspended: ${e.message}`));
    throw new Error(SUSPENDED_MESSAGE);
  }
  const [, assigned, , ...linked] = await Promise.all([
    jira.addComment(issueKey, [
      jira.adf.p(
        jira.adf.strong('Sightline: '),
        ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
        jira.adf.text(via === 'rovo' ? ` asked the Search Coordinator (Rovo) to assign sector ${sec} and approved it in Rovo.` : ` assigned sector ${sec}${viaPhrase(via)}.`),
      ),
    ], { asApp: via === 'comment' }).catch(softJira('assignment comment')), // from a comment trigger there is no user to post as
    // Best effort, in the project's own workflow: the issue belongs to whoever sent the team, is in
    // progress while the team is out, and is linked to what is waiting for review in its sector.
    jira.assign(issueKey, assignee || accountId),
    jira.transitionToCategory(issueKey, 'indeterminate'),
    ...toReview.map((d) => jira.link(issueKey, d.issueKey)),
    ...(verified?.issueKey ? [jira.link(issueKey, verified.issueKey)] : []),
  ]);
  // The plan this write belongs to, for the plan watcher. Best effort: the assignment exists either way.
  let plan = null;
  if (planId) plan = await recordPlanWrite(projectKey, planId, sec, issueKey, accountId, s).catch((e) => (console.warn(`plan not recorded: ${e?.message ?? e}`), null));
  return {
    issueKey,
    sector: sec,
    assignedTo: assigned ? assignee || accountId : null,
    linked: toReview.filter((_, i) => linked[i]).map((d) => d.issueKey),
    ...(verified ? { verifies: verified.issueKey ?? null } : {}),
    ...(plan ? { planRecorded: plan.id } : {}),
  };
}

/**
 * Create the assignments of a plan, one sector after another. A sector that cannot be assigned (it
 * already has a team out, or it is not a sector) is skipped with the reason; the rest still go ahead.
 */
export async function assignPlan(projectKey, sectors, accountId, via, { planId = null } = {}) {
  if (!Array.isArray(sectors) || sectors.length === 0) throw new Error('Choose at least one sector to assign.');
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (mission.found) throw new Error(FOUND_MESSAGE);
  // Each name as the mission spells it (any case); a name that is no sector is kept as typed and skipped below.
  const L = layoutOf(scenarioOf(mission));
  const wanted = [...new Set(sectors.map((x) => String(x ?? '').trim()).filter(Boolean).map((x) => resolveSector(L, x) ?? x.toUpperCase()))];
  if (wanted.length > MAX_PLAN_TEAMS) throw new Error(`A plan can assign at most ${MAX_PLAN_TEAMS} sectors at once.`);
  const started = Date.now();
  const created = [];
  const skipped = [];
  // The plan these writes make, for the plan watcher: the one given, or these sectors in this order
  // with their chance of a find on the map as it is now.
  const id = (planId && decodePlanId(planId) ? planId : null) ?? (await planIdFor(projectKey, wanted).catch(() => null));
  for (const sector of wanted) {
    // Each assignment makes several Jira calls. Stop starting new ones in good time before the
    // function's time limit, so the ones already made are always reported back.
    if (Date.now() - started > 17000) {
      skipped.push({ sector, reason: 'Sightline ran out of time before creating this one. Assign it again.' });
      continue;
    }
    try {
      const r = await createAssignment(projectKey, sector, accountId, via, undefined, { planId: id });
      created.push({ sector: r.sector, issueKey: r.issueKey });
    } catch (e) {
      skipped.push({ sector, reason: e.message ?? String(e) });
    }
  }
  // Remember the first time several teams were planned at once, so the page's Quick start can show
  // the step as done after a reload. Written onto the latest copy of this mission's record.
  if (created.length >= 2) {
    await inMission(projectKey, missionIdOf(mission), (latest) => (latest.plannedAt ? null : { mission: { ...latest, plannedAt: new Date().toISOString() } }));
  }
  return { created, skipped };
}

/**
 * Record that the person has been found, which ends the search. Give the detection or field report
 * that led to them (its id, or its issue key), or the sector they were found in.
 * The first call wins: calling it again returns what was recorded and changes nothing.
 */
/**
 * Withdraw a find: the report that the person was found turned out to be wrong, so the search goes
 * on. Only the person who started a real mission may do it (as with ending it). The withdrawn find
 * stays on the record (reopenLog); teams recalled after it stay recalled and can be sent again.
 */
export async function reopenSearch(projectKey, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  if (!mission.found) throw new Error('The person is not marked as found, so there is no find to withdraw.');
  const refused = notInCharge(mission, accountId, 'withdraw the find and reopen the search');
  if (refused) throw refused;
  const at = new Date().toISOString();
  let was = null;
  await withMissionLock(projectKey, async () => {
    const latest = await kvs.get(missionKey(projectKey));
    if (!isCurrent(latest, missionIdOf(mission)) || !latest.found) return;
    const { found, ...rest } = latest;
    was = found;
    // Written directly: stickyMerge keeps `found` for every other writer, and this is the one that removes it.
    await kvs.set(missionKey(projectKey), { ...rest, reopenLog: [...(latest.reopenLog ?? []), { at, by: accountId ?? null, sector: found.sector, foundAt: found.at, foundBy: found.by ?? null, ...(found.via ? { foundVia: found.via } : {}) }].slice(-20) });
  });
  if (!was) throw new Error('The person is not marked as found, so there is no find to withdraw.');
  if (was.issueKey) {
    await jira
      .addComment(was.issueKey, [
        jira.adf.p(
          jira.adf.strong('Sightline: find withdrawn. '),
          ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
          jira.adf.text(' withdrew the report that the person was found here. The search is open again.'),
        ),
      ])
      .catch(softJira('find withdrawn comment'));
  }
  return { reopened: true, withdrawn: { sector: was.sector, at: was.at } };
}

/** The person's condition when found, as it is recorded (optional). */
export const FOUND_CONDITIONS = { well: 'Alive and well', injured: 'Injured or ill', deceased: 'Deceased' };
/** "Position 49.37120, -122.94410 (UTM 10U 503712 5469345). Condition: Injured or ill." for a find, or "". */
export const foundDetailText = (f) =>
  [f?.position ? `Position ${f.position.lat.toFixed(5)}, ${f.position.lon.toFixed(5)}${utmText(f.position.lat, f.position.lon) ? ` (UTM ${utmText(f.position.lat, f.position.lon)})` : ''}.` : '', f?.condition ? `Condition: ${FOUND_CONDITIONS[f.condition]}.` : '']
    .filter(Boolean)
    .join(' ');

export async function markFound(projectKey, { detectionId, sector, note, lat, lon, condition } = {}, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (mission.found) return mission.found;
  const scn = scenarioOf(mission);
  const text = String(note ?? '').trim();
  if (text.length > 500) throw new Error('Keep the note to 500 characters or fewer.');
  // Optional: where exactly the person was found, and their condition. Both go on the record.
  const cond = condition == null || condition === '' ? null : String(condition).trim().toLowerCase();
  if (cond && !FOUND_CONDITIONS[cond]) throw new Error('Condition must be one of: well, injured, deceased. Leave it out when it is not known.');
  const hasPos = !(lat == null || lat === '') || !(lon == null || lon === '');
  let position = null;
  if (hasPos) {
    const la = Number(lat);
    const lo = Number(lon);
    if (lat == null || lat === '' || lon == null || lon === '' || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
      throw new Error('Give the position of the find as latitude and longitude in decimal degrees, or leave both empty.');
    }
    position = { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 };
    // A person can be found just off the map, but not a country away: that is a mistyped number,
    // and a find cannot be corrected without withdrawing it.
    const scnF = scenarioOf(mission);
    const far = distanceM(scnF.lkp, position);
    const limit = scnF.grid.cols * scnF.grid.cellM + 5000;
    if (far > limit) {
      throw new Error(`That position is ${Math.round(far / 1000)} km from the last known point, far outside the search map, so nothing was recorded. Check the numbers, or leave the position empty and describe the place in the note.`);
    }
  }
  const ref = String(detectionId ?? '').trim().toUpperCase();
  const secRaw = String(sector ?? '').trim();
  let found;
  if (ref) {
    let id = ref;
    if (new RegExp(`^${projectKey}-\\d+$`).test(ref)) {
      const prop = await jira.getIssueProperty(ref, PROPERTY);
      if (prop?.kind !== 'detection' && prop?.kind !== 'report') throw new Error(`${ref} is not a Sightline detection or report.`);
      if (!issueInMission(mission, prop, await kvs.get(detKey(projectKey, prop.id)), ref)) throw new Error(EARLIER_MISSION_MESSAGE);
      id = prop.id;
    }
    const rec = await kvs.get(detKey(projectKey, id));
    const det = rec ? detailOf(id, rec) : null;
    if (!det) throw new Error(`No detection or report "${detectionId}" in this mission.`);
    found = { sector: det.sector, detectionId: id, issueKey: rec.issueKey ?? null };
  } else if (secRaw) {
    const secIn = resolveSector(layoutOf(scn), secRaw);
    if (!secIn) throw noSector(sector, layoutOf(scn));
    found = { sector: secIn, detectionId: null, issueKey: null };
  } else {
    throw new Error('Say where the person was found: pick the detection or report that led to them, or the sector.');
  }
  found = { at: new Date().toISOString(), by: accountId ?? null, ...found, note: text || null, ...(position ? { position } : {}), ...(cond ? { condition: cond } : {}), ...(via ? { via } : {}) };
  // Written under the mission lock onto the latest copy of the record (a field report or a sweep wave
  // may have updated it). The first call wins; no later write can drop it (see stickyMerge).
  let first = null;
  const w = await inMission(projectKey, missionIdOf(mission), (latest) => {
    if (latest.found) {
      first = latest.found;
      return null;
    }
    return { mission: { ...latest, found } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (first) return first;
  if (found.issueKey) {
    // The mission record is the source of truth; the comment is the trace on the issue.
    await jira
      .addComment(found.issueKey, [
        jira.adf.p(
          jira.adf.strong('Sightline: person found. '),
          ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
          jira.adf.text(
            ` marked the person as found in sector ${found.sector} from ${found.detectionId}${viaPhrase(via)} at ${new Date(found.at).toUTCString()}. The search has ended.`,
          ),
        ),
        ...(foundDetailText(found) ? [jira.adf.p(jira.adf.text(foundDetailText(found)))] : []),
        ...(found.note ? [jira.adf.p(jira.adf.text(found.note))] : []),
      ], { asApp: via === 'comment' })
      .catch((e) => console.warn(`found comment on ${found.issueKey} failed: ${e.message}`));
  }
  return found;
}

/**
 * Name the team on an open assignment and say what kind it is (ground, dog, drone, vehicle, boat).
 * The record, the decision log and the after-action report then say who searched what, and with what.
 */
export async function setTeam(projectKey, ref, input, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  const name = String(input?.name ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 1) throw new Error('Give the team a name, for example "Team 2" or "Dog 1".');
  if (name.length > 60) throw new Error(`Keep the team name to 60 characters or fewer (${name.length} given).`);
  const type = input?.type == null || input.type === '' ? null : String(input.type).trim().toLowerCase();
  if (type && !TEAM_TYPES[type]) throw new Error(`Team type must be one of: ${Object.keys(TEAM_TYPES).join(', ')}.`);
  const { issueKey, sector } = await resolveAssignment(projectKey, ref);
  const at = new Date().toISOString();
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  let team = null;
  let said = '';
  const w = await inMission(projectKey, missionIdOf(mission), async () => {
    const latest = await kvs.get(asgKey(projectKey, sector));
    if (!isTeamOut(latest) || latest.issueKey !== issueKey) return { skip: true };
    const others = latest.team?.others ?? [];
    if (input?.add) {
      // A further team in the same sector: one assignment, one combined result when they are back.
      if (!latest.team?.name) return { refuse: 'Name the first team before adding another.' };
      if (same(latest.team.name, name) || others.some((o) => same(o.name, name))) return { refuse: `${name} is already on sector ${sector}.` };
      if (others.length + 1 >= MAX_TEAMS_PER_SECTOR) return { refuse: `A sector holds up to ${MAX_TEAMS_PER_SECTOR} teams at once.` };
      team = { ...latest.team, others: [...others, { name, ...(type ? { type } : {}), addedBy: accountId ?? null, addedAt: at }] };
      said = ` added ${oneTeam({ name, type })} to sector ${sector}. Teams there now: ${teamLabel(team)}. Record one combined result for the sector when they are back.`;
    } else if (input?.remove) {
      if (!others.some((o) => same(o.name, name))) return { refuse: `${name} is not an added team on sector ${sector}.` };
      const rest = others.filter((o) => !same(o.name, name));
      const { others: _dropped, ...first } = latest.team;
      team = rest.length ? { ...first, others: rest } : first;
      said = ` took ${name} off sector ${sector}. Teams there now: ${teamLabel(team)}.`;
    } else {
      if (others.some((o) => same(o.name, name))) return { refuse: `${name} is already an added team on sector ${sector}.` };
      team = { name, ...(type ? { type } : {}), setBy: accountId ?? null, setAt: at, ...(others.length ? { others } : {}) };
      said = ` set the team for sector ${sector}: ${teamLabel(team)}.`;
    }
    await kvs.set(asgKey(projectKey, sector), { ...latest, team });
    return {};
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (w.skip) throw new Error(`No team is out on sector ${sector} any more. Refresh to see what was recorded.`);
  if (w.refuse) throw new Error(w.refuse);
  await jira
    .addComment(issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]), jira.adf.text(said))])
    .catch(softJira('team comment'));
  return { sector, issueKey, team: { name: team.name, type: team.type ?? null, label: teamLabel(team), others: (team.others ?? []).map((o) => ({ name: o.name, type: o.type ?? null })) } };
}

/** Tasks that are not an area search of a sector, as they read on the record. */
export const TASK_KINDS = { route: 'Route', containment: 'Containment', other: 'Other' };
/** Tasks open at once, and tasks a mission keeps on its record in all (ended ones included). */
export const MAX_OPEN_TASKS = 20;
export const MAX_TASKS = 80;
const taskLimit = (m) =>
  openTasksOf(m).length >= MAX_OPEN_TASKS
    ? `${MAX_OPEN_TASKS} route and containment tasks are open at once, the most a mission tracks. End one that is finished first.`
    : (m?.tasks ?? []).length >= MAX_TASKS
      ? `This mission has recorded ${MAX_TASKS} route and containment tasks, the most it keeps. Track further ones as plain Jira issues.`
      : null;
const openTasksOf = (m) => (m?.tasks ?? []).filter((t) => !t.closedAt);

/**
 * Start a task that is not an area search: a route (hasty) search along a trail or drainage, a
 * containment post (a trailhead, a road junction), or another job. It gets its own Jira issue, a
 * line in the decision log and a row in the after-action report. It gives no search credit: the
 * probability map counts only area searches of a sector recorded with a POD. A route team that
 * searched ground worth counting records that as an incomplete search of the sector.
 */
export async function createTask(projectKey, input, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  if (mission.found) throw new Error(FOUND_MESSAGE);
  if (suspendedOf(mission)) throw new Error(SUSPENDED_MESSAGE);
  const kind = String(input?.kind ?? '').trim().toLowerCase();
  if (!TASK_KINDS[kind]) throw new Error(`Task type must be one of: ${Object.keys(TASK_KINDS).join(', ')}.`);
  const what = String(input?.what ?? '').replace(/\s+/g, ' ').trim();
  if (what.length < 3) throw new Error('Say what the task is, for example "Creek trail from the trailhead to the falls" or "Hold the Lynn Valley Road gate".');
  if (what.length > 200) throw new Error(`Keep the task to 200 characters or fewer (${what.length} given).`);
  const team = String(input?.team ?? '').replace(/\s+/g, ' ').trim();
  if (team.length > 60) throw new Error(`Keep the team name to 60 characters or fewer (${team.length} given).`);
  if (taskLimit(mission)) throw new Error(taskLimit(mission));
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId: mission.issueTypeId,
    summary: `${TASK_KINDS[kind]} task: ${what}`,
    labels: [LABEL, kindLabel(mission), LABEL_TASK],
    properties: { [PROPERTY]: propFor(mission, { kind: 'task', task: kind, mission: mission.kind }) },
    description: {
      type: 'doc',
      version: 1,
      content: [
        ...(mission.kind === 'training' ? [jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Practice task, no real search.'))] : []),
        jira.adf.p(jira.adf.strong(`${TASK_KINDS[kind]} task. `), jira.adf.text(`${endStop(what)}${team ? ` Team: ${endStop(team)}` : ''}`)),
        ...briefingRows(mission).map(([k, v]) => jira.adf.p(jira.adf.strong(`${k}. `), jira.adf.text(endStop(v)))),
        jira.adf.p(jira.adf.text('This task is tracked on the Sightline mission page and in the decision log. It gives no search credit on the probability map: only an area search of a sector, recorded with a POD, does. End the task on the mission page with what the team reports.')),
      ],
    },
  });
  const at = new Date().toISOString();
  let id = null;
  let stopped = null;
  // The issue exists before the record does: if the record cannot be written, the issue is removed.
  const dropIssue = () => jira.deleteIssue(issueKey).catch((e) => console.warn(`could not delete ${issueKey}: ${e.message}`));
  const w = await inMission(projectKey, missionIdOf(mission), (latest) => {
    if (latest.found) return (stopped = FOUND_MESSAGE), {};
    if (suspendedOf(latest)) return (stopped = SUSPENDED_MESSAGE), {};
    if (taskLimit(latest)) return (stopped = taskLimit(latest)), {};
    id = `T-${String((latest.taskCount ?? 0) + 1).padStart(2, '0')}`;
    return { mission: { ...latest, taskCount: (latest.taskCount ?? 0) + 1, tasks: [...(latest.tasks ?? []), { id, kind, what, ...(team ? { team } : {}), issueKey, createdAt: at, createdBy: accountId ?? null, ...(via ? { via } : {}) }] } };
  }).catch(async (e) => {
    await dropIssue();
    throw e;
  });
  if (!w.current || stopped) {
    await dropIssue();
    throw new Error(stopped ?? NO_MISSION);
  }
  await Promise.all([
    jira.assign(issueKey, accountId).catch(softJira('task assignee')),
    jira.transitionToCategory(issueKey, 'indeterminate').catch(softJira('task status')),
  ]);
  return { id, issueKey, kind, what, team: team || null };
}

/** End a route or containment task with what the team reported. Gives no search credit. */
export async function closeTask(projectKey, id, result, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  // "T-01", "t1", "1" and the task's Jira issue key all name the same task.
  const given = String(id ?? '').trim().toUpperCase().replace(/[.,;:]+$/, '');
  const num = /^(?:TASK\s+)?T?[-\s]?0*(\d{1,3})$/.exec(given);
  const byIssue = (mission.tasks ?? []).find((x) => x.issueKey && x.issueKey.toUpperCase() === given);
  const ref = byIssue ? byIssue.id : num ? `T-${num[1].padStart(2, '0')}` : given;
  const text = String(result ?? '').replace(/\s+/g, ' ').trim();
  if (text.length > 300) throw new Error(`Keep the result to 300 characters or fewer (${text.length} given).`);
  const at = new Date().toISOString();
  let task = null;
  let already = false;
  const w = await inMission(projectKey, missionIdOf(mission), (latest) => {
    const t = (latest.tasks ?? []).find((x) => x.id === ref);
    if (!t) return {};
    if (t.closedAt) return (already = true), {};
    task = t;
    return { mission: { ...latest, tasks: latest.tasks.map((x) => (x.id === ref ? { ...x, closedAt: at, closedBy: accountId ?? null, ...(text ? { result: text } : {}), ...(via ? { closedVia: via } : {}) } : x)) } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (already) throw new Error(`Task ${ref} has already ended. Refresh to see what was recorded.`);
  if (!task) throw new Error(`No task ${ref || '(none given)'} in this mission.`);
  await Promise.all([
    jira
      .addComment(task.issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]), jira.adf.text(` ended this task.${text ? ` Reported: ${endStop(text)}` : ''} No search credit is given on the map for it.`))])
      .catch(softJira('task comment')),
    jira.transitionToCategory(task.issueKey, 'done').catch(softJira('task status')),
  ]);
  return { id: ref, issueKey: task.issueKey, kind: task.kind, what: task.what };
}

/**
 * Call one team back before it finished (weather, injury, a better lead elsewhere), with the reason
 * on the record. No search result is recorded, so the map credits nothing, and the sector can be
 * assigned again. Works before or after a find.
 */
export async function recallTeam(projectKey, ref, reason, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  const why = reasonText(reason, 'recalling the team');
  const { issueKey, sector } = await resolveAssignment(projectKey, ref);
  const w = await inMission(projectKey, missionIdOf(mission), async () => {
    const latest = await kvs.get(asgKey(projectKey, sector));
    if (!isTeamOut(latest) || latest.issueKey !== issueKey) return { skip: true };
    await kvs.set(asgKey(projectKey, sector), { ...latest, status: 'recalled', recallReason: why, recalledAt: new Date().toISOString(), recalledBy: accountId ?? null, ...(via ? { recalledVia: via } : {}) });
    return {};
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (w.skip) throw new Error(`No team is out on sector ${sector} any more. Refresh to see what was recorded.`);
  await Promise.all([
    jira
      .addComment(issueKey, [
        jira.adf.p(
          jira.adf.strong('Sightline: '),
          ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
          jira.adf.text(` recalled this team before it finished. Reason: ${endStop(why)} No search result is recorded, so the map does not count sector ${sector} as searched by this team. The sector can be assigned again.`),
        ),
      ])
      .catch(softJira('recall comment')),
    jira.transitionToCategory(issueKey, 'done'),
  ]);
  return { recalled: { sector, issueKey, reason: why } };
}

/**
 * Hand a real mission to the next search manager (a shift change). Only the person in charge can
 * hand it over, and only to someone who may create, edit and move issues in the project. From then
 * on that person is the one who can suspend or end the mission or withdraw a find.
 */
export async function handOverMission(projectKey, toAccountId, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  if (mission.kind !== 'live') throw new Error('A training mission has nobody in charge: anyone on the project can run it, so there is nothing to hand over.');
  const refused = notInCharge(mission, accountId, 'hand it over');
  if (refused) throw refused;
  const to = String(toAccountId ?? '').trim();
  if (to && to === leadOf(mission)) throw new Error('That person is already in charge of this mission.');
  if (!/^[A-Za-z0-9:_-]{6,128}$/.test(to)) throw new Error('Pick the person to hand the mission to.');
  await checkAccessAs(projectKey, to);
  const at = new Date().toISOString();
  const w = await inMission(projectKey, missionIdOf(mission), (latest) => {
    if (leadOf(latest) !== leadOf(mission)) return { raced: true };
    return { mission: { ...latest, lead: { accountId: to, at, by: accountId ?? null }, leadLog: [...(latest.leadLog ?? []), { at, by: accountId ?? null, to }].slice(-30) } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (w.raced) throw new Error('The mission was handed over by someone else just now. Refresh to see who is in charge.');
  return { lead: to };
}

/**
 * Suspend a search that has not found the person, with the reason on the record (weather, darkness,
 * no further leads). No team can be sent while it is suspended; the map and every record stay. Teams
 * still out must be back first: record their results or recall them.
 */
export async function suspendSearch(projectKey, reason, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  if (mission.found) throw new Error('The person is marked found, so the search is already over.');
  const refused = notInCharge(mission, accountId, 'suspend the search');
  if (refused) throw refused;
  if (suspendedOf(mission)) throw new Error('The search is already suspended.');
  const why = reasonText(reason, 'suspending the search', 500);
  const sectors = sectorLabels(layoutOf(scenarioOf(mission)));
  const at = new Date().toISOString();
  // Teams out are read under the mission lock, where assignments are stored, so a team cannot be
  // sent out between the check and the suspension.
  const w = await inMission(projectKey, missionIdOf(mission), async (latest) => {
    if (latest.found || suspendedOf(latest)) return { raced: true };
    const out = (await Promise.all(sectors.map((sec) => kvs.get(asgKey(projectKey, sec))))).map((a, i) => (isTeamOut(a) ? sectors[i] : null)).filter(Boolean);
    if (out.length) return { out };
    if (openTasksOf(latest).length) return { tasks: openTasksOf(latest).map((t) => t.id) };
    return { mission: { ...latest, suspendLog: [...(latest.suspendLog ?? []), { at, by: accountId ?? null, reason: why }].slice(-20) } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  if (w.raced) throw new Error('The mission changed just now. Refresh to see where it stands.');
  if (w.out) throw new Error(`${w.out.length === 1 ? 'A team is' : `${w.out.length} teams are`} still out (${w.out.join(', ')}). Record ${w.out.length === 1 ? 'its result or recall it' : 'their results or recall them'} before suspending the search.`);
  if (w.tasks) throw new Error(`${w.tasks.length === 1 ? 'A route or containment task is' : `${w.tasks.length} route or containment tasks are`} still open (${w.tasks.join(', ')}). End ${w.tasks.length === 1 ? 'it' : 'them'} before suspending the search.`);
  return { suspended: { at, reason: why } };
}

/** Resume a suspended search. Only the person in charge of a real mission can. */
export async function resumeSearch(projectKey, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission || mission.resetting) throw new Error(NO_MISSION);
  if (!suspendedOf(mission)) throw new Error('The search is not suspended.');
  const refused = notInCharge(mission, accountId, 'resume the search');
  if (refused) throw refused;
  const at = new Date().toISOString();
  const w = await inMission(projectKey, missionIdOf(mission), (latest) => {
    const log = latest.suspendLog ?? [];
    if (!suspendedOf(latest)) return { raced: true };
    return { mission: { ...latest, suspendLog: [...log.slice(0, -1), { ...log.at(-1), resumedAt: at, resumedBy: accountId ?? null }] } };
  });
  if (!w.current) throw new Error(NO_MISSION);
  return { resumed: true };
}

/**
 * Recall every team still out once the person has been found. Each open assignment gets one comment
 * saying the team was recalled and that no search result is recorded, and its issue moves to a done
 * status where the workflow allows. The assignment is marked 'recalled': it gets no POD, so the map
 * does not change. Only allowed after the person is found. Calling it again recalls nobody new.
 * @returns {Promise<{recalled: {sector: string, issueKey: string}[], alreadyClosed: number}>}
 */
export async function recallTeams(projectKey, accountId, via) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error(NO_MISSION);
  if (!mission.found) throw new Error('Teams can be recalled only after the person is marked found. While the search is on, record each team\'s result instead.');
  const scn = scenarioOf(mission);
  const sectors = sectorLabels(layoutOf(scn));
  const records = await Promise.all(sectors.map((sec) => kvs.get(asgKey(projectKey, sec))));
  const recalled = [];
  let alreadyClosed = 0;
  for (const [i, a] of records.entries()) {
    if (!a) continue;
    if (!isTeamOut(a)) {
      alreadyClosed += 1;
      continue;
    }
    const sector = sectors[i];
    // Read the record again just before writing, under the mission lock: a result may have been
    // recorded meanwhile, or the mission reset.
    const w = await inMission(projectKey, missionIdOf(mission), async () => {
      const latest = await kvs.get(asgKey(projectKey, sector));
      if (!isTeamOut(latest) || latest.issueKey !== a.issueKey) return { skip: true };
      // The record is written before the issue moves, so the status trigger sees a recalled team and
      // does not ask for a POD.
      await kvs.set(asgKey(projectKey, sector), { ...latest, status: 'recalled', recalledAt: new Date().toISOString(), recalledBy: accountId ?? null, ...(via ? { recalledVia: via } : {}) });
      return {};
    });
    if (!w.current) break;
    if (w.skip) continue;
    await Promise.all([
      jira
        .addComment(a.issueKey, [
          jira.adf.p(
            jira.adf.strong('Sightline: '),
            ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
            jira.adf.text(` recalled this team: the person was found in sector ${mission.found.sector}. No search result is recorded for this sector.`),
          ),
        ])
        .catch((e) => console.warn(`recall comment on ${a.issueKey} failed: ${e.message}`)),
      jira.transitionToCategory(a.issueKey, 'done'),
    ]);
    recalled.push({ sector, issueKey: a.issueKey });
  }
  // Route and containment teams are out too: end each open task, with the find as its result.
  let ending = [];
  const result = `Recalled: the person was found in sector ${mission.found.sector}.`;
  const endedAt = new Date().toISOString();
  const wt = await inMission(projectKey, missionIdOf(mission), (latest) => {
    ending = openTasksOf(latest);
    if (!ending.length) return {};
    return { mission: { ...latest, tasks: latest.tasks.map((x) => (x.closedAt ? x : { ...x, closedAt: endedAt, closedBy: accountId ?? null, result, ...(via ? { closedVia: via } : {}) })) } };
  });
  if (!wt.current) ending = [];
  for (let i = 0; i < ending.length; i += 5) {
    await Promise.all(
      ending.slice(i, i + 5).flatMap((t) => [
        jira
          .addComment(t.issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]), jira.adf.text(` ended this task. Reported: ${result} No search credit is given on the map for it.`))])
          .catch(softJira('task comment')),
        jira.transitionToCategory(t.issueKey, 'done').catch(softJira('task status')),
      ]),
    );
  }
  const tasksEnded = ending.map((t) => ({ id: t.id, issueKey: t.issueKey, what: t.what }));
  return { recalled, alreadyClosed, tasksEnded };
}

/**
 * Release the due sweep waves of every mission on the site, as the app. Run by the hourly scheduled
 * trigger, so a sweep keeps moving when nobody who may create issues has the mission page open.
 */
export async function releaseAllDueWaves() {
  const projects = (await listByPrefix('m:')).map((r) => /^m:([^:]+)$/.exec(r.key)?.[1]).filter(Boolean);
  for (const p of projects) await releaseDueWaves(p);
  return projects.length;
}

/** The current mission record, or null. */
export async function missionRecord(projectKey) {
  return (await kvs.get(missionKey(projectKey))) ?? null;
}

/** The stored record a Sightline issue property maps to: its detection or report, or its sector's assignment. */
export async function recordForIssue(projectKey, prop) {
  if (prop?.kind === 'assignment') return kvs.get(asgKey(projectKey, prop.sector));
  if (prop?.kind === 'detection' || prop?.kind === 'report') return kvs.get(detKey(projectKey, prop.id));
  return null;
}

/** 'training', 'live', or null when no mission is running. */
export async function missionKind(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  return mission ? (mission.kind === 'live' ? 'live' : 'training') : null;
}

/**
 * A field team's briefing for one sector, ready to read out over the radio: where it is, why it was
 * chosen, what to check first and how to report back. Read-only.
 */
export async function teamBriefing(projectKey, ref) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) return { personFound: foundForAgent(s.found), message: 'The person has been found and the search is over, so there is no sector to search. Offer the after-action report instead.' };
  const r0 = String(ref ?? '').trim().toUpperCase();
  let sector = resolveSector(s.map.sectorsPerSide, ref);
  if (!sector && r0.startsWith(`${projectKey}-`)) {
    const prop = await jira.getIssueProperty(r0, PROPERTY);
    if (prop?.sector) {
      const rec = prop.kind === 'assignment' ? s.assignments[prop.sector] : s.decisions[prop.id];
      if (!issueInMission(s.mission, prop, rec, r0)) throw new Error(EARLIER_MISSION_MESSAGE);
      sector = prop.sector;
    }
  }
  // A name that is no sector of this mission is an error; an empty ref means the top recommended sector.
  if (!sector && r0 && !r0.startsWith(`${projectKey}-`) && (isSegmentLayout(s.map.sectorsPerSide) || /^[A-Z]\d{1,2}$/.test(r0))) throw noSector(ref, s.map.sectorsPerSide);
  if (!sector) sector = s.ranked[0]?.sector ?? null;
  if (!sector || !sectorLabels(s.map.sectorsPerSide).includes(sector)) throw noSector(ref, s.map.sectorsPerSide);
  const centre = sectorCentre(s.map.grid, s.map.sectorsPerSide, sector);
  const r = s.ranked.find((x) => x.sector === sector);
  const a = s.assignments[sector];
  const toCheck = s.detections
    .filter((d) => d.sector === sector && (d.decision === 'pending' || d.decision === 'unsure' || d.decision === 'confirmed'))
    .sort((x, y) => Number(y.decision === 'confirmed') - Number(x.decision === 'confirmed') || reviewRank(y) - reviewRank(x))
    .slice(0, 8)
    .map((d) => ({ id: d.id, ...issueOf(d), status: d.decision === 'confirmed' ? 'confirmed sighting or credible lead' : d.decision === 'unsure' ? 'unsure' : 'not reviewed yet', lat: d.lat, lon: d.lon, note: d.note ?? undefined }));
  const dist = Math.round(distanceM(s.scn.lkp, centre));
  const dir = bearing(s.scn.lkp, centre).word;
  return {
    sector,
    assignment: a ? { issueKey: a.issueKey, status: a.status, pod: a.pod == null ? null : pct(a.pod) } : null,
    centre: { lat: Number(centre.lat.toFixed(5)), lon: Number(centre.lon.toFixed(5)) },
    fromLastKnownPoint: `${dist} m ${dir}`,
    areaKm2: Number(sectorAreaKm2(s.map.grid, s.map.sectorsPerSide, sector).toFixed(2)),
    chancePersonIsHere: pct(s.poa[sector]),
    searchedSoFarPod: pct(s.coverage[sector]),
    chanceATeamAt60PercentFindsThem: r ? pct(r.pos) : null,
    checkFirst: toCheck,
    subject: briefingOf(s.mission)?.subject ?? 'No description entered. Ask the search manager before the team leaves.',
    hazards: briefingOf(s.mission)?.hazards ?? undefined,
    radio: briefingOf(s.mission)?.radio ?? undefined,
    reportBack: 'Report how thoroughly the sector was searched as a POD of 30, 50, 70 or 90 percent. Never report it as empty.',
    radioBriefing:
      `Sector ${sector}. Centre ${centre.lat.toFixed(5)}, ${centre.lon.toFixed(5)}, ${dist} metres ${dir} of the ${s.scn.lkpWord ?? 'last known point'}, about ${sectorAreaKm2(s.map.grid, s.map.sectorsPerSide, sector).toFixed(2)} square kilometres. ` +
      `${pct(s.poa[sector])} chance the subject is here, searched so far to ${pct(s.coverage[sector])}. ` +
      briefingSpoken(s.mission) +
      checkFirstLine(toCheck) +
      'Report back your POD: 30, 50, 70 or 90 percent.',
    note: s.scn.kind === 'training' ? 'Training mission: no real person is missing.' : undefined,
  };
}

/** "Check first" for radio, grouped by status so each status is said once. */
function checkFirstLine(items) {
  const groups = [
    ['confirmed sighting or credible lead', 'confirmed lead'],
    ['unsure', 'unsure'],
    ['not reviewed yet', 'not reviewed yet'],
  ]
    .map(([status, said]) => [said, items.filter((d) => d.status === status).map((d) => d.id)])
    .filter(([, ids]) => ids.length)
    .map(([said, ids]) => `${said} ${ids.join(', ')}`);
  return groups.length ? `Check first: ${groups.join('; ')}. ` : '';
}

/** Does re-ranking help? Sightline vs a static plan vs a grid sweep, computed exactly on this mission's starting map. Creates nothing. */
export async function strategyCheck(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) return notStarted(projectKey);
  return {
    started: true,
    // One team per sector: 16 on the training mission's 4 x 4 grid, 25 on a real mission's 5 x 5.
    ...compareStrategies(scenarioOf(mission), { teams: Math.max(16, sectorLabels(layoutOf(scenarioOf(mission))).length), teamPod: TEAM_POD_DEFAULT }),
    note: 'With equal sectors and one POD, ranking by the updated map is textbook search theory; the gain comes from keeping the map updated after every search. This is a simulation on this mission\'s starting map, not field evidence.',
  };
}

/**
 * What if a sector is searched at a POD and nobody is found? Runs the map's own update on a copy and
 * returns how every sector's chance moves and how the ranking changes. Nothing is stored.
 */
export async function whatIf(projectKey, sectorIn, podIn) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) return { personFound: foundForAgent(s.found), message: 'The person has been found and the search is over, so there is no sector to search. Offer the after-action report instead.' };
  const sector = resolveSector(s.map.sectorsPerSide, sectorIn ?? s.ranked[0]?.sector ?? '');
  if (!sector) throw new Error(`"${sectorIn}" is not a sector on this map. Sectors are ${sectorNamesText(s.map.sectorsPerSide)}.`);
  let pod = parseFloat(String(podIn ?? '0.7'));
  if (pod > 1) pod /= 100;
  if (!(pod > 0 && pod < 1)) throw new Error('Give the POD as a fraction or a percentage, for example 70.');
  const { grid, sectorsPerSide } = s.map;
  const credited = capLook(s.map.missed, cellsInSector(grid, sectorsPerSide, sector).map((c) => [c, pod]), s.scn.params.podCap ?? 1);
  const state = applyNegativeSearch(s.map.state, credited);
  const missed = recordMissed(s.map.missed, credited);
  const poaAfter = sectorProbabilities(state, grid, sectorsPerSide);
  const covAfter = sectorCoverage(missed, s.scn.prior, grid, sectorsPerSide);
  const rankAfter = rankSectors(state, missed, s.scn.prior, grid, sectorsPerSide, { teamPod: TEAM_POD_DEFAULT, exclude: s.openSectors, podCap: s.scn.params.podCap ?? 1, distance: lkpDistances(s.scn, s.map) });
  // Led by confirmed sightings, as the page's own ranking is; searching a sector checks its lead.
  const leads = new Set([...s.confirmedSectors].filter((k) => k !== sector));
  rankAfter.sort((a, b) => Number(leads.has(b.sector)) - Number(leads.has(a.sector)));
  const topNow = s.ranked[0]?.sector ?? null;
  const topAfter = rankAfter[0] ?? null;
  // The top pick has not really changed when it only shares a tie with the one now listed first.
  const topTied = !!topAfter && topAfter.sector !== topNow && !leads.has(topAfter.sector) && rankAfter.some((r) => r.sector === topNow && r.tieGroup === topAfter.tieGroup);
  const top = (list) => list.slice(0, 3).map((r) => ({ sector: r.sector, chancePersonIsHere: pct(r.poa), chanceATeamAt60PercentFindsThem: pct(r.pos) }));
  const biggest = Object.keys(s.poa)
    .filter((k) => k !== sector)
    .sort((a, b) => poaAfter[b] - s.poa[b] - (poaAfter[a] - s.poa[a]))
    .slice(0, 3)
    .map((k) => ({ sector: k, chancePersonIsHere: `${pct(s.poa[k])} -> ${pct(poaAfter[k])}` }));
  return {
    hypothetical: `Sector ${sector} searched at ${pct(pod)} POD and nobody found. Nothing was recorded.`,
    searchedSector: { sector, chancePersonIsHere: `${pct(s.poa[sector])} -> ${pct(poaAfter[sector])}`, searchedPod: `${pct(s.coverage[sector])} -> ${pct(covAfter[sector])}`, ...receiptForAgent(sectorReceipt(s, sector)) },
    sectorsThatGainMost: biggest,
    chanceFoundBySearchingSoFar: `${pct(s.overallPod)} -> ${pct(overallPodOf(s.scn.prior, missed))}`,
    rankingNow: top(s.ranked),
    rankingAfter: top(rankAfter),
    topChanges: topNow !== (topAfter?.sector ?? null) && !topTied,
    ...(topTied ? { topTied: `${topNow} stays equal first with ${topAfter.sector}: their chances of a find are within 0.05 percentage points.` } : {}),
    note: 'A search that finds nobody lowers that sector and raises the others in proportion; the sector can still hold the person.',
  };
}

// ---------- plan sensitivity and the plan watcher ----------

const planKey = (p) => `m:${p}:plan`;
/** The plan watcher calls for a re-plan when the best plan beats the approved one by more than this (percentage points). */
export const PLAN_MOVED_PP = 1;
const blankInput = (v) => v == null || (typeof v === 'string' && /^\s*(null|undefined)?\s*$/i.test(v));
const hhmm = (iso, timeZone = null) => {
  if (!iso) return 'an earlier time';
  if (typeof timeZone === 'string' && timeZone && timeZone.length <= 64) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
    } catch {
      // An unknown zone name: fall back to UTC.
    }
  }
  return `${String(iso).slice(11, 16)} UTC`;
};

/** The plan context of src/lib/sensitivity.js for a snapshot: the same settings planTeams uses. */
function planContextOf(s, { teams = DEFAULT_TEAMS, teamPod = TEAM_POD_DEFAULT, people = null } = {}) {
  const { grid, sectorsPerSide } = s.map;
  const distance = lkpDistances(s.scn, s.map);
  return {
    prior: s.scn.prior,
    grid,
    sectorsPerSide,
    podCap: s.scn.params.podCap ?? 1,
    distance,
    teams,
    teamPod,
    exclude: s.openSectors,
    first: s.ranked.filter((r) => r.confirmedSighting).map((r) => r.sector),
    // One area for equal grid sectors; each segment's own area for a segment mission.
    areaKm2: isSegmentLayout(sectorsPerSide) ? Object.fromEntries(sectorLabels(sectorsPerSide).map((k) => [k, sectorAreaKm2(grid, sectorsPerSide, k)])) : sectorAreaKm2(grid, sectorsPerSide),
    travelKm: Object.fromEntries(Object.entries(distance).map(([k, m]) => [k, m / 1000])),
    people: people ?? PROBE_PEOPLE,
  };
}

/** The unknowns whose answer could change the plan, most specific first (at most 4 are used). */
function unknownsOf(s, { teamsGiven, hoursGiven, people }) {
  const out = [];
  for (const [sector, a] of Object.entries(s.assignments)) if (isTeamOut(a) && a.returnedAt) out.push({ kind: 'pod', sector, issueKey: a.issueKey });
  for (const d of s.detections) if (d.source === 'report' && d.decision === 'pending') out.push({ kind: 'report', id: d.id, sector: d.sector, issueKey: d.issueKey });
  if (!teamsGiven) out.push({ kind: 'teams' });
  if (!hoursGiven) out.push({ kind: 'hours', people });
  return out;
}

/** Fragility, the cheapest search that would change pick 1, and the questions that change the plan. */
function insightsOf(s, { teams = DEFAULT_TEAMS, teamsGiven = false, hoursGiven = false, people = null, deadline = Infinity, questions = true } = {}) {
  const ctx = planContextOf(s, { teams, people });
  const looks = s.map.looks;
  const map = { state: s.map.state, missed: s.map.missed };
  // One entry per effect (groupFragility): searches that would each move the plan the same way share
  // one line, and each search keeps its own verifyWrite in `searches`. A single-search entry also
  // carries that search's fields at the top level.
  const frag = groupFragility(fragility(ctx, looks)).map((g) => {
    const searches = g.items.map((f) => ({
      sector: f.sector,
      issueKey: f.issueKey,
      reportedPod: pct(f.reportedPod),
      testedPod: pct(f.testedPod),
      planIfLower: f.planIf,
      // A second search of the sector checks the figure the plan rests on. Not offered while a team is out there.
      verifyWrite: s.openSectors.includes(f.sector)
        ? null
        : { action: 'create-assignment', inputs: { projectKey: s.projectKey, sector: f.sector, verify: true }, what: `Create a verification search of ${f.sector} (label sightline-verify, linked to ${f.issueKey ?? 'the earlier assignment'}).` },
    }));
    return {
      says: g.says,
      sectors: g.sectors,
      basis: g.basis === 'cross-check' ? 'lower cross-check figure' : `${Math.round(DOUBT_FACTOR * 100)}% of the reported POD`,
      changesPick: g.pick,
      planNow: g.items[0].planNow,
      ...(searches.length === 1 ? searches[0] : {}),
      searches,
    };
  });
  const searched = looks.some((l) => l.kind === 'search');
  const fragilityLine = frag.length
    ? null
    : searched
      ? `No recorded team search changes the plan if its POD was overstated (each tested at the lower cross-check figure or ${Math.round(DOUBT_FACTOR * 100)}% of what was reported).`
      : s.scn.waves.length
        ? 'No team search is recorded yet, so the plan rests on the starting map and the drone sweep only.'
        : 'No team search is recorded yet, so the plan rests on the starting map only.';
  const c = cheapestSearch(ctx, looks, { map });
  const cheapest = c
    ? {
        says: c.says,
        ...(c.cheapest ? { sector: c.cheapest.sector, pod: pct(c.cheapest.pod), minutes: c.cheapest.minutes, topPickNow: c.top, pick1IfNobodyFound: c.cheapest.newTop } : { sector: null }),
        ...(c.contrast ? { changesNothing: { sector: c.contrast.sector, pod: pct(c.contrast.pod), minutes: c.contrast.minutes } } : {}),
        topTwoTied: c.topTwoTied,
        assumptions: c.assumptions,
      }
    : null;
  let q = null;
  if (questions) {
    const rankIndex = Object.fromEntries(s.ranked.map((r, i) => [r.sector, i]));
    const r = questionsThatChangeThePlan(ctx, looks, unknownsOf(s, { teamsGiven, hoursGiven, people }), { map, rankIndex, deadline });
    q = { list: r.questions.map((x) => ({ ...x, ifLow: { ...x.ifLow, chance: pct(x.ifLow.chance) }, ifHigh: { ...x.ifHigh, chance: pct(x.ifHigh.chance) } })), line: r.line };
  }
  return { fragility: frag, fragilityLine, cheapestSearch: cheapest, questions: q };
}

/** Plan id: the plan's time, sectors in order, team count and chance of a find, so a later write can record it without a read storing anything. */
export function encodePlanId({ at, sectors, chance, teams, named = false }) {
  // g: 1 marks a plan of named segments (CalTopo or SARTopo), whose names are free text.
  return `pl1.${Buffer.from(JSON.stringify({ a: at, s: sectors, c: Math.round((chance ?? 0) * 1e4) / 1e4, t: teams ?? sectors.length, ...(named ? { g: 1 } : {}) })).toString('base64url')}`;
}
export function decodePlanId(id) {
  try {
    const m = /^pl1\.([A-Za-z0-9_-]{8,600})$/.exec(String(id ?? '').trim());
    if (!m) return null;
    const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    // Grid labels (A1 .. D4) in capitals; in a plan of named segments (g), the names as written.
    const sectors = Array.isArray(o.s) ? o.s.map((x) => (o.g ? String(x) : String(x).toUpperCase())) : [];
    const ok = (x) => /^[A-Z]\d{1,2}$/.test(x) || (o.g === 1 && x.trim() !== '' && x.length <= 24);
    if (!sectors.length || sectors.length > MAX_PLAN_TEAMS || !sectors.every(ok)) return null;
    if (!Number.isFinite(Date.parse(o.a))) return null;
    const chance = Number(o.c);
    return { at: new Date(o.a).toISOString(), sectors, chance: chance >= 0 && chance <= 1 ? chance : null, teams: Number(o.t) || sectors.length };
  } catch {
    return null;
  }
}

/** Plan id for a list of sectors to assign in this order, with their chance of a find now. */
async function planIdFor(projectKey, sectors) {
  const s = await snapshot(projectKey);
  if (!s || !sectors.length) return null;
  const ctx = planContextOf(s, { teams: sectors.length });
  const p = planOn(ctx, { state: s.map.state, missed: s.map.missed }, { first: sectors, exclude: s.openSectors.filter((x) => !sectors.includes(x)) });
  return encodePlanId({ at: planTimeOf(s), sectors, chance: p.at(-1)?.cumulativePos ?? 0, teams: sectors.length, named: isSegmentLayout(s.map.sectorsPerSide) });
}

/**
 * The time a plan stands for: the latest record on the map it was made from (or the mission start).
 * The same records give the same plan id, so a read's answer does not depend on the clock.
 */
export function planTimeOf(s) {
  return s.events?.[0]?.at ?? s.mission?.startedAt ?? new Date(0).toISOString();
}

/** A short fingerprint of the records the map is built from: decisions, team searches, waves flown. */
function stateVersionOf(s) {
  const parts = [
    `w${s.mission.wavesReleased ?? 0}`,
    ...Object.entries(s.decisions)
      .map(([id, d]) => `${id}:${d.decision ?? 'pending'}`)
      .sort(),
    ...Object.entries(s.assignments)
      .flatMap(([sec, a]) => searchesOf(a).map((x) => `${sec}:${x.issueKey}:${x.pod}`))
      .sort(),
  ].join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < parts.length; i++) {
    h ^= parts.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `v${h.toString(16)}`;
}

/** Store (or add to) the approved plan when one of its writes is made. Writes only the plan record. */
async function recordPlanWrite(projectKey, planId, sector, issueKey, accountId, s) {
  const plan = decodePlanId(planId);
  if (!plan || !plan.sectors.includes(sector)) return null;
  // Under the mission lock, only while the mission runs: two writes of one plan never drop each
  // other's sector, and a Reset is never followed by a plan record.
  const r = await inMission(projectKey, missionIdOf(s?.mission), async () => ({ rec: await writePlan(projectKey, planId, plan, sector, issueKey, accountId, s) }));
  return r.current ? r.rec : null;
}

async function writePlan(projectKey, planId, plan, sector, issueKey, accountId, s) {
  const current = await kvs.get(planKey(projectKey));
  const now = new Date().toISOString();
  const base =
    current?.id === planId
      ? current
      : {
          id: planId,
          at: plan.at,
          approvedAt: now,
          approvedBy: accountId ?? null,
          sectors: plan.sectors,
          teams: plan.teams,
          expectedChance: plan.chance,
          stateVersion: s ? stateVersionOf(s) : null,
          stateAt: s?.events?.[0]?.at ?? null,
          missionId: missionIdOf(s?.mission) ?? null,
          written: {},
        };
  const rec = { ...base, written: { ...base.written, [sector]: issueKey } };
  await kvs.set(planKey(projectKey), rec);
  return rec;
}

/** What changed since a time, most telling first: leads confirmed, searches, photos ruled out, new reports. */
function changesSince(s, since, planSectors) {
  const out = [];
  for (const d of s.detections) {
    if (d.decidedAt && d.decidedAt > since && d.decision === 'confirmed') out.push({ rank: 0, at: d.decidedAt, text: `${d.id} was confirmed in ${d.sector}` });
  }
  for (const [sec, a] of Object.entries(s.assignments)) {
    for (const x of searchesOf(a)) if (x.searchedAt > since) out.push({ rank: planSectors.includes(sec) ? 2 : 1, at: x.searchedAt, text: `${sec} was searched at ${pct(x.pod)} POD` });
  }
  for (const d of s.detections) {
    if (d.decidedAt && d.decidedAt > since && d.decision === 'dismissed') out.push({ rank: 3, at: d.decidedAt, text: `${d.id} in ${d.sector} was reviewed as not a person` });
    if (d.reportedAt && d.reportedAt > since && d.decision === 'pending') out.push({ rank: 4, at: d.reportedAt, text: `${d.id} was reported in ${d.sector}` });
  }
  return out.sort((a, b) => a.rank - b.rank || (a.at < b.at ? 1 : -1)).map((x) => x.text);
}

const NOTHING_CHANGED = 'Nothing was written: this is a check. No assignment, decision or result was recorded.';

/**
 * Does the approved plan still hold? Read-only. Compares the approved plan's sectors that are still to
 * do (a team out, or not created yet) with the best plan for as many teams on the map as it is now.
 *   holds          the best plan is the same sectors
 *   write-missing  a write of the plan did not land (its assignment is not on record) or is not made yet
 *   replan         the best plan beats it by more than PLAN_MOVED_PP points, or a lead now sits outside it
 *   done           every sector of the plan has been searched
 * Returns the numbers before and after and the one write to approve. `timeZone` (the page's) puts the
 * approval time on the reader's clock; without it the time is UTC and says so.
 */
export async function checkPlan(projectKey, timeZone = null) {
  const rec = await kvs.get(planKey(projectKey));
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (!rec || (rec.missionId && rec.missionId !== missionIdOf(s.mission))) {
    return { status: 'no-plan', says: 'No approved plan is on record for this mission. A plan is recorded when its first assignment is created from plan-shift, plan-teams or Assign all.', nothingWritten: NOTHING_CHANGED };
  }
  const at = hhmm(rec.approvedAt ?? rec.at, timeZone);
  const head = { planId: rec.id, approvedAt: rec.approvedAt ?? rec.at, sectors: rec.sectors, expectedChanceWhenApproved: rec.expectedChance == null ? null : pct(rec.expectedChance) };
  if (s.found) return { status: 'over', ...head, says: `${FOUND_MESSAGE} The plan approved at ${at} is closed.`, nothingWritten: NOTHING_CHANGED };
  const since = rec.approvedAt ?? rec.at;
  const sectorState = rec.sectors.map((sector) => {
    const a = s.assignments[sector];
    const written = rec.written?.[sector] ?? null;
    if (written) {
      const onRecord = a && (a.issueKey === written || (a.earlier ?? []).some((x) => x.issueKey === written));
      if (!onRecord) return { sector, state: 'missing', issueKey: written };
      if (a.issueKey === written && isTeamOut(a)) return { sector, state: 'out', issueKey: written };
      return { sector, state: 'searched', issueKey: written };
    }
    // Made outside the plan's own writes (for example one by one on the page) after it was approved.
    if (a && isTeamOut(a) && a.createdAt >= rec.at) return { sector, state: 'out', issueKey: a.issueKey };
    return { sector, state: 'not-created', issueKey: null };
  });
  const active = sectorState.filter((x) => x.state !== 'searched').map((x) => x.sector);
  if (!active.length) {
    return { status: 'done', ...head, sectorState, says: `Every sector of the plan approved at ${at} has been searched. Plan the next shift.`, writeToApprove: null, nothingWritten: NOTHING_CHANGED };
  }
  const ctx = planContextOf(s, { teams: active.length });
  const map = { state: s.map.state, missed: s.map.missed };
  const exclude = s.openSectors.filter((x) => !active.includes(x));
  const best = planOn(ctx, map, { exclude });
  const kept = planOn(ctx, map, { exclude, first: [...ctx.first.filter((x) => active.includes(x)), ...active] });
  const bestChance = best.at(-1)?.cumulativePos ?? 0;
  const planChance = kept.at(-1)?.cumulativePos ?? 0;
  const bestSectors = best.map((p) => p.sector);
  const same = bestSectors.length === active.length && bestSectors.every((x) => active.includes(x));
  const leadOutside = ctx.first.filter((x) => !active.includes(x));
  const gapPp = Math.round((bestChance - planChance) * 1000) / 10;
  const changed = changesSince(s, since, rec.sectors);
  const numbers = {
    planChanceNow: pct(planChance),
    bestChanceNow: pct(bestChance),
    bestPlanNow: bestSectors,
    gapPercentagePoints: gapPp,
  };
  const missing = sectorState.filter((x) => x.state === 'missing' || x.state === 'not-created');
  if (!same && (gapPp > PLAN_MOVED_PP || leadOutside.length)) {
    const inSector = bestSectors.find((x) => !active.includes(x));
    const outSector = [...active].reverse().find((x) => !bestSectors.includes(x));
    const affected = sectorState.find((x) => x.sector === outSector && x.state === 'out') ?? sectorState.find((x) => x.state === 'out') ?? null;
    const why = changed[0] ?? (leadOutside.length ? `${leadOutside[0]} holds a lead` : 'the map has moved');
    const swap = leadOutside.includes(inSector)
      ? `Sightline would now send a team to ${inSector} instead of ${outSector}: a confirmed lead goes first, and the map's numbers (${pct(bestChance)} for that plan) do not count the lead`
      : `sending a team to ${inSector} instead of ${outSector} gives ${pct(bestChance)}`;
    const says = `Re-plan: ${why}. The plan approved at ${at} now has a ${pct(planChance)} chance of a find${rec.expectedChance == null ? '' : ` (${pct(rec.expectedChance)} when approved)`}; ${swap}.`;
    return {
      status: 'replan',
      ...head,
      sectorState,
      ...numbers,
      changed,
      says,
      commentText: `The plan approved at ${at} is no longer the best: ${why}. Its chance of a find is now ${pct(planChance)}; ${swap}. Proposed only; nothing changed.`,
      affectedIssueKey: affected?.issueKey ?? null,
      signature: `${rec.id}|${bestSectors.join(',')}`,
      writeToApprove: { action: 'create-assignment', inputs: { projectKey, sector: inSector }, what: `Create the assignment for sector ${inSector}${outSector ? ` (in place of ${outSector}; recall that team by radio if you agree)` : ''}.` },
      nothingWritten: NOTHING_CHANGED,
    };
  }
  if (missing.length) {
    const m = missing[0];
    const says =
      m.state === 'missing'
        ? `A write did not land: the assignment for ${m.sector} (${m.issueKey}) is not on Sightline's record. The plan approved at ${at} still needs it.`
        : `A write did not land: ${m.sector} has no assignment from the plan approved at ${at} yet.`;
    return {
      status: 'write-missing',
      ...head,
      sectorState,
      ...numbers,
      changed,
      says: `${says}${missing.length > 1 ? ` ${missing.length - 1} more of its sectors ${missing.length === 2 ? 'is' : 'are'} also without one: ${missing.slice(1).map((x) => x.sector).join(', ')}.` : ''}`,
      writeToApprove: { action: 'create-assignment', inputs: { projectKey, sector: m.sector, planId: rec.id }, what: `Create the assignment for sector ${m.sector}.` },
      nothingWritten: NOTHING_CHANGED,
    };
  }
  return {
    status: 'holds',
    ...head,
    sectorState,
    ...numbers,
    changed,
    says: `The plan approved at ${at} holds: ${active.join(', ')} ${active.length === 1 ? 'is' : 'are'} still the best ${active.length === 1 ? 'sector' : 'sectors'} for ${active.length === 1 ? 'the team' : 'the teams'} out, a ${pct(planChance)} chance of a find${rec.expectedChance == null ? '' : ` (${pct(rec.expectedChance)} when approved)`}.${changed.length ? ` Since then: ${changed.slice(0, 2).join('; ')}.` : ''}`,
    writeToApprove: null,
    nothingWritten: NOTHING_CHANGED,
  };
}

/**
 * Stress-test the plan: which recorded searches it rests on (fragility), the cheapest search that
 * would change pick 1, and the questions whose answers change it. Read-only.
 */
export async function stressTest(projectKey, teamsIn, { teamNotes = null, hoursAvailable = null } = {}) {
  const started = Date.now();
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) return { personFound: foundForAgent(s.found), message: `${FOUND_MESSAGE} There is no plan to test.`, nothingWritten: NOTHING_CHANGED };
  const tc = teamCount({ teams: teamsIn, teamNotes });
  const hrs = hoursFrom(hoursAvailable);
  const sizes = tc.teams.map((t) => t.people).filter(Boolean);
  const people = sizes.length ? Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length) : null;
  const ins = insightsOf(s, {
    teams: tc.count,
    teamsGiven: tc.asked != null || !blankInput(teamNotes),
    hoursGiven: hrs.given,
    people,
    deadline: started + 40000,
  });
  const ctx = planContextOf(s, { teams: tc.count, people });
  const plan = planOn(ctx, { state: s.map.state, missed: s.map.missed });
  return {
    mission: s.mission.name ?? s.scn.name,
    plan: plan.map((p) => p.sector),
    planChance: pct(plan.at(-1)?.cumulativePos ?? 0),
    teamsPlanned: plan.length,
    ...(tc.note ? { teamsNote: tc.note } : {}),
    fragility: ins.fragility,
    ...(ins.fragilityLine ? { fragilityLine: ins.fragilityLine } : {}),
    cheapestSearch: ins.cheapestSearch,
    questionsThatChangeThePlan: ins.questions.list,
    ...(ins.questions.line ? { questionsLine: ins.questions.line } : {}),
    howToUse:
      'Quote each fragility says, the cheapestSearch says and each question says as given; never add figures. Ask the user only the questions in questionsThatChangeThePlan, or say questionsLine when it is given. A fragility line may name several searches; each is in its searches list with its own verifyWrite. Offer a verifyWrite only if the user wants that search checked; it needs their approval.',
    nothingWritten: NOTHING_CHANGED,
    note: s.scn.kind === 'training' ? 'Training mission: no real person is missing.' : undefined,
  };
}

/**
 * What needs doing now, most urgent first, each with the action that does it: teams back waiting for
 * their POD, teams out longer than expected, leads with no team, strong detections not yet reviewed,
 * and the best sector nobody is heading to. Read-only.
 */
export async function nextSteps(projectKey, overdueHoursIn) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) {
    const out = Object.values(s.assignments).filter((a) => isTeamOut(a)).length;
    const tasks = openTasksOf(s.mission).length;
    const who = [out ? `${out} sector team${out === 1 ? '' : 's'}` : null, tasks ? `${tasks} route or containment task${tasks === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ');
    return {
      personFound: foundForAgent(s.found),
      steps: [
        ...(who ? [{ priority: 1, what: `${who} still out. Recall them: no search result is recorded and the map does not change.`, action: 'recall-teams' }] : []),
        { priority: who ? 2 : 1, what: 'The person has been found. Write the after-action report if it is not written yet.', action: 'write-after-action-report' },
      ],
    };
  }
  const h = Number(overdueHoursIn);
  const overdueHours = Number.isFinite(h) && h > 0 && h <= 48 ? h : 3;
  const now = Date.now();
  const every = checkInMinOf(s.mission);
  const steps = [];
  for (const [sec, a] of Object.entries(s.assignments)) {
    if (!isTeamOut(a)) continue;
    const hours = (now - Date.parse(a.createdAt)) / 3600e3;
    const quiet = Math.floor((now - Date.parse(contactAtOf(a))) / 60e3);
    if (!a.returnedAt && !s.found && quiet >= every) steps.unshift({ priority: 1, what: `No contact with the team in ${sec} for ${quiet} min (check-in every ${every} min). Radio them now, then log the check-in on the mission page.`, sector: sec, issueKey: a.issueKey, action: 'brief-team' });
    if (a.returnedAt) steps.push({ priority: 1, what: `Team for ${sec} is back (${a.issueKey}). Record how thoroughly they searched.`, sector: sec, issueKey: a.issueKey, action: 'record-search-result' });
    else if (hours >= overdueHours) steps.push({ priority: 2, what: `Team for ${sec} has been out ${hours.toFixed(1)} h, longer than ${overdueHours} h. Check in by radio.`, sector: sec, issueKey: a.issueKey, action: 'brief-team' });
  }
  for (const t of openTasksOf(s.mission)) {
    const quiet = Math.floor((now - Date.parse(contactAtOf(t))) / 60e3);
    if (!s.found && quiet >= every) steps.unshift({ priority: 1, what: `No contact with the team on task ${t.id} (${t.what}) for ${quiet} min (check-in every ${every} min). Radio them now, then log the check-in on the mission page.`, task: t.id, issueKey: t.issueKey });
    const hours = (now - Date.parse(t.createdAt)) / 3600e3;
    if (hours >= overdueHours) steps.push({ priority: 2, what: `${TASK_KINDS[t.kind] ?? 'Other'} task ${t.id} (${t.what}) has been open ${hours.toFixed(1)} h, longer than ${overdueHours} h. Check in by radio, and end the task when the team is back.`, task: t.id, issueKey: t.issueKey, action: 'end-task' });
  }
  for (const sec of s.confirmedSectors) {
    if (!s.openSectors.includes(sec)) steps.push({ priority: 2, what: `Sector ${sec} holds a confirmed sighting or credible lead and no team is heading there.`, sector: sec, action: 'create-assignment' });
  }
  const strong = s.detections.filter((d) => d.decision === 'pending' && d.issueKey && (d.confidence ?? 1) >= 0.5).sort((a, b) => reviewRank(b) - reviewRank(a));
  // Ordered like the Review queue: field reports, then the most confident detections. This is the order
  // to work through them, not a claim about how much each decision would move the map (plan-shift says that).
  if (strong.length) steps.push({ priority: 3, what: `${strong.length} strong detection${strong.length > 1 ? 's' : ''} or report${strong.length > 1 ? 's' : ''} not reviewed yet. In Review order (reports, then most confident first): ${strong.slice(0, 3).map((d) => d.id).join(', ')}.`, order: 'most confident first', issueKey: strong[0].issueKey, action: 'record-decision' });
  const top = s.ranked[0];
  if (top) steps.push({ priority: 4, what: `Next sector to search: ${top.sector}. ${reasonFor(top, s.ranked)}`, sector: top.sector, alternatives: alternativesOf(s.ranked), action: 'create-assignment' });
  // When the top two are tied, the cheapest search that would settle pick 1 is worth doing first.
  if (top && s.ranked[1] && !s.confirmedSectors.size) {
    const c = cheapestSearch(planContextOf(s), s.map.looks, { map: { state: s.map.state, missed: s.map.missed } });
    if (c?.topTwoTied && c.cheapest) steps.push({ priority: 4, what: c.says, sector: c.cheapest.sector, pod: pct(c.cheapest.pod), minutes: c.cheapest.minutes, action: 'create-assignment', kind: 'cheapest-search' });
  }
  steps.sort((a, b) => a.priority - b.priority);
  return { overdueAfterHours: overdueHours, steps, note: s.scn.kind === 'training' ? 'Training mission: no real person is missing.' : undefined };
}

export const SHIFT_TEAMS_DEFAULT = DEFAULT_TEAMS;
const SHIFT_REVIEW_COUNT = 3;
/** Below this many percentage points, no pending photo review moves the map enough to put it first. */
export const REVIEW_MOVES_MAP_PP = 0.5;

/**
 * The pending items worth reviewing before anything else, from detectionList's output: field reports
 * first (marked a credible lead, a report puts its sector first and reorders the plan), then photos
 * whose "Not a person" would move their sector's chance by REVIEW_MOVES_MAP_PP points or more, largest
 * change first. A photo that moves the map by less is never listed, however confident. Used by
 * plan-shift, the page's Plan the shift, and the proactive proposal, so all three agree.
 */
export function reviewFirstItems(detections) {
  const isReport = (d) => String(d.source ?? '').startsWith('field report');
  return [
    ...detections.filter((d) => d.decision === 'pending' && !d.ifNotAPerson && isReport(d)),
    ...detections
      .filter((d) => d.decision === 'pending' && d.ifNotAPerson && d.ifNotAPerson.dropInPercentagePoints >= REVIEW_MOVES_MAP_PP)
      .sort((a, b) => b.ifNotAPerson.dropInPercentagePoints - a.ifNotAPerson.dropInPercentagePoints),
  ];
}
const NOTHING_WRITTEN = 'Nothing was written: this is a plan. No assignment, decision or result was recorded.';
export const TEAM_ADVICE_NOTE =
  'teamAdvice: which team goes where and the POD each can expect, from the team sizes and hours given and the assumptions in its last line. Quote the lines as given; never add figures of your own.';
const planTeamNote = (t) => (!t ? '' : `, ${t.name}${t.people ? `, ${t.people} ${t.people === 1 ? 'person' : 'people'}` : ''}`);

/**
 * Plan the next shift in one read: (1) the pending detections and reports whose decision would move
 * the map most (the review-impact ranking of detectionList), (2) where to send the teams (planTeams,
 * which leaves out sectors with a team out), (3) a radio briefing for each planned sector
 * (teamBriefing), (4) teams that are back and need a POD (nextSteps), and (5) a numbered list of the
 * writes the agent would make, each naming the action and its inputs, to run one at a time only after
 * the user approves. It composes existing reads and adds no maths. It writes nothing.
 * Decisions on detections are the reviewer's own, so record-decision is never proposed.
 */
export async function shiftPlan(projectKey, teamsIn, { teamNotes = null, hoursAvailable = null } = {}) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  if (s.found) {
    return {
      personFound: foundForAgent(s.found),
      message: `${FOUND_MESSAGE} There is no shift to plan; offer the after-action report instead.`,
      writesToApprove: [],
      nothingWritten: NOTHING_WRITTEN,
    };
  }
  const [planned, review, todo] = await Promise.all([planTeams(projectKey, teamsIn, { teamNotes, hoursAvailable }), detectionList(projectKey, 'pending', 'impact'), nextSteps(projectKey)]);
  const teams = planned.teamsAsked ?? planned.teamsCounted;
  const briefings = await Promise.all(planned.plan.map((p) => teamBriefing(projectKey, p.sector)));

  // Review first: only items whose decision could move the map by REVIEW_MOVES_MAP_PP or more (see
  // reviewFirstItems). When none does, the list is left empty and a plain line says so.
  const pendingCount = s.detections.filter((d) => d.decision === 'pending').length;
  const moving = reviewFirstItems(review.detections);
  const largestDrop = Math.max(0, ...review.detections.filter((d) => d.ifNotAPerson).map((d) => d.ifNotAPerson.dropInPercentagePoints));
  const movesMap = moving.length > 0;
  // Say the basis, so it reads alongside the to-do list (which lists strong detections most confident
  // first): no single decision moves the map enough to jump the queue, so confidence order stands.
  const largestText = `${Math.floor(largestDrop * 100) / 100}`; // floor: never shows 0.5 for a change under 0.5
  const noneMoves =
    pendingCount === 1
      ? `The 1 detection or report waiting would not move any sector's chance by ${REVIEW_MOVES_MAP_PP} percentage points or more (at most ${Number(largestText) ? largestText : '0.01'} points).`
      : `None of the ${pendingCount} detections or reports waiting would move any sector's chance by ${REVIEW_MOVES_MAP_PP} percentage points or more (the largest is ${Number(largestText) ? largestText : 'less than 0.01'} points).`;
  const sweepOn = s.scn.waves.length > 0 && s.mission.wavesReleased < s.scn.waves.length;
  const reviewNote = !pendingCount ? (sweepOn ? `Nothing is waiting for review yet. The drone sweep is still running (${s.mission.wavesReleased} of ${s.scn.waves.length} waves flown), so more will arrive.` : 'Nothing is waiting for review.') : movesMap ? null : `${noneMoves} Review them in the Review queue's order, most confident first, when someone is free.`;
  const reviewFirst = (movesMap ? moving.slice(0, SHIFT_REVIEW_COUNT) : []).map((d) => ({
    id: d.id,
    issueKey: d.issueKey,
    ...(d.issue ? { issue: d.issue } : {}),
    sector: d.sector,
    source: d.source,
    confidence: d.confidence,
    why: d.ifNotAPerson
      ? `${d.ifNotAPerson.says}, a change of ${d.ifNotAPerson.dropInPercentagePoints} percentage points.`
      : `A field report not reviewed yet: marked a credible lead, it puts sector ${d.sector} first until a team searches it.`,
  }));
  const plan = planned.plan.map((p, i) => ({ ...planRow(p, i), radioBriefing: briefings[i]?.radioBriefing ?? null }));
  const teamsBack = todo.steps.filter((x) => x.action === 'record-search-result').map((x) => ({ sector: x.sector, issueKey: x.issueKey, what: x.what }));
  const teamsOverdue = todo.steps.filter((x) => x.action === 'brief-team' && x.issueKey).map((x) => ({ sector: x.sector, issueKey: x.issueKey, what: x.what }));
  // The plan's id travels with each write, so the first approved create records the plan for check-plan.
  const planId = plan.length ? encodePlanId({ at: planTimeOf(s), sectors: plan.map((p) => p.sector), chance: planned.plan.at(-1)?.cumulativePos ?? 0, teams: plan.length, named: isSegmentLayout(s.map.sectorsPerSide) }) : null;
  const sizes = (planned.teamFor ? Object.values(planned.teamFor) : []).map((t) => t?.people).filter(Boolean);
  const ins = plan.length
    ? insightsOf(s, {
        teams: plan.length,
        teamsGiven: planned.teamsAsked != null || !blankInput(teamNotes),
        hoursGiven: hoursFrom(hoursAvailable).given,
        people: sizes.length ? Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length) : null,
        deadline: Date.now() + 30000,
      })
    : null;
  const writesToApprove = plan.map((p, i) => ({
    n: i + 1,
    action: 'create-assignment',
    inputs: { projectKey, sector: p.sector, planId },
    what: `Create the assignment for sector ${p.sector} (team ${p.team}${planTeamNote(planned.teamFor?.[p.sector])}): ${p.chanceHereNow} chance the person is there now; ${p.chanceThisTeamFindsThemIfEarlierFindNobody} chance that team finds them${p.team > 1 ? ' if the teams before it find nobody' : ''}.`,
  }));
  const last = plan[plan.length - 1];
  const summary = [
    planned.teamsNote ?? null,
    reviewFirst.length
      ? `Review ${reviewFirst.map((d) => d.id).join(', ')} first${pendingCount > reviewFirst.length ? ` (${pendingCount} are waiting in all)` : ''}.`
      : reviewNote,
    plan.length
      ? `Send ${plan.length} team${plan.length === 1 ? '' : 's'} to ${plan.map((p) => p.sector).join(', ')}: together a ${last.chanceFoundByPlanSoFar} chance of finding the person, at ${pct(planned.teamPod)} POD each${isSegmentLayout(layoutOf(s.scn)) ? ' in a segment of average size (more in a smaller segment, less in a larger one)' : ''}.`
      : planned.message ?? 'No sector is free to plan.',
    teamsBack.length ? `${teamsBack.length} team${teamsBack.length === 1 ? ' is' : 's are'} back and need${teamsBack.length === 1 ? 's' : ''} a POD: ${teamsBack.map((t) => t.sector).join(', ')}.` : 'No team is back waiting for a POD.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    mission: s.mission.name ?? s.scn.name,
    teamsAsked: teams,
    teamsPlanned: plan.length,
    ...(planned.teamsNote ? { teamsNote: planned.teamsNote } : {}),
    assumedTeamPod: pct(planned.teamPod),
    summary,
    ...(planned.teamAdvice ? { teamAdvice: planned.teamAdvice, teamAdviceNote: TEAM_ADVICE_NOTE } : {}),
    pendingReviewCount: pendingCount,
    reviewFirst,
    ...(reviewNote ? { reviewNote } : {}),
    plan,
    ...(plan.length ? { table: planTable(plan), tableNote: PLAN_TABLE_NOTE } : {}),
    teamsBack,
    teamsOverdue,
    writesToApprove,
    ...(planId ? { planId } : {}),
    ...(ins
      ? {
          fragility: ins.fragility,
          ...(ins.fragilityLine ? { fragilityLine: ins.fragilityLine } : {}),
          cheapestSearch: ins.cheapestSearch,
          questionsThatChangeThePlan: ins.questions.list,
          ...(ins.questions.line ? { questionsLine: ins.questions.line } : {}),
        }
      : {}),
    ...(planned.message ? { message: planned.message } : {}),
    howToReadPlan: PLAN_HOW_TO_READ,
    howToUse:
      'Present the summary, the review list (or reviewNote when it is empty), the plan as the table field shown exactly as given (never rename its columns; only "Chance here now" is a POA) followed by tableNote, the teamAdvice lines as given when present (which team goes where and its expected POD, with the assumptions), each radio briefing, and the teams that are back. Then ask the user before each item in writesToApprove and run it with the named action and inputs, one at a time, only after they agree. Detection decisions and team PODs are the user\'s own: ask for them, never propose them. Quote fragility, cheapestSearch and questionsThatChangeThePlan lines as given (or fragilityLine and questionsLine); ask only those questions. After the approved creates, run check-plan. Sectors are reported by how thoroughly they were searched (POD); a searched sector can still hold the person.',
    nothingWritten: NOTHING_WRITTEN,
    note: s.scn.kind === 'training' ? 'Training mission: no real person is missing.' : undefined,
  };
}

/**
 * Shift handover: what happened since a time (default the last 12 hours), how the map moved because of
 * it, which teams are still out, and what is waiting. The map "then" is rebuilt from the same records
 * with every decision and search after the cutoff left out, so the change is exactly what those
 * records did (sweep waves released since then are counted in both, so they do not show as a change).
 */
export async function handover(projectKey, since) {
  const s = await snapshot(projectKey);
  if (!s) return notStarted(projectKey);
  const now = Date.now();
  let cut;
  const h = Number(since);
  if (since == null || since === '') cut = now - 12 * 3600e3;
  else if (Number.isFinite(h) && h > 0 && h <= 24 * 14) cut = now - h * 3600e3;
  else if (Number.isFinite(Date.parse(since))) cut = Date.parse(since);
  else throw new Error('Give "since" as a number of hours (for example 6) or a date and time.');
  cut = Math.max(cut, Date.parse(s.mission.startedAt) || cut);
  const cutIso = new Date(cut).toISOString();
  const decisionsThen = Object.fromEntries(
    Object.entries(s.decisions).map(([id, r]) => [id, r.decidedAt && r.decidedAt > cutIso ? { ...r, decision: undefined } : r]),
  );
  const assignmentsThen = Object.fromEntries(
    Object.entries(s.assignments).map(([sec, a]) => [
      sec,
      {
        ...a,
        earlier: (a.earlier ?? []).filter((x) => !x.searchedAt || x.searchedAt <= cutIso),
        status: a.status === 'searched' && a.searchedAt > cutIso ? 'open' : a.status,
      },
    ]),
  );
  const mapThen = computeMap(s.mission, s.scn, decisionsThen, assignmentsThen);
  const poaThen = sectorProbabilities(mapThen.state, mapThen.grid, mapThen.sectorsPerSide);
  const covThen = sectorCoverage(mapThen.missed, s.scn.prior, mapThen.grid, mapThen.sectorsPerSide);
  const moved = Object.keys(s.poa)
    .map((sec) => ({ sector: sec, poaThen: poaThen[sec], poaNow: s.poa[sec], podThen: covThen[sec], podNow: s.coverage[sec] }))
    .filter((x) => Math.abs(x.poaNow - x.poaThen) >= 0.005 || x.podNow - x.podThen >= 0.005)
    .sort((a, b) => Math.abs(b.poaNow - b.poaThen) - Math.abs(a.poaNow - a.poaThen))
    .slice(0, 6)
    .map((x) => ({ sector: x.sector, chancePersonIsHere: `${pct(x.poaThen)} -> ${pct(x.poaNow)}`, searchedPod: `${pct(x.podThen)} -> ${pct(x.podNow)}` }));
  const teamsOut = Object.entries(s.assignments)
    .filter(([, a]) => isTeamOut(a))
    .map(([sec, a]) => ({ sector: sec, issueKey: a.issueKey, sentAt: a.createdAt, backAndWaitingForPod: !!a.returnedAt }));
  const events = s.events.filter((e) => e.at > cutIso).reverse();
  const count = (dec) => s.detections.filter((d) => d.decision === dec).length;
  return {
    since: cutIso,
    events: events.map((e) => ({ at: e.at, what: e.what, issueKey: e.issueKey ?? undefined })),
    mapChanges: moved,
    overallChanceFoundBySearchingSoFar: `${pct(overallPodOf(s.scn.prior, mapThen.missed))} -> ${pct(s.overallPod)}`,
    teamsOut,
    openTasks: openTasksOf(s.mission).map((t) => ({ id: t.id, type: t.kind, what: t.what, team: t.team ?? null, issueKey: t.issueKey, startedAt: t.createdAt })),
    briefing: briefingOf(s.mission),
    operationalPeriod: periodOf(s.mission),
    waitingForReview: count('pending'),
    unsure: count('unsure'),
    droneSweep: !s.found && s.scn.waves.length > 0 && s.mission.wavesReleased < s.scn.waves.length ? `${s.mission.wavesReleased} of ${s.scn.waves.length} waves flown; more detections will arrive` : undefined,
    personFound: s.found ? foundForAgent(s.found) : null,
    nextRecommendations: s.found ? [] : s.ranked.slice(0, 3).map((r) => ({ sector: r.sector, reason: reasonFor(r, s.ranked) })),
    note: s.scn.kind === 'training' ? 'Training mission: no real person is missing.' : undefined,
  };
}

/** The open assignment for a sector label ("B2") or an assignment issue key ("MOBL-130"). */
export async function resolveAssignment(projectKey, ref) {
  const r = String(ref ?? '').trim().toUpperCase();
  // A sector name of the running mission (any case), else an assignment issue key.
  const running = await kvs.get(missionKey(projectKey));
  let sector = (running && !running.resetting ? resolveSector(layoutOf(scenarioOf(running)), ref) : null) ?? (/^[A-Z]\d{1,2}$/.test(r) ? r : null);
  const byName = !!sector;
  if (!sector) {
    // Only an issue of this project: the property is read as the app, so never look outside it.
    const prop = /^[A-Z][A-Z0-9_]+-\d+$/.test(r) && r.startsWith(`${projectKey}-`) ? await jira.getIssueProperty(r, PROPERTY) : null;
    if (prop?.kind !== 'assignment') throw new Error(`"${ref}" is not a sector label or a Sightline assignment issue.`);
    const mission = await kvs.get(missionKey(projectKey));
    if (mission && !issueInMission(mission, prop, await kvs.get(asgKey(projectKey, prop.sector)), r)) throw new Error(EARLIER_MISSION_MESSAGE);
    sector = prop.sector;
  }
  const a = await kvs.get(asgKey(projectKey, sector));
  if (!a) throw new Error(`Sector ${sector} has no team assignment in this mission. Create one first.`);
  if (a.status === 'recalled') throw new Error(`The team for sector ${sector} was ${recalledWords(a)} (${a.issueKey}). No search result can be recorded for it.`);
  if (!byName && a.issueKey !== r) throw new Error(`${r} is an earlier assignment for sector ${sector}; the open one is ${a.issueKey}.`);
  if (a.status === 'searched') throw new Error(`Sector ${sector} was already recorded as searched (${a.issueKey}). Assign a new team to search it again.`);
  return { sector, issueKey: a.issueKey };
}

/**
 * A made-up GPX track for trying "From GPS track" on a sector: parallel passes 20 m apart over the
 * western 60% of the sector's bounding box, as a team that ran out of time would leave it. It goes
 * through the same path as an uploaded file. Writes nothing.
 */
export async function sampleTrack(projectKey, sectorIn) {
  const { mission: stored } = await load(projectKey);
  if (!stored) throw new Error('No mission is running in this project.');
  const scn = scenarioOf(stored);
  const L = layoutOf(scn);
  const sector = resolveSector(L, String(sectorIn ?? ''));
  if (!sector) throw noSector(sectorIn, L);
  const cells = cellsInSector(scn.grid, L, sector);
  const { cols, cellM } = scn.grid;
  const rows = cells.map((c) => Math.floor(c / cols));
  const colsOf = cells.map((c) => c % cols);
  const box = { x0: Math.min(...colsOf) * cellM, x1: (Math.max(...colsOf) + 1) * cellM, y0: Math.min(...rows) * cellM, y1: (Math.max(...rows) + 1) * cellM };
  return { sector, sweepWidthM: 25, gpx: sampleTrackGpx(scn.grid, box, { name: `Sample track for ${sector} (made up)` }) };
}

/**
 * A team is back and found nobody: record how thoroughly it searched.
 *
 * `pod` is the team's own estimate (one of POD_CHOICES), or null when only the effort is given.
 * `effort` ({ spacingM, sweepWidthM }, metres) adds the coverage cross-check: POD = 1 - e^(-W/S),
 * continuous and held at the mission's POD ceiling. With both, the map credits the LOWER of the two
 * (conservative: a sector is never credited with more searching than either figure supports), and
 * both are kept on the record and shown (src/lib/coverage.js).
 *
 * A result can arrive on two channels at once (a "POD 70" comment and a click in the panel, or a
 * Rovo approval). As in createAssignment, a short claim record for this assignment issue, written
 * and read back, lets only one of them go on; the status is checked only after the claim is held, and
 * the record is read back after it is written, so only the writer whose result id is stored posts the
 * Jira comment and moves the issue. The other gets "already recorded" and nothing is posted twice.
 *
 * `track` ({ text, sweepWidthM }): a GPS track instead of a POD; the map is credited cell by cell (src/lib/track.js).
 */
export async function completeAssignment(projectKey, issueKey, pod, accountId, via, { effort = null, debrief = null, track = null } = {}) {
  // A GPS track (GPX or GeoJSON text, and the sweep width) replaces the typed POD: the map is
  // credited cell by cell along the walked path. It is read and checked before anything is claimed.
  const segments = track ? parseTrack(track.text) : null;
  if (segments) {
    pod = null;
    effort = null;
  }
  const teamGiven = pod != null && pod !== '' && !(effort && !(Number(pod) > 0));
  if (teamGiven && !POD_CHOICES.includes(pod)) throw new Error(`POD must be one of ${POD_CHOICES.join(', ')}`);
  // The optional debrief (completed, clues, not covered) is checked before anything is claimed or written.
  debrief = normalizeDebrief(debrief ?? {});
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (prop?.kind !== 'assignment') throw new Error('This issue is not a Sightline assignment.');
  const key = asgKey(projectKey, prop.sector);
  const claimKey = `${key}:result:${issueKey}`;
  const busyMsg = `A search result for sector ${prop.sector} is being recorded by someone else right now. Refresh to see it.`;
  const token = await takeClaim(claimKey, ASSIGN_CLAIM_MS);
  if (!token) throw new Error(busyMsg);
  try {
    return await completeAssignmentClaimed(projectKey, issueKey, pod, accountId, via, { effort, debrief, teamGiven, prop, key, token, segments, sweepWidthM: track?.sweepWidthM });
  } finally {
    // The claim expires on its own; a failed cleanup must not turn a recorded result into an error.
    await dropClaim(claimKey, token);
  }
}

async function completeAssignmentClaimed(projectKey, issueKey, pod, accountId, via, { effort, debrief, teamGiven, prop, key, token, segments = null, sweepWidthM = null }) {
  const a = await kvs.get(key);
  const current = await kvs.get(missionKey(projectKey));
  if (current && a && !issueInMission(current, prop, a, issueKey)) throw new Error(EARLIER_MISSION_MESSAGE);
  if (!a || a.issueKey !== issueKey) throw new Error('This assignment is not part of the current mission.');
  if (a.status === 'searched') throw new Error(`Sector ${prop.sector} was already recorded as searched.`);
  if (a.status === 'recalled') throw new Error(`The team for sector ${prop.sector} was ${recalledWords(a)}. No search result can be recorded for it.`);
  const podCap = current ? scenarioOf(current).params.podCap ?? 1 : 1;
  let cross = {};
  if (segments) {
    if (!current) throw new Error('This assignment belongs to a mission that has ended or was reset.');
    const scn = scenarioOf(current);
    const credit = trackCredit(scn.grid, segments, { sweepWidthM, podCap });
    const sum = sectorSummary(credit.cells, cellsInSector(scn.grid, layoutOf(scn), prop.sector), scn.prior);
    if (credit.onMapM === 0) throw new Error('The track never enters the search map. Check that this is the right team\'s track.');
    if (sum.pod < 0.01) throw new Error(`The track barely enters sector ${prop.sector} (it touches ${Math.round(sum.touchedShare * 100)}% of its cells). Check that this is the right team's track, or record a POD instead.`);
    pod = sum.pod;
    cross = { track: { sweepWidthM: Number(sweepWidthM), lengthM: credit.lengthM, onMapM: credit.onMapM, gapsM: credit.gapsM, touchedShare: Math.round(sum.touchedShare * 1000) / 1000, cells: credit.cells, line: credit.line } };
  } else {
    const check = crossCheckPod({ podTeam: teamGiven ? pod : null, effort, podCap });
    cross = check.podCoverage == null ? {} : { podTeam: check.podTeam, podCoverage: check.podCoverage, effort: check.effort };
    pod = check.pod;
    // An incomplete search: the POD is for the part searched, so the sector as a whole is credited
    // with that POD times the share searched. Crediting the whole sector at the part's POD would
    // count ground nobody walked.
    if (debrief?.completed === false) {
      if (debrief.covered == null) throw new Error(NEED_SHARE_MESSAGE);
      cross = { ...cross, podPart: pod, covered: debrief.covered };
      pod = Math.round(pod * debrief.covered * 1000) / 1000;
    }
  }
  // A track measures what was covered, so a typed share is not kept beside it.
  if (segments && debrief?.covered != null) {
    const { covered: _dropped, ...rest } = debrief;
    debrief = rest;
  }
  const at = new Date().toISOString();
  // Written under the mission lock on the latest copy of the record, only while the mission runs and
  // the team is still out on this very issue (a recall or Reset may have landed meanwhile).
  const w = await inMission(projectKey, missionIdOf(current), async () => {
    const now = await kvs.get(key);
    if (!now || now.issueKey !== issueKey || !isTeamOut(now)) return { stale: now?.status ?? 'gone' };
    await kvs.set(key, fitRecord({ ...now, status: 'searched', pod, ...cross, ...(debrief ? { debrief } : {}), searchedBy: accountId, searchedAt: at, resultId: token, ...(via ? { searchedVia: via } : {}) }));
    return {};
  });
  if (!w.current) throw new Error('This assignment belongs to a mission that has ended or was reset.');
  if (w.stale === 'recalled') throw new Error(`The team for sector ${prop.sector} was recalled, so no search result can be recorded for it. Assign the sector again to search it.`);
  if (w.stale) throw new Error(`Sector ${prop.sector} was already recorded as searched.`);
  await Promise.all([
    // A result reported by a field team comment gets one answer on the issue: the reply that the
    // comment handler posts (it names the person, the change in chance and the next sector).
    via === 'comment'
      ? null
      : jira.addComment(issueKey, [
          jira.adf.p(
            jira.adf.strong('Sightline: '),
            ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('Someone')]),
            jira.adf.text(` recorded sector ${prop.sector} as searched at ${pct(pod)} POD${podNoteSuffix({ pod, ...cross })}${via === 'rovo' || via === 'mcp' ? viaPhrase(via) : ''}. Nobody was found; the map moves probability to other sectors. The sector is not declared empty.`),
          ),
          // The team's debrief, when one was given (ICS 204: completed or not, clues, areas not covered).
          ...(debrief
            ? [
                jira.adf.p(
                  jira.adf.strong('Team debrief: '),
                  jira.adf.text(`${debriefText(debrief)}${debrief.clues ? ' Report each clue with Report a sighting so it becomes its own issue.' : ''}`),
                ),
              ]
            : []),
        ]).catch(softJira('search result comment')),
    jira.transitionToCategory(issueKey, 'done'), // the team is back: the assignment is finished
  ]);
  return getIssueView(projectKey, issueKey);
}

// ---------- after-action report ----------

const ADF = {
  heading: (level, t) => ({ type: 'heading', attrs: { level }, content: [jira.adf.text(t)] }),
  bullets: (items) => ({ type: 'bulletList', content: items.map((content) => ({ type: 'listItem', content: [jira.adf.p(...content)] })) }),
  table: (head, rows) => ({
    type: 'table',
    attrs: { isNumberColumnEnabled: false, layout: 'default' },
    content: [
      { type: 'tableRow', content: head.map((h) => ({ type: 'tableHeader', attrs: {}, content: [jira.adf.p(jira.adf.strong(h))] })) },
      ...rows.map((r) => ({ type: 'tableRow', content: r.map((c) => ({ type: 'tableCell', attrs: {}, content: [jira.adf.p(...(Array.isArray(c) ? c : [jira.adf.text(String(c))]))] })) })),
    ],
  }),
};

/** Write the mission's after-action report as a Jira issue: what was seen, decided, searched, and what is left. */
/**
 * How a time reads on the report: in the time zone of whoever wrote it (the page sends its zone),
 * with the zone named, so it matches the radio log and the clocks at the command post. Without a
 * zone (the agent, an old page) it is UTC.
 */
export function stampIn(timeZone) {
  let fmt = null;
  if (typeof timeZone === 'string' && timeZone.length <= 64) {
    try {
      fmt = new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' });
    } catch {
      fmt = null;
    }
  }
  return (at) => {
    const d = new Date(at);
    if (at == null || Number.isNaN(+d)) return 'time not recorded';
    return fmt ? fmt.format(d) : d.toUTCString();
  };
}

export async function createAfterActionReport(projectKey, accountId, via, timeZone) {
  // One report at a time: two people pressing the button together get one issue, not two.
  const key = `${missionKey(projectKey)}:aar:claim`;
  const token = await takeClaim(key, ASSIGN_CLAIM_MS);
  if (!token) throw new Error('An after-action report is being written by someone else right now. Refresh to see it.');
  try {
    return await writeAfterActionReport(projectKey, accountId, via, timeZone);
  } finally {
    await dropClaim(key, token);
  }
}

async function writeAfterActionReport(projectKey, accountId, via, timeZone) {
  const stamp = stampIn(timeZone);
  const s = await snapshot(projectKey);
  if (!s) throw new Error(NO_MISSION);
  const { mission, scn, detections, assignments, map, poa, coverage } = s;
  const name = mission.name ?? scn.name;
  const now = new Date().toISOString();
  const count = (dec) => detections.filter((d) => d.decision === dec).length;
  const searchCount = Object.values(assignments).reduce((sum, a) => sum + searchesOf(a).length, 0);
  const found = s.found;
  const decidedTimes = detections.filter((d) => d.decidedAt && d.decision === 'confirmed').map((d) => d.decidedAt).sort();
  const mention = (id) => (id ? jira.adf.mention(id) : jira.adf.text('unknown'));
  const base = await jira.siteUrl();
  const issueLink = (k) => (k ? jira.adf.text(k, [{ type: 'link', attrs: { href: `${base}/browse/${k}` } }]) : jira.adf.text('-'));
  const sectors = sectorLabels(map.sectorsPerSide).sort((a, b) => poa[b] - poa[a]);
  const segmentMission = isSegmentLayout(map.sectorsPerSide);
  // The whole decision log goes on the report, oldest first: the newest entries in the description and
  // the earlier ones as comments, because ending a real mission removes the stored log.
  const logLine = (e) => [jira.adf.text(`${stamp(e.at)} — `), mention(e.by), jira.adf.text(` — ${e.what}`), ...(e.issueKey ? [jira.adf.text(' '), issueLink(e.issueKey)] : [])];
  const wholeLog = s.events.slice().reverse();
  const earlierLog = wholeLog.slice(0, Math.max(0, wholeLog.length - AAR_LOG_INLINE));
  const top = s.ranked[0];
  const score = scorecardOf(scn, detections);
  const accountability = agentAccountability({ mission, decisions: s.decisions, assignments, thisReport: { by: accountId, via } });
  const pc0 = (x) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);

  const content = [
    ...(scn.kind === 'training'
      ? [jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Real aerial test photos on a simulated flight path. No real person was missing.'))]
      : []),
    jira.adf.p(
      jira.adf.text(`Mission "${name}", started ${stamp(mission.startedAt)} by `),
      mention(mission.startedBy),
      jira.adf.text(`. Report written ${stamp(now)} by `),
      mention(accountId),
      jira.adf.text(via === 'rovo' || via === 'mcp' ? `${viaPhrase(via)}.` : '.'),
    ),
    ADF.heading(2, 'Outcome'),
    found
      ? jira.adf.p(
          jira.adf.strong('Person found. '),
          jira.adf.text(
            `Found in sector ${found.sector} at ${stamp(found.at)}, ${found.minutesFromStart} minute${found.minutesFromStart === 1 ? '' : 's'} after the mission started and after ${found.teamsSent} team${found.teamsSent === 1 ? '' : 's'} had been sent. `,
          ),
          ...(found.detectionId ? [jira.adf.text(`Led by ${found.detectionId} `), issueLink(found.issueKey), jira.adf.text('. ')] : []),
          ...(foundDetailText(found) ? [jira.adf.text(`${foundDetailText(found)} `)] : []),
          jira.adf.text('Marked found by '),
          mention(found.by),
          jira.adf.text(`. By then the searching recorded had a ${pct(found.overallPod)} chance of having found the person, wherever the starting map put them.${found.note ? ` Note: ${found.note}` : ''}`),
        )
      : jira.adf.p(
          ...(suspendedOf(mission)
            ? [jira.adf.strong('Search suspended. '), jira.adf.text(`Suspended at ${stamp(suspendedOf(mission).at)} by `), mention(suspendedOf(mission).by), jira.adf.text(`. Reason: ${endStop(suspendedOf(mission).reason)} `)]
            : [jira.adf.strong('Search still open. ')]),
          jira.adf.text(
            `Nobody has marked the person found. ${Math.max(0, Math.round((Date.parse(now) - Date.parse(mission.startedAt)) / 60000))} minutes into the mission, ${s.teamsSent} team${s.teamsSent === 1 ? ' has' : 's have'} been sent and the searching recorded has a ${pct(s.overallPod)} chance of having found the person, wherever the starting map put them.`,
          ),
        ),
    ...(briefingRows(mission).filter(([k]) => k !== 'Operational period').length ? [ADF.heading(2, 'Team briefing notes'), jira.adf.p(jira.adf.text('As they stood when this report was written. Every change is in the decision log.')), ADF.table(['Field', 'Value'], briefingRows(mission).filter(([k]) => k !== 'Operational period'))] : []),
    // Each operational period with when it started and what it set out to do; searches recorded in it.
    ...((mission.periods ?? []).length
      ? [
          ADF.heading(2, 'Operational periods'),
          ADF.table(
            ['Period', 'Started', 'Objectives', 'Searches recorded'],
            [{ at: mission.startedAt, objectives: '' }, ...mission.periods].map((p, i, all) => {
              const from = Date.parse(p.at);
              const to = all[i + 1] ? Date.parse(all[i + 1].at) : Infinity;
              const n = Object.values(assignments).reduce((sum, a) => sum + searchesOf(a).filter((x) => Date.parse(x.searchedAt ?? mission.startedAt) >= from && Date.parse(x.searchedAt ?? mission.startedAt) < to).length, 0);
              return [String(i + 1), stamp(p.at), p.objectives || 'none recorded', String(n)];
            }),
          ),
        ]
      : []),
    ADF.heading(2, 'Summary'),
    ADF.bullets([
      [
        jira.adf.text(
          segmentMission
            ? `${mission.geo?.lkpNow ? `Planning point ${scn.lkp.lat.toFixed(5)}, ${scn.lkp.lon.toFixed(5)}; last known point, recorded later, ${mission.geo.lkpNow.lat.toFixed(5)}, ${mission.geo.lkpNow.lon.toFixed(5)}` : `Last known point ${scn.lkp.lat.toFixed(5)}, ${scn.lkp.lon.toFixed(5)}`}; ${sectors.length} search segments imported from a CalTopo or SARTopo file, ${mappedAreaKm2(map.grid, map.sectorsPerSide).toFixed(2)} km² in all.`
            : `${mission.geo?.lkpNow ? `Planning point ${scn.lkp.lat.toFixed(5)}, ${scn.lkp.lon.toFixed(5)}; last known point, recorded later, ${mission.geo.lkpNow.lat.toFixed(5)}, ${mission.geo.lkpNow.lon.toFixed(5)}` : `Last known point ${scn.lkp.lat.toFixed(5)}, ${scn.lkp.lon.toFixed(5)}`}; mapped area ${(sectorAreaKm2(map.grid, map.sectorsPerSide) * map.sectorsPerSide ** 2).toFixed(2)} km² in ${map.sectorsPerSide ** 2} sectors.`,
        ),
      ],
      ...(scn.waves.length ? [[jira.adf.text(`Drone sweep: ${mission.wavesReleased} of ${scn.waves.length} waves flown.`)]] : []),
      [jira.adf.text(`${detections.length} detections and reports: ${count('confirmed')} confirmed, ${count('dismissed')} dismissed, ${count('unsure')} unsure, ${count('pending')} still need review.${!found && scn.waves.length > 0 && mission.wavesReleased < scn.waves.length ? ' The drone sweep was still running when this was written, so these counts are so far.' : ''}`)],
      [jira.adf.text(`${s.teamsSent} sector assignment${s.teamsSent === 1 ? '' : 's'}, ${searchCount} searched with results recorded.`)],
      ...(decidedTimes.length ? [[jira.adf.text(`First confirmed sighting decided ${stamp(decidedTimes[0])}, ${Math.round((Date.parse(decidedTimes[0]) - Date.parse(mission.startedAt)) / 60000)} minutes after the mission started.`)]] : []),
      [jira.adf.text(`Probability the person is outside the mapped area: ${pct(map.state.outside)}${map.state.outside > 0.2 ? ' — consider widening the search area.' : '.'}`)],
      ...(top && !found ? [[jira.adf.strong('Next recommended sector: '), jira.adf.text(`${top.sector}. ${reasonFor(top, s.ranked)}`)]] : []),
    ]),
    ADF.heading(2, segmentMission ? 'Segments' : 'Sectors'),
    ADF.table(
      segmentMission ? ['Segment', 'Area', 'Chance person is here (POA)', 'Searched so far (POD)', 'Assignment'] : ['Sector', 'Chance person is here (POA)', 'Searched so far (POD)', 'Assignment'],
      sectors.map((sec) => [
        sec,
        ...(segmentMission ? [`${sectorAreaKm2(map.grid, map.sectorsPerSide, sec).toFixed(2)} km²`] : []),
        pct(poa[sec]),
        pct(coverage[sec]),
        assignments[sec] ? [issueLink(assignments[sec].issueKey), ...(assignments[sec].team ? [jira.adf.text(` ${teamLabel(assignments[sec].team)},`)] : []), jira.adf.text(assignments[sec].status === 'searched' ? ` searched at ${pct(assignments[sec].pod)}${podNoteSuffix(assignments[sec])}${assignments[sec].debrief ? `. Debrief: ${debriefText(assignments[sec].debrief)}` : ''}` :assignments[sec].status === 'recalled' ? ' recalled' : ' open')] : '-',
      ]),
    ),
    ...((mission.tasks ?? []).length
      ? [
          ADF.heading(2, 'Route and containment tasks'),
          jira.adf.p(jira.adf.text('Tracked beside the sector searches. They give no search credit on the probability map.')),
          ADF.table(
            ['Task', 'Type', 'What', 'Team', 'Started', 'Ended', 'Reported'],
            mission.tasks.map((t) => [[issueLink(t.issueKey), jira.adf.text(` ${t.id}`)], TASK_KINDS[t.kind], t.what, t.team ?? '—', stamp(t.createdAt), t.closedAt ? stamp(t.closedAt) : 'still open', t.result ?? '—']),
          ),
        ]
      : []),
    ADF.heading(2, 'Confirmed sightings and credible leads'),
    ...(count('confirmed')
      ? [
          ADF.table(
            ['ID', 'Issue', 'Sector', 'Location', 'Decided by'],
            detections
              .filter((d) => d.decision === 'confirmed')
              .map((d) => [d.id, [issueLink(d.issueKey)], d.sector, `${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}`, [mention(d.decidedBy)]]),
          ),
        ]
      : [jira.adf.p(jira.adf.text('None.'))]),
    ...(score && score.decided
      ? [
          ADF.heading(2, 'Training score: the review against the dataset labels'),
          ADF.table(
            ['Measure', 'This team', 'Published human reference'],
            [
              ['Detections decided and scored', String(score.decided), '-'],
              ['Correct decisions', `${score.correct} of ${score.decided}`, '-'],
              ['Labelled people confirmed', String(score.found), '-'],
              ['Labelled people dismissed (missed)', String(score.missed), '-'],
              ['Confirmed but not a person (false alarms)', String(score.falseAlarms), '-'],
              ...(score.notScored ? [['Not scored (no person label, but the photo may show one)', String(score.notScored), '-']] : []),
              ['Precision', pc0(score.precision), pc0(score.baseline.precision)],
              ['Recall among decided people', pc0(score.recall), pc0(score.baseline.recall)],
            ],
          ),
          jira.adf.p(
            jira.adf.text(`Reference: ${score.baseline.source}, searching whole photos by eye at about ${score.baseline.secondsPerPhoto} s a photo. Here the team reviews only the detector's candidates, so the numbers are a guide, not a like-for-like comparison. Recall counts only the people the detector flagged; people it never flagged are not in this score (the detector found about ${Math.round((score.detectorRecall ?? 0.86) * 100)}% of labelled people on the HERIDAL test set, measured on the public HERIDAL copy, whose split has been reported to leak; treat it as an upper bound).`),
          ),
        ]
      : []),
    ADF.heading(2, 'Decision log'),
    ...(earlierLog.length ? [jira.adf.p(jira.adf.text(`The newest ${AAR_LOG_INLINE} of ${s.events.length} entries. The ${earlierLog.length} earlier ${earlierLog.length === 1 ? 'entry follows' : 'entries follow'} in the comments on this issue, oldest first, so the whole log is kept.`))] : []),
    ...((mission.contactLog ?? []).length >= MAX_CHECK_INS ? [jira.adf.p(jira.adf.text(`Team check-ins: the log holds the newest ${MAX_CHECK_INS}. Earlier check-ins are not listed here; each one is a comment on its team's assignment or task issue.`))] : []),
    ADF.bullets(wholeLog.slice(-AAR_LOG_INLINE).map(logLine)),
    ...accountabilitySection(accountability),
    ADF.heading(2, 'Method and limits'),
    ADF.bullets([
      [jira.adf.text('The map starts from a prior that falls off with distance from the last known point and is updated with Bayes’ rule after every search that finds nobody: flown photo coverage, photo reviews that found no person, and team searches at their reported POD.')],
      ...(scn.params?.walk ? [[jira.adf.text('The starting map measured distance from the last known point as walking time over the terrain (Tobler’s hiking function, off path, on public elevation data), not in a straight line; this was set on the mission page at ' + (s.mission.geo?.walk?.setAt ?? 'a time not recorded') + '. That is a model: it knows nothing of vegetation, water, injury or darkness.')]] : []),
      ...(scn.priorNote ? [[jira.adf.text(scn.priorNote)]] : []),
      ...(segmentMission
        ? [[jira.adf.text(`The segments are the ones drawn in the imported CalTopo or SARTopo file. The map works on cells about ${Math.round(map.grid.cellM)} m across, each counted in the segment that holds its centre, so a segment's edge on the map can be off by up to one cell. Ground outside every segment starts with no chance; it is part of the probability outside the mapped area.`)]]
        : []),
      [jira.adf.text('POD values are estimates entered by people. The map is only as good as those estimates and the prior.')],
      [jira.adf.text('Where a team also gave its track spacing and sweep width, coverage POD = 1 - e^(-W/S) (Koopman) is kept next to the team’s estimate, and the map credits the lower of the two so no sector is credited with more searching than either figure supports. The sweep width is the team’s own estimate for the terrain and subject.')],
      [jira.adf.text('Sightline never declares an area empty. A sector searched at high POD can still hold the person.')],
      ...(scn.kind === 'training' ? [[jira.adf.text(scn.attribution)]] : []),
    ]),
  ];

  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId: mission.issueTypeId,
    summary: `After-action report: ${name} (${/\d{1,2} \w+ \d{4}/.exec(stamp(now))?.[0] ?? now.slice(0, 10)})`,
    labels: [LABEL, kindLabel(mission), LABEL_AAR],
    properties: { [PROPERTY]: propFor(mission, { kind: 'report-document', mission: mission.kind }) },
    description: { type: 'doc', version: 1, content },
  });
  const logMissing = [];
  for (let i = 0; i < earlierLog.length; i += AAR_LOG_PER_COMMENT) {
    const part = earlierLog.slice(i, i + AAR_LOG_PER_COMMENT);
    const body = [jira.adf.p(jira.adf.text(`Decision log, entries ${i + 1} to ${i + part.length} of ${wholeLog.length} (oldest first).`)), ADF.bullets(part.map(logLine))];
    const wrote = await jira.addComment(issueKey, body).then(() => true, () => jira.addComment(issueKey, body).then(() => true, () => false));
    if (!wrote) {
      logMissing.push(`${i + 1} to ${i + part.length}`);
      await jira
        .addComment(issueKey, [jira.adf.p(jira.adf.strong('Decision log incomplete here. '), jira.adf.text(`Entries ${i + 1} to ${i + part.length} of ${wholeLog.length} could not be added to this report. Write the report again before ending the mission, so the whole log is kept.`))])
        .catch(softJira('after-action report log comment'));
    }
  }
  // Remember the latest report on the mission record, so the page can link to it after a reload, and
  // every report this mission wrote (reportIssueKeys), so resetting a training mission can remove them.
  await inMission(projectKey, missionIdOf(mission), (latest) => ({
    mission: { ...latest, report: { issueKey, at: now, by: accountId, ...(via ? { via } : {}) }, reportIssueKeys: [...(latest.reportIssueKeys ?? []), issueKey] },
  }));
  return { issueKey, ...(logMissing.length ? { logMissing } : {}) };
}

// ---------- ending a mission ----------

/**
 * Training: delete the issues the training mission created and all its stored data.
 * Live: keep every issue (they are the mission's record) and delete only the stored mission state.
 *
 * Only issues the app created and recorded at creation time are deleted: the issue keys in the
 * mission's own records (detections, reports, imports, every assignment of every sector, the
 * after-action reports), and of those only the ones whose Sightline property names this mission. An
 * issue is never deleted because it carries the label or a Sightline property: anyone who may edit
 * an issue can add either.
 *
 * The records are deleted by their known keys (a storage query can lag a few seconds behind writes,
 * so it is only a backstop). The mission is first marked as being reset under the mission lock, and
 * every write path checks that mark under the same lock, so an in-flight sweep wave or decision
 * cannot write anything back once the records are gone.
 */
export async function resetMission(projectKey, accountId) {
  const mission = await withMissionLock(projectKey, async () => {
    const m = (await kvs.get(missionKey(projectKey))) ?? null;
    // A training mission holds only sample data, so anyone on the page may reset it. A real mission
    // is someone's record: only the person who started it may end it.
    const refused = notInCharge(m, accountId, 'end it');
    if (refused) throw refused;
    if (m && !m.resetting) await kvs.set(missionKey(projectKey), { ...m, resetting: new Date().toISOString() });
    return m;
  });
  const P = missionKey(projectKey);
  const queried = (await listByPrefix(`${P}:`)).filter((r) => r.key !== lockKey(projectKey));
  // Report and import ids: those listed on the mission record, those the query finds, and the next few
  // numbers after them (an id claimed by a report whose issue was still being created).
  const idsFor = (prefix, listed) => {
    const found = queried.map((r) => r.key.split(':det:')[1]).filter((id) => id?.startsWith(`${prefix}-`));
    const top = Math.max(listed.length, ...found.map((id) => Number(id.slice(prefix.length + 1)) || 0));
    return [...listed, ...found, ...Array.from({ length: top + 5 }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`)];
  };
  const detIds = [...new Set([...trainingDetections.keys(), ...idsFor('R', mission?.reportIds ?? []), ...idsFor('I', mission?.importIds ?? [])])];
  const sectors = sectorLabels(mission ? layoutOf(scenarioOf(mission)) : training.sectorsPerSide);
  const [dets, asgs] = await Promise.all([
    Promise.all(detIds.map((id) => kvs.get(detKey(projectKey, id)))),
    Promise.all(sectors.map((sec) => kvs.get(asgKey(projectKey, sec)))),
  ]);
  const asgIssueKeys = asgs.flatMap((a) => (a ? [a.issueKey, ...(a.earlier ?? []).map((x) => x.issueKey)] : [])).filter(Boolean);

  let deleted = 0;
  let keptUnrecognised = 0;
  const failed = [];
  if (mission && mission.kind !== 'live') {
    // Issue keys written by the app's own code when it created each issue.
    const recorded = [
      ...new Set(
        [
          ...dets.map((d) => d?.issueKey),
          ...queried.map((r) => (r.key.includes(':det:') ? r.value?.issueKey : null)),
          ...asgIssueKeys,
          ...(mission.tasks ?? []).map((t) => t.issueKey),
          ...(mission.reportIssueKeys ?? []),
          mission.report?.issueKey,
        ].filter((k) => typeof k === 'string' && k.startsWith(`${projectKey}-`)),
      ),
    ];
    // ...and of those, only issues whose property still names this mission.
    const id = missionIdOf(mission);
    const ours = [];
    for (let i = 0; i < recorded.length; i += 10) {
      const props = await Promise.all(recorded.slice(i, i + 10).map((k) => jira.getIssueProperty(k, PROPERTY).catch((e) => ({ unread: e.message }))));
      props.forEach((p, j) => {
        const k = recorded[i + j];
        // Not read is not the same as not ours: the issue is kept, and reported as left behind.
        if (p?.unread) failed.push(`${k}: ${p.unread}`);
        else if (p?.missionId && p.missionId === id) ours.push(k);
      });
    }
    // Labelled training issues that are not deleted: someone's own issue with the label, or one the
    // app could not match to its records. They are kept and counted, never deleted.
    const labelled = await jira.searchKeys(`project = "${projectKey}" AND labels = "${LABEL_TRAINING}"`).catch(() => []);
    const toDelete = new Set(ours);
    keptUnrecognised = labelled.filter((k) => !toDelete.has(k)).length;
    for (let i = 0; i < ours.length; i += 5) {
      await Promise.all(
        ours.slice(i, i + 5).map((k) =>
          jira.deleteIssue(k).then(
            () => {
              deleted += 1;
            },
            (e) => {
              if (!String(e.message).startsWith('Jira 404')) failed.push(`${k}: ${e.message}`);
            },
          ),
        ),
      );
    }
    if (failed.length) console.warn(`reset of ${projectKey} left ${failed.length} issues behind: ${failed.join('; ').slice(0, 1000)}`);
  }
  if (mission?.kind === 'live') {
    // A real mission's issues are kept. A task still open when the mission ends is closed with that said on it.
    const left = openTasksOf(mission);
    for (let i = 0; i < left.length; i += 5) {
      await Promise.all(
        left.slice(i, i + 5).flatMap((t) => [
          jira.addComment(t.issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), jira.adf.text('the mission was ended with this task still open. No result was reported for it.'))]).catch(softJira('task comment')),
          jira.transitionToCategory(t.issueKey, 'done').catch(softJira('task status')),
        ]),
      );
    }
  }
  const known = [
    ...detIds.map((id) => detKey(projectKey, id)),
    ...sectors.flatMap((sec) => [asgKey(projectKey, sec), `${asgKey(projectKey, sec)}:claim`]),
    ...sectors.flatMap((sec, i) => (asgs[i] ? [asgs[i].issueKey, ...(asgs[i].earlier ?? []).map((x) => x.issueKey)] : []).filter(Boolean).map((k) => `${asgKey(projectKey, sec)}:result:${k}`)),
    planKey(projectKey),
    `${P}:waveclaim`,
    heldBackKey(projectKey),
    ...queried.map((r) => r.key),
  ];
  await Promise.all([...new Set(known)].map((k) => kvs.delete(k)));
  // The mission record last: until it is gone, no new mission can start over the old records.
  await kvs.delete(missionKey(projectKey));
  return { kind: mission?.kind ?? null, deleted, failed, ...(keptUnrecognised ? { keptUnrecognised } : {}) };
}

/**
 * Called when an issue changes status in Jira itself (for example, dragged to Done on the board).
 * If it is an open sector assignment that someone has finished in Jira, Sightline notes that the
 * team is back and asks for the one thing it cannot know: how thoroughly the sector was searched.
 * The map does not change until that is recorded.
 * `propose`, when given, is an async function returning { text } or null: a "Coordinator proposes"
 * block (src/backend/propose.js) added to that same status comment. No other comment is posted.
 */
/**
 * A route or containment task's issue was moved to done in Jira while the task is open in Sightline.
 * Sightline ends a task only with what the team reported, so it asks for that; the task stays open.
 * When Sightline itself ends a task, the record is written first, so this posts nothing.
 */
async function onTaskStatus(projectKey, issueKey, prop) {
  const current = await kvs.get(missionKey(projectKey));
  if (!current || current.resetting || (prop.missionId && prop.missionId !== missionIdOf(current))) return { handled: false };
  const t = openTasksOf(current).find((x) => x.issueKey === issueKey);
  if (!t || t.doneNotedAt) return { handled: false };
  // Said once per task, however many times the issue is moved.
  let first = false;
  const w = await inMission(projectKey, missionIdOf(current), (latest) => {
    const now = openTasksOf(latest).find((x) => x.issueKey === issueKey);
    if (!now || now.doneNotedAt) return {};
    first = true;
    return { mission: { ...latest, tasks: latest.tasks.map((x) => (x.id === now.id ? { ...x, doneNotedAt: new Date().toISOString() } : x)) } };
  });
  if (!w.current || !first) return { handled: false };
  await jira
    .addComment(
      issueKey,
      [jira.adf.p(jira.adf.strong('Sightline: '), jira.adf.text(`this task was moved to done in Jira, but it is still open on the Sightline mission page. End task ${t.id} there with what the team reported, so the result is on the record.${current.found ? '' : ' Until then the search cannot be suspended.'}`))],
      { asApp: true }, // called from the issue-updated trigger: no user behind it
    )
    .catch(softJira('task comment'));
  return { handled: false, task: t.id };
}

export async function onAssignmentStatus(projectKey, issueKey, statusCategory, { propose } = {}) {
  if (statusCategory !== 'done') return { handled: false };
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (prop?.kind === 'task') return onTaskStatus(projectKey, issueKey, prop);
  if (prop?.kind !== 'assignment') return { handled: false };
  const key = asgKey(projectKey, prop.sector);
  const a = await kvs.get(key);
  // A recalled team's issue is moved to done by Sightline itself: that is not a team coming back.
  if (!a || a.issueKey !== issueKey || !isTeamOut(a) || a.returnedAt) return { handled: false };
  const current = await kvs.get(missionKey(projectKey));
  if (!issueInMission(current, prop, a, issueKey)) return { handled: false };
  // Re-read under the mission lock: a result recorded meanwhile must not be overwritten.
  const w = await inMission(projectKey, missionIdOf(current), async () => {
    const now = await kvs.get(key);
    if (!now || now.issueKey !== issueKey || !isTeamOut(now) || now.returnedAt) return { skip: true };
    await kvs.set(key, { ...now, returnedAt: new Date().toISOString() });
    return {};
  });
  if (!w.current || w.skip) return { handled: false };
  let proposal = null;
  if (typeof propose === 'function') {
    try {
      proposal = await propose();
    } catch (e) {
      console.warn(`no proposal on ${issueKey}: ${e?.message ?? e}`);
    }
  }
  await jira.addComment(issueKey, [
    jira.adf.p(
      jira.adf.strong('Sightline: '),
      jira.adf.text(
        `this assignment was moved to done in Jira, so the team for sector ${prop.sector} is marked as back. ` +
          'The map has not changed yet. Record how thoroughly they searched (30, 50, 70 or 90% POD) in the Sightline panel on this issue or on the mission page, and the map will update.',
      ),
    ),
    ...(proposal?.text ? [jira.adf.p(jira.adf.text(proposal.text))] : []),
  ], { asApp: true }); // called from the issue-updated trigger: no user behind it
  return { handled: true, sector: prop.sector, ...(proposal ? { proposed: proposal.sectors, proposedReview: proposal.review?.id ?? null } : {}) };
}
