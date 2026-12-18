/**
 * One resolver for both UI modules. Each function reads the project (and issue) from the Forge
 * context, never from the caller, so a page can only act on the project it is shown in.
 */
import Resolver from '@forge/resolver';
import * as mission from '../backend/mission.js';

const resolver = new Resolver();

const projectOf = (context) => {
  const key = context.extension?.project?.key;
  if (!key) throw new Error('Open this from a Jira project.');
  return key;
};
const issueOf = (context) => {
  const key = context.extension?.issue?.key;
  if (!key) throw new Error('Open this from a Jira issue.');
  return key;
};

// Resolvers return { ok, data } or { ok: false, error } so the UI can always show what went wrong.
const safe = (fn) => async (req) => {
  try {
    return { ok: true, data: await fn(req) };
  } catch (e) {
    console.error(e);
    return { ok: false, error: e.message ?? String(e) };
  }
};

resolver.define('getMission', safe(({ context }) => mission.getMission(projectOf(context))));
resolver.define('getCrop', safe(({ payload }) => mission.getCrop(payload?.id)));
resolver.define('startTraining', safe(({ context }) => mission.startTraining(projectOf(context), context.accountId)));
resolver.define(
  'startLive',
  safe(({ payload, context }) => mission.startLive(projectOf(context), context.accountId, payload ?? {})),
);
resolver.define(
  'reportSighting',
  safe(({ payload, context }) => mission.reportSighting(projectOf(context), context.accountId, payload ?? {})),
);
resolver.define(
  'createAfterActionReport',
  safe(({ context }) => mission.createAfterActionReport(projectOf(context), context.accountId)),
);
resolver.define('releaseNextWave', safe(({ context }) => mission.releaseNextWave(projectOf(context))));
resolver.define('resetMission', safe(({ context }) => mission.resetMission(projectOf(context), context.accountId)));
resolver.define(
  'createAssignment',
  safe(({ payload, context }) => mission.createAssignment(projectOf(context), String(payload.sector), context.accountId)),
);

// Decide from the mission page's review queue. The issue must belong to this page's project.
resolver.define(
  'decideFromPage',
  safe(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    const issueKey = String(payload.issueKey);
    if (!issueKey.startsWith(`${projectKey}-`)) throw new Error('That issue is not in this project.');
    await mission.decide(projectKey, issueKey, String(payload.decision), context.accountId);
    return mission.getMission(projectKey);
  }),
);

// Record a team's result from the mission page. The issue must belong to this page's project.
resolver.define(
  'completeFromPage',
  safe(({ payload, context }) => {
    const projectKey = projectOf(context);
    const issueKey = String(payload.issueKey);
    if (!issueKey.startsWith(`${projectKey}-`)) throw new Error('That issue is not in this project.');
    return mission.completeAssignment(projectKey, issueKey, Number(payload.pod), context.accountId);
  }),
);

resolver.define('getIssueView', safe(({ context }) => mission.getIssueView(projectOf(context), issueOf(context))));
resolver.define(
  'decide',
  safe(({ payload, context }) => mission.decide(projectOf(context), issueOf(context), String(payload.decision), context.accountId)),
);
resolver.define(
  'completeAssignment',
  safe(({ payload, context }) =>
    mission.completeAssignment(projectOf(context), issueOf(context), Number(payload.pod), context.accountId),
  ),
);

export const handler = resolver.getDefinitions();
