/**
 * Rovo agent actions for the "Search Coordinator" agent.
 *
 * Read actions (GET) give the agent live mission data to reason over. Write actions (CREATE, UPDATE)
 * change the mission; Rovo chat shows the person an approval card before each one runs, so the agent
 * proposes and a person decides. The app's outside MCP server (rovo:mcp) offers only the read actions and
 * the app has no Automation action, so every agent write goes through that card. Every action also has a button in
 * the app, so nothing depends on Rovo.
 *
 * Inputs come from the language model and can be wrong, so the project is checked against what the
 * signed-in user is allowed to see before anything is read or written.
 */
import { announce } from './backend/live.js';
import * as mission from './backend/mission.js';
import { checkAccess, isConsentNeeded } from './backend/access.js';
import * as jira from './backend/jira.js';
import { recordHeldBack, ruleFor, RULES } from './backend/heldback.js';

// Jira project keys: a capital letter, then capitals, digits or underscores (admins can allow long keys).
const PROJECT_RE = /^[A-Z][A-Z0-9_]{1,254}$/;

/**
 * True for an input the model filled with nothing: undefined, null, an empty or whitespace string,
 * or the words "null" / "undefined" (models sometimes pass those as text).
 */
export const isBlank = (v) => v == null || (typeof v === 'string' && /^\s*(null|undefined)?\s*$/i.test(v));

/**
 * The action's inputs with blank ones removed, so a blank value falls back exactly like a missing one
 * (for example projectKey "" falls back to the page the user is on). `context` is left as it is.
 */
export function cleanInputs(payload) {
  if (!payload || typeof payload !== 'object') return payload ?? {};
  return Object.fromEntries(Object.entries(payload).filter(([k, v]) => k === 'context' || !isBlank(v)));
}

function projectFrom(payload) {
  const fromContext = isBlank(payload?.context?.jira?.projectKey) ? null : String(payload.context.jira.projectKey).trim().toUpperCase();
  const fromInput = typeof payload?.projectKey === 'string' && !isBlank(payload.projectKey) ? payload.projectKey.trim().toUpperCase() : null;
  const fromIssue = typeof payload?.issueKey === 'string' && !isBlank(payload.issueKey) ? payload.issueKey.trim().toUpperCase().split('-')[0] : null;
  // A project the user named wins over the page they happen to be on. Access is checked either way.
  const key = fromInput ?? fromIssue ?? fromContext;
  if (!key || !PROJECT_RE.test(key)) {
    throw new Error('Which Jira project is the mission in? Give its project key (the letters before the dash in its issue keys), or ask from an issue in that project.');
  }
  return key;
}

export const NO_USER_TEXT = (projectKey) =>
  `Sightline checks what the person running an action may see in project ${projectKey}, and this call came without a signed-in user it could check (for example from a Jira automation rule), so it was not run. Nothing was read or changed. Open the Sightline mission page in the project, or ask the Search Coordinator agent, to get the same answer.`;

