/**
 * "Who can go": people the search manager could send to a sector, with how many open Sightline
 * assignments each already has in this project.
 *
 * People come from Atlassian's Teamwork Graph when it answers: the signed-in user's teams
 * (curated query atlassianUserInTeams), then each team's members (atlassianTeamMembers). The graph is
 * read as the user, so it only shows what that person may see. Raw Cypher is closed to new apps, so
 * only curated queries are used.
 *
 * The graph can fail quietly: a missing or declined scope, a rate limit or a refused node can all come
 * back as HTTP 200 with an empty list or an `errors` array. So a graph read only counts when it has
 * `data`, no `errors`, and at least one person. Otherwise the list comes from Jira's assignable users
 * for the project, and `notes` says why, so the agent and the page can say where the list came from.
 */
import api, { route } from '@forge/api';
import { checkAccessAs } from './access.js';

const MAX_PEOPLE = 25;
const MAX_TEAMS = 10;
const MAX_PAGES = 4; // 25 rows a page (the curated-query cap), so up to 100 rows per list
const ASSIGNMENT_LABEL = 'sightline-assignment';
const BULK_MAX = 200; // accounts checked in the one bulk user lookup
const ASSIGNABLE_LIST_MAX = 1000; // the one list of people Jira can assign issues to in the project
const ASSIGNABLE_CHECKS_MAX = 10; // people not in that list, each checked on their own

