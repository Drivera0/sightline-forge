import { watchPlan } from './backend/planwatch.js';

/**
 * Product event: an issue was updated in Jira. If it is a Sightline issue (or the event does not say),
 * check the project's approved plan and post at most one comment on the affected assignment when the
 * best plan has moved (src/backend/planwatch.js). Never writes an assignment. Returns what was done.
 */
export async function onPlanWatchUpdate(event) {
  try {
    const issueKey = event?.issue?.key;
    const projectKey = event?.issue?.fields?.project?.key ?? issueKey?.split('-')[0];
    if (!projectKey) return { handled: false, why: 'no issue' };
    const labels = event?.issue?.fields?.labels;
    if (Array.isArray(labels) && !labels.some((l) => String(l).startsWith('sightline'))) return { handled: false, why: 'not a Sightline issue' };
    const r = await watchPlan(projectKey);
    return { handled: true, ...r };
  } catch (e) {
    console.warn(`plan watch not run: ${e.message}`);
    return { handled: false, why: 'error', error: e.message };
  }
}
