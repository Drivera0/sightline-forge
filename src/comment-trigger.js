import { handleFieldComment } from './backend/fieldcomment.js';

/** Product event: someone commented on an issue. Field teams report to Sightline this way from the Jira mobile app. */
export async function onIssueCommented(event) {
  try {
    const result = await handleFieldComment(event);
    if (result.handled) console.log(`field comment on ${event?.issue?.key}: ${result.did}`);
    return result;
  } catch (e) {
    console.warn(`field comment not handled: ${e.message}`);
    return { handled: false, why: e.message };
  }
}
