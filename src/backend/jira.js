/**
 * Small wrappers around the Jira Cloud REST API, called as the app (asApp).
 * Every call checks the response and throws a readable error, so a resolver can show it.
 */
import api, { route } from '@forge/api';

async function call(path, options = {}) {
  const res = await api.asApp().requestJira(path, options);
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

/** Add a comment given as Atlassian Document Format content nodes. */
export async function addComment(issueKey, content) {
  await call(route`/rest/api/3/issue/${issueKey}/comment`, json({ body: { type: 'doc', version: 1, content } }));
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

export async function deleteIssue(issueKey) {
  await call(route`/rest/api/3/issue/${issueKey}?deleteSubtasks=true`, { method: 'DELETE' });
}

// --- Atlassian Document Format helpers ---
export const adf = {
  text: (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) }),
  strong: (t) => ({ type: 'text', text: t, marks: [{ type: 'strong' }] }),
  mention: (accountId) => ({ type: 'mention', attrs: { id: accountId } }),
  p: (...content) => ({ type: 'paragraph', content }),
};
