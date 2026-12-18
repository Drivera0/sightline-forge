/**
 * "Who can go": people the search manager could send, with how many open Sightline assignments each
 * already has. From the Teamwork Graph (the user's teams) or, when that is not available, from Jira's
 * assignable users. The card says which, and why.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { call } from './api.js';
import { Btn } from './panels.jsx';

export default function WhoCanGo() {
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
  useEffect(() => load(), [load]);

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
