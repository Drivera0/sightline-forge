/**
 * Held back: the writes the Search Coordinator asked for that a rule in Sightline's own code stopped.
 * The Agent log shows them next to the approved writes, each with the rule in a few plain words, who
 * asked and when.
 *
 * The rules themselves live where they always did (src/rovo.js, src/backend/mission.js,
 * src/backend/access.js); this module decides nothing. `ruleFor` names the rule behind a refusal the
 * action already made, from its message, and returns null for anything that is not a rule (Jira
 * failing, someone else saving at the same moment, no mission running), so those are not listed.
 *
 * Storage: one record per project, m:<P>:agent (the agent note key, which every "a refusal changes
 * nothing" test already sets aside), holding the newest HELD_BACK_CAP entries: the Agent log's own cap.
 * Recording is best effort: it never throws into the action and gives up after a second.
 */
import { kvs } from '@forge/kvs';

/** The same cap as the Agent log's rows (getMission lists at most 100). */
export const HELD_BACK_CAP = 100;
export const heldBackKey = (projectKey) => `m:${projectKey}:agent`;
const WAIT_MS = 1000;

/** Each rule in a few plain words, as the Agent log shows it. */
export const RULES = {
  approve: 'Needs a person to approve',
  permission: 'No permission to change this mission',
  assignOthers: 'No permission to assign others',
  ended: 'The search has ended',
  alreadyFound: 'The person is already marked found',
  notThisMission: 'Not part of this search',
  notOpen: "Not the team's open assignment",
  thoroughness: 'Thoroughness must be 30, 50, 70 or 90%',
  effort: 'Needs both track spacing and sweep width',
  neverEmpty: 'Sightline reports how well an area was searched, never that nobody is there',
  assignee: 'Assignee must match a Jira account',
  decision: 'Only confirmed, dismissed or unsure',
  teamOut: 'A team is already out there',
  alreadySearched: 'Already recorded as searched',
  noTeam: 'No team was sent there',
  noSearch: 'No earlier search to check',
  sector: 'Not a sector on this map',
  outside: 'Outside the search area',
  where: 'Needs where the person was found',
};

/** The agent's write actions in plain words. */
const ACTIONS = {
  'create-assignment': 'Assign a team',
  'record-decision': 'Record a decision',
  'record-search-result': 'Record a search result',
  'mark-person-found': 'Mark the person found',
  'report-sighting': 'File a report',
  'recall-teams': 'Recall teams',
  'add-task': 'Add a route or containment task',
  'end-task': 'End a route or containment task',
  'write-after-action-report': 'Write the after-action report',
};

// Refusal message -> rule. First match wins; the order matters where messages share words.
const BY_MESSAGE = [
  [/^You cannot assign issues/, 'assignOthers'],
  [/^You cannot (create|move|edit) issues/, 'permission'],
  [/The person has been found|has ended or was reset|was recalled after the person was found/, 'ended'],
  [/earlier Sightline mission|not part of the current mission|is not a Sightline (detection|report|assignment)|not a sector label or a Sightline assignment|^No detection or report .* in this mission/, 'notThisMission'],
  [/is an earlier assignment for sector/, 'notOpen'],
  [/^POD must be/, 'thoroughness'],
  [/^Give both the track spacing and the sweep width/, 'effort'],
  [/not a Jira account id|without an account id|^Jira has no user with account id|^Account id .* belongs to|could not look up account id/, 'assignee'],
  [/^decision must be confirmed, dismissed or unsure/, 'decision'],
  [/already has an open assignment/, 'teamOut'],
  [/already recorded as searched/, 'alreadySearched'],
  [/has no team assignment in this mission/, 'noTeam'],
  [/has no recorded search to verify/, 'noSearch'],
  [/^No sector "|is not a sector on this map/, 'sector'],
  [/outside the mapped search area/, 'outside'],
  [/^Say where the person was found/, 'where'],
];

/**
 * A thoroughness the presets refuse that asks for certainty: 100% (or 1), or words saying nobody is
 * there. The refusal is the same; the Agent log names the rule behind it.
 */
function asksForEmpty(pod) {
  if (pod == null) return false;
  const text = String(pod).trim();
  const num = Number(text.replace(/%$/, '').trim());
  if (Number.isFinite(num)) return num >= 100 || (num === 1 && !text.endsWith('%'));
  return /\b(empty|nobody|no ?one|no-one|none)\b/i.test(text);
}

/** The rule behind a refused write, or null when the refusal is not one of Sightline's rules. */
export function ruleFor(message, payload = {}) {
  const text = String(message ?? '');
  const hit = BY_MESSAGE.find(([re]) => re.test(text));
  if (!hit) return null;
  if (hit[1] === 'thoroughness' && asksForEmpty(payload?.pod)) return RULES.neverEmpty;
  return RULES[hit[1]];
}

const giveUp = () => {
  let timer;
  const p = new Promise((resolve) => {
    timer = setTimeout(resolve, WAIT_MS);
  });
  return { p, stop: () => clearTimeout(timer) };
};

/**
 * Record one held-back write: { at, by, action, what, rule }. Never throws, and never waits more than
 * a second; a lost entry is better than a slower or failed action.
 */
export async function recordHeldBack(projectKey, { action, rule, by = null }) {
  const wait = giveUp();
  try {
    if (!projectKey || !rule) return;
    const entry = { at: new Date().toISOString(), by: by ?? null, action: action ?? null, what: ACTIONS[action] ?? action ?? 'A write', rule };
    const write = (async () => {
      const cur = (await kvs.get(heldBackKey(projectKey))) ?? {};
      const list = Array.isArray(cur.heldBack) ? cur.heldBack : [];
      await kvs.set(heldBackKey(projectKey), { ...cur, heldBack: [entry, ...list].slice(0, HELD_BACK_CAP) });
    })();
    write.catch((e) => console.warn(`held-back entry not recorded: ${e?.message ?? e}`));
    await Promise.race([write, wait.p]);
  } catch (e) {
    console.warn(`held-back entry not recorded: ${e?.message ?? e}`);
  } finally {
    wait.stop();
  }
}

/** The held-back entries since the mission started, newest first. Never throws: [] on any failure. */
export async function readHeldBack(projectKey, since = null) {
  try {
    const list = (await kvs.get(heldBackKey(projectKey)))?.heldBack;
    if (!Array.isArray(list)) return [];
    return list.filter((e) => e && (!since || String(e.at ?? '') >= String(since))).slice(0, HELD_BACK_CAP);
  } catch (e) {
    console.warn(`held-back entries not read: ${e?.message ?? e}`);
    return [];
  }
}
