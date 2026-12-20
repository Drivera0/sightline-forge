/**
 * The calm first screen and its quiet helpers:
 *   MissionBrief    one sentence about the mission and one button for the job to do now,
 *   StatusSentence  the status line as a sentence; each figure opens its full detail,
 *   MapHelp         one "?" in the map header holding the legend and the "Why…?" answers,
 *   Credits         map and photo credits folded into one line under the map, with the source code link.
 */
import { TERRAIN_CREDIT } from '../../src/lib/terrain.js';
import React, { useEffect, useState } from 'react';
import Popover from './Popover.jsx';
import { Btn } from './panels.jsx';
import { pct, coord, statusCounts, statusParts, missionStages, outcomeWords } from './format.js';
import { SOURCE_URL, openExternal } from './api.js';

/** Whole minutes since the mission started, ticking every 30 s; frozen at the find. */
export function useMissionMinutes(startedAt, found) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (found) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [found]);
  if (!startedAt) return null;
  if (found) return found.minutesFromStart ?? (Date.parse(found.at) - Date.parse(startedAt)) / 60000;
  return Math.floor(Math.max(0, now - Date.parse(startedAt)) / 60000);
}

/**
 * The brief: context in plain words, the job, and one primary button. `step` is { index, label } of
 * the step it leads with; the small "Step 2 of 7" line says how far the guide has come. The brief is the
 * page's one next step: its button is the one blue primary, except while a plan waits for Assign all
 * (`quiet`), when that button is the next step instead.
 */
export function MissionBrief({ copy, step, total, busy, onAct, quiet = false }) {
  return (
    <section className="brief" aria-labelledby="brief-job">
      <div className="brief-text">
        <p className="brief-context">{copy.context}</p>
        <h2 id="brief-job" className="brief-job" aria-live="polite">
          {copy.job}
        </h2>
      </div>
      {copy.cta && (
        <Btn kind={`${quiet ? '' : 'primary '}lg brief-cta`} busy={busy} onClick={() => onAct(copy.cta)}>
          {copy.cta.label}
        </Btn>
      )}
      {step && (
        <div className="brief-steps" aria-label={`Step ${step.index + 1} of ${total}: ${step.label}`}>
          {Array.from({ length: total }, (_, i) => (
            <i key={i} className={i < step.index ? 'done' : i === step.index ? 'now' : ''} aria-hidden="true" />
          ))}
          <span className="sr">
            Step {step.index + 1} of {total}
          </span>
        </div>
      )}
    </section>
  );
}

/**
 * "15 min in · nobody out · 27% search effort · 35 photos to check". Each figure is a button that opens
 * what the old status chip said in full, with a button to go there.
 */
