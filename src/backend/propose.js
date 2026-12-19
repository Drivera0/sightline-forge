/**
 * "Coordinator proposes": a short block Sightline adds to the one reply it already posts when a team
 * result comes in from Jira (a POD comment, a confirmed plain-words report, or an assignment dragged
 * to Done on the board). It is built only from reads the app already has, writes nothing, and never
 * posts a comment of its own:
 *
 *   - the next sector(s) to send teams to, from planTeams, for as many teams as there are people in
 *     the project with no open Sightline assignment (at least 1, at most 3);
 *   - the pending field report, or else the photo whose review would change the map the most, if one
 *     would move a sector's chance by half a percentage point or more (mission.reviewFirstItems, the
 *     same rule as plan-shift's review list).
 *
 * It ends by saying nothing was assigned and how to act on it: reply "assign B3" on any Sightline
 * issue of the mission, or ask the Search Coordinator in Rovo. A sector is never called clear.
 */
import * as mission from './mission.js';
import { unassignedPeopleCount } from './twg.js';

export const MAX_PROPOSED_TEAMS = 3;
export const PROPOSED_ONLY = 'Proposed only; nothing was assigned.';

const pc = (x) => (x == null ? '?' : `${Math.round(x * 1000) / 10}%`);

/** How many teams to plan for, with how that number was found. Never throws. */
async function teamsToPlan(projectKey) {
  try {
    const n = await unassignedPeopleCount(projectKey);
    return { teams: Math.min(MAX_PROPOSED_TEAMS, Math.max(1, n)), people: n };
  } catch (e) {
    console.warn(`people without an assignment not counted: ${e?.message ?? e}`);
    return { teams: 1, people: null };
  }
}

/**
 * Build the proposal for a project. Returns null when there is nothing to propose (no mission, the
 * person was found, nothing to send teams to and nothing to review, or the reads failed); otherwise
 * { text, sectors: [sector], review: { id, issueKey, sector } | null, teams, people }.
 */
export async function coordinatorProposal(projectKey) {
  try {
    const m = await mission.missionRecord(projectKey);
    if (!m || m.found) return null;
    const { teams, people } = await teamsToPlan(projectKey);
    const [planned, review] = await Promise.all([mission.planTeams(projectKey, teams), mission.detectionList(projectKey, 'pending', 'impact')]);
    const plan = planned?.plan ?? [];
    // The same rule as plan-shift's review list: a field report, or a photo whose decision moves a
    // sector's chance by half a percentage point or more. Otherwise nothing is put forward to review.
    const top = mission.reviewFirstItems(review?.detections ?? [])[0] ?? null;
    if (!plan.length && !top) return null;

    const parts = ['Coordinator proposes'];
    if (plan.length) {
      const who =
        people == null
          ? `for ${plural(plan.length, 'team', 'teams')}`
          : people === 0
          ? `for the next team (everyone in the project already has an open Sightline assignment)`
          : `for ${plural(plan.length, 'team', 'teams')} (${plural(people, 'person', 'people')} in the project ${people === 1 ? 'has' : 'have'} no open Sightline assignment)`;
      const [first, ...rest] = plan;
      const firstText = `${first.sector} (a team there has a ${pc(first.pos)} chance of finding the person)`;
      const restText = rest.map((p) => `${p.sector} (${pc(p.pos)})`).join(', then ');
      parts[0] += ` ${who}: send a team to ${firstText}${rest.length ? `, then ${restText}` : ''}.`;
    } else {
      parts[0] += ': every sector Sightline would send a team to already has one out.';
    }
    if (top) {
      const why = top.ifNotAPerson ? ` (${top.ifNotAPerson.says})` : '';
      parts.push(`Review ${top.id}${top.issueKey ? ` on ${top.issueKey}` : ''} in sector ${top.sector} first${why}.`);
    }
    parts.push(PROPOSED_ONLY);
    parts.push(plan.length ? `Reply 'assign ${plan[0].sector}' to create the assignment, or ask the Search Coordinator in Rovo.` : 'Ask the Search Coordinator in Rovo for more.');
    return {
      text: parts.join(' '),
      sectors: plan.map((p) => p.sector),
      review: top ? { id: top.id, issueKey: top.issueKey ?? null, sector: top.sector } : null,
      teams,
      people,
    };
  } catch (e) {
    console.warn(`no coordinator proposal for ${projectKey}: ${e?.message ?? e}`);
    return null;
  }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
