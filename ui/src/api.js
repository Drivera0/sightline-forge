/** Thin wrappers over the Forge bridge. */
import { invoke, router, requestJira, realtime } from '@forge/bridge';

/** Call a resolver. Resolvers answer { ok, data } or { ok: false, error }. */
export async function call(name, payload) {
  const res = await invoke(name, payload);
  if (!res?.ok) throw new Error(res?.error ?? 'Something went wrong');
  return res.data;
}

/**
 * Live updates: be told at once when this project's mission changes (Forge Realtime). The message
 * carries no mission data; the page reads the mission again itself. Resolves to { unsubscribe,
 * expiresAt (epoch seconds, when the token runs out) }. Throws if live updates are unavailable; the
 * page's 10 second poll covers that case.
 */
export async function subscribeLive(onChange) {
  const { channel, token, expiresAt } = await call('liveToken');
  const sub = await realtime.subscribeGlobal(channel, () => onChange(), { token });
  return { unsubscribe: () => sub?.unsubscribe?.(), expiresAt };
}

/** Open a Jira issue in a new tab, so the mission page stays where it is. */
export const openIssue = (key) => router.open(`/browse/${key}`);

/** The app's source code (AGPL-3.0 section 13 asks the page to offer it). */
export const SOURCE_URL = 'https://github.com/Drivera0/sightline-forge';

/**
 * Open an outside page in a new tab through the Forge bridge (Jira shows its own "leaving" prompt).
 * The link keeps its href, so it still works if the bridge is unavailable.
 */
export function openExternal(e, url) {
  e.preventDefault();
  Promise.resolve(router.open(url)).catch(() => window.open(url, '_blank', 'noopener'));
}

const names = new Map();
/** Display names for account ids, fetched once each. Unknown ids resolve to null. */
export async function userNames(ids) {
  const need = [...new Set(ids)].filter((id) => id && !names.has(id));
  if (need.length) {
    try {
      const q = need.map((id) => `accountId=${encodeURIComponent(id)}`).join('&');
      const res = await requestJira(`/rest/api/3/user/bulk?${q}&maxResults=${need.length}`);
      const body = await res.json();
      for (const u of body.values ?? []) names.set(u.accountId, u.displayName);
    } catch {
      // Names are a nicety; the log still shows what happened and when.
    }
    for (const id of need) if (!names.has(id)) names.set(id, null);
  }
  return Object.fromEntries(ids.map((id) => [id, names.get(id) ?? null]));
}

const assigneeOf = new Map();
/**
 * Assignee display names for issues, fetched once each (a team row shows who is out). Unknown or
 * unassigned issues resolve to null; a failed read is not remembered, so the next look retries.
 */
export async function assignees(keys) {
  const need = [...new Set(keys)].filter((k) => k && !assigneeOf.has(k));
  await Promise.all(
    need.map(async (k) => {
      try {
        const res = await requestJira(`/rest/api/3/issue/${encodeURIComponent(k)}?fields=assignee`);
        const body = await res.json();
        assigneeOf.set(k, body?.fields?.assignee?.displayName ?? null);
      } catch {
        // A name is a nicety; the row still shows the sector, time out and status.
      }
    }),
  );
  return Object.fromEntries(keys.map((k) => [k, assigneeOf.get(k) ?? null]));
}

const crops = new Map();
/** Photo crop for a drone detection (data URI), cached. */
export function crop(id) {
  if (!crops.has(id)) {
    crops.set(
      id,
      call('getCrop', { id }).then(
        (uri) => uri ?? (crops.delete(id), null),
        () => (crops.delete(id), null), // a failed load is not remembered, so the next look retries
      ),
    );
  }
  return crops.get(id);
}
export const seedCrop = (id, uri) => {
  if (uri && !crops.has(id)) crops.set(id, Promise.resolve(uri));
};
