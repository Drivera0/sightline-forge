/** Shown before a mission exists: what Sightline does, the one-click training mission, and the real mission form. */
import { gridBox } from '../../src/lib/coords.js';
import { LPB_CATEGORIES, LPB_CITATION, LPB_EVIDENCE, lpbRingsM } from '../../src/lib/lpb.js';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Btn } from './panels.jsx';
import { call } from './api.js';
import { reducedMotion } from './motion.js';
import { useColorMode } from './MapView.jsx';
import seymourLight from './assets/seymour-light.png';
import seymourDark from './assets/seymour-dark.png';

const STEPS = [
  ['Detections become issues', 'Each drone detection and field report is a Jira issue with its photo, position and sector. A person decides what it is; the decision is logged with their name.'],
  ['The map answers “where next?”', 'Every search that finds nobody moves probability elsewhere. Sightline ranks sectors by the chance a team would find the person there, and shows its numbers.'],
  ['Teams and the record stay in Jira', 'Assignments are issues. Teams record how thoroughly they searched, and the after-action report is written from the log. The Rovo agent can brief you, plan teams and create assignments, with your approval.'],
];

/**
 * Asks the backend whether starting will work here: permissions, an issue type to create, a Done
 * status to close finished searches. Each problem comes with one plain fix.
 */
function usePreflight() {
  const [state, setState] = useState({ loading: true, result: null, error: null });
  const run = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    call('preflight').then(
      (result) => setState({ loading: false, result, error: null }),
      (e) => setState({ loading: false, result: null, error: e.message ?? String(e) }),
    );
  }, []);
  useEffect(run, [run]);
  return [state, run];
}