/** Wrap an action: resolve the project, check access, and turn errors into a message the agent can relay. */
const action =
  (fn, { write = false, name = null } = {}) =>
  async (rawPayload, context) => {
    // Set once known, so a write a rule refuses can be listed as held back in the Agent log.
    let payload = null;
    let projectKey = null;
    let accountId = null;
    try {
      payload = cleanInputs(rawPayload);
      projectKey = projectFrom(payload);
      accountId = context?.accountId ?? context?.principal?.accountId ?? payload?.context?.accountId ?? null;
      // The same check the page and the issue panel use: browse to read, create issues to write.
      try {
        await checkAccess(projectKey, { write, passConsent: true });
      } catch (e) {
        // A Jira automation rule may call these actions with no signed-in user, so there is nobody to
        // check the permissions of. Say that plainly; nothing is read or changed as the app instead.
        if (!accountId && e?.code === 'ACCESS_CHECK_FAILED') {
          console.warn(`action refused, no user to check access for: ${e?.message ?? e}`);
          if (write && name) await recordHeldBack(projectKey, { action: name, rule: RULES.approve, by: null });
          return { error: NO_USER_TEXT(projectKey), noUserContext: true };
        }
        // A user who has never opened Sightline has not yet allowed it to check their permissions.
        // Forge asks for that on the page; say so plainly instead of a raw platform error.
        if (isConsentNeeded(e)) {
          return {
            error: 'Sightline needs your one-time permission before the agent can act for you. Open the Sightline mission page in this project (under More in the project menu) and click Allow access when Jira asks, then try again.',
            needsConsent: true,
          };
        }
        throw e;
      }
      const out = await fn({ payload, projectKey, accountId });
      // A write approved in Rovo chat shows on every open page at once (best effort, never an error).
      if (write) await announce(projectKey, name ?? 'agent');
      return out;
    } catch (e) {
      console.error(e);
      // A write one of Sightline's rules refused: listed as held back. Other failures are not.
      if (write && name && projectKey) {
        const rule = ruleFor(e?.message, payload);
        if (rule) await recordHeldBack(projectKey, { action: name, rule, by: accountId });
      }
      return { error: e.message ?? String(e) };
    }
  };

// Read actions (GET) write nothing, not even a note that they were called.
export const getSituation = action(({ projectKey }) => mission.situation(projectKey));

export const getDetections = action(({ payload, projectKey }) => mission.detectionList(projectKey, payload.decision, payload.order));

export const getProbabilityMap = action(({ projectKey }) => mission.probabilityMap(projectKey));

export const proposeAssignment = action(({ payload, projectKey }) => {
  const tp = payload.teamPod === undefined || payload.teamPod === null ? undefined : Number(payload.teamPod);
  return mission.proposal(projectKey, tp > 1 ? tp / 100 : tp);
});

const ACCOUNT_ID_RE = /^[A-Za-z0-9:_-]{6,128}$/;
const PICK_SEARCHER = "Call get-available-searchers and pass the person's accountId as assignee (and their name as assigneeName).";
const sameName = (a, b) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Who a Rovo-created assignment goes to. The accountId alone decides; assigneeName is only there so
 * the approval card shows a name, and it must match that account's real display name. A value that is
 * not an account id (the model passing "Alana Grant") is refused, never turned into "assign the user".
 * Returns undefined when no assignee was given: the requester is assigned.
 */
async function assigneeFrom(payload) {
  const raw = payload.assignee;
  const name = typeof payload.assigneeName === 'string' ? payload.assigneeName.trim() : '';
  if (raw == null || String(raw).trim() === '') {
    if (name) throw new Error(`An assignee name ("${name.slice(0, 80)}") was given without an account id, so nothing was created. ${PICK_SEARCHER}`);
    return undefined;
  }
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!ACCOUNT_ID_RE.test(id)) {
    throw new Error(`"${String(raw).slice(0, 80)}" is not a Jira account id, so nothing was created. ${PICK_SEARCHER}`);
  }
  let user;
  try {
    user = await jira.getUser(id);
  } catch (e) {
    // The name cannot be checked, so a card that names someone could be wrong: refuse. Without a
    // name the card shows only the id, and Jira's own assign call still checks the account.
    if (name) throw new Error(`Sightline could not look up account id ${id} to check it belongs to ${name} (${e?.message ?? e}), so nothing was created. Try again.`);
    console.warn(`assignee lookup failed: ${e?.message ?? e}`);
    return { id, displayName: null };
  }
  if (!user) throw new Error(`Jira has no user with account id ${id}, so nothing was created. ${PICK_SEARCHER}`);
  if (name && !sameName(user.displayName, name)) {
    throw new Error(`Account id ${id} belongs to ${user.displayName || 'someone else'}, not ${name}, so nothing was created. Check get-available-searchers and pass the accountId and name of the same person.`);
  }
  return { id, displayName: user.displayName || null };
}

const createAssignmentVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    const who = await assigneeFrom(payload);
    // Giving the assignment to someone else also needs Assign issues (the action's own check covered
    // the rest of the write permissions).
    if (who && who.id !== accountId) await checkAccess(projectKey, { write: true, assign: true, passConsent: true });
    // verify: a verification search of a sector the plan rests on (stress-test). planId: the plan this
    // write belongs to (plan-shift, plan-teams), recorded for check-plan.
    const verify = payload.verify === true || String(payload.verify ?? '').trim().toLowerCase() === 'true';
    const planId = typeof payload.planId === 'string' ? payload.planId.trim() : null;
    const r = await mission.createAssignment(projectKey, payload.sector, accountId, via, who?.id, { verify, planId });
    const assignedTo = !r.assignedTo ? null : who ? who.displayName || who.id : 'you';
    const whoText = !r.assignedTo
      ? ' Jira did not accept the assignee, so nobody is assigned.'
      : who
        ? ` Assigned to ${who.displayName || `account ${who.id}`}.`
        : ' Assigned to you (no assignee was given).';
    return {
      created: true,
      ...r,
      assignedTo,
      ...(r.assignedTo ? { assigneeAccountId: r.assignedTo } : {}),
      message: `Created ${r.issueKey}: ${r.verifies !== undefined ? `verification search of sector ${r.sector}${r.verifies ? `, linked to ${r.verifies}` : ''}` : `search sector ${r.sector}`}.${whoText} The team records its POD on that issue when it is back.${r.planRecorded ? ' Run check-plan once the plan\'s approved assignments are created.' : ''}`,
    };
  },
  { write: true, name: 'create-assignment' },
);

const recordDecisionVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    const issueKey = await mission.resolveDetectionIssue(projectKey, payload.detection || payload?.context?.jira?.issueKey);
    const decision = String(payload.decision ?? '').toLowerCase();
    if (!mission.DECISIONS.includes(decision)) throw new Error('decision must be confirmed, dismissed or unsure.');
    const view = await mission.decide(projectKey, issueKey, decision, accountId, via);
    return { recorded: true, issueKey, detection: view.id, decision: view.decision, sector: view.sector };
  },
  { write: true, name: 'record-decision' },
);

