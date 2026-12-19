/**
 * Is the signed-in user allowed to do this in the project?
 *
 * The app itself (asApp) can read and write any project it is installed on, so every entry point,
 * the page, the issue panel and the Rovo agent, first asks Jira what the calling user may do, as that
 * user (asUser). Reading needs Browse projects. Anything that changes the mission needs Create issues,
 * Edit issues and Transition issues: Sightline creates issues, changes their labels (a decision sets
 * its label) and moves them between statuses. Giving an assignment to someone else also needs Assign
 * issues. Resetting a training mission deletes its practice issues, so it also needs Delete issues.
 */
import api, { route } from '@forge/api';

const TTL_MS = 60 * 1000;
/** Every permission any check needs: one question to Jira answers all of them. */
export const PERMISSIONS = ['BROWSE_PROJECTS', 'CREATE_ISSUES', 'EDIT_ISSUES', 'TRANSITION_ISSUES', 'ASSIGN_ISSUES', 'DELETE_ISSUES'];
const answers = new Map(); // "account|project" -> { at, perms }: Jira's answer, granted or not

/** Forge's "this user has not allowed the app to act for them yet" error. */
export const isConsentNeeded = (e) => e?.name === 'NEEDS_AUTHENTICATION_ERR';

/**
 * Throws a plain-language error when the user may not act in the project.
 * @param {string} projectKey
 * @param {{write?: boolean, del?: boolean, assign?: boolean, accountId?: string|null, passConsent?: boolean}} [opts]
 *   `assign`: the write gives an issue to someone other than the user (needs Assign issues).
 *   `accountId` lets Jira's answer be reused for a minute, granted or refused, which keeps a polling
 *   page cheap: a Browse-only viewer costs one permission call a minute, not two every poll.
 *   `passConsent` rethrows Forge's consent error untouched, so a UI resolver can let it through and
 *   Forge shows its own "Allow access" prompt.
 */
export async function checkAccess(projectKey, { write = false, del = false, assign = false, accountId = null, passConsent = false } = {}) {
  const cacheKey = accountId ? `${accountId}|${projectKey}` : null;
  const cached = cacheKey ? answers.get(cacheKey) : null;
  let p = cached && Date.now() - cached.at < TTL_MS ? cached.perms : null;
  if (!p) {
    let res;
    try {
      res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${PERMISSIONS.join(',')}`, {
        headers: { Accept: 'application/json' },
      });
    } catch (e) {
      if (passConsent && isConsentNeeded(e)) throw e;
      // Marked so a caller can tell "could not ask Jira as the user" (no user, as from automation)
      // from a permission Jira refused.
      throw Object.assign(new Error(`Sightline could not check your access to ${projectKey}: ${e?.message ?? e}`), { code: 'ACCESS_CHECK_FAILED' });
    }
    if (res.status === 404) throw new Error(`There is no project ${projectKey} that you can see.`);
    if (!res.ok) throw new Error(`Sightline could not check your access to ${projectKey} (Jira ${res.status}).`);
    const body = await res.json();
    p = body.permissions ?? {};
    if (cacheKey) answers.set(cacheKey, { at: Date.now(), perms: p });
  }
  const has = (perm) => p[perm]?.havePermission === true;
  if (!has('BROWSE_PROJECTS')) throw new Error(`You do not have access to project ${projectKey}.`);
  if (!(write || del || assign)) return;
  if (!has('CREATE_ISSUES')) {
    throw new Error(`You cannot create issues in project ${projectKey}, so you can view this mission but not change it. Ask a project admin for the Create issues permission.`);
  }
  if (!has('TRANSITION_ISSUES')) {
    throw new Error(`You cannot move issues between statuses in project ${projectKey}, and recording a decision or a search does that. Ask a project admin for the Transition issues permission.`);
  }
  if (!has('EDIT_ISSUES')) {
    throw new Error(`You cannot edit issues in project ${projectKey}, and recording a decision or an assignment changes an issue's labels or assignee. Ask a project admin for the Edit issues permission.`);
  }
  if (assign && !has('ASSIGN_ISSUES')) {
    throw new Error(`You cannot assign issues in project ${projectKey}, so Sightline cannot give this assignment to someone else. Leave the assignee empty to take it yourself, or ask a project admin for the Assign issues permission.`);
  }
  if (del && !has('DELETE_ISSUES')) {
    throw new Error(`You cannot delete issues in project ${projectKey}. Resetting a training mission deletes its practice issues, so ask someone with the Delete issues permission to reset it.`);
  }
}

/**
 * The same write check for a named user, asked as the app: for triggers (a field comment), where
 * there is no signed-in user to ask as. Jira's "users with permissions" search returns the user only
 * if they hold every permission listed in the project. Throws a plain error otherwise.
 * @param {string} projectKey
 * @param {string|null} accountId
 */
export async function checkAccessAs(projectKey, accountId) {
  if (!accountId) throw new Error('Sightline does not know who wrote this, so it cannot check their permissions.');
  const perms = 'BROWSE_PROJECTS,CREATE_ISSUES,EDIT_ISSUES,TRANSITION_ISSUES';
  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/user/permission/search?permissions=${perms}&projectKey=${projectKey}&accountId=${accountId}&maxResults=10`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) throw new Error(`Sightline could not check permissions in ${projectKey} (Jira ${res.status}).`);
  const text = await res.text();
  const users = text ? JSON.parse(text) : [];
  if (!Array.isArray(users) || !users.some((u) => u?.accountId === accountId)) {
    throw new Error(`That user may not create, edit and move issues in project ${projectKey}.`);
  }
}
