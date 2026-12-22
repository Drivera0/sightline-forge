/**
 * Small wrappers around the Jira Cloud REST API, called as the app (asApp). Comments are the one
 * exception: they are posted as the person when Forge allows it (see addComment).
 * Every call checks the response and throws a readable error, so a resolver can show it.
 */
import api, { route } from '@forge/api';

// Jira answers these when it is busy or a request got lost on the way; the same call often works a moment later.
const BUSY = [429, 502, 503, 504];
const RETRY_WAITS_MS = [250, 750, 1500];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A request as the app, tried again up to three times while Jira is busy. A read, a delete or a PUT
 * may be sent twice without harm. A POST may have been carried out before a 502, 503 or 504, and
 * sending it again could create a second issue, so a POST is only repeated after a 429 (refused).
 */
async function requestAsApp(path, options) {
  const isPost = (options.method ?? 'GET') === 'POST';
  for (let i = 0; ; i++) {
    const res = await api.asApp().requestJira(path, options);
    if (i >= RETRY_WAITS_MS.length || !(isPost ? res.status === 429 : BUSY.includes(res.status))) return res;
    const asked = Number(res.headers?.get?.('retry-after')) * 1000;
    await pause(Math.min(Math.max(RETRY_WAITS_MS[i], asked || 0), 3000));
  }
}

async function call(path, options = {}, res = undefined) {
  res ??= await requestAsApp(path, options);
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const body = JSON.parse(text);
      detail = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join('; ') || detail;
    } catch {
      /* not JSON: keep the raw text */
    }
    throw new Error(`Jira ${res.status}: ${detail}`);
  }
  return text ? JSON.parse(text) : null;
}

