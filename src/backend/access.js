/**
 * Is the signed-in user allowed to do this in the project?
 *
 * The app itself (asApp) can read and write any project it is installed on, so every entry point,
 * the page, the issue panel and the Rovo agent, first asks Jira what the calling user may do, as that
 * user (asUser). Reading needs Browse projects; anything that changes the mission needs Create
 * issues and Transition issues (decisions and searches move issues between statuses); resetting a training mission deletes its practice issues, so it also needs Delete issues.
 */
import api, { route } from '@forge/api';

const TTL_MS = 60 * 1000;
const allowed = new Map(); // "account|project|permissions" -> time the check last passed

/** Forge's "this user has not allowed the app to act for them yet" error. */
export const isConsentNeeded = (e) => e?.name === 'NEEDS_AUTHENTICATION_ERR';

/**
 * Throws a plain-language error when the user may not act in the project.
 * @param {string} projectKey
 * @param {{write?: boolean, del?: boolean, accountId?: string|null, passConsent?: boolean}} [opts]
 *   `accountId` lets a passed check be reused for a minute, which keeps a polling page cheap.
 *   `passConsent` rethrows Forge's consent error untouched, so a UI resolver can let it through and
 *   Forge shows its own "Allow access" prompt.
 */
export async function checkAccess(projectKey, { write = false, del = false, accountId = null, passConsent = false } = {}) {
  const perms = ['BROWSE_PROJECTS', ...(write || del ? ['CREATE_ISSUES', 'TRANSITION_ISSUES'] : []), ...(del ? ['DELETE_ISSUES'] : [])].join(',');
  const cacheKey = accountId ? `${accountId}|${projectKey}|${perms}` : null;
  if (cacheKey && Date.now() - (allowed.get(cacheKey) ?? 0) < TTL_MS) return;
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${perms}`, {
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
  const p = body.permissions ?? {};
  if (!p.BROWSE_PROJECTS?.havePermission) throw new Error(`You do not have access to project ${projectKey}.`);
  if ((write || del) && !p.CREATE_ISSUES?.havePermission) {
    throw new Error(`You cannot create issues in project ${projectKey}, so you can view this mission but not change it. Ask a project admin for the Create issues permission.`);
  }
  if ((write || del) && !p.TRANSITION_ISSUES?.havePermission) {
    throw new Error(`You cannot move issues between statuses in project ${projectKey}, and recording a decision or a search does that. Ask a project admin for the Transition issues permission.`);
  }
  if (del && !p.DELETE_ISSUES?.havePermission) {
    throw new Error(`You cannot delete issues in project ${projectKey}. Resetting a training mission deletes its practice issues, so ask someone with the Delete issues permission to reset it.`);
  }
  if (cacheKey) allowed.set(cacheKey, Date.now());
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
  const perms = 'BROWSE_PROJECTS,CREATE_ISSUES,TRANSITION_ISSUES';
  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/user/permission/search?permissions=${perms}&projectKey=${projectKey}&accountId=${accountId}&maxResults=10`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) throw new Error(`Sightline could not check permissions in ${projectKey} (Jira ${res.status}).`);
  const text = await res.text();
  const users = text ? JSON.parse(text) : [];
  if (!Array.isArray(users) || !users.some((u) => u?.accountId === accountId)) {
    throw new Error(`That user may not create and move issues in project ${projectKey}.`);
  }
}
