export { handler } from './resolvers/index.js';
export {
  getSituation,
  getDetections,
  getProbabilityMap,
  proposeAssignment,
  createAssignment,
  recordDecision,
  recordSearchResult,
  briefTeam,
  getHandover,
  getNextSteps,
  whatIf,
  reportSighting,
  recallTeams,
  addTask,
  endTask,
  planTeams,
  planShift,
  markPersonFound,
  writeAfterActionReport,
  stressTest,
  checkPlan,
} from './rovo.js';
export { onPlanWatchUpdate } from './planwatch-trigger.js';
export { onNudgeSchedule } from './nudge-trigger.js';
export { onIssueCommented } from './comment-trigger.js';

import { onAssignmentStatus } from './backend/mission.js';
import { getStatusCategory } from './backend/jira.js';
import { coordinatorProposal } from './backend/propose.js';
import { announce } from './backend/live.js';

/**
 * Product event: an issue was updated in Jira. Only status changes on Sightline assignments matter.
 * The event may or may not carry the issue's status: use fields.status when it is there; otherwise,
 * if the changelog shows a status change, read the status category from Jira. Anything else is ignored.
 * Returns what was done, for logs and tests.
 */
export async function onIssueUpdated(event) {
  try {
    const issueKey = event?.issue?.key;
    const projectKey = event?.issue?.fields?.project?.key ?? issueKey?.split('-')[0];
    if (!issueKey || !projectKey) return { handled: false, why: 'no issue' };
    const items = Array.isArray(event?.changelog?.items) ? event.changelog.items : [];
    const moved = items.some((i) => String(i?.field ?? i?.fieldId ?? '').toLowerCase() === 'status');
    let category = event?.issue?.fields?.status?.statusCategory?.key ?? null;
    // A changelog that lists other fields only is not a status change, whatever the payload's status.
    // Without a changelog, a status in the payload is passed on: onAssignmentStatus acts once per return.
    if (items.length && !moved) return { handled: false, why: 'not a status change' };
    if (!category && !moved) return { handled: false, why: 'not a status change' };
    if (!category) category = await getStatusCategory(issueKey);
    const done = await onAssignmentStatus(projectKey, issueKey, category, { propose: () => coordinatorProposal(projectKey) });
    // A team marked back on the board shows on every open page at once.
    if (done?.handled) await announce(projectKey, 'board');
    return done;
  } catch (e) {
    console.warn(`issue update not handled: ${e.message}`);
    return { handled: false, why: 'error', error: e.message };
  }
}
export { getAvailableSearchers } from './rovo-twg.js';
