/**
 * "Who can go": people the search manager could send, with how many open Sightline assignments each
 * already has. From the Teamwork Graph (the user's teams) or, when that is not available, from Jira's
 * assignable users. The card says which, and why.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './api.js';
import { Btn } from './panels.jsx';

/**
 * assignmentsKey changes whenever the mission's assignments change (opened, searched, closed), so the
 * open-assignment counts reload by themselves instead of waiting for Refresh.
 */
export default function WhoCanGo({ assignmentsKey = '' }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    let live = true;
    setLoading(true);
    setError(null);
    call('availableSearchers').then(
      (d) => live && (setData(d), setLoading(false)),
      (e) => live && (setError(e.message ?? String(e)), setLoading(false)),
    );
    return () => {
      live = false;
    };
  }, []);
  // Counts come from a Jira search, which can lag a new issue by a few seconds, so after a change load
  // once now and once more shortly after.
  const first = useRef(true);
  useEffect(() => {
    const stop = load();
    if (first.current) {
      first.current = false;
      return stop;
    }
    let stopLater = null;
    const t = setTimeout(() => (stopLater = load()), 5000);
    return () => {
      stop();
      clearTimeout(t);
      stopLater?.();
    };
  }, [load, assignmentsKey]);

  const fromGraph = data?.source === 'teamwork-graph';
  return (
    <section className="card who-can-go" aria-labelledby="who-can-go-h">
      <header>
        <h2 id="who-can-go-h">Who can go</h2>
        {data && <span className={`badge ${fromGraph ? 'accent' : ''}`}>{fromGraph ? 'from Teamwork Graph' : 'from Jira'}</span>}
        <span className="spacer" />
        <Btn kind="ghost" busy={loading} onClick={() => load()} aria-label="Refresh who can go">
          Refresh
        </Btn>
      </header>
      <div className="body">
        {error && <div className="empty">Could not load people: {error}</div>}
        {!error && !data && <div className="empty">Looking up people…</div>}
        {data && data.people.length > 0 && (
          <ul className="who-can-go-list">
            {data.people.map((p) => (
              <li key={p.accountId}>
                <span className="who-can-go-name">{p.name ?? 'Unnamed user'}</span>
                {p.teams.length > 0 && <span className="muted who-can-go-teams">{p.teams.join(', ')}</span>}
                <span className={`badge ${p.openAssignments === 0 ? 'ok' : 'review'}`} title="Open Sightline assignments in this project">
                  {p.openAssignments === 0 ? 'no open assignments' : `${p.openAssignments} open`}
                </span>
              </li>
            ))}
          </ul>
        )}
        {data && data.notes.length > 0 && (
          <ul className="who-can-go-notes muted">
            {data.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
