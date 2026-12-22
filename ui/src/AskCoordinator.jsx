/**
 * "Ask the Coordinator": opens the Search Coordinator Rovo agent in Rovo chat with a prompt already
 * written. Renders nothing where Rovo is not enabled on the site, so the page never shows a button
 * that cannot work. Every agent action also has its own button on the page.
 */
import React, { useEffect, useState } from 'react';
import { rovo } from '@forge/bridge';

/** The rovo:agent module in manifest.yml. */
export const COORDINATOR = { agentKey: 'search-coordinator', agentName: 'Search Coordinator' };

/** One check per page load, shared by every button. */
let enabledOnce = null;
export function rovoEnabled() {
  if (!enabledOnce) {
    enabledOnce = Promise.resolve()
      .then(() => rovo.isEnabled())
      .then((on) => on === true)
      .catch(() => false);
  }
  return enabledOnce;
}

/** True once Rovo is known to be on for this site, so nothing on the page points at a chat that is not there. */
export function useRovo() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    rovoEnabled().then((on) => live && setEnabled(on));
    return () => {
      live = false;
    };
  }, []);
  return enabled;
}

/**
 * @param {object} props
 * @param {string|(() => string)} props.prompt what to ask; a function is called on click, so it can read current state
 * @param {React.ReactNode} [props.children] button text (default "Ask the Coordinator")
 * @param {string} [props.kind] extra class after "btn", for example "primary" or "ghost"
 * @param {string} [props.title] tooltip
 * @param {(prompt: string) => void} [props.onOpened] called after Rovo chat opens
 */
export default function AskCoordinator({ prompt, children = 'Ask the Coordinator', kind = '', title, onOpened }) {
  const enabled = useRovo();
  const [busy, setBusy] = useState(false);

  if (!enabled) return null;
  const open = async () => {
    const text = typeof prompt === 'function' ? prompt() : prompt;
    setBusy(true);
    try {
      await rovo.open({ type: 'forge', ...COORDINATOR, ...(text ? { prompt: String(text) } : {}) });
      onOpened?.(text);
    } catch (e) {
      console.warn(`Rovo chat did not open: ${e?.message ?? e}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`btn ${kind}`.trim()} onClick={open} disabled={busy} title={title ?? 'Opens the Search Coordinator in Rovo chat'}>
      {children}
    </button>
  );
}
