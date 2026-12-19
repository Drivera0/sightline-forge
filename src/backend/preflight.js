/**
 * Pre-flight check for the start screen: before anyone starts a mission, ask Jira whether starting
 * will work on this site and in this project, and say in one plain sentence how to fix anything
 * that would not.
 *
 * Checks:
 *  - the user can browse, create, transition and edit issues in the project (asked as the user, the
 *    same question access.js asks before every change);
 *  - the user can assign issues (only needed to give an assignment to someone else) and delete
 *    issues (only needed to reset a training mission); neither blocks;
 *  - the project has an issue type the app can create (the same choice jira.js makes);
 *  - that issue type's workflow has a status in the Done category, so finished searches can be
 *    closed (closing is best effort in jira.js, so this never blocks either).
 *
 * Project style (team-managed or company-managed) is not checked: jira.js finds issue types and
 * transitions by what Jira reports for the project, which works the same for both.
 */
import api, { route } from '@forge/api';
import { pickIssueType } from './jira.js';
import { isConsentNeeded, PERMISSIONS as PERMS } from './access.js';

const check = (id, label, ok, fix, blocking = true) => ({ id, label, ok: !!ok, fix: ok ? null : fix, blocking });

async function userPermissions(projectKey) {
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${PERMS.join(',')}`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    if (isConsentNeeded(e)) throw e; // Forge shows its own "Allow access" prompt
    return { error: `Sightline could not ask Jira what you may do in ${projectKey}: ${e.message}` };
  }
  if (res.status === 404) return { error: `Jira does not show you a project ${projectKey}; ask a project admin to give you the Browse projects permission.` };
  if (!res.ok) return { error: `Jira answered ${res.status} when Sightline asked what you may do in ${projectKey}; try Check again in a minute.` };
  const body = await res.json();
  return { perms: body.permissions ?? {} };
}

/** The issue-type entries of /project/{key}/statuses that match the chosen type (or all of them). */
async function doneStatusFor(projectKey, issueTypeId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/project/${projectKey}/statuses`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Jira ${res.status}`);
  const types = await res.json();
  const list = Array.isArray(types) ? types : [];
  const forType = list.filter((t) => String(t.id) === String(issueTypeId));
  const statuses = (forType.length ? forType : list).flatMap((t) => t.statuses ?? []);
  return statuses.find((s) => s.statusCategory?.key === 'done') ?? null;
}

/**
 * @param {string} projectKey
 * @param {string|null} accountId unused today; kept so the check can be cached per person later
 * @returns {Promise<{ok: boolean, checks: {id: string, label: string, ok: boolean, fix: string|null, blocking: boolean}[]}>}
 *   `ok` is false only when a blocking check fails, that is when starting a mission would fail.
 */
export async function preflight(projectKey, accountId = null) {
  const checks = [];

  const { perms, error } = await userPermissions(projectKey);
  if (error) {
    checks.push(check('permissions', `Your permissions in ${projectKey}`, false, error));
  } else {
    const has = (p) => perms[p]?.havePermission === true;
    checks.push(check('browse', 'You can see the project', has('BROWSE_PROJECTS'), 'Ask a project admin to give you the Browse projects permission.'));
    checks.push(check('create', 'You can create issues', has('CREATE_ISSUES'), 'Ask a project admin to give you the Create issues permission.'));
    checks.push(check('transition', 'You can move issues between statuses', has('TRANSITION_ISSUES'), 'Ask a project admin to give you the Transition issues permission.'));
    checks.push(check('edit', "You can edit issues (decisions change an issue's labels)", has('EDIT_ISSUES'), 'Ask a project admin to give you the Edit issues permission.'));
    checks.push(
      check('assign', 'You can assign issues (only to give an assignment to someone else)', has('ASSIGN_ISSUES'), 'To give assignments to other people, ask a project admin for the Assign issues permission. You can still take assignments yourself.', false),
    );
    checks.push(
      check('delete', 'You can delete issues (only to reset a training mission)', has('DELETE_ISSUES'), 'To reset a training mission later, ask a project admin for the Delete issues permission, or ask someone who has it to reset it.', false),
    );
  }

  let issueTypeId = null;
  try {
    issueTypeId = await pickIssueType(projectKey);
    checks.push(check('issueType', 'The project has an issue type Sightline can create', true));
  } catch (e) {
    const none = /no issue type/i.test(e.message);
    checks.push(
      check(
        'issueType',
        'The project has an issue type Sightline can create',
        false,
        none
          ? 'Ask a project admin to add a standard issue type such as Task to this project.'
          : `Sightline could not read the project's issue types (${e.message}); ask a project admin to check that the app is installed for this project.`,
      ),
    );
  }

  if (issueTypeId) {
    let done = null;
    let failed = null;
    try {
      done = await doneStatusFor(projectKey, issueTypeId);
    } catch (e) {
      failed = e.message;
    }
    checks.push(
      check(
        'doneStatus',
        'Finished searches can be moved to a Done status',
        !!done,
        failed
          ? `Sightline could not read the project's statuses (${failed}); searches still record their result, but their issues may stay open.`
          : "Ask a project admin to add a status in the Done category to this project's workflow; until then finished searches stay open in Jira.",
        false,
      ),
    );
  }

  return { ok: checks.every((c) => c.ok || !c.blocking), checks };
}