function Preflight({ state, onRetry }) {
  const { loading, result, error } = state;
  const problems = result ? result.checks.filter((c) => !c.ok) : [];
  const status = loading && !result && !error ? 'Checking this project…' : error ? 'Sightline could not run its checks.' : problems.length === 0 ? 'This project is ready for a mission.' : result.ok ? `Ready to start. ${problems.length === 1 ? 'One check has a note' : `${problems.length} checks have notes`}.` : 'Fix this before starting.';
  return (
    <div className={`preflight ${error || problems.length ? 'warn' : 'pass'}`} role="status" aria-live="polite">
      <div className="preflight-head">
        <strong>{status}</strong>
        <button type="button" className="btn" disabled={loading} onClick={onRetry}>
          {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {error && <p className="preflight-fix">{error}</p>}
      {result && (
        <details className="preflight-list" open={!result.ok}>
          <summary>
            {result.checks.length - problems.length} of {result.checks.length} checks pass{problems.length ? ` · ${problems.length} to look at` : ''}
          </summary>
          <ul>
            {result.checks.map((c) => (
              <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
                <span className="mark" aria-hidden="true">{c.ok ? '✓' : '!'}</span>
                <span>
                  {c.label}
                  {!c.ok && <span className="preflight-fix">{c.fix}</span>}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export default function Start({ busy, totalWaves, onTraining, onLive, onSample }) {
  const mode = useColorMode();
  const [pre, recheck] = usePreflight();
  // Only a failed blocking check stops a start; a check that could not run does not.
  const blocked = pre.result?.ok === false;
  const [open, setOpen] = useState(false);
  // The form opens under the start options, below the fold on most screens: bring it into view.
  const formRef = useRef(null);
  useEffect(() => {
    if (!open || !formRef.current) return;
    formRef.current.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    formRef.current.querySelector('input')?.focus({ preventScroll: true });
  }, [open]);
  const [form, setForm] = useState({ name: '', lat: '', lon: '', radiusM: '1000', priorScaleM: '400', rings: ['', '', '', ''], category: '', segments: '', lastSeenHoursAgo: '' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const [segFile, setSegFile] = useState(null);
  // A .geojson or .json file read in the browser into the same box as a paste; nothing is uploaded until Start.
  const readSegments = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    f.text().then((text) => {
      setSegFile(f.name);
      setForm((cur) => ({ ...cur, segments: text }));
    });
  };
  const segCount = (() => {
    try {
      const fc = JSON.parse(form.segments);
      return (fc.features ?? []).filter((x) => x?.geometry?.type === 'Polygon' || x?.geometry?.type === 'MultiPolygon').length;
    } catch {
      return null;
    }
  })();
  const usingSegments = form.segments.trim() !== '';
  const setRing = (i) => (e) => setForm({ ...form, rings: form.rings.map((v, j) => (j === i ? e.target.value : v)) });
  const catRings = form.category ? lpbRingsM(form.category) : null;
  const usingRings = !!catRings || form.rings.some((v) => v.trim());
  const ready = form.name.trim() && form.lat && form.lon;
  return (
    <>
      <section className="card hero">
        <div className="copy">
          <h2>Know where to send the next search team.</h2>
          <p className="lede">
            Sightline runs a search for a missing person as Jira work. It keeps one probability map of where the person may be, updates it with every photo
            reviewed and every sector searched, and never calls an area empty: it tells you how thoroughly each one was searched.
          </p>
          <Preflight state={pre} onRetry={recheck} />
          <ul className="start-options" aria-label="Ways to start">
            <li className="start-opt first">
              <div className="so-text">
                <span className="so-tag">Practice · about a minute</span>
                <b>Training mission</b>
                <span>A simulated drone sweep on a map of Mount Seymour, British Columbia. No real person is missing.</span>
                <details>
                  <summary>What it does</summary>
                  <p className="hint">
                    36 detections from real aerial test photos (taken elsewhere, for research) arrive as Jira issues in {totalWaves} waves. Everything it creates is labelled{' '}
                    <span className="mono">sightline-training</span>, and Reset mission deletes it. Its starting map is a scenario assumption: probability falls off with distance from the
                    last known point and is raised near a trail corridor and a creek drainage the scenario author chose, not drawn from lost-person statistics.
                  </p>
                </details>
              </div>
              <Btn kind="primary lg" busy={busy === 'start'} disabled={!!busy || blocked} onClick={onTraining}>
                Start the training mission
              </Btn>
            </li>
            <li className="start-opt">
              <div className="so-text">
                <span className="so-tag">Live search</span>
                <b>Real mission</b>
                <span>Enter the last known point and the search area, or import your own segments from CalTopo or SARTopo.</span>
              </div>
              <Btn kind="lg" disabled={!!busy} aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Hide real mission form' : 'Start a real mission'}
              </Btn>
            </li>
            {onSample && (
              <li className="start-opt">
                <div className="so-text">
                  <span className="so-tag">Sample data</span>
                  <b>Sample real mission</b>
                  <span>A real mission filled in for you, to see segments and imported detections. No real person is missing.</span>
                  <details>
                    <summary>What it does</summary>
                    <p className="hint sample-start">
                      A real mission, not the training replay: it starts from a sample last known point and 12 sample search segments in the GeoJSON shape CalTopo exports (made up for
                      the sample, not a real search plan), and imports 8 sample detections from a CSV, the same way you would import your own detector's output. End it like any real
                      mission; its issues are labelled <span className="mono">sightline-mission</span> and are kept.
                    </p>
                  </details>
                </div>
                <Btn kind="lg" busy={busy === 'sample'} disabled={!!busy || blocked} onClick={onSample}>
                  Try a sample real mission
                </Btn>
              </li>
            )}
          </ul>
          <p className="hint">
            Opening this page once is what lets the Search Coordinator agent in Rovo act for you: if Jira asks you to allow access, allow it, and the agent can then review, assign and record searches with your approval.
          </p>
        </div>
        <div className="art" aria-hidden="true">
          <img src={mode === 'dark' ? seymourDark : seymourLight} alt="" />
          <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
            <defs>
              <radialGradient id="heat">
                <stop offset="0" stopColor="#c82430" stopOpacity="0.75" />
                <stop offset="0.45" stopColor="#f77f00" stopOpacity="0.5" />
                <stop offset="1" stopColor="#ffd666" stopOpacity="0" />
              </radialGradient>
            </defs>
              <linearGradient id="hero-scan" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--searched)" stopOpacity="0" />
                <stop offset="1" stopColor="var(--searched)" stopOpacity="0.55" />
              </linearGradient>
            <circle className="hero-heat" cx="50" cy="48" r="34" fill="url(#heat)" />
            <rect className="hero-scan" x="0" y="-14" width="100" height="14" fill="url(#hero-scan)" />
            {[25, 50, 75].map((v) => (
              <g key={v} stroke="var(--map-ink)" strokeOpacity="0.3" strokeWidth="0.25">
                <line x1={v} y1="0" x2={v} y2="100" />
                <line x1="0" y1={v} x2="100" y2={v} />
              </g>
            ))}
            <path d="M50 44.5 L53 50 L47 50 Z" fill="var(--map-ink)" stroke="var(--map-halo)" strokeWidth="0.5" />
            {[[58, 41], [44, 56], [61, 58], [39, 43], [53, 63]].map(([x, y], i) => (
              <circle
                key={`${x}-${y}`}
                className="hero-dot"
                style={{ animationDelay: `${0.4 + i * 0.55}s` }}
                cx={x}
                cy={y}
                r="1.3"
                fill="var(--review)"
                stroke="var(--map-halo)"
                strokeWidth="0.4"
              />
            ))}
          </svg>
        </div>
      </section>

      {open && (
        <section className="card" ref={formRef}>
          <header>
            <h2>Start a real mission</h2>
          </header>
          <div className="body" style={{ display: 'grid', gap: 12 }}>
            <p className="hint">
              Sightline maps a square around the last known point in 25 sectors, with the point in the middle of the centre one, or the search segments you drew in CalTopo or SARTopo. The starting map
              falls off with distance from that point. Issues are labelled <span className="mono">sightline-mission</span> and are kept when the mission ends.
            </p>
            <div className="form-grid">
              <label className="wide">
                Mission name
                <input type="text" value={form.name} onChange={set('name')} placeholder="Overdue hiker, Lynn Peak" />
              </label>
              <label>
                Last known point, latitude
                <input
                  type="text"
                  className="mono"
                  value={form.lat}
                  onChange={set('lat')}
                  {...gridBox((p) => setForm((f) => ({ ...f, ...p })))}
                  placeholder="49.37000"
                  title='Decimal degrees. Or enter a whole position here: UTM (10U 503712 5469345), MGRS / USNG (10U EV 0371 6934), or "lat, lon". It is converted when you paste it or leave the box.'
                />
                <span className="hint">Or enter a UTM or MGRS / USNG grid reference here; it is converted when you leave the box.</span>
              </label>
              <label>
                Longitude
                <input type="text" className="mono" value={form.lon} onChange={set('lon')} placeholder="-122.94500" />
              </label>
              <label>
                Search radius (m)
                <input type="text" value={form.radiusM} onChange={set('radiusM')} disabled={usingSegments} title={usingSegments ? 'With segments the map covers the segments instead' : undefined} />
              </label>
              <label>
                Typical travel distance (m)
                <input type="text" value={form.priorScaleM} onChange={set('priorScaleM')} disabled={usingRings} />
              </label>
              <label title="Optional. The map then shows how far the person could have walked over the terrain since. It does not change the chances.">
                Last seen (hours ago, optional)
                <input type="text" inputMode="decimal" value={form.lastSeenHoursAgo} onChange={set('lastSeenHoursAgo')} placeholder="3.5" />
              </label>
            </div>
            {!usingSegments && Number(form.radiusM) >= 4000 && Number(form.radiusM) <= 10000 && (
              <p className="hint warn-text" role="note">
                At this radius each of the 25 sectors is about {(((2 * Number(form.radiusM)) / 5 / 1000) ** 2).toFixed(1)} km², more than one ground team can search in a shift, so a POD reported for a whole sector
                would mean little. For an area this size, import search segments from CalTopo or SARTopo below: each segment is then a size a team can cover.
              </p>
            )}
            <label className="lpb-pick">
              Who is missing? Rings from published lost-person statistics
              <select value={form.category} onChange={set('category')}>
                <option value="">None: type your own rings, or use the typical travel distance</option>
                {LPB_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}, {c.terrain}
                  </option>
                ))}
              </select>
            </label>
            {catRings && (
              <div className="hint lpb-cite">
                Half of such subjects were found within {(catRings[1] / 1000).toFixed(1)} km of the last known point, and 95% within{' '}
                {(catRings[3] / 1000).toFixed(1)} km. The share beyond the map stays outside it, so a wider search radius holds more.{' '}
                <details className="lpb-sources">
                  <summary>Sources</summary>
                  {catRings.map((m) => `${(m / 1000).toFixed(1)} km`).join(' / ')} for 25 / 50 / 75 / 95% of subjects found.{' '}
                  {LPB_CATEGORIES.find((c) => c.id === form.category)?.source}. {LPB_CITATION} {LPB_EVIDENCE}
                </details>
              </div>
            )}
            <p className="hint">
              Typical travel distance sets how fast the starting probability falls off. Use your agency's lost-person statistics for this kind of subject; a
              larger number spreads the search wider.
            </p>
            <fieldset className="rings-fieldset">
              <legend>Distance rings (optional)</legend>
              <div className="form-grid">
                {['25%', '50%', '75%', '95%'].map((q, i) => (
                  <label key={q}>
                    {q} of subjects found within (m)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={catRings ? String(catRings[i]) : form.rings[i]}
                      onChange={setRing(i)}
                      disabled={!!catRings}
                    />
                  </label>
                ))}
              </div>
              <p className="hint">
                Use your team's lost-person-behaviour reference for this kind of subject. When all four are filled in, they replace the typical travel distance:
                the starting map puts 25%, 50%, 75% and 95% of the mapped probability inside each ring, spread evenly by area, and the last 5% beyond the 95%
                ring. {catRings ? 'Published rings may reach past the map: the share of subjects beyond it stays outside the map.' : 'Rings you type must fit inside the search radius.'}
              </p>
            </fieldset>
            <fieldset className="rings-fieldset segments-field">
              <legend>Segments from CalTopo or SARTopo (GeoJSON, optional)</legend>
              <label>
                Paste the GeoJSON export of your segments
                <textarea
                  value={form.segments}
                  onChange={(e) => {
                    setSegFile(null);
                    set('segments')(e);
                  }}
                  placeholder='{"type":"FeatureCollection","features":[ ... ]}'
                  spellCheck="false"
                />
              </label>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="linklike">
                  Or choose a .geojson file
                  <input type="file" accept=".geojson,.json,application/geo+json,application/json" onChange={readSegments} style={{ marginLeft: 8 }} />
                </label>
                {usingSegments && (
                  <span className="muted">
                    {segFile ? `${segFile}: ` : ''}
                    {segCount == null ? 'not readable as JSON yet' : `${segCount} polygon${segCount === 1 ? '' : 's'} found`}
                  </span>
                )}
                {usingSegments && (
                  <button
                    type="button"
                    className="linklike"
                    onClick={() => {
                      setSegFile(null);
                      setForm({ ...form, segments: '' });
                    }}
                  >
                    Remove segments
                  </button>
                )}
              </div>
              <p className="hint">
                Export the segments of this search from CalTopo or SARTopo as GeoJSON. Each polygon becomes a sector named from its title (2 to 40 segments,
                at most 20 km across); points and lines are left out. The map then covers the segments instead of the search radius, and ground outside
                every segment starts with no chance of its own. The last known point must be inside the segments or within 1 km of them.
              </p>
            </fieldset>
            <div>
              <Btn kind="primary" busy={busy === 'live'} disabled={!!busy || !ready || blocked} onClick={() => onLive(form)}>
                Start real mission
              </Btn>
            </div>
          </div>
        </section>
      )}

      <div className="steps">
        {STEPS.map(([title, text], i) => (
          <div className="card step" key={title}>
            <div className="n">{i + 1}</div>
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
        ))}
      </div>
    </>
  );
}
