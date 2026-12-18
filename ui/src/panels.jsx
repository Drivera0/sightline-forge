/** The cards around the map: stats, next move, review, sectors, detections, decision log. */
import React, { useEffect, useRef, useState } from 'react';
import { openIssue, crop, userNames, call } from './api.js';
import { pct, pct1, ago, decisionInfo, avatarColor, initials } from './format.js';
import { Num } from './motion.js';

/** Makes a table row act as a button for keyboard users. */
const rowKeys = (fn) => ({
  tabIndex: 0,
  role: 'button',
  onKeyDown: (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  },
});

export const Btn = ({ kind = '', busy, children, keyHint, ...rest }) => (
  <button {...rest} className={`btn ${kind}`} disabled={rest.disabled || busy}>
    {busy && <span className="spin" aria-hidden="true" />}
    {children}
    {keyHint && <span className="kbd">{keyHint}</span>}
  </button>
);

export const IssueLink = ({ k }) =>
  k ? (
    <a
      className="mono"
      onClick={(e) => {
        e.stopPropagation();
        openIssue(k);
      }}
      onKeyDown={(e) => e.key === 'Enter' && openIssue(k)}
      tabIndex={0}
      role="link"
    >
      {k}
    </a>
  ) : null;

/** Four numbers that answer "where do we stand?". */
export function Stats({ data }) {
  const count = (d) => data.detections.filter((x) => x.decision === d).length;
  const searched = data.sectors.filter((s) => s.assignment?.status === 'searched').length;
  const recalled = data.sectors.filter((s) => s.assignment?.status === 'recalled').length;
  const out = data.sectors.filter((s) => s.assignment && s.assignment.status !== 'searched' && s.assignment.status !== 'recalled').length;
  // A lead counts until a team has searched its sector after it was confirmed (the server's rule).
  const leads = data.leads ?? { toVerify: count('confirmed'), searchedSince: 0, unsure: count('unsure') };
  return (
    <div className="stats">
      <div className="card stat">
        <div className="k">Needs review</div>
        <div className="v">
          <Num value={count('pending')} /> <small>of {data.detections.length}</small>
        </div>
        <div className="d">detections and field reports</div>
      </div>
      <div className="card stat">
        <div className="k">Leads to verify</div>
        <div className="v">
          <Num value={leads.toVerify} />
        </div>
        <div className="d">
          {leads.unsure} marked unsure
          {leads.searchedSince > 0 && (
            <>
              <br />
              {leads.searchedSince} {leads.searchedSince === 1 ? 'lead' : 'leads'} searched since, nobody found
            </>
          )}
        </div>
      </div>
      <div className="card stat">
        <div className="k">Teams</div>
        <div className="v">
          {out} <small>out</small>
        </div>
        <div className="d">
          {data.found && out > 0
            ? 'still out when the person was found: recall them'
            : `${searched} of ${data.sectors.length} sectors searched by a team${recalled ? `, ${recalled} recalled` : ''}`}
        </div>
      </div>
      <div className="card stat">
        <div className="k">Search effort so far</div>
        <div className="v">
          <Num value={data.overallPod} format={pct} ms={1100} />
        </div>
        <div className="meter" title="Chance the searching so far would have found the person">
          <i style={{ width: `${Math.min(100, data.overallPod * 100)}%` }} />
        </div>
        <div className="d">chance the person would have been found by now, if the starting map is right</div>
      </div>
    </div>
  );
}