export function StatusSentence({ data, onJump, free = null }) {
  const c = statusCounts(data);
  const minutes = useMissionMinutes(data.startedAt, data.found);
  const missing = useMissionMinutes(data.lastSeenAt ?? null, data.found);
  const parts = statusParts(c, { minutes, found: data.found, missing: data.lastSeenAt ? missing : null, sweeping: data.totalWaves > data.wavesReleased });
  const s = (n, one, many) => (n === 1 ? one : many);
  const go = (close, what) => () => {
    close();
    onJump(what);
  };
  const detail = (key, close) => {
    switch (key) {
      case 'clock':
        return (
          <>
            <b>{data.found ? 'Time from mission start until the person was found' : 'Time since the mission started'}</b>
            <p>{data.startedAt ? `Started ${new Date(data.startedAt).toLocaleString()}.` : ''} Sightline counts from when the mission was started here, not from when the person went missing.</p>
          </>
        );
      case 'missing':
        return (
          <>
            <b>Time since the person was last seen</b>
            <p>
              Last seen {new Date(data.lastSeenAt).toLocaleString()}, as entered when the mission was started. Once the terrain has loaded, the dotted line on the map marks the furthest they could have walked
              since. It is a limit on walking and changes no chance on the map.
            </p>
          </>
        );
      case 'teams':
        return (
          <>
            <b>Teams</b>
            <p>
              {c.teamsOut} out{data.found ? (c.teamsOut ? ': recall them from the banner at the top' : '') : c.teamsBack ? `, ${c.teamsBack} back and waiting for their result` : ''}. {c.searchedSectors} of {c.sectors} sectors searched by a team
              {c.recalled ? `, ${c.recalled} recalled` : ''}.
              {c.tasksOpen ? ` ${c.tasksOpen} route or containment ${s(c.tasksOpen, 'task is', 'tasks are')} open${data.found ? ': the recall ends them too' : ''}.` : ''}
              {free != null ? ` ${free} ${s(free, 'person', 'people')} in this project ${s(free, 'has', 'have')} no open Sightline assignment (Sightline does not know who is on shift).` : ''}
            </p>
            <div className="pop-acts">
              <Btn kind="ghost sm" onClick={go(close, c.teamsBack && !data.found ? 'needs' : 'teams')}>
                {c.teamsBack && !data.found ? 'Record their result' : 'Show teams'}
              </Btn>
              {free != null && !data.found && (
                <Btn kind="ghost sm" onClick={go(close, 'free')}>
                  Who can go
                </Btn>
              )}
            </div>
          </>
        );
      case 'searched':
        return (
          <>
            <b>Search effort so far: {pct(c.overallPod)}</b>
            <p>The chance the searching so far would have found the person, if the starting map is right. It never means an area is empty.</p>
            {c.groundSearched != null && (
              <p>
                Ground searched: <b>{pct(c.groundSearched)}</b> of the map has had at least one search. The two differ because the chance is not spread evenly over the ground.
              </p>
            )}
            <div className="pop-acts">
              <Btn kind="ghost sm" onClick={go(close, 'searched')}>
                Show what was searched
              </Btn>
            </div>
          </>
        );
      case 'review':
        return (
          <>
            <b>To check: {c.toReview}</b>
            <p>
              {c.toReview} of {c.detections} detections and field reports need a person to decide. {c.unsure ? `${c.unsure} marked unsure.` : ''}{data.totalWaves > data.wavesReleased && !data.found ? ' The drone sweep is still running, so more photos will arrive.' : ''}
            </p>
            <div className="pop-acts">
              <Btn kind="ghost sm" onClick={go(close, 'review')}>
                Go to review
              </Btn>
            </div>
          </>
        );
      case 'leads':
        return (
          <>
            <b>
              {c.leadsToVerify} {s(c.leadsToVerify, 'lead', 'leads')} to verify
            </b>
            <p>
              Photos marked as a person and credible field reports, not yet searched by a team.
              {c.leadsSearchedSince > 0 ? ` ${c.leadsSearchedSince} searched since, nobody found.` : ''}
            </p>
            <div className="pop-acts">
              <Btn kind="ghost sm" onClick={go(close, 'leads')}>
                Show leads
              </Btn>
            </div>
          </>
        );
      case 'found':
        return (
          <>
            <b>Person found in {data.found.sector}</b>
            <p>The search is over: no more teams can be assigned.</p>
          </>
        );
      default:
        return null;
    }
  };
  return (
    <div className="status-sentence" role="group" aria-label="Mission status">
      {parts.map((p, i) => (
        <React.Fragment key={p.key}>
          {i > 0 && (
            <span className="ss-dot" aria-hidden="true">
              ·
            </span>
          )}
          <Popover
            label={
              <>
                <span className="ss-k">{p.label}</span>
                <span className="ss-v">{p.value}</span>
              </>
            }
            buttonClass={`ss-part${p.tone ? ` ${p.tone}` : ''}`}
            ariaLabel={`${p.text}: details`}
          >
            {(close) => detail(p.key, close)}
          </Popover>
        </React.Fragment>
      ))}
    </div>
  );
}

