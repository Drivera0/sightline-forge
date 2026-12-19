/**
 * Proactive reminder, run every hour by a scheduled trigger: a team that has been out on its sector
 * longer than OVERDUE_HOURS with no search result recorded gets one comment on its assignment issue,
 * asking the search manager to check in by radio and record the POD. At most one reminder per
 * assignment per OVERDUE_HOURS window, and none once the person is found or the mission is gone.
 *
 * Reads the same storage records as mission.js (m:<project> and m:<project>:asg:<sector>) without
 * changing them. The reminder marker lives on its own key, sightline:nudge:<issueKey>.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import * as jira from './jira.js';
import { sectorFromKeyPart } from '../lib/sectorkey.js';

export const OVERDUE_HOURS = 3;
const HOUR_MS = 3600e3;
const MISSION_KEY = /^m:([^:]+)$/;
// A grid label (A1) or an encoded segment name (src/lib/sectorkey.js); claim keys end in :claim and do not match.
const ASSIGNMENT_KEY = /^m:([^:]+):asg:([A-Za-z0-9._ #-]+)$/;
export const nudgeKey = (issueKey) => `sightline:nudge:${issueKey}`;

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

/**
 * Post one Sightline comment on an issue at most once per `windowHours`, and never the same
 * `signature` twice in a row. The marker lives on its own key (`markerKey`); nothing else is written.
 * Shared by the overdue reminder's rule and the plan watcher (src/backend/planwatch.js).
 * Returns { posted, reason? }.
 */
export async function postThrottled({ markerKey, issueKey, text, windowHours, signature = null, now = Date.now(), extra = {} }) {
  const marker = await kvs.get(markerKey);
  const lastMs = marker ? Date.parse(marker.at) : NaN;
  if (Number.isFinite(lastMs) && now - lastMs < windowHours * HOUR_MS) return { posted: false, reason: 'posted recently' };
  if (signature && marker?.signature === signature) return { posted: false, reason: 'same message already posted' };
  try {
    await jira.addComment(issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), jira.adf.text(text))], { asApp: true });
    await kvs.set(markerKey, { at: new Date(now).toISOString(), ...(signature ? { signature } : {}), ...extra });
    return { posted: true };
  } catch (e) {
    console.warn(`comment on ${issueKey} not posted: ${e.message}`);
    return { posted: false, reason: `not posted: ${e.message}` };
  }
}

export function nudgeText(sector, hours) {
  return (
    `team out on ${sector} for ${hours} hours with no search result recorded. ` +
    'Check in by radio; record the result with the POD when they report.'
  );
}

/**
 * Post the reminders that are due. Returns one entry per overdue assignment looked at:
 * { projectKey, sector, issueKey, hours, posted, reason? }.
 */
export async function nudgeOverdue(now = Date.now()) {
  const records = await listByPrefix('m:');
  const missions = new Map();
  const assignments = [];
  for (const { key, value } of records) {
    let m;
    if ((m = MISSION_KEY.exec(key))) missions.set(m[1], value);
    else if ((m = ASSIGNMENT_KEY.exec(key))) assignments.push({ projectKey: m[1], sector: sectorFromKeyPart(m[2]), keyPart: m[2], a: value });
  }

  const summary = [];
  for (const { projectKey, sector, keyPart } of assignments) {
    // The storage query can lag; read the current records by key before acting on them.
    const mission = missions.has(projectKey) ? await kvs.get(`m:${projectKey}`) : null;
    if (!mission || mission.found) continue;
    const current = await kvs.get(`m:${projectKey}:asg:${keyPart}`);
    if (!current?.issueKey || current.status === 'searched' || current.status === 'recalled' || current.returnedAt) continue;
    const startedMs = Date.parse(current.createdAt);
    if (!Number.isFinite(startedMs)) continue;
    const hoursOut = (now - startedMs) / HOUR_MS;
    if (hoursOut < OVERDUE_HOURS) continue;

    const hours = Math.floor(hoursOut);
    const entry = { projectKey, sector, issueKey: current.issueKey, hours, posted: false };
    const marker = await kvs.get(nudgeKey(current.issueKey));
    const lastMs = marker ? Date.parse(marker.at) : NaN;
    if (Number.isFinite(lastMs) && now - lastMs < OVERDUE_HOURS * HOUR_MS) {
      summary.push({ ...entry, reason: 'reminded recently' });
      continue;
    }
    try {
      await jira.addComment(current.issueKey, [jira.adf.p(jira.adf.strong('Sightline: '), jira.adf.text(nudgeText(sector, hours)))], { asApp: true });
      await kvs.set(nudgeKey(current.issueKey), { at: new Date(now).toISOString(), projectKey, sector });
      summary.push({ ...entry, posted: true });
    } catch (e) {
      console.warn(`reminder on ${current.issueKey} not posted: ${e.message}`);
      summary.push({ ...entry, reason: `not posted: ${e.message}` });
    }
  }
  return summary;
}