/** A team is back: record how thoroughly it searched its sector. Rovo asks the user to approve it. */
const recordSearchResultVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    // The team's POD estimate, the effort (track spacing and sweep width in metres), or both. With
    // effort the map credits the coverage POD 1 - e^(-W/S), or the lower of the two (src/lib/coverage.js).
    const given = (v) => v != null && v !== '';
    let pod = null;
    let effort = null;
    if (given(payload.spacingM) || given(payload.sweepWidthM)) {
      const spacingM = parseFloat(payload.spacingM);
      const sweepWidthM = parseFloat(payload.sweepWidthM);
      if (!(spacingM > 0) || !(sweepWidthM > 0)) throw new Error('Give both the track spacing and the sweep width in metres, both positive. Never guess a sweep width; ask the user.');
      effort = { spacingM, sweepWidthM };
    }
    if (given(payload.pod)) {
      // Exactly one preset: 30, 50, 70, 90 (also "70%") or 0.3, 0.5, 0.7, 0.9. Nothing is rounded, so
      // 70.4 or 65 is refused, the same as the comment path.
      const text = String(payload.pod).trim();
      const pct = text.endsWith('%');
      const num = Number(pct ? text.slice(0, -1).trim() : text);
      const PERCENT = { 30: 0.3, 50: 0.5, 70: 0.7, 90: 0.9 };
      pod = PERCENT[num] ?? (!pct && [0.3, 0.5, 0.7, 0.9].includes(num) ? num : null);
      if (pod == null) throw new Error('POD must be 30, 50, 70 or 90 percent, or give the track spacing and sweep width in metres. Ask the user which is closest.');
    }
    if (pod == null && !effort) throw new Error('POD must be 30, 50, 70 or 90 percent, or give the track spacing and sweep width in metres. Ask the user which is closest.');
    const before = await mission.getMission(projectKey);
    const { issueKey, sector } = await mission.resolveAssignment(projectKey, payload.sector || payload?.context?.jira?.issueKey);
    // The team's optional debrief (ICS 204): completed (default true), clues and areas not covered.
    const debrief = mission.normalizeDebrief({ completed: payload.completed, clues: payload.clues, notCovered: payload.notCovered, covered: payload.coveredPercent });
    if (debrief?.completed === false && debrief.covered == null) throw new Error(`${mission.NEED_SHARE_MESSAGE} Ask the user; do not guess.`);
    const view = await mission.completeAssignment(projectKey, issueKey, pod, accountId, via, { ...(effort ? { effort } : {}), ...(debrief ? { debrief } : {}) });
    const after = await mission.getMission(projectKey);
    const poaOf = (m, sec) => m?.sectors?.find?.((x) => x.sector === sec)?.poa ?? null;
    const pc = (x) => (x == null ? null : `${Math.round(x * 1000) / 10}%`);
    return {
      recorded: true,
      // Where the credited POD came from when the effort was given: team estimate, coverage POD, and which the map uses.
      ...(view?.podNote ? { podNote: view.podNote } : {}),
      issueKey,
      sector,
      pod: pc(view?.pod ?? pod),
      chanceHereBefore: pc(poaOf(before, sector)),
      chanceHereAfter: pc(poaOf(after, sector)),
      // The next sector with its numbers and reason, so the agent repeats figures instead of making them up.
      nextRecommendation: after?.found
        ? null
        : (after?.recommendations ?? []).slice(0, 3).map((r) => ({
            sector: r.sector,
            chancePersonIsHere: pc(r.poa),
            searchedSoFarPod: pc(r.coverage),
            chanceATeamFindsThem: pc(r.pos),
            confirmedSighting: !!r.confirmedSighting,
            reason: r.reason,
          })),
      useOnlyTheseNumbers: 'Quote the figures above as given. Do not estimate distances or percentages that are not in this result.',
      ...(debrief ? { debrief } : {}),
      message: `Recorded sector ${sector} as searched at ${pc(view?.pod ?? pod)} POD on ${issueKey}. Nobody was found there; the sector is not declared empty.${debrief ? ` Debrief recorded: ${mission.debriefText(debrief)}` : ''}${debrief?.clues ? ' Offer to file each clue with report-sighting, one at a time.' : ''}`,
    };
  },
  { write: true, name: 'record-search-result' },
);

/** A radio-ready briefing for a team: by sector, by assignment issue, or the issue the user is on. */
export const briefTeam = action(({ payload, projectKey }) =>
  mission.teamBriefing(projectKey, payload.sector ?? payload?.context?.jira?.issueKey ?? null),
);

export const whatIf = action(({ payload, projectKey }) => mission.whatIf(projectKey, payload.sector || null, payload.pod ?? null));

export const getNextSteps = action(({ payload, projectKey }) => mission.nextSteps(projectKey, payload.overdueHours ?? null));

/** Shift handover: what changed since a time and how it moved the map. Read-only. */
export const getHandover = action(({ payload, projectKey }) => mission.handover(projectKey, payload.since ?? null));

/** Where to send several teams at once. Read-only: the user approves each assignment separately. */
export const planTeams = action(async ({ payload, projectKey }) => {
  const r = await mission.planTeams(projectKey, payload.teams, { teamNotes: payload.teamNotes, hoursAvailable: payload.hoursAvailable });
  const pc = (x) => `${Math.round(x * 1000) / 10}%`;
  const plan = r.plan.map(mission.planRow);
  const message = [r.teamsNote, r.message].filter(Boolean).join(' ');
  // Passed with each create-assignment, so the first approved write records the plan for check-plan.
  const planId = r.plan.length ? mission.encodePlanId({ at: r.planTime ?? new Date(0).toISOString(), sectors: r.plan.map((p) => p.sector), chance: r.plan.at(-1).cumulativePos, teams: r.plan.length, named: !!r.segmentMission }) : null;
  return {
    ...(planId ? { planId } : {}),
    teamsAsked: r.teamsAsked ?? null,
    teamsPlanned: r.plan.length,
    ...(r.teamsNote ? { teamsNote: r.teamsNote } : {}),
    assumedTeamPod: pc(r.teamPod),
    plan,
    ...(plan.length ? { table: mission.planTable(plan), tableNote: mission.PLAN_TABLE_NOTE } : {}),
    ...(r.teamAdvice ? { teamAdvice: r.teamAdvice, teamAdviceNote: mission.TEAM_ADVICE_NOTE } : {}),
    ...(message ? { message } : {}),
    howToRead: `${mission.PLAN_HOW_TO_READ} Nothing has been created.`,
    nextStep: r.plan.length
      ? `If the user agrees, create the assignments one sector at a time with create-assignment, passing planId: ${r.plan.map((p) => p.sector).join(', ')}. The user approves each one. Then run check-plan.`
      : null,
  };
});

