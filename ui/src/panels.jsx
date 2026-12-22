/**
 * The pieces of the mission page: status line, "needs you now", review, where to search next, the
 * mission record tabs (sectors, detections, decision log), insights tabs, and small primitives (menu,
 * tabs, disclosure).
 */
import { eventKind } from './event-kind.js';
import React, { useEffect, useRef, useState } from 'react';
import { openIssue, crop, userNames, call, assignees } from './api.js';
import { pct, pct1, ago, duration, decisionInfo, avatarColor, initials, statusCounts, groupReviewFirst, teamOut, ordinal, reportInForce } from './format.js';
import { Num, useHiddenBelow } from './motion.js';
import { useRovo } from './AskCoordinator.jsx';
import { podFromEffort } from '../../src/lib/searchmap.js';
import TrackPod from './TrackPod.jsx';

export const POD_CHOICES = [0.3, 0.5, 0.7, 0.9];

/**
 * Lets keyboard users choose a table row with Enter or Space. The row keeps its table role, so a
 * screen reader still reads it cell by cell under its column headers; the chosen row is marked with
 * aria-current as well as by its look.
 */
const rowKeys = (fn, current = false) => ({
  tabIndex: 0,
  'aria-current': current ? 'true' : undefined,
  onKeyDown: (e) => {
    if (e.target !== e.currentTarget) return; // a link or button inside the row handles its own keys
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  },
});

/**
 * Long lists show their first `n` rows and a "Show all" button, instead of a fixed-height box with its
 * own scrollbar (inside the Jira page's scrollbar that made two). Returns [rows to show, footer or null].
 */
export function useFirst(rows, n) {
  const [all, setAll] = useState(false);
  if (rows.length <= n) return [rows, null];
  const foot = (
    <div className="more-rows">
      <button type="button" className="linklike" aria-expanded={all} onClick={() => setAll((x) => !x)}>
        {all ? `Show the first ${n}` : `Show all ${rows.length}`}
      </button>
    </div>
  );
  return [all ? rows : rows.slice(0, n), foot];
}

/** A plan row's second line. Later picks assume the teams before them find nobody, which raises their
 * chance; say so on the row, so a rising number does not read as a mistake. `pos` is a number or text. */
const findsLine = (i, pos) => {
  const v = typeof pos === 'number' ? pct1(pos) : pos;
  if (i <= 0) return `${v} chance this team finds them`;
  const before = i === 1 ? 'team 1 finds' : `teams 1 to ${i} find`;
  return `${v} chance this team finds them, if ${before} nobody`;
};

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
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          openIssue(k);
        }
      }}
      tabIndex={0}
      role="link"
    >
      {k}
    </a>
  ) : null;

/**
 * One line under the mission name: what is waiting, teams, leads and search effort. Each count is a
 * button that takes you to its place. Amber with a "!" only when something waits on the search
 * manager (a team is back and its result is not recorded); otherwise neutral.
 */
export function StatusLine({ data, onJump, clock = null, free = null }) {
  const c = statusCounts(data);
  const s = (n, one, many) => (n === 1 ? one : many);
  const teamsTitle =
    data.found && c.teamsOut > 0
      ? 'Still out when the person was found: recall them'
      : `${c.searchedSectors} of ${c.sectors} sectors searched by a team${c.recalled ? `, ${c.recalled} recalled` : ''}`;
  const leadsTitle = `${c.unsure} marked unsure${c.leadsSearchedSince > 0 ? `; ${c.leadsSearchedSince} ${s(c.leadsSearchedSince, 'lead', 'leads')} searched since, nobody found` : ''}`;
  const waiting = c.teamsBack > 0;
  return (
    <div className="status-line" role="group" aria-label="Mission status">
      {clock && <span className="st st-static">{clock}</span>}
      <button type="button" className={`st${waiting ? ' warn' : ''}`} onClick={() => onJump(waiting ? 'needs' : 'teams')} title={teamsTitle}>
        {waiting && (
          <span className="bang" aria-hidden="true">
            !
          </span>
        )}
        <span className="k">Teams out</span> <b>{c.teamsOut}</b>
        {c.teamsBack > 0 && <span className="st-sub">{c.teamsBack} back, result needed</span>}
      </button>
      {free != null && (
        <button type="button" className="st" onClick={() => onJump('free')} title="People in this project with no open Sightline assignment (from Teamwork Graph or Jira). Sightline does not know who is on shift or available.">
          <span className="k">No open assignment</span> <b>{free}</b>
        </button>
      )}
      <button type="button" className="st" onClick={() => onJump('searched')} title={`Search effort so far: the chance the person would have been found by now, if the starting map is right. It is not the share of ground searched${c.groundSearched != null ? `, which is ${pct(c.groundSearched)} of the map` : ''}. Shows the What was searched layer.`}>
        <span className="k">Search effort</span>{' '}
        <b>
          <Num value={c.overallPod} format={pct} ms={1100} />
        </b>
        <span className="mini-meter" aria-hidden="true">
          <i style={{ width: `${Math.min(100, c.overallPod * 100)}%` }} />
        </span>
      </button>
      <button type="button" className={`st${c.toReview > 0 ? ' info' : ''}`} onClick={() => onJump('review')} title={`${c.toReview} of ${c.detections} detections and field reports need a decision`}>
        <span className="k">To review</span>{' '}
        <b>
          <Num value={c.toReview} />
        </b>
      </button>
      <button type="button" className={`st${c.leadsToVerify > 0 ? ' lead' : ''}`} onClick={() => onJump('leads')} title={leadsTitle}>
        <span className="k">{s(c.leadsToVerify, 'Lead', 'Leads')} to verify</span>{' '}
        <b>
          <Num value={c.leadsToVerify} />
        </b>
      </button>
      <span className={`st st-static${data.found ? ' lead' : ''}`} title={data.found ? 'The person was marked found' : 'Nobody has marked the person found'}>
        <span className="k">Subject</span> <b>{data.found ? `found in ${data.found.sector}` : 'not found'}</b>
      </span>
    </div>
  );
}

/** A small "Why?" toggle: the explanation stays one click away instead of a paragraph on screen. */
export function Why({ label = 'Why?', children }) {
  return (
    <details className="why">
      <summary>{label}</summary>
      <div className="why-body">{children}</div>
    </details>
  );
}

/**
 * A menu button: aria-haspopup, arrow keys move, Home and End jump, Esc closes and gives focus back to
 * the button, a click outside closes. Items: { label, onSelect, disabled, title, danger } or { sep }.
 */