// Operation names must look like company_operation (company at least 3 characters, operation at least 4).
const Q_TEAMS = `query sightline_userTeams($userId: ID!, $after: String) {
  atlassianUserInTeams(userId: $userId, first: 25, after: $after) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const Q_MEMBERS = `query sightline_teamMembers($teamAri: ID!, $after: String) {
  atlassianTeamMembers(teamAri: $teamAri, first: 25, after: $after) {
    edges { node { __typename ... on AtlassianUser { id accountId name } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

/**
 * An app or bot account, never someone to send into the field. Jira marks apps with accountType
 * 'app' and service-desk customers with 'customer'. When only a name is known, a name ending in
 * "-bot", "_bot" or the separate word "bot" (as in "config-fy26-bot" or "(Automation bot)") counts as
 * a bot. Names that merely contain the letters, such as "Talbot" or "Abbott", are kept.
 */
export function isBotAccount({ accountType, name } = {}) {
  if (accountType === 'app' || accountType === 'customer') return true;
  return /(?:^|[\s\-_(\[])bot[\s)\]]*$/i.test(String(name ?? '').trim());
}

const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
const accountFromAri = (ari) => /identity::user\/(.+)$/.exec(String(ari ?? ''))?.[1] ?? null;

/** One curated query, all pages. Throws a plain error unless the answer has data and no errors. */
async function graphList(query, operationName, field, variables) {
  const nodes = [];
  let nullNodes = 0;
  let after;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await api.asUser().requestTeamworkGraph(query, { ...variables, ...(after ? { after } : {}) }, operationName);
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* not JSON: handled below */
    }
    if (!res.ok && !body?.errors?.length) throw new Error(`the Teamwork Graph answered HTTP ${res.status}`);
    if (body?.errors?.length) {
      const e = body.errors[0];
      const kind = e?.extensions?.classification ?? e?.extensions?.errorType;
      throw new Error(`the Teamwork Graph returned an error${kind ? ` (${kind})` : ''}: ${String(e?.message ?? 'no message').slice(0, 200)}`);
    }
    const conn = body?.data?.[field];
    if (!body?.data || conn === undefined) throw new Error('the Teamwork Graph answered without data');
    for (const edge of conn?.edges ?? []) {
      if (edge?.node) nodes.push(edge.node);
      else nullNodes++;
    }
    // A short page can still have more after it: follow hasNextPage, not the page size.
    if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) return { nodes, nullNodes, more: false };
    after = conn.pageInfo.endCursor;
  }
  return { nodes, nullNodes, more: true };
}

/** People from the user's teams, or throws with the reason the graph could not give any. */
async function fromGraph(projectKey, accountId, notes) {
  if (!accountId) throw new Error('Sightline does not know who is asking, so it cannot look up your teams');
  if (typeof api.asUser().requestTeamworkGraph !== 'function') throw new Error('this Forge runtime has no Teamwork Graph API');
  const teams = await graphList(Q_TEAMS, 'sightline_userTeams', 'atlassianUserInTeams', { userId: userAri(accountId) });
  const teamList = teams.nodes.filter((n) => n.id && (!n.__typename || n.__typename === 'AtlassianTeam')).slice(0, MAX_TEAMS);
  if (teams.nullNodes) notes.push(`The Teamwork Graph left out ${teams.nullNodes} of your teams that Sightline is not allowed to read.`);
  if (teamList.length === 0) {
    throw new Error(
      'the Teamwork Graph found no teams for you. Either you are not in an Atlassian team, or an admin has not granted Sightline its graph scopes (a missing scope gives an empty list, not an error)',
    );
  }
  if (teams.more || teams.nodes.length > MAX_TEAMS) notes.push(`You are in more than ${MAX_TEAMS} teams; only the first ${MAX_TEAMS} teams the Teamwork Graph returned were read.`);

  const people = new Map();
  const results = await Promise.allSettled(
    teamList.map((t) => graphList(Q_MEMBERS, 'sightline_teamMembers', 'atlassianTeamMembers', { teamAri: t.id }).then((r) => ({ team: t, ...r }))),
  );
  let failed = 0;
  for (const r of results) {
    if (r.status === 'rejected') {
      failed++;
      continue;
    }
    const teamName = r.value.team.displayName || 'Unnamed team';
    if (r.value.more) notes.push(`Team ${teamName} has more than ${MAX_PAGES * 25} members; only the first ${MAX_PAGES * 25} were read.`);
    for (const n of r.value.nodes) {
      if (n.__typename && n.__typename !== 'AtlassianUser') continue;
      // Q_MEMBERS asks for id, accountId and name only: Sightline has not verified that the curated
      // AtlassianUser type exposes an account type, and asking for a field the schema lacks fails the
      // whole query. So names are filtered here, and account types are checked with Jira below.
      if (isBotAccount({ name: n.name })) continue;
      const id = n.accountId ?? accountFromAri(n.id);
      if (!id) continue;
      const p = people.get(id) ?? { accountId: id, name: n.name || null, teams: [], openAssignments: 0 };
      if (!p.teams.includes(teamName)) p.teams.push(teamName);
      people.set(id, p);
    }
  }
  if (failed) notes.push(`The members of ${failed} of your teams could not be read from the Teamwork Graph.`);
  // An app account whose name does not look like a bot can still be a team member. One bulk Jira
  // lookup, as the app, gives each account's type; anything that is not a person ('atlassian') is
  // dropped. If the lookup fails, the name filter above is all there is.
  try {
    const types = await accountTypes([...people.keys()]);
    for (const [id, type] of types) if (type !== 'atlassian') people.delete(id);
  } catch (e) {
    console.warn(`account types not checked, name filter only: ${e?.message ?? e}`);
  }
  // A team member may have no right to be assigned issues in this project, and an assignment made for
  // them would be left unassigned. Leave them out, with a note. If the check fails, the list stays.
  try {
    const blocked = await notAssignable(projectKey, [...people.keys()]);
    if (blocked.length) {
      const names = blocked.map((id) => people.get(id)?.name || 'a team member');
      for (const id of blocked) people.delete(id);
      notes.push(`Left out ${blocked.length} ${blocked.length === 1 ? 'person' : 'people'} from your teams who cannot be assigned issues in ${projectKey} (not assignable in this project): ${names.join(', ')}.`);
    }
  } catch (e) {
    console.warn(`assignability not checked: ${e?.message ?? e}`);
  }
  if (people.size === 0) {
    throw new Error(
      `the Teamwork Graph found ${teamList.length} team${teamList.length > 1 ? 's' : ''} for you but no members it may show (a missing user scope gives an empty list, not an error)`,
    );
  }
  return [...people.values()];
}

async function jiraJson(path, options) {
  const res = await api.asApp().requestJira(path, options);
  const text = await res.text();
  if (!res.ok) throw new Error(`Jira ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * Account type by account id, from one call to Jira's bulk user lookup (as the app). Accounts Jira
 * does not return are left out of the map, so they are kept. Throws if the lookup fails.
 */
export async function accountTypes(ids) {
  const out = new Map();
  const asked = ids.filter(Boolean).slice(0, BULK_MAX);
  if (!asked.length) return out;
  const params = new URLSearchParams();
  for (const id of asked) params.append('accountId', id);
  params.set('maxResults', String(BULK_MAX));
  const body = await jiraJson(route`/rest/api/3/user/bulk?${params}`, { headers: { Accept: 'application/json' } });
  for (const u of body?.values ?? []) if (u?.accountId && u.accountType) out.set(u.accountId, u.accountType);
  return out;
}

/**
 * Which of these accounts Jira cannot assign issues to in the project, as the app. One call lists the
 * project's assignable people; anyone not in it is checked on their own (up to ASSIGNABLE_CHECKS_MAX),
 * because Jira can return fewer people than asked for even when more exist. Accounts past the cap are
 * not reported. Throws if the list call fails; a single check that fails counts as assignable.
 */
export async function notAssignable(projectKey, ids) {
  const want = ids.filter(Boolean);
  if (!want.length) return [];
  const listed = await jiraJson(route`/rest/api/3/user/assignable/search?project=${projectKey}&maxResults=${ASSIGNABLE_LIST_MAX}`, { headers: { Accept: 'application/json' } });
  const ok = new Set((Array.isArray(listed) ? listed : []).map((u) => u?.accountId).filter(Boolean));
  const unknown = want.filter((id) => !ok.has(id)).slice(0, ASSIGNABLE_CHECKS_MAX);
  const checks = await Promise.all(
    unknown.map((id) =>
      jiraJson(route`/rest/api/3/user/assignable/search?project=${projectKey}&accountId=${id}`, { headers: { Accept: 'application/json' } })
        .then((r) => (Array.isArray(r) && r.some((u) => u?.accountId === id) ? null : id))
        .catch(() => null),
    ),
  );
  return checks.filter(Boolean);
}

/** People Jira lets the app assign issues to in the project. */
async function fromJira(projectKey) {
  const users = await jiraJson(route`/rest/api/3/user/assignable/search?project=${projectKey}&maxResults=100`, { headers: { Accept: 'application/json' } });
  return (Array.isArray(users) ? users : [])
    .filter((u) => u?.accountId && u.active !== false && (u.accountType ?? 'atlassian') === 'atlassian' && !isBotAccount({ accountType: u.accountType, name: u.displayName }))
    .map((u) => ({ accountId: u.accountId, name: u.displayName || null, teams: [], openAssignments: 0 }));
}

/** Open Sightline assignments in the project, counted by Jira assignee. */
async function openAssignmentCounts(projectKey) {
  const counts = new Map();
  let nextPageToken;
  let seen = 0;
  do {
    const res = await jiraJson(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql: `project = "${projectKey}" AND labels = "${ASSIGNMENT_LABEL}" AND statusCategory != Done`,
        fields: ['assignee', 'status'],
        maxResults: 100,
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    for (const issue of res?.issues ?? []) {
      seen++;
      if (issue?.fields?.status?.statusCategory?.key === 'done') continue;
      const id = issue?.fields?.assignee?.accountId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    nextPageToken = res?.nextPageToken;
  } while (nextPageToken && seen < 500);
  return counts;
}

/**
 * How many people Jira can assign issues to in the project have no open Sightline assignment, read
 * as the app (for event handlers, which have no signed-in user). Throws if Jira cannot be read.
 * It does not know who is off shift, so callers say "no open assignment", never "free".
 */
export async function unassignedPeopleCount(projectKey) {
  const [people, counts] = await Promise.all([fromJira(projectKey), openAssignmentCounts(projectKey)]);
  return people.filter((p) => !counts.get(p.accountId)).length;
}

/**
 * @param {string} projectKey
 * @param {string|null} accountId the signed-in user
 * @returns {Promise<{source: 'teamwork-graph'|'jira-fallback', people: {accountId: string, name: string|null, teams: string[], openAssignments: number}[], notes: string[]}>}
 */
export async function availableSearchers(projectKey, accountId) {
  const notes = [];
  // Names and account ids are listed only for people who may record in this project: someone who can
  // only view it does not get a slice of the user directory through Sightline.
  try {
    await checkAccessAs(projectKey, accountId);
  } catch {
    return { source: 'none', people: [], notes: [`You can view ${projectKey} but not create or edit issues in it, so Sightline does not list who could be sent.`] };
  }
  let source = 'teamwork-graph';
  let people;
  try {
    people = await fromGraph(projectKey, accountId, notes);
  } catch (e) {
    source = 'jira-fallback';
    console.warn(`Teamwork Graph not used: ${e?.name ?? 'error'} ${e?.message ?? e}`);
    notes.length = 0; // notes about a partial graph read no longer apply
    notes.push(`The Teamwork Graph was not available: ${e?.message ?? e}. This list is the people Jira can assign issues to in ${projectKey}, so it does not show teams.`);
    people = await fromJira(projectKey);
  }

  try {
    const counts = await openAssignmentCounts(projectKey);
    for (const p of people) p.openAssignments = counts.get(p.accountId) ?? 0;
  } catch (e) {
    notes.push(`Open assignments could not be counted (${e?.message ?? e}), so every count shows 0.`);
  }

  people.sort((a, b) => a.openAssignments - b.openAssignments || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  if (people.length > MAX_PEOPLE) notes.push(`Showing the ${MAX_PEOPLE} people with the fewest open assignments out of ${people.length}.`);
  if (people.length === 0) notes.push(`Nobody was found who can be assigned issues in ${projectKey}.`);
  notes.push('Open assignments counts Sightline assignment issues in this project that are not done, by their Jira assignee. It does not know who is off shift or already in the field for another reason.');
  return { source, people: people.slice(0, MAX_PEOPLE), notes };
}