/** Where the mission stands: six stages, the ones that need something now marked. */
export function StageTrack({ data, training = false, onJump = null }) {
  const stages = missionStages(data, { training });
  const words = { done: 'done', now: 'needs doing now', todo: 'not yet', skip: 'not needed' };
  return (
    <ol className="stage-track" aria-label="Where this mission stands">
      {stages.map((s, i) => (
        <li key={s.key} className={`stage ${s.state}`} aria-current={s.state === 'now' ? 'step' : undefined}>
          {(() => {
            const inner = (
              <>
                <span className="stage-n" aria-hidden="true">
                  {s.state === 'done' ? '✓' : i + 1}
                </span>
                <span className="stage-t">{s.title}</span>
                <span className="stage-note">{s.note}</span>
              </>
            );
            // The three stages that repeat while the search runs jump to their panel.
            const to = !data.found && onJump ? { review: 'review', assign: 'free', search: 'teams' }[s.key] : null;
            return to ? (
              <button type="button" className="stage-btn" onClick={() => onJump(to)} title={`${s.title}: ${words[s.state]}. Go to it.`}>
                {inner}
              </button>
            ) : (
              <span className="stage-btn" title={`${s.title}: ${words[s.state]}`}>
                {inner}
              </span>
            );
          })()}
        </li>
      ))}
    </ol>
  );
}

/** The single "?" in the map header: legend, map facts and the answers the "Why…?" links held. */
export function MapHelp({ data, layer }) {
  return (
    <Popover label="?" buttonClass="help-q" ariaLabel="About this map" align="end" title="How to read this map">
      <div className="map-help">
        <b>How to read this map</b>
        <dl className="glossary" aria-label="Words used on this page">
          <dt>
            Chance person is here<abbr className="acr" title="Probability of area">POA</abbr>
          </dt>
          <dd>How likely the person is in a sector, from the starting map and every search since. The sectors add up to 100%.</dd>
          <dt>
            Searched so far<abbr className="acr" title="Probability of detection">POD</abbr>
          </dt>
          <dd>How well a sector has been searched: the chance the searching would have found the person if they were there. It never means a sector is empty.</dd>
          <dt>
            Chance a team finds them<abbr className="acr" title="Probability of success">POS</abbr>
          </dt>
          <dd>What one more search would be worth: chance the person is here times how well the team would search.</dd>
        </dl>
        <ul className="help-legend">
          <li>
            <span className="dot" style={{ background: 'var(--review)' }} /> needs review
          </li>
          <li>
            <span className="dot" style={{ background: 'var(--lead)' }} /> person or credible lead
          </li>
          <li>
            <span className="dot" style={{ background: 'var(--unsure)' }} /> unsure
          </li>
          <li>
            <span className="dot" style={{ background: 'var(--dismiss)' }} /> dismissed
          </li>
          <li>◆ field report · ▲ where the person was last seen (the last known point)</li>
          {(data.map.scenarioFeatures ?? []).map((f) => (
            <li key={f.kind}>
              <span className={`scenario-key ${f.kind}`} /> {f.kind === 'trail' ? 'trail corridor (scenario)' : 'creek drainage (scenario)'}
            </li>
          ))}
        </ul>
        <p className="hint">
          {data.lkpNow ? 'Planning point' : 'Last seen'} <span className="mono">{coord(data.lkp.lat)}, {coord(data.lkp.lon)}</span> · {data.areaKm2.toFixed(2)} km² · {data.sectors.length} sectors · outside the map{' '}
          <b className={data.outside > 0.2 ? 'warn-text' : undefined}>{pct(data.outside)}</b>
          {data.outside > 0.2 ? ' (high: consider a wider search area)' : ''}
        </p>
        {layer === 'probability' && data.map.priorNote && (
          <>
            <b>Why is the starting map this shape?</b>
            <p className="hint">
              {data.map.priorNote}
              {(data.map.scenarioFeatures ?? []).length ? ' The dotted line is the trail corridor and the dashed line the creek drainage; probability is raised near both.' : ''}
            </p>
          </>
        )}
        <b>Why do searched sectors look pale?</b>
        <p className="hint">Their chance drops, so unsearched sectors look stronger. Stronger colour means more likely, not that the person was seen there.</p>
        <b>What does my review answer do?</b>
        <p className="hint">Not a person counts that spot as searched. Person makes the sector a lead and puts it first. Every answer is logged on its Jira issue with your name.</p>
        <p className="hint">Click a sector for its numbers and actions, or Tab to the map and use the arrow keys.</p>
      </div>
    </Popover>
  );
}