export function Menu({ id, label, open, setOpen, items, busy }) {
  const btn = useRef(null);
  const list = useRef(null);
  const enabled = () => [...(list.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') ?? [])];
  useEffect(() => {
    if (!open) return undefined;
    // The menu hangs from the button's right edge; when that would put it past the left edge of the
    // page (the button is the first thing in the header, as after a find), hang it from the left edge.
    if (list.current) {
      list.current.style.right = '';
      list.current.style.left = '';
      if (list.current.getBoundingClientRect().left < 4) {
        list.current.style.right = 'auto';
        list.current.style.left = '0';
      }
    }
    enabled()[0]?.focus();
    const onDoc = (e) => {
      if (!list.current?.contains(e.target) && !btn.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const onKey = (e) => {
    const els = enabled();
    const i = els.indexOf(document.activeElement);
    const go = (j) => {
      e.preventDefault();
      els[(j + els.length) % els.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(els.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') setOpen(false);
  };
  return (
    <div className="menu-wrap">
      <button
        ref={btn}
        type="button"
        className="btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {busy && <span className="spin" aria-hidden="true" />}
        {label}
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul id={id} role="menu" aria-label={label} className="menu" ref={list} onKeyDown={onKey}>
          {items.map((it, i) =>
            it.sep ? (
              <li key={`sep-${i}`} role="separator" className="menu-sep" />
            ) : (
              <li key={it.label} role="none">
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={it.disabled}
                  className={it.danger ? 'danger' : undefined}
                  title={it.title}
                  onClick={() => {
                    close();
                    it.onSelect();
                  }}
                >
                  {it.label}
                </button>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

/** Tabs in the segmented style: role=tablist, arrow keys move and select, Home and End jump. */
export function Tabs({ id, label, tabs, value, onChange }) {
  const onKey = (e) => {
    const i = tabs.findIndex((t) => t.key === value);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const t = tabs[(to + tabs.length) % tabs.length];
    onChange(t.key);
    document.getElementById(`${id}-tab-${t.key}`)?.focus();
  };
  return (
    <div className="seg" role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={`${id}-tab-${t.key}`}
          aria-selected={value === t.key}
          aria-controls={`${id}-panel-${t.key}`}
          tabIndex={value === t.key ? 0 : -1}
          onClick={() => onChange(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export const TabPanel = ({ id, k, value, children }) => (
  <div role="tabpanel" id={`${id}-panel-${k}`} aria-labelledby={`${id}-tab-${k}`} hidden={value !== k} className="tabpanel">
    {children}
  </div>
);

/** A row that opens and closes the content under it. */
export function Disclosure({ id, label, open, onToggle, children }) {
  return (
    <div className="disclosure">
      <button type="button" className="disclosure-btn" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span>{label}</span>
        <span className="chev" aria-hidden="true">
          ▸
        </span>
      </button>
      {open && (
        <div id={id} className="disclosure-body">
          {children}
        </div>
      )}
    </div>
  );
}

/** One sentence in view; the method behind it on request. */
export function HowWorked({ lead, children }) {
  return (
    <div className="how">
      <p className="hint">{lead}</p>
      <details>
        <summary>How this is worked out</summary>
        <p className="hint">{children}</p>
      </details>
    </div>
  );
}

/** A card, or just its body when it sits inside a tab panel (`bare`). */
function Frame({ bare, title, sub, tools, className = '', bodyClass = 'body', children, ...rest }) {
  if (bare) {
    return (
      <div className={`frame ${className}`}>
        {(sub || tools) && (
          <div className="frame-tools">
            {sub && <span className="muted">{sub}</span>}
            <span className="spacer" />
            {tools}
          </div>
        )}
        <div className={bodyClass}>{children}</div>
      </div>
    );
  }
  return (
    <section className={`card ${className}`} {...rest}>
      <header>
        <h2>{title}</h2>
        {sub && <span className="muted">{sub}</span>}
        {tools && (
          <>
            <span className="spacer" />
            {tools}
          </>
        )}
      </header>
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

/**
 * Coverage cross-check: track spacing and sweep width give POD = 1 - e^(-W/S) (Koopman). Record it on
 * its own, or click the team's estimate as well: the map then uses the lower of the two and both are
 * kept on the record.
 */
function EffortPod({ effort, setEffort, check, onRecord, disabled }) {
  if (!effort)
    return (
      <Btn kind="ghost" onClick={() => setEffort({ s: '', w: '' })} title="Work out how well the sector was searched (POD) from track spacing and sweep width, and cross-check the team's estimate">
        From spacing…
      </Btn>
    );
  return (
    <div className="effort">
      <label>
        Track spacing <input type="number" min="1" value={effort.s} onChange={(e) => setEffort({ ...effort, s: e.target.value })} aria-label="Track spacing in metres" /> m
      </label>
      <label>
        Sweep width <input type="number" min="1" value={effort.w} onChange={(e) => setEffort({ ...effort, w: e.target.value })} aria-label="Sweep width in metres" /> m
      </label>
      {check && (
        <span className="effort-out">
          Coverage {Math.round(check.coverage * 100) / 100} → {pct(check.pod)} searched{' '}
          <Btn disabled={disabled} onClick={onRecord}>
            Record {pct(check.pod)}
          </Btn>
          <span className="hint">Or click the team's own estimate: the map uses the lower of the two and keeps both.</span>
        </span>
      )}
    </div>
  );
}

/**
 * Record a returned team's result: the 30/50/70/90 buttons and the spacing cross-check. Used in the
 * sector inspector and in "Needs you now". `onRecord(sector, pod | null, effort | null, debrief | null)`.
 * The debrief (ICS 204: incomplete search, clues found, not covered or hazards) is optional; left
 * empty, debrief is null and the buttons record exactly what they always did.
 */
/** Route and containment tasks: open ones first, each with its issue and an End button. */
export function TaskList({ tasks, free, busy, onEnd, onContact }) {
  const open = tasks.filter((t) => t.open);
  const done = tasks.filter((t) => !t.open);
  return (
    <section className="card tasks" aria-label="Route and containment tasks">
      <header>
        <h2>Route and containment tasks</h2>
        <span className="hint">
          {open.length} open{done.length ? `, ${done.length} ended` : ''} · no search credit on the map
        </span>
      </header>
      <ul>
        {[...open, ...done].map((t) => (
          <li key={t.id} className={t.open ? '' : 'ended'}>
            <span className="tid">{t.id}</span>
            <span className="grow">
              <b>{t.kindLabel}</b>: {t.what}
              {t.team ? ` (${t.team})` : ''} <IssueLink k={t.issueKey} />
              {!t.open && <span className="hint"> · ended{t.result ? `: ${t.result}` : ''}</span>}
            </span>
            {t.open && onContact && (
              <Btn kind="ghost sm" disabled={!free} busy={busy === `contact-${t.id}`} onClick={() => onContact(t.id)} title="Log that you heard from this team. Its check-in clock starts again.">
                Log check-in
              </Btn>
            )}
            {t.open && (
              <Btn kind="ghost sm" disabled={!free} busy={busy === `task-${t.id}`} onClick={() => onEnd(t)}>
                End task
              </Btn>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Name the team on an open assignment and say what kind it is; shows the saved team until edited. */
const TEAM_TYPE_OPTIONS = [
  ['', 'type not stated'],
  ['ground', 'ground team'],
  ['dog', 'dog team'],
  ['drone', 'drone team'],
  ['vehicle', 'vehicle team'],
  ['boat', 'boat team'],
  ['other', 'other resource'],
];
const typeWord = (t) => TEAM_TYPE_OPTIONS.find(([v]) => v === t)?.[1] ?? '';

/** Further teams working the same sector under the same assignment: listed, removable, with a row to add one. */
function MoreTeams({ s, free, busy, onAdd, onRemove }) {
  const others = s.assignment?.team?.others ?? [];
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const working = busy === `team-${s.sector}`;
  return (
    <div className="team-namer more-teams">
      {others.length > 0 && (
        <span className="team-chips" aria-label="Other teams in this sector">
          Also here:
          {others.map((o) => (
            <span className="chip" key={o.name}>
              {o.name}
              {o.type ? ` (${typeWord(o.type)})` : ''}
              <button type="button" disabled={!free || working} onClick={() => onRemove(s, o.name)} aria-label={`Take ${o.name} off this sector`} title={`Take ${o.name} off this sector`}>
                ×
              </button>
            </span>
          ))}
        </span>
      )}
      <label>
        Add a team{' '}
        <input type="text" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Team 4" aria-label="Name of the team to add" disabled={!free} />
      </label>
      <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type of the team to add" disabled={!free}>
        {TEAM_TYPE_OPTIONS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <Btn
        kind="ghost"
        busy={working}
        disabled={!free || !name.trim()}
        onClick={async () => {
          if (await onAdd(s, name.trim(), type)) {
            setName('');
            setType('');
          }
        }}
        title="Several teams can work one sector. Record one combined result for the sector when they are back."
      >
        Add team
      </Btn>
    </div>
  );
}

export function TeamNamer({ s, free, busy, onSave, onAdd, onRemove }) {
  const saved = s.assignment?.team ?? null;
  const [name, setName] = useState(saved?.name ?? '');
  const [type, setType] = useState(saved?.type ?? '');
  const changed = name.trim() !== (saved?.name ?? '') || type !== (saved?.type ?? '');
  return (
    <div className="team-namer">
      <label>
        Team{' '}
        <input type="text" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Team 2, Dog 1…" aria-label="Team name" disabled={!free} />
      </label>
      <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Team type" disabled={!free}>
        <option value="">type not stated</option>
        <option value="ground">ground team</option>
        <option value="dog">dog team</option>
        <option value="drone">drone team</option>
        <option value="vehicle">vehicle team</option>
        <option value="boat">boat team</option>
        <option value="other">other resource</option>
      </select>
      <Btn kind="ghost" busy={busy === `team-${s.sector}`} disabled={!free || !name.trim() || !changed} onClick={() => onSave(s, name.trim(), type)} title="Save who is searching this sector. It goes on the issue, the decision log and the after-action report.">
        {saved && !changed ? 'Saved' : 'Save team'}
      </Btn>
      {saved && onAdd && <MoreTeams s={s} free={free} busy={busy} onAdd={onAdd} onRemove={onRemove} />}
    </div>
  );
}

export function PodRecorder({ s, busy, free, onRecord, prompt, grid = null }) {
  const [effort, setEffort] = useState(null);
  const [incomplete, setIncomplete] = useState(false);
  const [clues, setClues] = useState('');
  const [notCovered, setNotCovered] = useState('');
  const [covered, setCovered] = useState('');
  // An incomplete search needs the share searched before a POD can be recorded (a GPS track measures it).
  const needShare = incomplete && !covered;
  const debrief =
    incomplete || clues.trim() || notCovered.trim()
      ? { ...(incomplete ? { completed: false, ...(covered ? { covered: Number(covered) } : {}) } : {}), ...(clues.trim() ? { clues: clues.trim() } : {}), ...(notCovered.trim() ? { notCovered: notCovered.trim() } : {}) }
      : null;
  let check = null; // the typed effort, when both numbers are valid
  try {
    if (effort?.s && effort?.w) check = { spacingM: Number(effort.s), sweepWidthM: Number(effort.w), ...podFromEffort({ spacingM: effort.s, sweepWidthM: effort.w }) };
  } catch {
    check = null;
  }
  const eff = check ? { spacingM: check.spacingM, sweepWidthM: check.sweepWidthM } : null;
  return (
    <div className="podrow" data-qs="pod">
      <span>{prompt ?? (s.assignment.returned ? 'Marked done in Jira. How thoroughly did they search:' : 'Team back? How thoroughly did they search:')}</span>
      {POD_CHOICES.map((pod) => (
        <Btn
          key={pod}
          busy={busy === `pod-${s.sector}`}
          disabled={!free || needShare}
          onClick={() => onRecord(s, pod, eff, debrief)}
          title={needShare ? 'First pick how much of the sector was searched' : incomplete ? `Record ${pct(pod)} POD on the ${covered}% of ${s.sector} that was searched: the map credits the sector at ${pct((pod * Number(covered)) / 100)}` : check ? `Team estimate ${pct(pod)}; with the coverage figure the map uses ${pct(Math.min(pod, check.pod))}, the lower of the two` : `Record that ${s.sector} was searched ${pct(pod)} thoroughly (POD)`}
        >
          {pct(pod)}
        </Btn>
      ))}
      <EffortPod effort={effort} setEffort={setEffort} check={check} onRecord={() => onRecord(s, null, eff, debrief)} disabled={!free || needShare} />
      {grid && <TrackPod s={s} grid={grid} free={free} busy={busy === `pod-${s.sector}`} onRecord={(track) => onRecord(s, null, null, debrief, track)} />}
      <div className="debrief">
        <label>
          <input type="checkbox" checked={incomplete} onChange={(e) => setIncomplete(e.target.checked)} disabled={!free} /> Incomplete search
        </label>
        <input type="text" maxLength={500} value={clues} onChange={(e) => setClues(e.target.value)} placeholder="Clues found" aria-label="Clues found" title="Optional. Report each clue with Report a sighting so it becomes its own issue." disabled={!free} />
        <input type="text" maxLength={500} value={notCovered} onChange={(e) => setNotCovered(e.target.value)} placeholder="Not covered or hazards" aria-label="Not covered or hazards" title="Optional: parts of the sector not searched, and hazards" disabled={!free} />
        {incomplete && (
          <label>
            Share searched{' '}
            <select value={covered} onChange={(e) => setCovered(e.target.value)} disabled={!free} aria-label="Share of the sector that was searched">
              <option value="">choose</option>
              <option value="25">about a quarter</option>
              <option value="50">about half</option>
              <option value="75">about three quarters</option>
            </select>
          </label>
        )}
        {incomplete && <span className="hint">{needShare ? 'Pick the share searched, then the POD for that part.' : `Record the POD for the part they searched. The map credits the sector at that POD times ${covered}%, or use their GPS track.`}</span>}
      </div>
    </div>
  );
}

/**
 * "Needs you now": up to three things to act on, from needsNow() in format.js, each with the control
 * that does it. The full to-do list (with overdue teams, from the server) is one click away.
 */
export function NeedsNow({ data, items: all, busy, free, onRecord, onReview, onAssign, onSelect, onFullList, onContact, compact = false }) {
  const bySector = Object.fromEntries(data.sectors.map((s) => [s.sector, s]));
  // In the console layout Review and Where to search next sit right under this card, and in the guided
  // view the Mission Brief says the next step, so it keeps only what they do not show: teams back
  // waiting for a result and leads with no team.
  const items = compact ? all.filter((it) => it.kind === 'result' || it.kind === 'lead' || it.kind === 'contact') : all;
  return (
    <section className={`card inbox${compact ? ' compact' : ''}`} id="needs-now" tabIndex={-1} aria-labelledby="needs-h">
      <header>
        <h2 id="needs-h">Needs you now</h2>
        {items.length > 0 && <span className="count-pill">{items.length}</span>}
        <span className="spacer" />
        <Btn kind="ghost" data-qs="todo" busy={busy === 'todo'} disabled={!free} onClick={onFullList} title="Everything that needs doing, most urgent first, including teams out longer than expected">
          Full to-do list
        </Btn>
      </header>
      <div className="body">
        {items.length === 0 ? (
          compact ? (
            <div className="needs-quiet">
              No team is waiting for a result.{all.length > 0 ? ` ${all.length} other ${all.length === 1 ? 'item is' : 'items are'} in the full to-do list.` : ''}
            </div>
          ) : (
            <div className="empty">Nothing is waiting on you right now.</div>
          )
        ) : (
          <ol className="inbox-list">
            {items.map((it) => (
              <li key={it.key} className={`inbox-row k-${it.kind}`}>
                <span className="inbox-ico" aria-hidden="true" />
                {it.kind === 'contact' && (
                  <>
                    <div className="inbox-main">
                      <div className="inbox-title">
                        No contact with <b>{it.who}</b> for {it.minutes} min
                      </div>
                      <div className="inbox-meta">
                        Check-in every {it.every} min <IssueLink k={it.issueKey} />
                      </div>
                    </div>
                    <Btn busy={busy === `contact-${it.ref}`} disabled={!free} onClick={() => onContact(it.ref)} title="Radio the team first. This logs that you heard from them and starts their check-in clock again.">
                      Heard from them
                    </Btn>
                  </>
                )}
                {it.kind === 'result' && (
                  <>
                    <div className="inbox-main">
                      <div className="inbox-title">
                        Team for <b>{it.sector}</b> is back
                      </div>
                      <div className="inbox-meta">
                        How thoroughly did they search? <IssueLink k={it.issueKey} />
                      </div>
                    </div>
                    <div className="inbox-extra">
                      <PodRecorder s={bySector[it.sector]} busy={busy} free={free} onRecord={onRecord} prompt="How thorough:" grid={data.map.grid} />
                    </div>
                  </>
                )}
                {it.kind === 'lead' && (
                  <>
                    <div className="inbox-main">
                      <div className="inbox-title">
                        Confirmed lead in <b>{it.sector}</b>, no team sent
                      </div>
                      <div className="inbox-meta">{pct(it.poa)} chance here</div>
                    </div>
                    <Btn busy={busy === `assign-${it.sector}`} disabled={!free || !!data.suspended} title={data.suspended ? 'The search is suspended. Resume it to send a team.' : undefined} onClick={() => onAssign(it.sector)}>
                      Assign
                    </Btn>
                  </>
                )}
                {it.kind === 'review' && (
                  <>
                    <div className="inbox-main">
                      <div className="inbox-title">
                        <b>{it.count}</b> waiting for review
                      </div>
                      <div className="inbox-meta">Answer Person, Not a person or Unsure</div>
                    </div>
                    <Btn onClick={onReview}>Review</Btn>
                  </>
                )}
                {it.kind === 'assign' && (
                  <>
                    <div className="inbox-main">
                      <div className="inbox-title">
                        Send a team to{' '}
                        <button type="button" className="linklike" onClick={() => onSelect(it.sector)} title={`Show ${it.sector} on the map`}>
                          <b>{it.sector}</b>
                        </button>
                      </div>
                      <div className="inbox-meta" title={`${pct(it.poa)} chance the person is here; a team would find them with ${pct(it.pos)} probability`}>
                        {pct(it.poa)} here · {pct(it.pos)} find
                      </div>
                    </div>
                    <Btn busy={busy === `assign-${it.sector}`} disabled={!free || !!data.suspended} title={data.suspended ? 'The search is suspended. Resume it to send a team.' : undefined} onClick={() => onAssign(it.sector)}>
                      Assign
                    </Btn>
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

/** Alternatives in Where to search next: runs that share one tie are folded into a single row. */
function altGroups(rows) {
  const out = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    const key = r.tiedWith && r.tiedSectors?.length ? r.tiedSectors[0] : null;
    if (key && last && last.key === key) last.rows.push(r);
    else out.push({ key, rows: [r] });
  }
  return out.map((g) => g.rows);
}

function AltRow({ r, busy, free, onAssign, onHover, grouped = false }) {
  return (
    <div className="alt" onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
      <div className="grow">
        <b>Sector {r.sector}</b> · {pct(r.poa)} chance here · {pct(r.coverage)} searched
        {!grouped && r.tiedWith ? ` · tied with ${r.tiedWith} other${r.tiedWith === 1 ? '' : 's'}` : ''}
      </div>
      <Btn busy={busy === `assign-${r.sector}`} disabled={!free} onClick={() => onAssign(r.sector)}>
        Assign
      </Btn>
    </div>
  );
}

/** The top recommendation, with the numbers behind it, and two alternatives. */
export function NextMove({ data, busy, free, onAssign, onHover, onSelect, plan, onPlan, onAssignPlan, onClearPlan, shift, onShift, onAssignShift, onClearShift, callout, who, ask, openPlan = 0, calm = false, guided = false }) {
  const [top, ...rest] = data.recommendations;
  const [teams, setTeams] = useState(3);
  const rovoOn = useRovo();
  // Optional, as the agent's teamNotes and hoursAvailable: "Team A 4 people, Team B 2 people", and hours.
  const [teamSizes, setTeamSizes] = useState('');
  const [hours, setHours] = useState('');
  const teamOpts = () => ({ ...(teamSizes.trim() ? { teamNotes: teamSizes.trim() } : {}), ...(String(hours).trim() ? { hoursAvailable: String(hours).trim() } : {}) });
  const [planOpen, setPlanOpen] = useState(false);
  useEffect(() => {
    if (plan || shift || openPlan) setPlanOpen(true);
  }, [plan, shift, openPlan]);
  if (data.found) return null;
  // Shown after a team's result is recorded, until the next move: what that search did to the map.
  const note = callout ? (
    <div className="callout" role="status" key={callout.id}>
      Nobody found in <b>{callout.sector}</b> at {pct(callout.pod)}: {callout.sector} now <b>{pct(callout.poa)}</b>
      {callout.next === callout.sector ? (
        ', still the best place to search'
      ) : callout.next ? (
        <>
          , next best <b>{callout.next}</b>
        </>
      ) : null}
      .
    </div>
  ) : null;
  if (!top) {
    return (
      <section className="card" id="next-move" tabIndex={-1}>
        <header>
          <h2>Where to search next</h2>
        </header>
        {note}
        <div className="body empty">Every sector has a team out. Record their results to get the next recommendation.</div>
        {who && <div className="body folds">{who}</div>}
      </section>
    );
  }
  return (
    <section className="card" id="next-move" tabIndex={-1}>
      <header>
        <h2>Where to search next</h2>
        <span className="spacer" />
        {top.confirmedSighting && <span className="badge lead">Confirmed lead here</span>}
      </header>
      {note}
      <div className="body move" key={top.sector}>
        <div className={`rank${data.map?.sectorsPerSide === null ? ' named' : ''}`} role="table" aria-label="Sectors ranked by the chance a team finds the person">
          <div className="rank-head" role="row">
            <span role="columnheader">Sector</span>
            <span role="columnheader" title="Chance the person is here">Chance</span>
            <span role="columnheader" title="How thoroughly it has been searched so far">Searched</span>
            <span role="columnheader" title="Chance a team finds them">Finds</span>
            <span role="columnheader">
              <span className="sr">Action</span>
            </span>
          </div>
          {[top, ...rest].map((r, i) => (
            <div key={r.sector} role="row" className={`rank-row${i === 0 ? ' first' : ''}`} onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
              <span role="cell" className="rank-sector">
                <span className="rank-n" aria-hidden="true">
                  {i + 1}
                </span>
                <button type="button" className="rank-name" onClick={() => onSelect(r.sector)} title={`${r.sector}: show on the map`}>
                  <span className="sr">Sector </span>
                  {r.sector}
                </button>
              </span>
              <span role="cell" className="rank-num">
                {i === 0 ? <Num value={r.poa} format={pct} /> : pct(r.poa)}
                <i className="rank-bar" aria-hidden="true">
                  <i style={{ width: `${Math.round((r.poa / Math.max(top.poa, ...rest.map((x) => x.poa), 0.0001)) * 100)}%` }} />
                </i>
              </span>
              <span role="cell" className="rank-num">
                {pct(r.coverage)}
              </span>
              <span role="cell" className="rank-num strong">
                {pct(r.pos)}
              </span>
              <span role="cell" className="rank-act">
                {i > 0 && (
                  <Btn kind="ghost sm" busy={busy === `assign-${r.sector}`} disabled={!free || !!data.suspended} onClick={() => onAssign(r.sector)} aria-label={`Assign a team to ${r.sector}`}>
                    Assign
                  </Btn>
                )}
              </span>
            </div>
          ))}
        </div>
        {!top.confirmedSighting && top.tiedSectors?.length > 1 && (
          <p className="hint tie-line">
            Equal first with {top.tiedSectors.filter((x) => x !== top.sector).join(', ')}: their chances of a find are within 0.05 points, so {top.tiedSectors.length > 2 ? 'any of them' : 'either'} is as good a first
            search. The nearest to the last known point is listed first.
          </p>
        )}
        {rest.length > 1 && rest[0].tiedSectors?.includes(rest[1].sector) && !rest[0].tiedSectors.includes(top.sector) && (
          <p className="hint tie-line">
            {rest[0].sector} and {rest[1].sector} are equal: their chances of a find are within 0.05 points. The nearer to the last known point is listed first.
          </p>
        )}
        <div className="act-line">
          {/* One blue primary per card: while a plan is on show its Assign all is the primary, and in the
              guided view the Mission Brief's button is the one next step, so this one is secondary. */}
          <Btn kind={guided || plan?.plan?.length || shift?.writesToApprove?.length ? '' : 'primary'} data-qs="assign" busy={busy === `assign-${top.sector}`} disabled={!free || !!data.suspended} title={data.suspended ? 'The search is suspended. Resume it to send a team.' : undefined} onClick={() => onAssign(top.sector)}>
            Assign a team to {top.sector}
          </Btn>
          <Why label="Why this sector?">
            <p className="hint">{top.tieNote ? top.reason.replace(top.tieNote, '').trim() : top.reason}</p>
            {top.tieNote && <p className="hint">{top.tieNote}</p>}
          </Why>
        </div>
        <div className="folds">
        {who}
        <Disclosure id="plan-teams" label="Plan several teams" open={planOpen} onToggle={() => setPlanOpen((o) => !o)}>
        <div className="plan">
          <div className="plan-head">
            <span className="hint">How many teams are ready?</span>
            <div className="seg" role="group" aria-label="Number of teams">
              {[2, 3, 4].map((n) => (
                <button key={n} aria-pressed={teams === n} onClick={() => setTeams(n)}>
                  {n}
                </button>
              ))}
            </div>
            <Btn data-qs="plan" busy={busy === 'plan'} disabled={!free} onClick={() => onPlan(teams, teamOpts())}>
              Plan {teams} teams
            </Btn>
            <Btn busy={busy === 'shift'} disabled={!free} onClick={() => onShift(teams, teamOpts())} title="What to review first, where to send each team with its radio briefing, and teams back needing a result. Writes nothing.">
              Plan the shift
            </Btn>
          </div>
          <div className="plan-head team-sizes">
            <label>
              <span className="hint">Team sizes (optional)</span>{' '}
              <input type="text" value={teamSizes} maxLength={200} placeholder="Team A 4 people, Team B 2 people" aria-label="Team sizes" onChange={(e) => setTeamSizes(e.target.value)} />
            </label>
            <label>
              <span className="hint">Hours</span>{' '}
              <input type="number" min="0.5" max="24" step="0.5" value={hours} placeholder="4" aria-label="Hours available" className="hours" onChange={(e) => setHours(e.target.value)} />
            </label>
          </div>
          {shift && <ShiftPlan shift={shift} busy={busy} free={free} onHover={onHover} onAssign={onAssignShift} onClear={onClearShift} calm={calm} />}
          {plan && (
            <>
              <div className="plan-cols" aria-hidden="true"><span>Team and sector</span><span>Found by the plan so far</span></div>
              <ol className="plan-list">
                {plan.plan.map((r, i) => (
                  <li key={r.sector} onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
                    <span className="n">{i + 1}</span>
                    <div className="grow" title={r.reason || undefined}>
                      <b>Sector {r.sector}</b> · {pct1(r.poaNow ?? r.poa)} here now
                      <div className="note-line">{findsLine(i, r.pos)}</div>
                    </div>
                    <span className="cum" title="Chance the person is found by the plan up to this team">
                      {pct1(r.cumulativePos)}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="plan-total">
                Together: <b>{pct1(plan.plan[plan.plan.length - 1]?.cumulativePos ?? 0)}</b> chance these {plan.plan.length} teams find the person
              </p>
              {plan.teamAdvice?.length > 0 && <TeamAdvice lines={plan.teamAdvice} />}
              <Why label="How are they ranked?">
                <p className="hint">
                  Picks are ranked by the chance a team finds the person, assuming each team searches {pct1(plan.teamPod)} thoroughly (POD)
                  {data.map?.sectorsPerSide === null ? ' in a segment of average size. A larger segment gets a lower POD for the same effort and a smaller one a higher POD, so size counts in the ranking' : ''}. The
                  number on the right is the running total for the plan so far.
                </p>
                <ol className="hint plan-reasons">
                  {plan.plan.map((r, i) => (
                    <li key={r.sector}>
                      <b>{r.sector}</b>
                      {i > 0 ? ` (${pct1(r.poa)} chance here if the teams before find nobody)` : ''}: {r.reason || `${pct1(r.pos)} chance this team finds them.`}
                    </li>
                  ))}
                </ol>
              </Why>
              <div className="plan-actions">
                <Btn kind={shift?.writesToApprove?.length ? '' : 'primary'} busy={busy === 'assign-plan'} disabled={!free} onClick={onAssignPlan}>
                  Assign all {plan.plan.length}
                </Btn>
                <Btn kind="ghost" onClick={onClearPlan}>
                  Discard plan
                </Btn>
              </div>
            </>
          )}
        </div>
        {rovoOn && <p className="note-line" title="For example: “I have three teams. Where should they go?” or “Plan the next shift for 3 teams”.">Also in Rovo chat: ask the Search Coordinator.</p>}
        </Disclosure>
        </div>
        {ask}
      </div>
    </section>
  );
}

/**
 * Plan the shift, on the page: the same answer as the agent's plan-shift action. What to review first,
 * the teams' sectors with a radio briefing each, teams back needing a POD, and Assign all, which
 * creates the planned assignments through the same path as Plan several teams.
 */
function ShiftPlan({ shift, busy, free, onHover, onAssign, onClear, calm }) {
  const [details, setDetails] = useState(!calm);
  if (!shift.plan) {
    return (
      <div className="shift-plan">
        <p className="hint">{shift.message}</p>
        <p className="note-line">{shift.nothingWritten}</p>
      </div>
    );
  }
  return (
    <div className="shift-plan" aria-label="Shift plan">
      <p>
        <b>Shift plan.</b> {shift.summary}
      </p>
      <Disclosure id="shift-details" label="Review list, teams with radio briefings, teams back" open={details} onToggle={() => setDetails((o) => !o)}>
        <h4>Review first</h4>
        {shift.reviewFirst.length ? <ReviewFirst items={shift.reviewFirst} /> : <p className="hint">{shift.reviewNote ?? 'Nothing is waiting for review.'}</p>}
        <h4>Teams</h4>
        {shift.plan.length ? (
          <>
          <div className="plan-cols" aria-hidden="true"><span>Team and sector</span><span>Found by the plan so far</span></div>
          <ol className="plan-list">
            {shift.plan.map((p) => (
              <li key={p.sector} onMouseEnter={() => onHover(p.sector)} onMouseLeave={() => onHover(null)}>
                <span className="n">{p.team}</span>
                <div className="grow">
                  <b>Sector {p.sector}</b> · {p.chanceHereNow} here now
                  <div className="note-line">{findsLine(p.team - 1, p.chanceThisTeamFindsThemIfEarlierFindNobody)}</div>
                  {p.radioBriefing && <div className="note-line">Radio: {p.radioBriefing}</div>}
                </div>
                <span className="cum" title="Chance the person is found by the plan up to this team">
                  {p.chanceFoundByPlanSoFar}
                </span>
              </li>
            ))}
          </ol>
          </>
        ) : (
          <p className="hint">{shift.message ?? 'No sector is free to plan.'}</p>
        )}
        {shift.teamAdvice?.length > 0 && <TeamAdvice lines={shift.teamAdvice} />}
        {shift.plan.length > 1 && (
          <Why label="How are they ranked?">
            <p className="hint">Picks are ranked by the chance a team finds the person; each later pick&apos;s numbers assume the teams before it find nobody, which does not change the order. Radio briefings quote the chance here now.</p>
          </Why>
        )}
        <h4>Teams back, needing a result</h4>
        {shift.teamsBack.length ? (
          <ul className="shift-list">
            {shift.teamsBack.map((t) => (
              <li key={t.issueKey}>
                Sector <b>{t.sector}</b> <IssueLink k={t.issueKey} />: record how thoroughly they searched.
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No team is back waiting for a result.</p>
        )}
      </Disclosure>
      <p className="note-line">{shift.nothingWritten}</p>
      <div className="plan-actions">
        {shift.writesToApprove.length > 0 && (
          <Btn kind="primary" busy={busy === 'assign-shift'} disabled={!free} onClick={onAssign}>
            Assign all {shift.writesToApprove.length}
          </Btn>
        )}
        <Btn kind="ghost" onClick={onClear}>
          Discard shift plan
        </Btn>
      </div>
    </div>
  );
}

/** Which team goes where and the POD each can expect, from the Team sizes and Hours fields (the agent's teamAdvice). */
function TeamAdvice({ lines }) {
  const body = lines.slice(0, -1);
  const assumptions = lines[lines.length - 1];
  return (
    <div className="team-advice" aria-label="Team advice">
      <h4>Team sizes</h4>
      <ul className="shift-list">
        {body.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <p className="note-line">{assumptions}</p>
    </div>
  );
}

function ReviewFirst({ items }) {
  const { groups, barely } = groupReviewFirst(items);
  return (
    <>
      <ul className="shift-list">
        {groups.map((g) =>
          g.items.length > 1 ? (
            <li key={g.key}>
              {g.items.map((d, i) => (
                <React.Fragment key={d.id}>
                  {i > 0 && ', '}
                  <b>{d.id}</b> <IssueLink k={d.issueKey} />
                </React.Fragment>
              ))}
              : each {g.effect}.
            </li>
          ) : (
            <li key={g.key}>
              <b>{g.items[0].id}</b> <IssueLink k={g.items[0].issueKey} /> · {g.items[0].why}
            </li>
          ),
        )}
      </ul>
      {barely && <p className="hint">Reviews would barely change the map now.</p>}
    </>
  );
}

/**
 * A field report in the review card: the words as typed, who filed it and when, and the sector. A
 * compact quote card, since a report has no photo.
 */
function ReportQuote({ d }) {
  const [name, setName] = useState(null);
  useEffect(() => {
    let live = true;
    setName(null);
    if (d.reportedBy) userNames([d.reportedBy]).then((n) => live && setName(n?.[d.reportedBy] ?? null));
    return () => {
      live = false;
    };
  }, [d.reportedBy]);
  const who = d.reportedBy ? name ?? 'Team member' : null;
  return (
    <figure className="report-quote">
      <blockquote>“{d.note}”</blockquote>
      <figcaption className="muted">
        {d.kind === 'clue' ? 'Clue' : 'Sighting'} in sector {d.sector}
        {who && <> · {who}</>}
        {d.reportedAt && (
          <>
            {' · '}
            <time dateTime={d.reportedAt} title={new Date(d.reportedAt).toLocaleString()}>
              {ago(d.reportedAt)}
            </time>
          </>
        )}
      </figcaption>
    </figure>
  );
}

/** One detection or report at a time, with the decision buttons. P / N / U answer, J / K move. */
/** Words for an answer, as the leaving card says it ("Not a person"). */
const answerWords = (decision, report) =>
  ({ confirmed: report ? 'Credible lead' : 'Person', dismissed: report ? 'Not credible' : 'Not a person', unsure: 'Unsure' })[decision] ?? decision;

/**
 * The card just answered, leaving: it slides off with its answer stamped on it while the next one
 * slides in, so a decision visibly moves the queue on. Presentation only; reduced motion hides it.
 */
function ReviewExit({ fx }) {
  if (!fx) return null;
  return (
    <div className={`review-exit d-${fx.decision}`} key={fx.stamp} aria-hidden="true">
      <span className="rx-id">{fx.id}</span>
      <span className="rx-answer">{answerWords(fx.decision, fx.report)}</span>
      <span className="rx-where">→ map {fx.sector}</span>
    </div>
  );
}

export function Review({ data, current, position, total, deciding, onDecide, onStep, onHelp, onFound, score, onScore, fx = null }) {
  // Training: the score so far as a chip that jumps to Insights.
  const scoreChip = score ? (
    <button type="button" className="chip" onClick={onScore} title="Your review against the dataset labels. Opens the training score under Insights.">
      Score {score.decided ? `${score.correct}/${score.decided}` : '–'}
    </button>
  ) : null;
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
      <section className="card" id="review-card" tabIndex={-1}>
        <header>
          <h2>Review</h2>
          <span className="spacer" />
          {scoreChip}
        </header>
        <div className="body empty">
          {data.found && !data.detections.length ? 'The search is over. Nothing was left to review.' : data.detections.length ? (data.totalWaves > data.wavesReleased && !data.found ? 'All decided so far. More photos arrive as the drone sweep continues.' : 'Every detection and report has a decision. Click a marker on the map to change one.') : data.kind === 'training' ? 'Nothing to review yet. Detections and field reports will show here.' : 'Nothing to review yet. Field reports will show here: use “Report a sighting or clue”.'}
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
    <section className="card" id="review-card" tabIndex={-1}>
      <header>
        <h2>Review</h2>
        <span className="muted review-count" aria-live="polite">
          {position ? (
            <>
              <b>
                <Num value={total} ms={500} />
              </b>{' '}
              left
            </>
          ) : (
            'already decided'
          )}
          {fx && <span className="map-upd"> · map updated</span>}
        </span>
        <span className="spacer" />
        {scoreChip}
        <button className="chip" onClick={onHelp} aria-label="Keyboard shortcuts">
          Shortcuts ?
        </button>
      </header>
      <div className="body review-body">
        <ReviewExit key={fx?.stamp ?? 'none'} fx={fx} />
        <div className={`review slide-in${report ? ' is-report' : ''}`} key={current.id}>
          {report ? (
            <ReportQuote d={current} />
          ) : (
          <div className="crop">
            {img === 'none' ? <span className="no-photo">{current.note ? `From the detector: ${current.note}` : 'Imported detection: no photo in the app. Check the detector’s own output.'}</span> : img ? <img src={img} alt={`Aerial photo crop around detection ${current.id}`} /> : <span className="spin" />}
            {data.kind === 'training' && img && img !== 'none' && (
              <small className="photo-credit">
                Photo: HERIDAL dataset, Božić-Štulić, Marušić &amp; Gotovac (IJCV 2019),{' '}
                <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>, cropped and resized.
              </small>
            )}
          </div>
          )}
          <div>
            <h3>
              {current.id}
              <span className={`badge ${info.cls}`}>{info.text}</span>
            </h3>
            <div className="facts">
              {report ? `Field report (${current.kind})` : current.confidence == null ? 'Imported detection · confidence not given' : `${data.kind === 'training' ? 'Drone detection' : 'Imported detection'} · ${pct(current.confidence)} detector confidence`} · sector {current.sector} ·{' '}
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
                <Btn key={decision} kind={cls} keyHint={key} data-qs={decision === 'confirmed' ? 'review' : undefined} busy={deciding === `${current.id}:${decision}`} disabled={!current.issueKey} onClick={() => onDecide(current, decision)}>
                  {label}
                </Btn>
              ))}
            </div>
            {current.decision === 'confirmed' && onFound && (
              <div className="found-offer">
                <span>A ground team reached this spot and found the person?</span>
                <Btn data-found-here="" kind="success" onClick={() => onFound(current.id)}>
                  Mark the person found here
                </Btn>
              </div>
            )}
        </div>
        <div className="thumbs">
          <button onClick={() => onStep(-1)} aria-label="Previous">
            ← K
          </button>
          <button onClick={() => onStep(1)} aria-label="Next">
            J →
          </button>
          <span className="note-line" title="Most confident first; field reports before photos.">
            Queue order: most confident first
          </span>
          {/* "What does my answer do?" now lives in the map's "?" with the other explanations. */}
        </div>
      </div>
    </section>
  );
}

/** Sectors ranked by how useful a search would be, with bars for POA and cumulative POD. */
export function Sectors({ data, selected, onSelect, onHover, bare }) {
  const rows = [...data.sectors].sort((a, b) => b.poa - a.poa);
  const max = Math.max(...rows.map((r) => r.poa), 0.0001);
  const [shown, more] = useFirst(rows, 6);
  return (
    <Frame bare={bare} title="Sectors" bodyClass="body">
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
            {shown.map((s) => (
              <tr key={s.sector} className={selected === s.sector ? 'sel' : ''} onClick={() => onSelect(s.sector)} {...rowKeys(() => onSelect(s.sector), selected === s.sector)} onMouseEnter={() => onHover(s.sector)} onMouseLeave={() => onHover(null)}>
                <td>
                  <b className="sector-name" title={s.sector}>{s.sector}</b>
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
                        {s.assignment.status === 'searched' ? `last team ${pct(s.assignment.pod)}` : s.assignment.status === 'recalled' ? 'recalled' : data.found ? 'still out' : s.assignment.returned ? 'back, result needed' : 'team out'}
                      </span>
                    </>
                  ) : (
                    <span className="muted" title="No team yet">–</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {more}
    </Frame>
  );
}

/** When a team went out: the oldest log event for its assignment issue (the "assigned" line). */
const sentAt = (events, issueKey) => {
  let at = null;
  for (const e of events ?? []) if (e.issueKey === issueKey) at = e.at; // events are newest first
  return at;
};

/** Compact "1 h 05 min" / "12 min" since an ISO time. */
const since = (iso, now = Date.now()) => (iso ? duration(Math.max(0, Math.floor((now - Date.parse(iso)) / 60000))) : '');

/**
 * Console layout, left column: the teams in the field as compact rows (sector, who, time out, status
 * chip) with inline actions: record the result (30/50/70/90 or from spacing), show on the map, open the
 * issue. Under them, searched sectors and the people with no open assignment.
 */
export function TeamsPanel({ data, busy, free, onRecord, onSelect, selected, onRecall, who }) {
  const out = data.sectors.filter((s) => teamOut(s.assignment));
  const done = data.sectors.filter((s) => s.assignment?.status === 'searched').sort((a, b) => a.sector.localeCompare(b.sector));
  const keys = out.map((s) => s.assignment.issueKey);
  const [names, setNames] = useState({});
  const [open, setOpen] = useState(null); // sector whose result recorder is open
  const keyList = keys.join(',');
  useEffect(() => {
    let live = true;
    if (keyList) assignees(keyList.split(',')).then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, [keyList]);
  return (
    <section className="card teams" id="teams-panel" tabIndex={-1} aria-labelledby="teams-h">
      <header>
        <h2 id="teams-h">Teams</h2>
        <span className="muted">{out.length ? `${out.length} out` : 'none out'}</span>
        <span className="spacer" />
        {data.found && out.length > 0 && onRecall && (
          <Btn busy={busy === 'recall'} disabled={!free} onClick={onRecall} title="Comment on each open assignment that the team is recalled and move it to done. No search result is recorded.">
            Recall {out.length}
          </Btn>
        )}
      </header>
      <div className="body">
        {out.length === 0 ? (
          <div className="needs-quiet">{data.found ? 'The search is over. No team is in the field.' : 'No team in the field. Assign one from Where to search next or the map.'}</div>
        ) : (
          <ul className="team-list">
            {out.map((s, _i, all) => {
              const a = s.assignment;
              const back = !!a.returned;
              const isOpen = open === s.sector;
              return (
                <li key={s.sector} className={`team-row${back ? ' warn' : ''}${selected === s.sector ? ' sel' : ''}`}>
                  <div className="team-main">
                    <button type="button" className="team-sector" onClick={() => onSelect(s.sector)} title={`Show ${s.sector} on the map`} aria-label={`Sector ${s.sector}: show on the map`}>
                      {s.sector}
                    </button>
                    <div className="team-text">
                      <div className="team-who" title={[a.team?.label, names[a.issueKey]].filter(Boolean).join(' · ') || undefined}>
                        {a.team?.label ?? names[a.issueKey] ?? <span className="muted">Team</span>}
                        {a.team?.label && names[a.issueKey] ? <span className="muted"> · {names[a.issueKey]}</span> : null}
                      </div>
                      <div className="team-meta">
                        <span className={`st-chip ${back ? 'review' : 'info'}`}>{data.found ? 'Still out · recall' : back ? 'Back · result needed' : 'Searching'}</span>
                        {sentAt(data.events, a.issueKey) && (
                          <span className="muted" title={`Assigned ${new Date(sentAt(data.events, a.issueKey)).toLocaleString()}`}>
                            out {since(sentAt(data.events, a.issueKey))}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="team-act">
                    {!data.found && (
                      <Btn kind={`${back && !isOpen && all.find((x) => x.assignment.returned)?.sector === s.sector ? 'primary' : ''} sm`} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.sector)} title="Team back: record how thoroughly it searched (30, 50, 70 or 90% POD, or from track spacing)">
                        {isOpen ? 'Close' : 'Record result'}
                      </Btn>
                    )}
                    <IssueLink k={a.issueKey} />
                  </div>
                  {isOpen && !data.found && (
                    <div className="team-pop">
                      <PodRecorder s={s} busy={busy} free={free} onRecord={(...args) => (setOpen(null), onRecord(...args))} prompt="How thorough:" />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {done.length > 0 && (
          <div className="team-done" aria-label="Sectors searched">
            <span className="muted">Searched</span>
            {done.map((s) => (
              <button key={s.sector} type="button" className="chip" onClick={() => onSelect(s.sector)} title={`Searched so far ${pct(s.coverage)}, nobody found. The last team's own result was ${pct(s.assignment.pod)}. Show on the map.`}>
                {s.sector} · {pct(s.coverage)}
              </button>
            ))}
          </div>
        )}
        {who && <div className="team-who-fold">{who}</div>}
      </div>
    </section>
  );
}

/** Console layout, left column: sectors by chance, top six, with the rest one click away. */
export function SectorsMini({ data, selected, onSelect, onHover }) {
  const [all, setAll] = useState(false);
  const [openTies, setOpenTies] = useState({});
  const rows = [...data.sectors].sort((a, b) => b.poa - a.poa || a.sector.localeCompare(b.sector));
  // Three or more untouched sectors at the same displayed chance fold into one row ("6 sectors tied at 7.1%"),
  // which opens on a click; "Show all" lists every sector on its own row.
  const items = [];
  for (const s of rows) {
    const last = items[items.length - 1];
    const open = !s.assignment && !(s.coverage > 0); // only untouched sectors fold: a team's state stays in view
    if (open && last?.open && pct(last.rows[0].poa) === pct(s.poa)) last.rows.push(s);
    else items.push({ open, rows: [s] });
  }
  const flat = (list) => list.flatMap((it) => (it.rows.length >= 3 && !openTies[it.rows[0].sector] ? [{ tie: it.rows }] : it.rows.map((s) => ({ s }))));
  const shown = all ? rows.map((s) => ({ s })) : flat(items).slice(0, 6);
  const state = (a) => (!a ? null : a.status === 'searched' ? ['done', `last team ${pct(a.pod)}`] : a.status === 'recalled' ? ['muted', 'recalled'] : a.returned ? ['review', 'back'] : ['info', 'out']);
  return (
    <section className="card sectors-mini" id="sectors-mini" aria-labelledby="sectors-mini-h">
      <header>
        <h2 id="sectors-mini-h">Sectors by chance</h2>
        <span className="muted">{data.sectors.length}</span>
      </header>
      <div className="body">
        <table className="table mini">
          <thead>
            <tr>
              <th>Sector</th>
              <th className="num" title="Chance the person is in this sector (POA)">Chance</th>
              <th className="num" title="Probability of detection so far: how thoroughly it has been searched">Searched</th>
              <th>Team</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ s, tie }) => {
              if (tie)
                return (
                  <tr key={`tie-${tie[0].sector}`} className="tie-row" onClick={() => setOpenTies((o) => ({ ...o, [tie[0].sector]: true }))} {...rowKeys(() => setOpenTies((o) => ({ ...o, [tie[0].sector]: true })))} title="Show each of these sectors on its own row">
                    <td colSpan={4}>
                      <b>{tie.length} sectors tied at {pct(tie[0].poa)}</b> <span className="muted">({tie.map((x) => x.sector).join(', ')})</span> <span className="linklike">Show</span>
                    </td>
                  </tr>
                );
              const st = state(s.assignment);
              return (
                <tr key={s.sector} className={selected === s.sector ? 'sel' : ''} onClick={() => onSelect(s.sector)} {...rowKeys(() => onSelect(s.sector), selected === s.sector)} onMouseEnter={() => onHover(s.sector)} onMouseLeave={() => onHover(null)}>
                  <td>
                    <b className="sector-name" title={s.sector}>{s.sector}</b>
                  </td>
                  <td className="num">{pct(s.poa)}</td>
                  <td className="num">{s.coverage > 0 ? pct(s.coverage) : <span className="muted">–</span>}</td>
                  <td>{st ? <span className={`st-chip ${st[0]}`}>{st[1]}</span> : <span className="muted">open</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mini-foot">
          <span className="muted" title="Probability the person is outside the mapped area">
            Outside map {pct(data.outside)}
          </span>
          <span className="spacer" />
          {rows.length > 6 && (
            <button type="button" className="linklike" aria-expanded={all} onClick={() => setAll((x) => !x)}>
              {all ? 'Show top 6' : `Show all ${rows.length}`}
            </button>
          )}
        </div>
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

const NotScored = ({ n }) => (
  <p className="muted">
    {n} {n === 1 ? 'answer is' : 'answers are'} not scored: the dataset has no person label there, but the photo may show one.
  </p>
);

/** Training only: the review so far against the dataset labels, next to the published human baseline. */
export function Scorecard({ score, onSelect, bare, sweeping = false }) {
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
    <Frame bare={bare} title="Training score" sub={sweeping ? 'your review against the dataset labels so far; the drone sweep is still running' : 'your review against the dataset labels'}>
        {score.decided === 0 ? (
          <div className="empty">Decide on a few photos. Each answer is checked against the HERIDAL labels once you have made it, never before.{score.notScored > 0 && <NotScored n={score.notScored} />}</div>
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
            <HowWorked lead={`The tick on each bar is a published human reference: an average person searching whole photos by eye, about ${score.baseline.secondsPerPhoto} s a photo (Pyrrö et al. 2021).`}>
              You review only the detector's candidates, so this is a guide, not a like-for-like test. Recall here counts only people the detector flagged for review; people it never flagged are not in this score{score.detectorRecall ? ` (on the HERIDAL test set the detector found about ${Math.round(score.detectorRecall * 100)}% of labelled people, measured on the public HERIDAL copy, whose split has been reported to leak; treat it as an upper bound)` : ''}.
            </HowWorked>
            {score.notScored > 0 && <NotScored n={score.notScored} />}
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
    </Frame>
  );
}

/** `filter`/`setFilter` are optional: pass them to let the status line pick a filter. */
export function Detections({ data, selectedId, onSelect, bare, filter: given, setFilter: setGiven }) {
  const [own, setOwn] = useState('all');
  const filter = given ?? own;
  const setFilter = setGiven ?? setOwn;
  const rows = data.detections
    .filter((d) => filter === 'all' || d.decision === filter)
    .sort((a, b) => (b.confidence ?? (b.source === 'report' ? 1.01 : -1)) - (a.confidence ?? (a.source === 'report' ? 1.01 : -1)));
  const [shown, more] = useFirst(rows, 8);
  const chips = (
    <div className="chips" role="group" aria-label="Filter by decision">
      {FILTERS.map(([k, label]) => (
        <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
          {label}
          {k !== 'all' ? ` ${data.detections.filter((d) => d.decision === k).length}` : ''}
        </button>
      ))}
    </div>
  );
  return (
    <Frame bare={bare} title="Detections and reports" tools={chips} bodyClass="body">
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
              {shown.map((d) => (
                <tr key={d.id} className={selectedId === d.id ? 'sel' : ''} onClick={() => onSelect(d.id)} {...rowKeys(() => onSelect(d.id), selectedId === d.id)}>
                  <td className="mono">{d.id}</td>
                  <td>{d.source === 'report' ? `Report (${d.kind})` : data.kind === 'training' ? 'Drone' : 'Imported'}</td>
                  <td>{d.sector}</td>
                  <td className="num">{d.confidence == null ? '' : pct(d.confidence)}</td>
                  <td>
                    <span className={`badge ${decisionInfo(d).cls}`}>{decisionInfo(d).text}</span>
                  </td>
                  {data.kind === 'training' && (
                    <td className={d.labelledPerson === undefined ? 'muted' : (d.decision === 'confirmed') === d.labelledPerson ? '' : 'label-wrong'}>
                      {d.labelInDoubt ? <span title="No person label in the dataset, but the photo may show one">Not scored</span> : d.labelledPerson === undefined ? (d.source === 'drone' ? 'hidden' : '') : d.labelledPerson ? 'Person' : 'Not labelled'}
                    </td>
                  )}
                  <td>{d.issueKey ? <IssueLink k={d.issueKey} /> : d.source === 'drone' ? <span className="muted">issue being created</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > 0 && more}
    </Frame>
  );
}

const EVENT_FILTERS = [
  ['all', 'All'],
  ['teams', 'Teams'],
  ['review', 'Reviews'],
  ['other', 'Mission'],
];

const feedDay = (at) => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
};

export function Timeline({ events, bare, compact = false }) {
  const [names, setNames] = useState({});
  const [filter, setFilter] = useState('all');
  const ids = [...new Set(events.map((e) => e.by).filter(Boolean))].join(',');
  useEffect(() => {
    if (ids) userNames(ids.split(',')).then(setNames);
  }, [ids]);
  const rows = filter === 'all' ? events : events.filter((e) => eventKind(e.what) === filter);
  const [shown, more] = useFirst(rows, compact ? 8 : 10);
  const inner = (
    <div className="frame feed-frame">
      <div className="frame-tools">
        <div className="chips" role="group" aria-label="Filter the decision log">
          {EVENT_FILTERS.map(([k, label]) => (
            <button key={k} type="button" className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {label} <span className="chip-n">{k === 'all' ? events.length : events.filter((e) => eventKind(e.what) === k).length}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="body">
        {rows.length === 0 ? (
          <div className="empty">{events.length ? 'Nothing of this kind yet.' : 'No decisions yet.'}</div>
        ) : (
          <ul className="feed">
            {shown.map((e, i) => (
              <React.Fragment key={`${e.at}-${i}`}>
                {(i === 0 || feedDay(shown[i - 1].at) !== feedDay(e.at)) && <li className="feed-day">{feedDay(e.at)}</li>}
                <li className={`feed-row k-${eventKind(e.what)}`}>
                  <span className="feed-ico" aria-hidden="true" />
                  <div className="feed-main">
                    <span className="feed-what">{e.what}</span> <IssueLink k={e.issueKey} />
                    <div className="feed-by">{names[e.by] ?? (e.by ? 'Team member' : 'Sightline')}</div>
                  </div>
                  <time className="feed-time" dateTime={e.at} title={`${new Date(e.at).toLocaleString()} (${ago(e.at)})`}>
                    {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </li>
              </React.Fragment>
            ))}
          </ul>
        )}
        {rows.length > 0 && more}
      </div>
    </div>
  );
  if (bare) return inner;
  return (
    <section className="card">
      <header>
        <h2>Decision log</h2>
      </header>
      {inner}
    </section>
  );
}

/**
 * Insights > Agent log: every write made through the Search Coordinator (Rovo agent), newest first,
 * with the person who approved it in Rovo, when, what it changed and its Jira issue.
 */
export function AgentLog({ log, bare }) {
  const writes = log?.entries ?? [];
  // Held back: writes the agent asked for that a rule in Sightline's code stopped. Newest first, with the writes.
  const held = log?.heldBack ?? [];
  const entries = [...writes, ...held.map((h) => ({ ...h, held: true }))].sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? '')));
  const approved = log?.viaRovo ?? writes.length;
  const summary = `${approved} approved write${approved === 1 ? '' : 's'} · ${held.length} held back`;
  const [shown, more] = useFirst(entries, 8);
  const [names, setNames] = useState({});
  const ids = [...new Set(entries.map((e) => e.by).filter(Boolean))].join(',');
  useEffect(() => {
    if (ids) userNames(ids.split(',')).then(setNames);
  }, [ids]);
  return (
    <Frame bare={bare} title="Agent log" sub="every write made through the Search Coordinator, who approved it, and what was held back" bodyClass="body">
      {entries.length === 0 ? (
        <div className="empty">No actions through the Search Coordinator yet.</div>
      ) : (
        <>
          <p className="hint">{summary}</p>
          {log.lines?.[0] && <p className="hint">{log.lines[0]}</p>}
          <table className="table agent-log">
            <thead>
              <tr>
                <th>Time</th>
                <th>Approved or asked by</th>
                <th>Action</th>
                <th>Issue</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => (
                <tr key={`${e.held ? 'held' : e.kind}-${e.issueKey ?? ''}-${i}`} className={e.held ? 'muted' : undefined}>
                  <td title={e.at ? new Date(e.at).toLocaleString() : ''}>{e.at ? new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'}</td>
                  <td>{e.by ? names[e.by] ?? 'Team member' : e.held ? 'No signed-in person' : 'No account on record'}</td>
                  <td>
                    {e.held ? (
                      <>
                        <span className="badge" title="Sightline's code stopped this write; nothing was changed.">Held back</span> {e.what}: {e.rule}
                      </>
                    ) : (
                      e.what
                    )}
                  </td>
                  <td>
                    <IssueLink k={e.issueKey} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {more}
          <p className="note-line">Rovo asks the person to approve each write before it runs, and the action runs as that person. A held-back write changed nothing.</p>
        </>
      )}
    </Frame>
  );
}

/** First-run guide: the steps worth trying, ticking off as they happen. */
const QUICKSTART_KEY = 'sightline.quickstart.hidden';
// Forge iframes can block storage, so every access is guarded; without it the guide just shows again.
export const readQuickStartHidden = () => {
  try {
    return window.localStorage.getItem(QUICKSTART_KEY) === '1';
  } catch {
    return false;
  }
};
export const writeQuickStartHidden = () => {
  try {
    window.localStorage.setItem(QUICKSTART_KEY, '1');
  } catch {
    // Storage blocked: hidden for this visit only.
  }
};

/**
 * Quick start: seven steps that tick themselves from the mission. The Rovo step is a tip: it ticks when
 * a write made through the agent is on record (data.agentAskedAt; read actions store nothing) or when the Full to-do
 * list (the same list) was opened, and it is never what holds up the guide. Planning ticks from
 * data.plannedAt, so it survives a reload. Each step has a `go` key: the page scrolls to that step's
 * control and highlights it. Returns { steps, next, doneCount, finished, active }; `active` is true
 * while the guide is still leading, which is when the page keeps secondary panels folded.
 */
export function quickStart(data, { wroteReport, planned, askedTodo, hidden }) {
  const training = data.kind === 'training';
  const steps = [
    {
      go: 'review',
      label: training ? 'Review a detection' : 'Review a detection or report',
      done: data.detections.some((d) => d.decision !== 'pending'),
      hint: data.detections.length
        ? 'In Review, answer Person, Not a person or Unsure (keys P, N, U).'
        : training
          ? 'Detections arrive with the drone sweep; answer them in Review.'
          : 'Use Report a sighting or clue, or Import detections, then answer it in Review.',
    },
    { go: 'assign', label: 'Assign a team', done: data.sectors.some((s) => s.assignment), hint: 'In Where to search next, click Assign a team.' },
    {
      go: 'pod',
      label: 'Record a search result',
      done: data.sectors.some((s) => s.assignment?.status === 'searched'),
      hint: 'When a team is back, pick how thoroughly it searched: 30, 50, 70 or 90%.',
    },
    { go: 'plan', label: 'Plan several teams', done: !!(planned || data.plannedAt), hint: 'In Where to search next, open Plan several teams, pick 2 to 4 and click Plan.' },
    {
      go: 'ask',
      label: 'Ask Rovo “What needs doing now?”',
      done: !!(askedTodo || data.agentAskedAt),
      tip: true,
      hint: 'Ask the Search Coordinator in Rovo chat, or open the Full to-do list under Needs you now: the same list.',
      more: 'Questions to the agent are not stored, so this ticks once you approve a change the agent proposes (for example an assignment), or when you open the Full to-do list.',
    },
    { go: 'found', label: 'Mark the person found', done: !!data.found, hint: 'Click Person found at the top, or Mark the person found here on a confirmed lead.' },
    { go: 'report', label: 'Write the after-action report', done: data.report ? !!reportInForce(data) : !!wroteReport, hint: 'Click Write after-action report on the banner.' },
  ];
  // The tip step only leads while nothing after it is done, so skipping it never stalls the guide.
  // Once the person is found the search is over: the only step left is the report, whatever was skipped.
  const next = data.found
    ? steps.findIndex((s) => s.go === 'report' && !s.done)
    : steps.findIndex((s, i) => !s.done && !(s.tip && steps.slice(i + 1).some((x) => x.done)));
  const doneCount = steps.filter((s) => s.done).length;
  const finished = !!data.found && (data.report ? !!reportInForce(data) : !!wroteReport);
  return { steps, next, doneCount, finished, active: !hidden && !finished && next !== -1 };
}

/**
 * The quick start strip: progress, and the one next step as a button that scrolls to its control and
 * highlights it for a moment (`onGo(step.go)`). The full list is one click away.
 */
export function Goals({ qs, onHide, onGo, focus, onFocus }) {
  const [open, setOpen] = useState(false);
  if (!qs.active) return null;
  const { steps, next, doneCount } = qs;
  const step = steps[next];
  return (
    <section className="qs-strip" aria-labelledby="qs-title">
      <div className="qs-line">
        <h2 id="qs-title">Quick start</h2>
        <span className="qs-count" title={`${doneCount} of ${steps.length} done`}>
          {doneCount}/{steps.length}
        </span>
        <span className="qs-meter" aria-hidden="true">
          <i style={{ width: `${(doneCount / steps.length) * 100}%` }} />
        </span>
        <button type="button" className="qs-go" onClick={() => onGo(step.go)} aria-describedby="qs-next-hint">
          <span className="qs-go-k">Next</span> {step.label} <span aria-hidden="true">→</span>
        </button>
        <span className="qs-next" id="qs-next-hint" aria-live="polite" title={typeof step.hint === 'string' ? [step.hint, step.more].filter(Boolean).join(' ') : undefined}>
          {step.hint}
        </span>
        <span className="spacer" />
        {onFocus && (
          <button
            type="button"
            className="qs-hide qs-focus"
            onClick={onFocus}
            title={
              focus
                ? 'Focus is on: the panel for this step is outlined and the rest are dimmed (still clickable). Show every panel at full strength.'
                : 'Outline the panel for this step and dim the rest. Dimmed panels stay clickable.'
            }
          >
            {focus ? 'Show everything' : 'Focus'}
          </button>
        )}
        <button type="button" className="qs-hide" aria-expanded={open} aria-controls="qs-body" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide steps' : 'All steps'}
        </button>
        <button type="button" className="qs-hide" onClick={onHide} aria-label="Hide the quick start guide" title="Hide the quick start guide. The page then shows every panel open.">
          Hide
        </button>
      </div>
      {open && (
        <div id="qs-body">
          <ol className="qs-steps">
            {steps.map((s, i) => (
              <li key={s.label} className={`qs-step${s.done ? ' done' : i === next ? ' next' : ''}${s.tip ? ' qs-tip' : ''}`} aria-current={i === next ? 'step' : undefined}>
                <span className="qs-mark" aria-hidden="true">
                  {s.done ? '\u2713' : i + 1}
                </span>
                <span className="qs-label">
                  {s.label}
                  {s.done && <span className="sr"> (done)</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

/**
 * A folded panel while the quick start leads: its title and one line saying what is inside, with a
 * button that opens it. Keeps the first screen to the map, Needs you now, Review and Where to search next.
 */
export function Folded({ id, title, what, onOpen }) {
  return (
    <section className="card folded" id={id} tabIndex={-1} aria-labelledby={`${id}-h`}>
      {/* The whole row opens it with a click; the button is the keyboard and screen-reader control. */}
      <div className="folded-row" onClick={onOpen}>
        <h2 id={`${id}-h`}>{title}</h2>
        <span className="muted">{what}</span>
        <span className="spacer" />
        <button type="button" className="btn ghost folded-open" aria-expanded={false} aria-label={`Show ${title}: ${what}`} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
          Show <span aria-hidden="true">▸</span>
        </button>
      </div>
    </section>
  );
}

export function Toasts({ items, dismiss }) {
  const hidden = useHiddenBelow(items.length > 0);
  return (
    <div className="toasts" role="status" aria-live="polite" style={{ bottom: hidden + 20 }}>
      {items.map((t) => (
        <div key={t.id} className={`toast${t.error ? ' error' : t.warn ? ' warn' : ''}`} role={t.error ? 'alert' : undefined}>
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
    (items().find((el) => !el.classList.contains('dlg-x')) ?? box.current).focus();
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
        <header className="dlg-head">
          <h2>{title}</h2>
          <button type="button" className="dlg-x" onClick={onClose} aria-label="Close this dialog" title="Close (Esc)">
            <span aria-hidden="true">×</span>
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

/** Shown once someone marks the person found: the outcome and how the search went. */
export function FoundBanner({ found, report, earlier = null, busy, onReport, teamsOut = 0, onRecall, training = false, onClose = null, canClose = true }) {
  const took = duration(found.minutesFromStart);
  const st = found.story;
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
          {found.position && (
            <span>
              Position <b className="mono">{found.position.lat.toFixed(5)}, {found.position.lon.toFixed(5)}</b>
            </span>
          )}
          {found.condition && (
            <span>
              Condition <b>{{ well: 'Alive and well', injured: 'Injured or ill', deceased: 'Deceased' }[found.condition]}</b>
            </span>
          )}
        </div>
        {found.note && <p className="hint">“{found.note}”</p>}
        {st && (
          <p className="found-story">
            The {ordinal(st.teamNumber)} team sent out was the one that went to {found.sector}. In map order, {found.sector} is the {ordinal(st.gridNumber)} of {st.sectors} sectors a team
            reaches{st.gridNumber > st.teamNumber ? <>: ranking by chance put a team there <b>{st.gridNumber - st.teamNumber} {st.gridNumber - st.teamNumber === 1 ? 'team' : 'teams'} sooner</b>.</> : '.'}
          </p>
        )}
      </div>
      <div className="found-act">
        {teamsOut > 0 && onRecall && (
          <Btn
            kind="primary"
            busy={busy === 'recall'}
            disabled={!!busy}
            onClick={onRecall}
            title="Comment on each open assignment that the team is recalled and move it to done, and end each open route or containment task. No search result is recorded, so the map does not change."
          >
            Recall {teamsOut} {teamsOut === 1 ? 'team' : 'teams'}
          </Btn>
        )}
        {report && (
          <span className="hint">
            Report <IssueLink k={report.issueKey} />
          </span>
        )}
        <Btn data-qs="report" kind={report || teamsOut > 0 ? undefined : 'primary'} busy={busy === 'aar'} disabled={!!busy} onClick={onReport}>
          {report || earlier ? 'Write it again' : 'Write after-action report'}
        </Btn>
      </div>
      <div className="found-next">
        <h3>What happens next</h3>
        <ol>
          <li className={teamsOut > 0 ? 'now' : 'done'}>
            <b>Recall teams</b>
            <span>{teamsOut > 0 ? `${teamsOut} still out. Recall them with the button above.` : 'Nobody is out.'}</span>
          </li>
          <li className={report ? 'done' : teamsOut > 0 ? 'todo' : 'now'}>
            <b>Write the after-action report</b>
            <span>
              {report ? (
                <>
                  Written: <IssueLink k={report.issueKey} />. It can be written again after a change.
                </>
              ) : earlier ? (
                <>
                  <IssueLink k={earlier.issueKey} /> was written before the find. Write it again so the find is in it.
                </>
              ) : (
                'One Jira issue with the timeline, every search and the decision log.'
              )}
            </span>
          </li>
          <li className={report && teamsOut === 0 ? 'now' : 'todo'}>
            <b>{training ? 'Reset the training mission' : 'End the mission'}</b>
            <span>{training ? 'Deletes the practice issues and returns to the start screen, ready for another run or a real mission.' : 'Closes this mission so a new one can be started. You are asked to confirm first.'}</span>
            {onClose && (
              <Btn kind={report && teamsOut === 0 ? 'primary' : undefined} disabled={!canClose || !!busy} onClick={onClose}>
                {training ? 'Reset mission' : 'End mission'}
              </Btn>
            )}
          </li>
        </ol>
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
export function StrategyCard({ data: given, bare }) {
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

  if (error || !data || data.started === false || !data.curves) {
    return (
      <Frame bare={bare} title="Does re-ranking help?" sub="chance found as teams go out" className="strategy">
          <div className="empty">{error ? `Could not run the comparison: ${error}` : data ? 'Start a mission to compare search plans.' : 'Running the comparison…'}</div>
      </Frame>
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
    <Frame bare={bare} title="Does re-ranking help?" sub="chance found as teams go out" className="strategy">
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
        <div className="strategy-axis">teams sent, each searching {Math.round((data.teamPod ?? 0.6) * 100)}% thoroughly</div>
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
        <HowWorked lead="This is a simulation on this mission's starting map, not field evidence.">
          With equal sectors and one POD, ranking by the updated map is textbook search theory; the gain comes from keeping the map updated after every search, which Sightline does for you. It is a simulation on this mission's starting map, not field evidence
          {outside > 0.001 ? `, and the ${Math.round(outside * 100)}% chance the person is outside the map caps every line` : ''}.
        </HowWorked>
    </Frame>
  );
}
