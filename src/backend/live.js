/**
 * Live updates: when the mission changes, every open Sightline page in that project is told at once
 * (Forge Realtime), so it reads the mission again without waiting for its 10 second poll.
 *
 * The message carries no mission data: only that something changed, and when. The page then reads the
 * mission through its own resolver, which checks that person's Jira permissions as always. The channel
 * is per project and token-secured: a page gets a subscribe-only token from a resolver after the Browse
 * projects check, and only this backend can sign a publish token.
 *
 * Telling the pages is best effort and never part of a write: any failure (no subscribers, a platform
 * limit, a function that may not publish) is logged and swallowed, and the poll still catches up.
 */
const TIMEOUT_MS = 1500;

export const channelOf = (projectKey) => `sightline-mission-${projectKey}`;
const claimsOf = (projectKey) => ({ projectKey });

// The Forge package is loaded on first use, and tests swap in their own transport (useTransport).
let transport = null;
export const useTransport = (t) => {
  transport = t;
};
const load = async () => transport ?? (transport = await import('@forge/realtime'));

const within = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/** A subscribe-only token for this project's channel: { channel, token, expiresAt (epoch seconds) }. */
export async function subscribeToken(projectKey) {
  const rt = await load();
  const channel = channelOf(projectKey);
  const { token, expiresAt, errors } = await within(rt.signRealtimeToken(channel, claimsOf(projectKey), ['subscribe']), TIMEOUT_MS);
  if (!token) throw new Error(`Live updates are not available: ${errors?.[0]?.message ?? 'no token'}`);
  return { channel, token, expiresAt: expiresAt ?? null };
}

/** Tell the open pages of this project that the mission changed. Resolves to true if it was sent. */
export async function announce(projectKey, what = 'changed') {
  if (!projectKey) return false;
  try {
    const rt = await load();
    const channel = channelOf(projectKey);
    const sent = (async () => {
      const { token } = await rt.signRealtimeToken(channel, claimsOf(projectKey), ['publish']);
      if (!token) return false;
      const r = await rt.publishGlobal(channel, { what: String(what).slice(0, 60), at: Date.now() }, { token });
      // eventId is null when no page is listening: worth a log line, since it shows the channel works.
      console.log(`live update (${what}): ${r?.errors?.length ? 'refused' : r?.eventId ? 'delivered' : 'sent, nobody listening'}`);
      return !(r?.errors?.length);
    })();
    return await within(sent, TIMEOUT_MS);
  } catch (e) {
    console.warn(`live update not sent: ${e?.message ?? e}`);
    return false;
  }
}
