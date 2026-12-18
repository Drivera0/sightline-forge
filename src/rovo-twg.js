/**
 * Rovo action: who the search manager could send to a sector, from the Teamwork Graph (their teams)
 * or, when the graph gives nothing, from Jira's assignable users. Read-only.
 *
 * Uses the same `action` wrapper as every other agent action (src/rovo.js), so the project is
 * resolved and the user's Browse projects permission is checked before anything is read.
 */
import * as rovo from './rovo.js';
import { availableSearchers } from './backend/twg.js';

const read = ({ projectKey, accountId }) => availableSearchers(projectKey, accountId);

export const getAvailableSearchers = (payload, context) => {
  if (typeof rovo.action !== 'function') {
    return { error: 'Sightline is missing a piece of setup: src/rovo.js must export its action wrapper.' };
  }
  return rovo.action(async (args) => {
    const r = await read(args);
    return {
      ...r,
      cameFrom:
        r.source === 'teamwork-graph'
          ? "This list comes from the Teamwork Graph: the members of the user's Atlassian teams."
          : 'This list comes from Jira: the people who can be assigned issues in this project. The Teamwork Graph was not available (see notes).',
      howToRead: 'People are sorted by fewest open Sightline assignments in this project. Say where the list came from. Do not say anyone is free or on shift; Sightline only knows their open assignments.',
    };
  })(payload, context);
};