/**
 * Stress-test the plan: the recorded searches it rests on, the cheapest search that would change pick
 * 1, and the questions whose answers change it. Read-only.
 */
export const stressTest = action(({ payload, projectKey }) =>
  mission.stressTest(projectKey, payload.teams, { teamNotes: payload.teamNotes, hoursAvailable: payload.hoursAvailable }),
);

/** Does the approved plan still hold? Read-only: the one write it names still needs the user's approval. */
export const checkPlan = action(({ projectKey }) => mission.checkPlan(projectKey));

/**
 * Plan the next shift: what to review first, where to send the teams with a briefing for each, teams
 * back and needing a POD, and the numbered writes to approve. Read-only: the agent runs each listed
 * write separately, and Rovo asks the user to approve each one.
 */
export const planShift = action(({ payload, projectKey }) =>
  mission.shiftPlan(projectKey, payload.teams, { teamNotes: payload.teamNotes, hoursAvailable: payload.hoursAvailable }),
);

/** The person has been found: end the search. */
const markPersonFoundVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    const detectionId = typeof payload.detection === 'string' && payload.detection.trim() ? payload.detection : undefined;
    const sector = typeof payload.sector === 'string' && payload.sector.trim() ? payload.sector : undefined;
    if (!detectionId && !sector) throw new Error('Say where the person was found: the detection or report that led to them (for example D-07 or R-02), or the sector (for example B2).');
    const already = (await mission.getMission(projectKey)).found;
    if (already) {
      await recordHeldBack(projectKey, { action: 'mark-person-found', rule: RULES.alreadyFound, by: accountId });
      return {
        recorded: false,
        alreadyFound: true,
        sector: already.sector,
        detection: already.detectionId,
        issueKey: already.issueKey,
        foundAt: already.at,
        message: `Nothing was recorded: the person was already marked found in sector ${already.sector}${already.detectionId ? ` (${already.detectionId})` : ''}. A find cannot be moved or recorded twice.`,
      };
    }
    const f = await mission.markFound(projectKey, { detectionId, sector, note: payload.note }, accountId, via);
    const m = await mission.getMission(projectKey);
    return {
      recorded: true,
      sector: f.sector,
      detection: f.detectionId,
      issueKey: f.issueKey,
      foundAt: f.at,
      minutesAfterMissionStart: m.found?.minutesFromStart ?? null,
      teamsSent: m.found?.teamsSent ?? null,
      message: `Recorded: the person was found in sector ${f.sector}. The search has ended; no new assignments or reports can be created in this mission. Write the after-action report next if the user wants it.`,
    };
  },
  { write: true, name: 'mark-person-found' },
);

const reportSightingVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    // A position, or failing that the sector: a report by radio often names only the sector. It is then
    // placed at the middle of that sector, and the report says so in its own words.
    const given = (v) => v != null && v !== '';
    let input = payload;
    let middleOf = null;
    if (!(given(payload.lat) && given(payload.lon))) {
      if (!given(payload.sector)) throw new Error('Say where it was seen or found: the latitude and longitude, or the sector (for example B3).');
      const text = String(payload.note ?? '').trim();
      if (text.length < 3 || text.length > 420) throw new Error('Describe what was seen or found in 3 to 420 characters.');
      const mid = await mission.sectorMiddle(projectKey, payload.sector);
      middleOf = mid.sector;
      input = { ...payload, lat: mid.lat, lon: mid.lon, title: text, note: `${text} (No exact position was given: placed at the middle of ${mid.sector}.)` };
    }
    const r = await mission.reportSighting(projectKey, accountId, input, via);
    return {
      created: true,
      ...r,
      ...(middleOf ? { placedAtMiddleOfSector: middleOf } : {}),
      message: `Created ${r.issueKey}: report ${r.id} in sector ${r.sector}.${middleOf ? ` No exact position was given, so it is placed at the middle of ${middleOf}; say so.` : ''} Someone should review it.`,
    };
  },
  { write: true, name: 'report-sighting' },
);

const recallTeamsVia = (via) =>
  action(
  async ({ projectKey, accountId }) => {
    // Only after the person is found (the backend refuses otherwise). A recalled team gets no POD, so
    // the map does not change, and nothing says its sector was searched.
    const r = await mission.recallTeams(projectKey, accountId, via);
    const n = r.recalled.length;
    const tasks = r.tasksEnded ?? [];
    const ended = tasks.length ? ` Ended ${tasks.length} open route or containment task${tasks.length === 1 ? '' : 's'}: ${tasks.map((x) => `${x.id} (${x.issueKey})`).join(', ')}.` : '';
    return {
      recalledCount: n,
      recalled: r.recalled,
      tasksEnded: tasks,
      message:
        (n
          ? `Recalled ${n} ${n === 1 ? 'team' : 'teams'}: ${r.recalled.map((x) => `${x.sector} (${x.issueKey})`).join(', ')}. No search result was recorded for ${n === 1 ? 'it' : 'them'}, so the map did not change.`
          : tasks.length
            ? 'No sector team was still out.'
            : 'No team was still out, so nobody was recalled.') + ended,
    };
  },
  { write: true, name: 'recall-teams' },
);

const addTaskVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    // A route or containment task is tracked and logged; it never changes the probability map.
    const r = await mission.createTask(projectKey, { kind: payload.kind, what: payload.what, team: payload.team }, accountId, via);
    return {
      created: true,
      ...r,
      message: `Created ${r.issueKey}: ${r.kind} task ${r.id}, ${r.what}${r.team ? ` (${r.team})` : ''}. It is tracked on the mission page and in the decision log and gives no search credit on the map. It is ended on the mission page with what the team reports.`,
    };
  },
  { write: true, name: 'add-task' },
);

const endTaskVia = (via) =>
  action(
  async ({ payload, projectKey, accountId }) => {
    const r = await mission.closeTask(projectKey, payload.task, payload.result, accountId, via);
    return { ended: true, ...r, message: `Ended task ${r.id} (${r.issueKey}): ${r.what}. No search credit was given on the map. Any clue the team found should be filed with report-sighting.` };
  },
  { write: true, name: 'end-task' },
);

const writeAfterActionReportVia = (via) =>
  action(
  async ({ projectKey, accountId }) => {
    const r = await mission.createAfterActionReport(projectKey, accountId, via);
    return { created: true, ...r, message: `Wrote the after-action report as ${r.issueKey}.` };
  },
  { write: true, name: 'write-after-action-report' },
);

/*
 * The write handlers, used by the Rovo agent only (the outside MCP server offers read actions only):
 * Rovo chat shows an approval card before each one runs. The handlers still take a channel so records
 * stored by earlier builds with via 'mcp' (an earlier outside MCP server that offered writes) keep their wording.
 */
export const createAssignment = createAssignmentVia('rovo');
export const recordDecision = recordDecisionVia('rovo');
export const recordSearchResult = recordSearchResultVia('rovo');
export const markPersonFound = markPersonFoundVia('rovo');
export const reportSighting = reportSightingVia('rovo');
export const recallTeams = recallTeamsVia('rovo');
export const addTask = addTaskVia('rovo');
export const endTask = endTaskVia('rovo');
export const writeAfterActionReport = writeAfterActionReportVia('rovo');

export { action };
