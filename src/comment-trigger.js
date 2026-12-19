import { handleFieldComment } from './backend/fieldcomment.js';
import { watchPlan } from './backend/planwatch.js';

/** Product event: someone commented on an issue. Field teams report to Sightline this way from the Jira mobile app. */
import { announce } from './backend/live.js';

export async function onIssueCommented(event) {
  try {
    const result = await handleFieldComment(event);
    if (result.handled) {
      console.log(`field comment on ${event?.issue?.key}: ${result.did}`);
      // A field report can move the map: check the approved plan (a comment at most, never a write).
      const projectKey = event?.issue?.fields?.project?.key ?? event?.issue?.key?.split('-')[0];
      if (projectKey) await watchPlan(projectKey);
      if (projectKey) await announce(projectKey, 'comment');
    }
    return result;
  } catch (e) {
    console.warn(`field comment not handled: ${e.message}`);
    return { handled: false, why: e.message };
  }
}
