/** Thin wrappers over the Forge bridge. */
import { invoke, router, requestJira } from '@forge/bridge';

/** Call a resolver. Resolvers answer { ok, data } or { ok: false, error }. */
export async function call(name, payload) {
  const res = await invoke(name, payload);
  if (!res?.ok) throw new Error(res?.error ?? 'Something went wrong');
  return res.data;
}

/** Open a Jira issue in a new tab, so the mission page stays where it is. */
export const openIssue = (key) => router.open(`/browse/${key}`);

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
