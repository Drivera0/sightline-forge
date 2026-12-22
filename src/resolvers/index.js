/**
 * One resolver for both UI modules. Each function reads the project (and issue) from the Forge
 * context, never from the caller, so a page can only act on the project it is shown in.
 *
 * Resolvers run as the app, which can do more than the person looking at the page. So every one
 * first checks, as that person, what they may do in the project: viewing needs Browse projects,
 * changing the mission needs Create, Edit and Transition issues (and Assign issues to give an
 * assignment to someone else), and resetting a training mission (which deletes its practice issues)
 * needs Delete issues. Jira's answer is reused for a minute per person (src/backend/access.js).
 */
import { availableSearchers } from '../backend/twg.js';
import ForgeResolver from '@forge/resolver';
import * as mission from '../backend/mission.js';
import { checkAccess, isConsentNeeded } from '../backend/access.js';
import { preflight } from '../backend/preflight.js';
import { announce, subscribeToken } from '../backend/live.js';

// The Forge bundler hands over the Resolver class itself; plain Node (the unit tests) hands over the
// package's exports object, with the class under `default`.
const Resolver = ForgeResolver.default ?? ForgeResolver;
const resolver = new Resolver();

const projectOf = (context) => {
  // The project page and the issue panel both carry the project; the issue key is the fallback.
  const key = context.extension?.project?.key ?? context.extension?.issue?.key?.split('-')[0];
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
    // Forge shows its own "Allow access" prompt when this error leaves the function.
    if (isConsentNeeded(e)) throw e;
    console.error(e);
    return { ok: false, error: e.message ?? String(e) };
  }
};

const check = (context, level) =>
  checkAccess(projectOf(context), { write: level !== 'read', del: level === 'delete', assign: level === 'assign', accountId: context.accountId, passConsent: true });
/** A resolver that only reads. */
const read = (fn) =>
  safe(async (req) => {
    await check(req.context, 'read');
    return fn(req);
  });
/** A resolver that changes the mission or creates issues. */
const write = (fn) =>
  safe(async (req) => {
    await check(req.context, 'write');
    const out = await fn(req);
    // Other open pages of this project read the mission again at once (best effort, never an error).
    await announce(projectOf(req.context), 'page');
    return out;
  });

const issueInProject = (payload, projectKey) => {
  const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
  if (!issueKey.startsWith(`${projectKey}-`)) throw new Error('That issue is not in this project.');
  return issueKey;
};

// ---------- mission page: reads ----------

// A page load releases any due sweep waves, which creates issues, only for someone who may create
// and move issues. A Browse-only viewer still gets the read. One permission call answers both for
// someone who may write (the write check includes Browse projects).
resolver.define(
  'getMission',
  safe(async ({ context }) => {
    let canWrite = true;
    try {
      await check(context, 'write');
    } catch (e) {
      if (isConsentNeeded(e)) throw e;
      canWrite = false;
      await check(context, 'read');
    }
    return mission.getMission(projectOf(context), { release: canWrite });
  }),
);
resolver.define('getCrop', read(({ payload }) => mission.getCrop(payload?.id)));
// Live updates: a subscribe-only token for this project's channel, after the Browse projects check.
resolver.define('liveToken', read(({ context }) => subscribeToken(projectOf(context))));
// The page says whether its subscription worked, so a site where live updates fail shows in the logs.
resolver.define(
  'liveState',
  read(({ payload }) => {
    console.log(`live subscription: ${payload?.ok ? 'on' : `off (${String(payload?.error ?? 'unknown').slice(0, 200)})`}`);
    return true;
  }),
);
// Where to send several teams at once. Creates nothing.
// Optional team sizes ("Team A 4 people, Team B 2 people") and hours give the same teamAdvice as the agent.
const teamOpts = (payload) => ({ teamNotes: payload?.teamNotes ?? null, hoursAvailable: payload?.hoursAvailable ?? null });
resolver.define('planTeams', read(({ payload, context }) => mission.planTeams(projectOf(context), payload?.teams, teamOpts(payload))));
// Plan the next shift (the same answer as the agent's plan-shift action). Creates nothing.
resolver.define('shiftPlan', read(({ payload, context }) => mission.shiftPlan(projectOf(context), payload?.teams, teamOpts(payload))));
resolver.define('preflight', read(({ context }) => preflight(projectOf(context), context.accountId)));
resolver.define('strategyCheck', read(({ context }) => mission.strategyCheck(projectOf(context))));
// Plan insights (the same answers as the agent's stress-test and check-plan actions). Create nothing.
resolver.define('stressTest', read(({ payload, context }) => mission.stressTest(projectOf(context), payload?.teams, teamOpts(payload))));
resolver.define('checkPlan', read(({ payload, context }) => mission.checkPlan(projectOf(context), payload?.timeZone)));
resolver.define('availableSearchers', read(({ context }) => availableSearchers(projectOf(context), context.accountId)));