const json = (body, method = 'POST') => ({
  method,
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** The site's base URL (https://example.atlassian.net), for links that work wherever an issue is shown. Empty if unknown. */
export async function siteUrl() {
  try {
    const info = await call(route`/rest/api/3/serverInfo`);
    return String(info?.baseUrl ?? '').replace(/\/$/, '');
  } catch {
    return '';
  }
}

/** A standard (non-subtask) issue type for the project: Task if it exists. */
export async function pickIssueType(projectKey) {
  const res = await call(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  const types = (res.issueTypes ?? res.values ?? []).filter((t) => !t.subtask);
  const byName = (n) => types.find((t) => t.name.toLowerCase() === n);
  // "Task" where the site names it so; otherwise any standard-level type (level 0 excludes epics,
  // whatever language the site uses for their names).
  const chosen = byName('task') ?? types.find((t) => (t.hierarchyLevel ?? 0) === 0 && t.name.toLowerCase() !== 'epic') ?? types[0];
  if (!chosen) throw new Error(`Project ${projectKey} has no issue type the app can use`);
  return chosen.id;
}

/** Create an issue. `properties` are stored as Jira issue properties. Returns the issue key. */
export async function createIssue({ projectKey, issueTypeId, summary, description, labels, properties }) {
  const res = await call(
    route`/rest/api/3/issue`,
    json({
      fields: {
        project: { key: projectKey },
        issuetype: { id: issueTypeId },
        summary,
        description,
        labels,
      },
      properties: Object.entries(properties ?? {}).map(([key, value]) => ({ key, value })),
    }),
  );
  return res.key;
}

/** Attach a JPEG (base64) to an issue. Builds the multipart body by hand so no extra library is needed. */
export async function attachJpeg(issueKey, filename, base64) {
  const boundary = `sightline-${Date.now().toString(36)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      'Content-Type: image/jpeg\r\n\r\n',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, Buffer.from(base64, 'base64'), tail]);
  await call(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'X-Atlassian-Token': 'no-check',
    },
    body,
  });
}

export async function getIssueProperty(issueKey, propertyKey) {
  try {
    const res = await call(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`);
    return res?.value ?? null;
  } catch (e) {
    if (String(e.message).startsWith('Jira 404')) return null;
    throw e;
  }
}

export async function setIssueProperty(issueKey, propertyKey, value) {
  await call(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, json(value, 'PUT'));
}

export async function updateLabels(issueKey, add = [], remove = []) {
  const ops = [...remove.map((l) => ({ remove: l })), ...add.map((l) => ({ add: l }))];
  if (ops.length === 0) return;
  await call(route`/rest/api/3/issue/${issueKey}`, json({ update: { labels: ops } }, 'PUT'));
}

/**
 * Add a comment given as Atlassian Document Format content nodes.
 * Posted as the person who acted (asUser) so Jira shows them as the author. Where that is not
 * possible (no user behind the call, as in a trigger; the user has not allowed the app yet; or
 * Jira refuses the user with 401/403/404) it is posted as the app instead. The comment text names
 * the person either way, so the fallback still says who acted.
 *
 * Pass { asApp: true } from code that has no user behind it (the comment trigger, the hourly
 * reminder, the issue-updated trigger): the comment goes straight out as the app, with no doomed
 * asUser attempt and no warning in the logs.
 */
export async function addComment(issueKey, content, { asApp = false } = {}) {
  const path = route`/rest/api/3/issue/${issueKey}/comment`;
  const options = json({ body: { type: 'doc', version: 1, content } });
  if (asApp) {
    await call(path, options);
    return;
  }
  let res;
  try {
    res = await api.asUser().requestJira(path, options);
  } catch (e) {
    console.warn(`comment on ${issueKey} posted as the app: ${e?.name ?? 'error'} ${e?.message ?? e}`);
  }
  if (res && [401, 403, 404].includes(res.status)) {
    console.warn(`comment on ${issueKey} posted as the app: Jira answered ${res.status} for the user`);
    res = undefined;
  }
  await call(path, options, res);
}

/** Keys of issues matching a JQL query (up to 200). */
export async function searchKeys(jql) {
  const keys = [];
  let nextPageToken;
  do {
    const res = await call(
      route`/rest/api/3/search/jql`,
      json({ jql, fields: ['summary'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }),
    );
    keys.push(...(res.issues ?? []).map((i) => i.key));
    nextPageToken = res.nextPageToken;
  } while (nextPageToken && keys.length < 200);
  return keys;
}

/**
 * Delete an issue the app created. Subtasks are never deleted with it: the app creates none, so any
 * subtask is someone's own work, and Jira then refuses the delete (the issue is kept and reported).
 */
export async function deleteIssue(issueKey) {
  await call(route`/rest/api/3/issue/${issueKey}?deleteSubtasks=false`, { method: 'DELETE' });
}

// --- Jira workflow, best effort ---
// Workflows, assignable users and issue linking differ from site to site, and none of these steps
// is needed for the mission to work. So each helper returns true or false and never throws.

const softly = (what, fn) =>
  fn().catch((e) => {
    console.warn(`${what} skipped: ${e.message ?? e}`);
    return false;
  });

/** The key of the issue's status category ('new', 'indeterminate' or 'done'), read as the app. */
export async function getStatusCategory(issueKey) {
  const issue = await call(route`/rest/api/3/issue/${issueKey}?fields=status`);
  return issue?.fields?.status?.statusCategory?.key ?? null;
}

/**
 * Move an issue to a status in the given category: 'indeterminate' (in progress) or 'done'.
 * Does nothing if it is already there or the workflow has no such transition from here.
 */
export function transitionToCategory(issueKey, category) {
  return softly(`transition of ${issueKey} to ${category}`, async () => {
    const [issue, list] = await Promise.all([
      call(route`/rest/api/3/issue/${issueKey}?fields=status`),
      call(route`/rest/api/3/issue/${issueKey}/transitions`),
    ]);
    if (issue?.fields?.status?.statusCategory?.key === category) return true;
    const t = (list?.transitions ?? []).find((x) => x.to?.statusCategory?.key === category && x.isAvailable !== false);
    if (!t) {
      console.warn(`${issueKey} has no transition to a "${category}" status from here`);
      return false;
    }
    await call(route`/rest/api/3/issue/${issueKey}/transitions`, json({ transition: { id: t.id } }));
    return true;
  });
}

/**
 * A Jira user by account id, as the app: { accountId, displayName, accountType, active }, or null when
 * Jira has no such user (404). Any other failure throws.
 */
export async function getUser(accountId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  return call(null, {}, res);
}

/** Assign an issue to a user. */
export function assign(issueKey, accountId) {
  if (!accountId) return Promise.resolve(false);
  return softly(`assigning ${issueKey}`, async () => {
    await call(route`/rest/api/3/issue/${issueKey}/assignee`, json({ accountId }, 'PUT'));
    return true;
  });
}

let linkTypeName; // found once per running instance; undefined until then
async function relatesLinkType() {
  if (linkTypeName === undefined) {
    const res = await call(route`/rest/api/3/issueLinkType`);
    const types = res?.issueLinkTypes ?? [];
    linkTypeName = (types.find((t) => t.name?.toLowerCase() === 'relates') ?? types[0])?.name ?? null;
  }
  return linkTypeName;
}

/** Link two issues with the site's "Relates" link type (or its first link type if it has no such type). */
export function link(inwardKey, outwardKey) {
  return softly(`link ${inwardKey} - ${outwardKey}`, async () => {
    const name = await relatesLinkType();
    if (!name) {
      console.warn('this site has no issue link types');
      return false;
    }
    await call(route`/rest/api/3/issueLink`, json({ type: { name }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } }));
    return true;
  });
}

// --- Atlassian Document Format helpers ---
export const adf = {
  text: (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) }),
  strong: (t) => ({ type: 'text', text: t, marks: [{ type: 'strong' }] }),
  mention: (accountId) => ({ type: 'mention', attrs: { id: accountId } }),
  p: (...content) => ({ type: 'paragraph', content }),
};
