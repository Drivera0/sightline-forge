/**
 * Plan watcher: after an approved plan's writes are made, the hourly trigger, the issue-updated trigger
 * and a handled field comment run the same check as the agent's check-plan (mission.checkPlan). When the
 * best plan has moved past the approved one by more than PLAN_MOVED_PP points (or a lead sits outside
 * it), ONE comment goes on the affected assignment: "The plan approved at 14:10 is no longer the best:
 * D-31 was confirmed in B4. ... Proposed only; nothing changed."
 *
 * Writes comments only, never assignments or mission records: the throttle marker
 * (sightline:planwatch:<issueKey>) is its own key. At most one comment per assignment every
 * PLAN_WATCH_HOURS, and never the same re-plan twice in a row.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import * as mission from './mission.js';
import { postThrottled } from './nudge.js';

export const PLAN_WATCH_HOURS = 3;
const PLAN_KEY = /^m:([^:]+):plan$/;
export const planWatchKey = (issueKey) => `sightline:planwatch:${issueKey}`;

/** Check one project's approved plan and post the comment if it is due. Never throws. */
export async function watchPlan(projectKey, now = Date.now()) {
  try {
    const r = await mission.checkPlan(projectKey);
    const entry = { projectKey, status: r.status ?? null, posted: false };
    if (r.status !== 'replan' || !r.affectedIssueKey || !r.commentText) return entry;
    const res = await postThrottled({
      markerKey: planWatchKey(r.affectedIssueKey),
      issueKey: r.affectedIssueKey,
      text: r.commentText,
      windowHours: PLAN_WATCH_HOURS,
      signature: r.signature,
      now,
      extra: { projectKey, planId: r.planId },
    });
    return { ...entry, issueKey: r.affectedIssueKey, ...res };
  } catch (e) {
    console.warn(`plan not checked for ${projectKey}: ${e?.message ?? e}`);
    return { projectKey, status: 'error', posted: false, reason: e?.message ?? String(e) };
  }
}

/** Every project with an approved plan on record (for the hourly trigger). */
export async function watchAllPlans(now = Date.now()) {
  const out = [];
  let cursor;
  const keys = [];
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith('m:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const { key } of page.results) {
      const m = PLAN_KEY.exec(key);
      if (m) keys.push(m[1]);
    }
    cursor = page.nextCursor;
  } while (cursor);
  for (const projectKey of keys) out.push(await watchPlan(projectKey, now));
  return out;
}