/** One quiet credits line; the full text is always in the page and shows on hover, focus or click. */
/**
 * What the ranking bought, on screen: the chance the team searches so far would have found the person
 * on the starting map, beside the same searches sent out in map order. Two bars and one sentence.
 */
export function OutcomeStrip({ outcome, found = false }) {
  const w = outcomeWords(outcome);
  if (!w) return null;
  const top = Math.max(w.yours, w.grid, w.top ?? 0, 0.0001);
  const bar = (v) => ({ width: `${Math.max(2, (v / top) * 100)}%` });
  // One line by default (the map stays in view); the bars and the caveat open on click.
  return (
    <details className="outcome" aria-label="What the team searches so far were worth">
      <summary className="outcome-head">
        <span>
          {found ? 'Team searches' : 'Team searches so far'}: <b>{pct(w.yours)}</b> chance of a find from the {w.searches === 1 ? 'one search' : `${w.searches} searches`} recorded, <b>{pct(w.grid)}</b> for the same effort in
          map order
        </span>
        <span className="outcome-verdict">{w.verdict}</span>
      </summary>
      <div className="outcome-rows">
        <div className="outcome-row">
          <span className="outcome-k">Where {w.searches === 1 ? 'the search was' : `the ${w.searches} searches were`} made</span>
          <span className="outcome-bar" aria-hidden="true">
            <i className="yours" style={bar(w.yours)} />
          </span>
          <b className="outcome-v">{pct(w.yours)}</b>
        </div>
        <div className="outcome-row">
          <span className="outcome-k">The same {w.searches === 1 ? 'search' : 'searches'} in map order ({w.where})</span>
          <span className="outcome-bar" aria-hidden="true">
            <i style={bar(w.grid)} />
          </span>
          <b className="outcome-v">{pct(w.grid)}</b>
        </div>
        {w.top != null && (
          <div className="outcome-row">
            <span className="outcome-k">The same {w.searches === 1 ? 'search' : 'searches'} sent where each adds the most</span>
            <span className="outcome-bar" aria-hidden="true">
              <i className="best" style={bar(w.top)} />
            </span>
            <b className="outcome-v">{pct(w.top)}</b>
          </div>
        )}
      </div>
      <p className="hint">
        Chance of finding the person, measured on the starting map. Map order (A1, A2, …) is the low yardstick, not how a search manager would plan; the last row is the high one, each search sent to the whole sector where it adds the most. Only searches with a recorded result count (a recalled team has none). A model figure for this mission, not field evidence; photo and report review is left out of every row.
      </p>
    </details>
  );
}

export function Credits({ data }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`credits${open ? ' open' : ''}`}>
      <button type="button" className="credits-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {data.map.basemap ? 'Map © OpenStreetMap contributors, Protomaps' : 'Terrain: AWS Terrain Tiles (Mapzen)'}
        {data.attribution ? <span aria-hidden="true"> · photo credits {open ? '▾' : '▸'}</span> : null}
      </button>
      {' · '}
      <a className="credits-source" href={SOURCE_URL} target="_blank" rel="noreferrer" onClick={(e) => openExternal(e, SOURCE_URL)}>
        Source code (AGPL-3.0)
      </a>
      <p className="credits-full">
        {data.map.basemap && <>Basemap © OpenStreetMap contributors, Protomaps. {TERRAIN_CREDIT}, bundled with the app. </>}
        {!data.map.basemap && <>{TERRAIN_CREDIT}; the page fetches only the public tiles covering this map. </>}
        {data.attribution ? <>{data.attribution} </> : null}
        Sightline for Jira is free software under the GNU AGPL v3 or later. The person detector model is derived from
        the Sightline detector v2 weights (YOLO11s trained with Ultralytics on HERIDAL, CC BY 3.0), AGPL-3.0. The sample photo in Analyse a photo is HERIDAL
        test image BLI_0001 (Božić-Štulić, Marušić &amp; Gotovac, IJCV 2019), CC BY 3.0, recompressed.
      </p>
    </div>
  );
}
