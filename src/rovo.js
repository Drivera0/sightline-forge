/**
 * Rovo agent actions for the "Search Coordinator" agent.
 *
 * Read actions (GET) give the agent live mission data to reason over. Write actions (CREATE, UPDATE)
 * change the mission; Rovo asks the person to approve each one before it runs, so the agent proposes
 * and a person decides. Every action also has a button in the app, so nothing depends on Rovo.
 *
 * Inputs come from the language model and can be wrong, so the project is checked against what the
 * signed-in user is allowed to see before anything is read or written.
 */
import api, { route } from '@forge/api';
import * as mission from './backend/mission.js';

const PROJECT_RE = /^[A-Z][A-Z0-9_]{1,9}$/;

function projectFrom(payload) {
  const fromContext = payload?.context?.jira?.projectKey;
  const fromInput = typeof payload?.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : null;
  const fromIssue = typeof payload?.issueKey === 'string' ? payload.issueKey.trim().toUpperCase().split('-')[0] : null;
  // A project the user named wins over the page they happen to be on. Access is checked either way.
  const key = fromInput ?? fromIssue ?? fromContext;
  if (!key || !PROJECT_RE.test(key)) {
    throw new Error('Which Jira project is the mission in? Give its project key, for example MOBL, or ask from an issue in that project.');
  }
  return key;
}

/** The signed-in user must be able to browse the project (and create issues, for writes). */
async function checkAccess(projectKey, needCreate) {
  const perms = needCreate ? 'BROWSE_PROJECTS,CREATE_ISSUES' : 'BROWSE_PROJECTS';
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${perms}`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    throw new Error(`Sightline could not check your access to ${projectKey}: ${e.message}`);
  }
  if (res.status === 404) throw new Error(`There is no project ${projectKey} that you can see.`);
  if (!res.ok) throw new Error(`Sightline could not check your access to ${projectKey} (Jira ${res.status}).`);
  const body = await res.json();
  const p = body.permissions ?? {};
  if (!p.BROWSE_PROJECTS?.havePermission) throw new Error(`You do not have access to project ${projectKey}.`);
  if (needCreate && !p.CREATE_ISSUES?.havePermission) throw new Error(`You cannot create issues in project ${projectKey}.`);
}

/** Wrap an action: resolve the project, check access, and turn errors into a message the agent can relay. */
const action =
  (fn, { write = false } = {}) =>
  async (payload, context) => {
    try {
      const projectKey = projectFrom(payload);
      await checkAccess(projectKey, write);
      return await fn({ payload, projectKey, accountId: context?.accountId ?? payload?.context?.accountId ?? null });
    } catch (e) {
      console.error(e);
      return { error: e.message ?? String(e) };
    }
  };

export const getSituation = action(({ projectKey }) => mission.situation(projectKey));

export const getDetections = action(({ payload, projectKey }) => mission.detectionList(projectKey, payload.decision));

export const getProbabilityMap = action(({ projectKey }) => mission.probabilityMap(projectKey));

export const proposeAssignment = action(({ payload, projectKey }) => {
  const tp = payload.teamPod === undefined || payload.teamPod === null ? undefined : Number(payload.teamPod);
  return mission.proposal(projectKey, tp > 1 ? tp / 100 : tp);
});

export const createAssignment = action(
  async ({ payload, projectKey, accountId }) => {
    const r = await mission.createAssignment(projectKey, payload.sector, accountId, 'rovo');
    return { created: true, ...r, message: `Created ${r.issueKey}: search sector ${r.sector}. The team records its POD on that issue when it is back.` };
  },
  { write: true },
);

export const recordDecision = action(
  async ({ payload, projectKey, accountId }) => {
    const issueKey = await mission.resolveDetectionIssue(projectKey, payload.detection);
    const decision = String(payload.decision ?? '').toLowerCase();
    if (!mission.DECISIONS.includes(decision)) throw new Error('decision must be confirmed, dismissed or unsure.');
    const view = await mission.decide(projectKey, issueKey, decision, accountId, 'rovo');
    return { recorded: true, issueKey, detection: view.id, decision: view.decision, sector: view.sector };
  },
  { write: true },
);

export const reportSighting = action(
  async ({ payload, projectKey, accountId }) => {
    const r = await mission.reportSighting(projectKey, accountId, payload);
    return { created: true, ...r, message: `Created ${r.issueKey}: report ${r.id} in sector ${r.sector}. Someone should review it.` };
  },
  { write: true },
);

export const writeAfterActionReport = action(
  async ({ projectKey, accountId }) => {
    const r = await mission.createAfterActionReport(projectKey, accountId, 'rovo');
    return { created: true, ...r, message: `Wrote the after-action report as ${r.issueKey}.` };
  },
  { write: true },
);
