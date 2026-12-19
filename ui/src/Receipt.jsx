/**
 * The receipt: a sector's chance is a button; it opens a small popover with where the number came
 * from, step by step, each step with the Jira issue behind it. The lines come from the backend
 * (sectorReceipts in src/backend/mission.js), the same function the agent's answers use, so the page
 * and the agent cite the same issues. Esc or a click outside closes it (Popover.jsx).
 */
import React, { useEffect, useState } from 'react';
import Popover from './Popover.jsx';
import { call } from './api.js';
import { pct } from './format.js';
import { IssueLink } from './panels.jsx';

function Lines({ sector }) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    let live = true;
    call('sectorReceipt', { sector }).then(
      (r) => live && setGot({ r }),
      (e) => live && setGot({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [sector]);
  if (!got) return <p>Working it out…</p>;
  if (got.error) return <p>{got.error}</p>;
  if (!got.r?.lines) return <p>No mission yet.</p>;
  return (
    <ol className="receipt">
      {got.r.lines.map((l, i) => (
        <li key={i} className={`rc-${l.kind}`}>
          {l.issueKey ? (
            <>
              <IssueLink k={l.issueKey} />{' '}
            </>
          ) : null}
          {l.says}
        </li>
      ))}
    </ol>
  );
}

export default function Receipt({ sector, poa }) {
  return (
    <Popover
      label={<b>{pct(poa)}</b>}
      buttonClass="receipt-btn"
      ariaLabel={`Sector ${sector}, ${pct(poa)} chance here: where this number came from`}
      title="Where this number came from"
    >
      <strong>Chance here in {sector}</strong>
      <Lines sector={sector} />
    </Popover>
  );
}