/** The top recommendation, with the numbers behind it, and two alternatives. */
export function NextMove({ data, busy, free, onAssign, onHover, onSelect, plan, onPlan, onAssignPlan, onClearPlan }) {
  const [top, ...rest] = data.recommendations;
  const [teams, setTeams] = useState(3);
  if (data.found) return null;
  if (!top) {
    return (
      <section className="card">
        <header>
          <h2>Where to search next</h2>
        </header>
        <div className="body empty">Every sector has a team out. Record their results to get the next recommendation.</div>
      </section>
    );
  }
  return (
    <section className="card">
      <header>
        <h2>Where to search next</h2>
        <span className="spacer" />
        {top.confirmedSighting && <span className="badge lead">Confirmed lead here</span>}
      </header>
      <div className="body move swap-in" key={top.sector} onMouseEnter={() => onHover(top.sector)} onMouseLeave={() => onHover(null)}>
        <div className="lead-line">
          <span className="big">Sector {top.sector}</span>
          <button className="linklike" onClick={() => onSelect(top.sector)}>
            Show on map
          </button>
        </div>
        <div className="trio">
          <div>
            <div className="k">Chance person is here</div>
            <div className="v">
              <Num value={top.poa} format={pct} />
            </div>
          </div>
          <div>
            <div className="k">Searched so far</div>
            <div className="v">
              <Num value={top.coverage} format={pct} />
            </div>
          </div>
          <div>
            <div className="k">Chance a team finds them</div>
            <div className="v">
              <Num value={top.pos} format={pct} />
            </div>
          </div>
        </div>
        <p className="hint">{top.reason}</p>
        <div>
          <Btn kind="primary" busy={busy === `assign-${top.sector}`} disabled={!free} onClick={() => onAssign(top.sector)}>
            Assign a team to {top.sector}
          </Btn>
        </div>
        {rest.map((r) => (
          <div className="alt" key={r.sector} onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
            <div className="grow">
              <b>Sector {r.sector}</b> · {pct(r.poa)} chance here · {pct(r.coverage)} searched
            </div>
            <Btn busy={busy === `assign-${r.sector}`} disabled={!free} onClick={() => onAssign(r.sector)}>
              Assign
            </Btn>
          </div>
        ))}
        <div className="plan">
          <div className="plan-head">
            <b>Several teams ready?</b>
            <div className="seg" role="group" aria-label="Number of teams">
              {[2, 3, 4].map((n) => (
                <button key={n} aria-pressed={teams === n} onClick={() => setTeams(n)}>
                  {n}
                </button>
              ))}
            </div>
            <Btn busy={busy === 'plan'} disabled={!free} onClick={() => onPlan(teams)}>
              Plan {teams} teams
            </Btn>
          </div>
          {plan && (
            <>
              <ol className="plan-list">
                {plan.plan.map((r, i) => (
                  <li key={r.sector} onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
                    <span className="n">{i + 1}</span>
                    <div className="grow">
                      <b>Sector {r.sector}</b> · {pct1(r.pos)} chance this team finds them
                      {r.reason && <div className="note-line">{r.reason}</div>}
                    </div>
                    <span className="cum" title="Chance the person is found by the plan up to this team">
                      {pct1(r.cumulativePos)}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="hint">
                Each pick assumes the teams before it find nobody, at {pct1(plan.teamPod)} POD. Together these {plan.plan.length} teams have a{' '}
                <b>{pct1(plan.plan[plan.plan.length - 1]?.cumulativePos ?? 0)}</b> chance of finding the person.
              </p>
              <div className="plan-actions">
                <Btn kind="primary" busy={busy === 'assign-plan'} disabled={!free} onClick={onAssignPlan}>
                  Assign all {plan.plan.length}
                </Btn>
                <Btn kind="ghost" onClick={onClearPlan}>
                  Discard plan
                </Btn>
              </div>
            </>
          )}
        </div>
        <p className="note-line">Or ask the Search Coordinator agent in Rovo chat: “I have three teams. Where should they go?”</p>
      </div>
    </section>
  );
}

/** One detection or report at a time, with the decision buttons. P / N / U answer, J / K move. */
export function Review({ data, current, position, total, deciding, onDecide, onStep, onHelp, onFound }) {
  const [img, setImg] = useState(null);
  useEffect(() => {
    let live = true;
    setImg(null);
    if (current?.source === 'drone') crop(current.id).then((uri) => live && setImg(uri ?? 'none'));
    return () => {
      live = false;
    };
  }, [current?.id]);

  if (!current) {
    return (
      <section className="card">
        <header>
          <h2>Review</h2>
        </header>
        <div className="body empty">
          {data.detections.length ? 'Every detection and report has a decision. Click a marker on the map to change one.' : data.kind === 'training' ? 'Nothing to review yet. Detections and field reports will show here.' : 'Nothing to review yet. Field reports will show here: use “Report a sighting or clue”.'}
        </div>
      </section>
    );
  }
  const report = current.source === 'report';
  const info = decisionInfo(current);
  const answers = [
    ['confirmed', report ? 'Credible lead' : 'Person', 'P', 'yes'],
    ['dismissed', report ? 'Not credible' : 'Not a person', 'N', 'no'],
    ['unsure', 'Unsure', 'U', 'maybe'],
  ];
  return (
    <section className="card">
      <header>
        <h2>Review</h2>
        <span className="muted">{position ? `${position} of ${total} waiting` : 'already decided'}</span>
        <span className="spacer" />
        <button className="chip" onClick={onHelp} aria-label="Keyboard shortcuts">
          Shortcuts ?
        </button>
      </header>
      <div className="body">
        <div className="review slide-in" key={current.id}>
          <div className={`crop${report ? ' note' : ''}`}>
            {report ? `“${current.note}”` : img === 'none' ? <span className="no-photo">{current.note ? `From the detector: ${current.note}` : 'Imported detection: no photo in the app. Check the detector’s own output.'}</span> : img ? <img src={img} alt={`Aerial photo crop around detection ${current.id}`} /> : <span className="spin" />}
          </div>
          <div>
            <h3>
              {current.id}
              <span className={`badge ${info.cls}`}>{info.text}</span>
            </h3>
            <div className="facts">
              {report ? `Field report (${current.kind})` : current.confidence == null ? 'Imported detection · confidence not given' : `Drone detection · ${pct(current.confidence)} detector confidence`} · sector {current.sector} ·{' '}
              <IssueLink k={current.issueKey} />
            </div>
            {!report && current.confidence != null && (
              <div className="meter accent" title="Detector confidence">
                <i style={{ width: `${current.confidence * 100}%` }} />
              </div>
            )}
            {current.ifNotAPerson && (
              <div className="impact" title="What the map does with this call: Not a person counts the photo as searched; Person makes the sector a lead">
                {pct(current.ifNotAPerson.poaNow) === pct(current.ifNotAPerson.poaAfter)
                  ? `Not a person barely changes ${current.ifNotAPerson.sector} (${pct(current.ifNotAPerson.poaNow)}).`
                  : `Not a person moves ${current.ifNotAPerson.sector} from ${pct(current.ifNotAPerson.poaNow)} to ${pct(current.ifNotAPerson.poaAfter)}.`}{' '}
                Person makes {current.ifNotAPerson.sector} a lead.
              </div>
            )}
          </div>
        </div>
        <div className="answer">
            <div className="q">{report ? 'Is this a credible lead?' : 'Is this a person?'}</div>
            <div className="decide">
              {answers.map(([decision, label, key, cls]) => (
                <Btn key={decision} kind={cls} keyHint={key} busy={deciding === `${current.id}:${decision}`} disabled={!current.issueKey} onClick={() => onDecide(current, decision)}>
                  {label}
                </Btn>
              ))}
            </div>
            {current.decision === 'confirmed' && onFound && (
              <div className="found-offer">
                <span>A ground team reached this spot and found the person?</span>
                <Btn kind="success" onClick={() => onFound(current.id)}>
                  Mark the person found here
                </Btn>
              </div>
            )}
            <p className="hint" style={{ marginTop: 8 }}>
              {report
                ? 'A credible lead puts its sector first. Dismissing a report gives no search credit.'
                : 'Not a person counts as a search of that spot. Your answer is logged on the issue with your name.'}
            </p>
        </div>
        <div className="thumbs">
          <button onClick={() => onStep(-1)} aria-label="Previous">
            ← K
          </button>
          <button onClick={() => onStep(1)} aria-label="Next">
            J →
          </button>
          <span className="note-line">Most confident first; field reports before photos.</span>
        </div>
      </div>
    </section>
  );
}

/** Sectors ranked by how useful a search would be, with bars for POA and cumulative POD. */
export function Sectors({ data, selected, onSelect, onHover }) {
  const rows = [...data.sectors].sort((a, b) => b.poa - a.poa);
  const max = Math.max(...rows.map((r) => r.poa), 0.0001);
  return (
    <section className="card">
      <header>
        <h2>Sectors</h2>
        <span className="muted">most likely first</span>
      </header>
      <div className="body scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Sector</th>
              <th>Chance person is here</th>
              <th>
                Searched so far (<abbr title="Probability of detection: the chance the searches so far would have found the person if they were in this sector">POD</abbr>)
              </th>
              <th>Team</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.sector} className={selected === s.sector ? 'sel' : ''} onClick={() => onSelect(s.sector)} {...rowKeys(() => onSelect(s.sector))} onMouseEnter={() => onHover(s.sector)} onMouseLeave={() => onHover(null)}>
                <td>
                  <b>{s.sector}</b>
                </td>
                <td>
                  <div className="bar">
                    <span>{pct(s.poa)}</span>
                    <i>
                      <b style={{ width: `${(s.poa / max) * 100}%` }} />
                    </i>
                  </div>
                </td>
                <td>
                  <div className="bar pod">
                    <span>{pct(s.coverage)}</span>
                    <i>
                      <b style={{ width: `${s.coverage * 100}%` }} />
                    </i>
                  </div>
                </td>
                <td>
                  {s.assignment ? (
                    <>
                      <IssueLink k={s.assignment.issueKey} />{' '}
                      <span className={`badge ${s.assignment.status === 'searched' || s.assignment.status === 'recalled' ? 'unsure' : 'accent'}`}>
                        {s.assignment.status === 'searched' ? `searched ${pct(s.assignment.pod)}` : s.assignment.status === 'recalled' ? 'recalled' : s.assignment.returned ? 'back, result needed' : 'team out'}
                      </span>
                    </>
                  ) : (
                    <span className="muted">none</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const FILTERS = [
  ['all', 'All'],
  ['pending', 'Needs review'],
  ['confirmed', 'Confirmed'],
  ['unsure', 'Unsure'],
  ['dismissed', 'Dismissed'],
];

/** Training only: the review so far against the dataset labels, next to the published human baseline. */
export function Scorecard({ score, onSelect }) {
  const bar = (label, value, base) => (
    <div className="score-bar">
      <div className="score-row">
        <span>{label}</span>
        <b>{value == null ? '–' : <Num value={value} format={pct} ms={900} />}</b>
      </div>
      <div className="score-track" title={`Published human reference ${pct(base)}: whole-photo search, a different task from reviewing detector candidates`}>
        <i style={{ width: `${(value ?? 0) * 100}%` }} />
        <em style={{ left: `${base * 100}%` }} />
      </div>
    </div>
  );
  return (
    <section className="card">
      <header>
        <h2>Training score</h2>
        <span className="muted">your review against the dataset labels</span>
      </header>
      <div className="body">
        {score.decided === 0 ? (
          <div className="empty">Decide on a few photos. Each answer is checked against the HERIDAL labels once you have made it, never before.</div>
        ) : (
          <>
            <div className="score-head">
              <div className="score-big">
                <b>
                  <Num value={score.correct} ms={700} />
                </b>
                <span>of {score.decided} correct</span>
              </div>
              <div className="score-split">
                <span className="good">
                  {score.found} {score.found === 1 ? 'person' : 'people'} confirmed
                </span>
                <span className={score.missed ? 'bad' : ''}>{score.missed} missed</span>
                <span className={score.falseAlarms ? 'warn' : ''}>{score.falseAlarms} false {score.falseAlarms === 1 ? 'alarm' : 'alarms'}</span>
              </div>
            </div>
            {bar('Precision: confirmed that were people', score.precision, score.baseline.precision)}
            {bar('Recall: flagged people you confirmed', score.recall, score.baseline.recall)}
            <p className="hint">
              The tick on each bar is a published human reference: an average person searching whole photos by eye, about {score.baseline.secondsPerPhoto} s a photo (Pyrrö et al. 2021). You review only the detector's candidates, so this is a guide, not a like-for-like test. Recall here counts only people the detector flagged for review; people it never flagged are not in this score{score.detectorRecall ? ` (on the HERIDAL test set the detector found about ${Math.round(score.detectorRecall * 100)}% of labelled people, measured on the public HERIDAL copy, whose split has been reported to leak; treat it as an upper bound)` : ''}.
            </p>
            {score.mistakes.length > 0 && (
              <div className="score-miss">
                <span>Look again:</span>
                {score.mistakes.map((m) => (
                  <button key={m.id} className="chip" onClick={() => onSelect(m.id)} title={m.person ? 'Labelled person, dismissed' : 'Not a person, confirmed'}>
                    {m.id} {m.person ? '· missed' : '· false alarm'}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function Detections({ data, selectedId, onSelect }) {
  const [filter, setFilter] = useState('all');
  const rows = data.detections
    .filter((d) => filter === 'all' || d.decision === filter)
    .sort((a, b) => (b.confidence ?? (b.source === 'report' ? 1.01 : -1)) - (a.confidence ?? (a.source === 'report' ? 1.01 : -1)));
  return (
    <section className="card">
      <header>
        <h2>Detections and reports</h2>
        <span className="spacer" />
        <div className="chips">
          {FILTERS.map(([k, label]) => (
            <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {label}
              {k !== 'all' ? ` ${data.detections.filter((d) => d.decision === k).length}` : ''}
            </button>
          ))}
        </div>
      </header>
      <div className="body scroll">
        {rows.length === 0 ? (
          <div className="empty">{data.detections.length ? 'None with this decision.' : 'None yet.'}</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Source</th>
                <th>Sector</th>
                <th className="num">Confidence</th>
                <th>Decision</th>
                {data.kind === 'training' && <th title="Dataset label, shown once decided">Label</th>}
                <th>Issue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className={selectedId === d.id ? 'sel' : ''} onClick={() => onSelect(d.id)} {...rowKeys(() => onSelect(d.id))}>
                  <td className="mono">{d.id}</td>
                  <td>{d.source === 'report' ? `Report (${d.kind})` : 'Drone'}</td>
                  <td>{d.sector}</td>
                  <td className="num">{d.confidence == null ? '' : pct(d.confidence)}</td>
                  <td>
                    <span className={`badge ${decisionInfo(d).cls}`}>{decisionInfo(d).text}</span>
                  </td>
                  {data.kind === 'training' && (
                    <td className={d.labelledPerson === undefined ? 'muted' : (d.decision === 'confirmed') === d.labelledPerson ? '' : 'label-wrong'}>
                      {d.labelledPerson === undefined ? (d.source === 'drone' ? 'hidden' : '') : d.labelledPerson ? 'Person' : 'Not labelled'}
                    </td>
                  )}
                  <td>
                    <IssueLink k={d.issueKey} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

export function Timeline({ events }) {
  const [names, setNames] = useState({});
  const ids = [...new Set(events.map((e) => e.by).filter(Boolean))].join(',');
  useEffect(() => {
    if (ids) userNames(ids.split(',')).then(setNames);
  }, [ids]);
  return (
    <section className="card">
      <header>
        <h2>Decision log</h2>
        <span className="muted">who decided what, and when</span>
      </header>
      <div className="body scroll">
        {events.length === 0 ? (
          <div className="empty">No decisions yet.</div>
        ) : (
          <ul className="timeline">
            {events.map((e, i) => {
              const name = names[e.by] ?? (e.by ? 'Team member' : 'Sightline');
              return (
                <li key={i}>
                  <span className="avatar" style={{ background: e.by ? avatarColor(e.by) : undefined }} aria-hidden="true">
                    {e.by ? initials(names[e.by]) : 'S'}
                  </span>
                  <div>
                    <div className="what">
                      <b>{name}</b> · {e.what} <IssueLink k={e.issueKey} />
                    </div>
                    <div className="when" title={new Date(e.at).toLocaleString()}>
                      {ago(e.at)}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

/** First-run guide: the four things worth trying, ticking off as they happen. */
const QUICKSTART_KEY = 'sightline.quickstart.hidden';
// Forge iframes can block storage, so every access is guarded; without it the guide just shows again.
const readHidden = () => {
  try {
    return window.localStorage.getItem(QUICKSTART_KEY) === '1';
  } catch {
    return false;
  }
};
const writeHidden = () => {
  try {
    window.localStorage.setItem(QUICKSTART_KEY, '1');
  } catch {
    // Storage blocked: hidden for this visit only.
  }
};

/**
 * Quick start: seven steps that tick themselves from the mission, with the next one highlighted and
 * a line saying where to click. The Rovo step is a tip: it ticks when the Search Coordinator agent was
 * asked (the backend records data.agentAskedAt) or when the To do button (the same list) was used, and it
 * is never what holds up the guide. Planning ticks from data.plannedAt, so it survives a reload. Once the
 * person is found and the after-action report exists, the guide stays away even if a tip was skipped.
 */
export function Goals({ data, wroteReport, planned, askedTodo }) {
  const [hidden, setHidden] = useState(readHidden);
  const training = data.kind === 'training';
  const steps = [
    {
      label: training ? 'Review a detection' : 'Review a detection or report',
      done: data.detections.some((d) => d.decision !== 'pending'),
      hint: data.detections.length
        ? 'In Review, answer Person, Not a person or Unsure (keys P, N, U).'
        : training
          ? 'Detections arrive with the drone sweep; answer them in Review.'
          : 'Use Report a sighting or clue, or Import detections, then answer it in Review.',
    },
    { label: 'Assign a team', done: data.sectors.some((s) => s.assignment), hint: 'In Where to search next, click Assign a team.' },
    {
      label: 'Record a search result (POD)',
      done: data.sectors.some((s) => s.assignment?.status === 'searched'),
      hint: 'Click a sector with a team out, on the map or in Sectors, then pick how thoroughly it was searched.',
    },
    { label: 'Plan several teams', done: !!(planned || data.plannedAt), hint: 'Under Several teams ready?, pick 2 to 4 and click Plan.' },
    {
      label: 'Ask Rovo “What needs doing now?”',
      done: !!(askedTodo || data.agentAskedAt),
      tip: true,
      hint: 'Open Rovo chat, pick the Search Coordinator agent and ask. This ticks once the agent has been asked, or when you use the To do button, which shows the same list.',
    },
    { label: 'Mark the person found', done: !!data.found, hint: 'Click Person found at the top, or Mark the person found here on a confirmed lead.' },
    { label: 'Write the after-action report', done: !!(wroteReport || data.report), hint: 'Click Write after-action report.' },
  ];
  // The tip step only leads while nothing after it is done, so skipping it never stalls the guide.
  const next = steps.findIndex((s, i) => !s.done && !(s.tip && steps.slice(i + 1).some((x) => x.done)));
  const doneCount = steps.filter((s) => s.done).length;
  const finished = !!data.found && !!(wroteReport || data.report);
  if (hidden || finished || next === -1) return null;
  const hide = () => {
    writeHidden();
    setHidden(true);
  };
  return (
    <section className="card quickstart" aria-labelledby="qs-title">
      <header>
        <h2 id="qs-title">Quick start</h2>
        <span className="muted">
          {doneCount} of {steps.length} done
        </span>
        <span className="qs-meter" aria-hidden="true">
          <i style={{ width: `${(doneCount / steps.length) * 100}%` }} />
        </span>
        <span className="spacer" />
        <button className="qs-hide" onClick={hide} aria-label="Hide the quick start guide" title="Hide the quick start guide">
          Hide
        </button>
      </header>
      <ol className="qs-steps">
        {steps.map((s, i) => (
          <li key={s.label} className={`qs-step${s.done ? ' done' : i === next ? ' next' : ''}${s.tip ? ' qs-tip' : ''}`} aria-current={i === next ? 'step' : undefined}>
            <span className="qs-mark" aria-hidden="true">
              {s.done ? '✓' : i + 1}
            </span>
            <span className="qs-label">
              {s.label}
              {s.done && <span className="sr"> (done)</span>}
            </span>
          </li>
        ))}
      </ol>
      <p className="qs-hint" aria-live="polite">
        <b>Next:</b> {steps[next].hint}
      </p>
    </section>
  );
}

export function Toasts({ items, dismiss }) {
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={`toast${t.error ? ' error' : t.warn ? ' warn' : ''}`} role={t.error ? 'alert' : 'status'}>
          <div className="grow">
            {t.text} {t.issueKey && <IssueLink k={t.issueKey} />}
          </div>
          <button onClick={() => dismiss(t.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

export function Dialog({ title, children, onClose }) {
  const box = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Focus moves into the dialog, stays inside it while it is open, and goes back where it was after.
  useEffect(() => {
    const before = document.activeElement;
    const items = () => [...box.current.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter((el) => !el.disabled);
    (items()[0] ?? box.current).focus();
    const onKey = (e) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab') return;
      const all = items();
      if (!all.length) return;
      const first = all[0];
      const last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** Shown once someone marks the person found: the outcome and how the search went. */
export function FoundBanner({ found, report, busy, onReport, teamsOut = 0, onRecall }) {
  const mins = Math.max(0, Math.round(found.minutesFromStart ?? 0));
  const took = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
  return (
    <section className="found" role="status">
      <div className="mark" aria-hidden="true">
        ✓
      </div>
      <div className="grow">
        <h2>Person found in sector {found.sector}</h2>
        <div className="meta">
          <span>
            Time from mission start <b>{took}</b>
          </span>
          <span>
            Teams sent <b>{found.teamsSent ?? 0}</b>
          </span>
          <span>
            Search effort at the time <b>{pct(found.overallPod ?? 0)}</b>
          </span>
          {found.issueKey && (
            <span>
              From <IssueLink k={found.issueKey} />
            </span>
          )}
        </div>
        {found.note && <p className="hint">“{found.note}”</p>}
      </div>
      <div className="found-act">
        {teamsOut > 0 && onRecall && (
          <Btn
            kind="primary"
            busy={busy === 'recall'}
            disabled={!!busy}
            onClick={onRecall}
            title="Comment on each open assignment that the team is recalled and move it to done. No search result is recorded, so the map does not change."
          >
            Recall {teamsOut} {teamsOut === 1 ? 'team' : 'teams'}
          </Btn>
        )}
        {report && (
          <span className="hint">
            Report <IssueLink k={report.issueKey} />
          </span>
        )}
        <Btn kind={report || teamsOut > 0 ? undefined : 'primary'} busy={busy === 'aar'} disabled={!!busy} onClick={onReport}>
          {report ? 'Write it again' : 'Write after-action report'}
        </Btn>
      </div>
    </section>
  );
}

const STRATEGY_LINES = [
  { key: 'sightline', label: 'Sightline (re-rank each team)', cls: 'sl' },
  { key: 'static', label: 'Static plan (rank once)', cls: 'st' },
  { key: 'sweep', label: 'Sweep in grid order', cls: 'sw' },
];

/**
 * "Does re-ranking help?": the exact chance the person is found after n teams under three ways of
 * sending teams, computed on this mission's starting map. Fetches its own data, so the page needs
 * only <StrategyCard />. Pass `data` to skip the fetch.
 */
export function StrategyCard({ data: given }) {
  const [data, setData] = useState(given ?? null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (given) {
      setData(given);
      return undefined;
    }
    let live = true;
    call('strategyCheck').then(
      (d) => live && setData(d),
      (e) => live && setError(e.message ?? String(e)),
    );
    return () => {
      live = false;
    };
  }, [given]);

  const head = (
    <header>
      <h2>Does re-ranking help?</h2>
      <span className="muted">chance found as teams go out</span>
    </header>
  );
  if (error || !data || data.started === false || !data.curves) {
    return (
      <section className="card strategy">
        {head}
        <div className="body">
          <div className="empty">{error ? `Could not run the comparison: ${error}` : data ? 'Start a mission to compare search plans.' : 'Running the comparison…'}</div>
        </div>
      </section>
    );
  }

  const teams = data.teams ?? data.curves.sightline.length;
  const yMax = 0.9;
  const W = 300;
  const H = 140;
  const L = 34;
  const R = 8;
  const T = 8;
  const B = 22;
  const x = (n) => L + (n / teams) * (W - L - R);
  const y = (v) => T + (1 - Math.min(v, yMax) / yMax) * (H - T - B);
  const path = (curve) => [[0, 0], ...curve.map((v, i) => [i + 1, v])].map(([n, v], i) => `${i ? 'L' : 'M'}${x(n).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const xTicks = [1, ...[4, 8, 12, 16, 20, 24].filter((n) => n <= teams)];
  const half = (k) => data.teamsToHalf?.[k];
  const halfText = (k) => (half(k) == null ? `more than ${teams}` : String(half(k)));
  const outside = Math.max(0, 1 - (data.ceiling ?? yMax));

  return (
    <section className="card strategy">
      {head}
      <div className="body">
        <svg className="strategy-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Chance found after each team. Teams to reach 50%: ${STRATEGY_LINES.map((s) => `${s.label} ${halfText(s.key)}`).join(', ')}.`}>
          {[0, 0.3, 0.6, 0.9].map((v) => (
            <g key={v}>
              <line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
              <text className="tick" x={L - 5} y={y(v) + 3.5} textAnchor="end">
                {Math.round(v * 100)}%
              </text>
            </g>
          ))}
          <line className="half" x1={L} x2={W - R} y1={y(0.5)} y2={y(0.5)} />
          <text className="tick half-label" x={W - R} y={y(0.5) - 3} textAnchor="end">
            50%
          </text>
          {xTicks.map((n) => (
            <text key={n} className="tick" x={x(n)} y={H - 6} textAnchor="middle">
              {n}
            </text>
          ))}
          {[...STRATEGY_LINES].reverse().map((s) => (
            <path key={s.key} className={`line ${s.cls}`} d={path(data.curves[s.key])} />
          ))}
          {half('sightline') != null && <circle className="dot sl" cx={x(half('sightline'))} cy={y(data.curves.sightline[half('sightline') - 1])} r="3.5" />}
        </svg>
        <div className="strategy-axis">teams sent, POD {Math.round((data.teamPod ?? 0.6) * 100)}% each</div>
        <div className="strategy-legend">
          {STRATEGY_LINES.map((s) => (
            <div key={s.key} className={`strategy-row ${s.cls}`}>
              <i aria-hidden="true" />
              <span>{s.label}</span>
              <b title="Teams to reach a 50% chance the person is found">{halfText(s.key)}</b>
            </div>
          ))}
          <div className="strategy-cap">teams to reach 50%</div>
        </div>
        <p className="hint">
          With equal sectors and one POD, ranking by the updated map is textbook search theory; the gain comes from keeping the map updated after every search, which Sightline does for you. This is a simulation on this mission's starting map, not field evidence
          {outside > 0.001 ? `, and the ${Math.round(outside * 100)}% chance the person is outside the map caps every line` : ''}.
        </p>
      </div>
    </section>
  );
}