// ---------- mission page: writes ----------

resolver.define('startTraining', write(({ context }) => mission.startTraining(projectOf(context), context.accountId)));
resolver.define('setConsensus', write(({ payload, context }) => mission.setConsensus(projectOf(context), context.accountId, payload ?? {})));
// Starting map on walking time over the terrain (the page computes the minutes), or back to distance.
resolver.define('setTravelBasis', write(({ payload, context }) => mission.setTravelBasis(projectOf(context), context.accountId, payload ?? {})));
// New evidence moves the last known point: the starting chances are rebuilt around it, searches reapplied.
resolver.define(
  'moveLastKnownPoint',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    const result = await mission.moveLastKnownPoint(projectKey, context.accountId, payload ?? {});
    return { ...(await mission.getMission(projectKey)), lkpMove: result };
  }),
);
resolver.define('startLive', write(({ payload, context }) => mission.startLive(projectOf(context), context.accountId, payload ?? {})));
resolver.define('startSample', write(({ context }) => mission.startSample(projectOf(context), context.accountId)));
// Where a sector's chance came from (the receipt): the same function the agent's reads use.
resolver.define('sectorReceipt', read(({ payload, context }) => mission.receipt(projectOf(context), payload?.sector)));
resolver.define('whatIf', read(({ payload, context }) => mission.whatIf(projectOf(context), payload?.sector, payload?.pod)));
resolver.define('nextSteps', read(({ payload, context }) => mission.nextSteps(projectOf(context), payload?.overdueHours)));
resolver.define('handover', read(({ payload, context }) => mission.handover(projectOf(context), payload?.since ?? null)));
resolver.define('teamBriefing', read(({ payload, context }) => mission.teamBriefing(projectOf(context), payload?.sector)));
resolver.define('importDetections', write(({ payload, context }) => mission.importDetections(projectOf(context), context.accountId, payload?.text)));
resolver.define('reportSighting', write(({ payload, context }) => mission.reportSighting(projectOf(context), context.accountId, payload ?? {})));
resolver.define('createAfterActionReport', write(({ payload, context }) => mission.createAfterActionReport(projectOf(context), context.accountId, undefined, payload?.timeZone)));
resolver.define('releaseNextWave', write(({ context }) => mission.releaseNextWave(projectOf(context))));
resolver.define(
  'resetMission',
  safe(async ({ context }) => {
    const projectKey = projectOf(context);
    // Ending a real mission keeps its issues. Resetting a training mission deletes them.
    const kind = await mission.missionKind(projectKey);
    await check(context, kind === 'live' ? 'write' : 'delete');
    return mission.resetMission(projectKey, context.accountId);
  }),
);
resolver.define(
  'createAssignment',
  safe(async ({ payload, context }) => {
    const assignee = typeof payload?.assignee === 'string' && payload.assignee.trim() ? payload.assignee.trim() : undefined;
    if (assignee && !/^[A-Za-z0-9:_-]{6,128}$/.test(assignee)) throw new Error('That is not a Jira account id, so nothing was created.');
    // Giving the assignment to someone else also needs Assign issues.
    await check(context, assignee && assignee !== context.accountId ? 'assign' : 'write');
    return mission.createAssignment(projectOf(context), String(payload?.sector ?? ''), context.accountId, undefined, assignee, {
      verify: payload?.verify === true,
      planId: typeof payload?.planId === 'string' ? payload.planId : null,
    });
  }),
);
// Create the assignments of a plan in one go: { created: [{ sector, issueKey }], skipped: [{ sector, reason }] }.
resolver.define(
  'assignPlan',
  write(({ payload, context }) => mission.assignPlan(projectOf(context), payload?.sectors, context.accountId, undefined, { planId: typeof payload?.planId === 'string' ? payload.planId : null })),
);

// The person has been found: end the search and show the outcome.
resolver.define(
  'reopenSearch',
  write(async ({ context }) => {
    const projectKey = projectOf(context);
    await mission.reopenSearch(projectKey, context.accountId);
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'markFound',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.markFound(projectKey, { detectionId: payload?.detectionId, sector: payload?.sector, note: payload?.note, lat: payload?.lat, lon: payload?.lon, condition: payload?.condition }, context.accountId);
    return mission.getMission(projectKey);
  }),
);

