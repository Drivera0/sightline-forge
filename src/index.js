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
  planTeams,
  markPersonFound,
  writeAfterActionReport,
} from './rovo.js';
export { onNudgeSchedule } from './nudge-trigger.js';
export { onIssueCommented } from './comment-trigger.js';

import { onAssignmentStatus } from './backend/mission.js';

/** Product event: an issue was updated in Jira. Only status changes on Sightline assignments matter. */
export async function onIssueUpdated(event) {
  try {
    const moved = (event?.changelog?.items ?? []).some((i) => i.field === 'status');
    const issueKey = event?.issue?.key;
    const projectKey = event?.issue?.fields?.project?.key ?? issueKey?.split('-')[0];
    const category = event?.issue?.fields?.status?.statusCategory?.key;
    if (!moved || !issueKey || !projectKey) return;
    await onAssignmentStatus(projectKey, issueKey, category);
  } catch (e) {
    console.warn(`issue update not handled: ${e.message}`);
  }
}
export { getAvailableSearchers } from './rovo-twg.js';