// Name the team on an open assignment and say what kind it is.
resolver.define(
  'setTeam',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.setTeam(projectKey, issueInProject(payload, projectKey), { name: payload?.name, type: payload?.type, add: payload?.add === true, remove: payload?.remove === true }, context.accountId);
    return mission.getMission(projectKey);
  }),
);
// Call one team back before it finished, with a reason. Records no search result.
resolver.define(
  'recallTeam',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.recallTeam(projectKey, issueInProject(payload, projectKey), payload?.reason, context.accountId);
    return mission.getMission(projectKey);
  }),
);
// Shift change, and a search that stops without a find.
resolver.define(
  'handOverMission',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.handOverMission(projectKey, payload?.to, context.accountId);
    return mission.getMission(projectKey);
  }),
);
// Route and containment tasks: tracked and logged, no search credit.
resolver.define(
  'startPeriod',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.startPeriod(projectKey, context.accountId, payload ?? {});
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'addLogNote',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.addLogNote(projectKey, payload?.text, context.accountId);
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'recordContact',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.recordContact(projectKey, payload?.ref, context.accountId);
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'setBriefing',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    const result = await mission.setBriefing(projectKey, context.accountId, payload ?? {});
    return { ...(await mission.getMission(projectKey)), briefingSet: result };
  }),
);
resolver.define(
  'createTask',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    const task = await mission.createTask(projectKey, { kind: payload?.kind, what: payload?.what, team: payload?.team }, context.accountId);
    return { ...(await mission.getMission(projectKey)), newTask: task };
  }),
);
resolver.define(
  'closeTask',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.closeTask(projectKey, payload?.id, payload?.result, context.accountId);
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'suspendSearch',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.suspendSearch(projectKey, payload?.reason, context.accountId);
    return mission.getMission(projectKey);
  }),
);
resolver.define(
  'resumeSearch',
  write(async ({ context }) => {
    const projectKey = projectOf(context);
    await mission.resumeSearch(projectKey, context.accountId);
    return mission.getMission(projectKey);
  }),
);

// After the person is found: call back every team still out. Records no search result.
resolver.define(
  'recallTeams',
  write(async ({ context }) => {
    const projectKey = projectOf(context);
    return mission.recallTeams(projectKey, context.accountId);
  }),
);

// Decide from the mission page's review queue. The issue must belong to this page's project.
resolver.define(
  'decideFromPage',
  write(async ({ payload, context }) => {
    const projectKey = projectOf(context);
    await mission.decide(projectKey, issueInProject(payload, projectKey), String(payload.decision), context.accountId);
    return mission.getMission(projectKey);
  }),
);

// Record a team's result from the mission page. The issue must belong to this page's project.
resolver.define(
  'completeFromPage',
  write(({ payload, context }) => {
    const projectKey = projectOf(context);
    // Optional effort (track spacing and sweep width, metres) adds the coverage cross-check; with no
    // team estimate (pod absent) the coverage POD alone is recorded.
    const effort = payload.spacingM != null && payload.sweepWidthM != null ? { spacingM: Number(payload.spacingM), sweepWidthM: Number(payload.sweepWidthM) } : null;
    const pod = payload.pod == null ? null : Number(payload.pod);
    // Optional GPS track (GPX or GeoJSON text) and sweep width: the map is credited cell by cell.
    const track = typeof payload.trackText === 'string' ? { text: payload.trackText, sweepWidthM: Number(payload.sweepWidthM) } : null;
    return mission.completeAssignment(projectKey, issueInProject(payload, projectKey), pod, context.accountId, undefined, { effort: track ? null : effort, debrief: debriefOf(payload), track });
  }),
);

// A made-up sample GPS track for a sector, to try "From GPS track". Writes nothing.
resolver.define(
  'sampleTrack',
  read(({ payload, context }) => mission.sampleTrack(projectOf(context), String(payload?.sector ?? ''))),
);

/** The team's optional debrief from a payload (completed, clues, notCovered); checked in mission.js. */
const debriefOf = (payload) => ({ completed: payload?.completed, clues: payload?.clues, notCovered: payload?.notCovered, covered: payload?.covered });

// ---------- issue panel ----------

resolver.define('getIssueView', read(({ context }) => mission.getIssueView(projectOf(context), issueOf(context))));
resolver.define(
  'decide',
  write(({ payload, context }) => mission.decide(projectOf(context), issueOf(context), String(payload.decision), context.accountId)),
);
resolver.define(
  'completeAssignment',
  write(({ payload, context }) => mission.completeAssignment(projectOf(context), issueOf(context), Number(payload.pod), context.accountId, undefined, { debrief: debriefOf(payload) })),
);

export const handler = resolver.getDefinitions();
