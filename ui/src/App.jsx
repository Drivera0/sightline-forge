/**
 * Sightline mission control: the Jira project page.
 * Left: the map. Right: what needs a decision now. Below: the full record.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, seedCrop, crop } from './api.js';
import { pct, coord } from './format.js';
import MapView, { rampCss, useColorMode } from './MapView.jsx';
import Start from './Start.jsx';
import { Btn, Stats, NextMove, Review, Sectors, Detections, Timeline, Goals, Toasts, Dialog, IssueLink } from './panels.jsx';

const POD_CHOICES = [0.3, 0.5, 0.7, 0.9];
let toastId = 0;

const Logo = () => (
  <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
    <rect width="30" height="30" rx="7" fill="var(--accent)" />
    <circle cx="15" cy="15" r="7.5" fill="none" stroke="var(--on-accent)" strokeWidth="2" />
    <circle cx="15" cy="15" r="2.5" fill="var(--on-accent)" />
    <path d="M15 3.5v5M15 21.5v5M3.5 15h5M21.5 15h5" stroke="var(--on-accent)" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

export default function App() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [busy, setBusy] = useState(null);
  const [deciding, setDeciding] = useState(null);
  const [layer, setLayer] = useState('probability');
  const [selSector, setSelSector] = useState(null);
  const [hoverSector, setHoverSector] = useState(null);
  const [selId, setSelId] = useState(null);
  const [flash, setFlash] = useState(null);
  const [report, setReport] = useState(null); // open report form: { kind, lat, lon, note }
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [help, setHelp] = useState(false);
  const [wroteReport, setWroteReport] = useState(false);
  const releasing = useRef(false);
  const prev = useRef(null);
  const seq = useRef(0);
  const mode = useColorMode();

  const toast = useCallback((text, opts = {}) => {
    const id = ++toastId;
    setToasts((t) => [...t.slice(-2), { id, text, ...opts }]);
    if (!opts.error) setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 7000);
  }, []);

  /** Take a fresh mission from the server. With `explain`, say how the map moved. */
  const apply = useCallback(
    (fresh, explain) => {
      if (fresh?.queue) seedCrop(fresh.queue.id, fresh.queue.crop);
      if (explain && fresh?.started && prev.current?.started) {
        const before = Object.fromEntries(prev.current.sectors.map((s) => [s.sector, s.poa]));
        const moved = fresh.sectors
          .map((s) => ({ sector: s.sector, from: before[s.sector] ?? s.poa, to: s.poa }))
          .sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from))[0];
        if (moved && Math.abs(moved.to - moved.from) >= 0.0005) {
          setFlash(moved.sector);
          toast(`Map updated: chance the person is in ${moved.sector} went from ${pct(moved.from)} to ${pct(moved.to)}.`);
        }
      }
      prev.current = fresh;
      setData(fresh ? { ...fresh, stamp: Date.now() } : fresh);
    },
    [toast],
  );

  const refresh = useCallback(
    async (explain) => {
      try {
        apply(await call('getMission'), explain);
        setLoadError(null);
      } catch (e) {
        setLoadError(e.message);
      }
    },
    [apply],
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Release the remaining drone sweep waves one by one, so detections arrive as a live flight's would.
  useEffect(() => {
    if (!data?.started || data.wavesReleased >= data.totalWaves || releasing.current) return;
    releasing.current = true;
    (async () => {
      try {
        let done = false;
        while (!done) {
          await new Promise((r) => setTimeout(r, 2200));
          done = (await call('releaseNextWave')).done;
          await refresh();
        }
      } catch (e) {
        toast(e.message, { error: true });
      } finally {
        releasing.current = false;
      }
    })();
  }, [data?.started, data?.wavesReleased, data?.totalWaves, refresh, toast]);

  /** Run an action, then refresh. Returns the action's result, or undefined if it failed. */
  const run = async (label, fn, explain = true) => {
    setBusy(label);
    try {
      const result = await fn();
      await refresh(explain);
      return result ?? true;
    } catch (e) {
      toast(e.message, { error: true });
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const detections = data?.detections ?? [];
  const queueIds = data?.queueIds ?? [];
  const byId = useMemo(() => Object.fromEntries(detections.map((d) => [d.id, d])), [detections]);
  const current = (selId && byId[selId]) || byId[queueIds[0]] || null;
  const position = current ? queueIds.indexOf(current.id) + 1 : 0;

  // Warm the next photo so moving through the queue feels instant.
  useEffect(() => {
    const i = current ? queueIds.indexOf(current.id) : -1;
    for (const id of queueIds.slice(i + 1, i + 3)) if (byId[id]?.source === 'drone') crop(id);
  }, [current?.id, queueIds, byId]);

  const step = (dir) => {
    if (!queueIds.length) return;
    const i = current ? queueIds.indexOf(current.id) : -1;
    const next = queueIds[(Math.max(i, 0) + dir + queueIds.length) % queueIds.length];
    setSelId(i === -1 ? queueIds[0] : next);
  };

  /** Decide now, tell the server after: the queue moves on at once and the map follows. */
  const decide = async (d, decision) => {
    if (!d?.issueKey) return;
    const mine = ++seq.current;
    const i = queueIds.indexOf(d.id);
    const nextId = i >= 0 ? queueIds[i + 1] ?? queueIds[i - 1] ?? null : d.id;
    setDeciding(`${d.id}:${decision}`);
    setData((cur) => ({
      ...cur,
      detections: cur.detections.map((x) => (x.id === d.id ? { ...x, decision } : x)),
      queueIds: cur.queueIds.filter((id) => id !== d.id),
    }));
    setSelId(nextId);
    try {
      const fresh = await call('decideFromPage', { issueKey: d.issueKey, decision });
      if (mine === seq.current) apply(fresh, true);
    } catch (e) {
      toast(`${d.id} was not saved: ${e.message}`, { error: true });
      await refresh();
    } finally {
      setDeciding(null);
    }
  };

  // Keyboard: P / N / U answer the current item, J / K move, ? shows the list.
  const keyState = useRef({});
  keyState.current = { current, decide, step, started: data?.started, typing: !!report };
  useEffect(() => {
    const onKey = (e) => {
      const s = keyState.current;
      if (!s.started || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(input|textarea|select)$/i.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (k === '?') return setHelp((h) => !h);
      if (k === 'j') return s.step(1);
      if (k === 'k') return s.step(-1);
      const decision = { p: 'confirmed', n: 'dismissed', u: 'unsure' }[k];
      if (decision && s.current) s.decide(s.current, decision);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const assign = (sector) =>
    run(`assign-${sector}`, async () => {
      const a = await call('createAssignment', { sector });
      setSelSector(sector);
      toast(`Team assigned to sector ${a.sector}. Record how thoroughly they searched when they are back:`, { issueKey: a.issueKey });
    }, false);

  const recordPod = (s, pod) =>
    run(`pod-${s.sector}`, async () => {
      await call('completeFromPage', { issueKey: s.assignment.issueKey, pod });
    });

  const fileReport = async () => {
    const r = await run('report', () => call('reportSighting', report), false);
    if (r) {
      toast(`Report ${r.id} filed in sector ${r.sector}. It is first in the review queue:`, { issueKey: r.issueKey });
      setSelId(r.id);
      setReport(null);
    }
  };

  const writeReport = async () => {
    const r = await run('aar', () => call('createAfterActionReport'), false);
    if (r) {
      setWroteReport(true);
      toast('After-action report written:', { issueKey: r.issueKey });
    }
  };

  const endMission = async () => {
    const training = data.kind === 'training';
    setConfirmEnd(false);
    const r = await run('reset', () => call('resetMission'), false);
    if (r) {
      setSelId(null);
      setSelSector(null);
      const nFailed = Array.isArray(r.failed) ? r.failed.length : Number(r.failed) || 0;
      const failed = nFailed ? ` ${nFailed} could not be deleted; remove them in Jira by the label sightline-training.` : '';
      toast(training ? `Training mission reset: ${r.deleted} issues deleted.${failed}` : 'Mission ended. Its issues are kept as the record.', { error: nFailed > 0 });
    }
  };

  const dismiss = (id) => setToasts((t) => t.filter((x) => x.id !== id));

  if (!data && !loadError) {
    return (
      <div className="page">
        <div className="skeleton" style={{ height: 44 }} />
        <div className="skeleton" style={{ height: 420 }} />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page">
        <Toasts items={[{ id: 0, text: `Could not load the mission: ${loadError}`, error: true }]} dismiss={() => refresh()} />
        <div>
          <Btn onClick={() => refresh()}>Try again</Btn>
        </div>
      </div>
    );
  }

  if (!data.started) {
    return (
      <div className="page">
        <div className="topbar">
          <div className="brand">
            <Logo />
            <div>
              <h1>Sightline</h1>
              <div className="sub">Search mission control</div>
            </div>
          </div>
        </div>
        <Toasts items={toasts} dismiss={dismiss} />
        <Start
          busy={busy}
          totalWaves={data.totalWaves}
          onTraining={() => run('start', () => call('startTraining'), false)}
          onLive={(form) => run('live', () => call('startLive', form), false)}
        />
      </div>
    );
  }

  const training = data.kind === 'training';
  const sweeping = data.totalWaves > 0 && data.wavesReleased < data.totalWaves;
  const free = !busy;
  const sel = selSector ? data.sectors.find((s) => s.sector === selSector) : null;
  const best = data.recommendations[0]?.sector ?? null;

  return (
    <div className="page">
      <div className="topbar">
        <div className="brand">
          <Logo />
          <div>
            <h1>{data.name}</h1>
            <div className="meta">
              <span className={`badge ${training ? 'unsure' : 'ok'}`}>{training ? 'Training mission' : 'Real mission'}</span>
              <span>
                Last known point <b className="mono">{coord(data.lkp.lat)}, {coord(data.lkp.lon)}</b>
              </span>
              <span>
                <b>{data.areaKm2.toFixed(2)} km²</b> in {data.sectors.length} sectors
              </span>
            </div>
          </div>
        </div>
        <span className="spacer" />
        <Btn onClick={() => setReport(report ? null : { kind: 'sighting', lat: '', lon: '', note: '' })}>{report ? 'Cancel report' : 'Report a sighting or clue'}</Btn>
        <Btn busy={busy === 'aar'} disabled={!free} onClick={writeReport}>
          Write after-action report
        </Btn>
        <Btn kind="ghost" busy={busy === 'reset'} disabled={!free} onClick={() => setConfirmEnd(true)}>
          {training ? 'Reset mission' : 'End mission'}
        </Btn>
      </div>

      <Toasts items={toasts} dismiss={dismiss} />

      {sweeping && (
        <div className="sweep" role="status">
          <span className="spin" aria-hidden="true" />
          <div className="grow">
            <b>Drone sweep in progress.</b> Wave {data.wavesReleased} of {data.totalWaves} flown, {detections.length} detections so far. Each one is created as a Jira issue.
            <div className="meter accent">
              <i style={{ width: `${(data.wavesReleased / data.totalWaves) * 100}%` }} />
            </div>
          </div>
        </div>
      )}
      {training && <Goals data={data} wroteReport={wroteReport} />}

      <Stats data={data} />

      <div className="cols">
        <section className="card">
          <header>
            <h2>Search map</h2>
            <span className="spacer" />
            <div className="seg" role="group" aria-label="Map layer">
              <button aria-pressed={layer === 'probability'} onClick={() => setLayer('probability')}>
                Where they may be
              </button>
              <button aria-pressed={layer === 'searched'} onClick={() => setLayer('searched')}>
                What was searched
              </button>
            </div>
          </header>
          <div className="body">
            <MapView
              data={data}
              layer={layer}
              selectedSector={selSector}
              hoverSector={hoverSector}
              bestSector={best}
              flash={flash}
              selectedId={current?.id}
              picking={!!report}
              onSelectSector={(s) => setSelSector(s === selSector ? null : s)}
              onSelectDetection={setSelId}
              onPick={({ lat, lon }) => setReport((r) => ({ ...r, lat: lat.toFixed(5), lon: lon.toFixed(5) }))}
            />
            <div className="map-foot">
              {layer === 'probability' ? (
                <span className="ramp">
                  less likely <i style={{ background: rampCss(mode) }} /> more likely
                </span>
              ) : (
                <span className="ramp">
                  not searched <i style={{ background: 'linear-gradient(90deg, transparent, var(--searched))' }} /> searched thoroughly
                </span>
              )}
              {[
                ['--review', 'needs review'],
                ['--lead', 'person or credible lead'],
                ['--unsure', 'unsure'],
                ['--dismiss', 'dismissed'],
              ].map(([v, label]) => (
                <span className="legend" key={v}>
                  <span className="dot" style={{ background: `var(${v})` }} /> {label}
                </span>
              ))}
              <span>◆ field report</span>
            </div>
            {sel ? (
              <div className="inspect">
                <div className="tag">{sel.sector}</div>
                <div className="nums">
                  <span>
                    Chance person is here <b>{pct(sel.poa)}</b>
                  </span>
                  <span>
                    Searched so far <b>{pct(sel.coverage)} POD</b>
                  </span>
                  <span>
                    {detections.filter((d) => d.sector === sel.sector && d.decision === 'pending').length} to review here
                  </span>
                </div>
                <div className="act">
                  {!sel.assignment || sel.assignment.status === 'searched' ? (
                    <Btn kind="primary" busy={busy === `assign-${sel.sector}`} disabled={!free} onClick={() => assign(sel.sector)}>
                      {sel.assignment ? 'Search again' : 'Assign a team'}
                    </Btn>
                  ) : (
                    <IssueLink k={sel.assignment.issueKey} />
                  )}
                </div>
                {sel.assignment && sel.assignment.status !== 'searched' ? (
                  <div className="podrow">
                    <span>Team back? How thoroughly did they search:</span>
                    {POD_CHOICES.map((pod) => (
                      <Btn key={pod} busy={busy === `pod-${sel.sector}`} disabled={!free} onClick={() => recordPod(sel, pod)}>
                        {pct(pod)}
                      </Btn>
                    ))}
                  </div>
                ) : (
                  <div className="hint">
                    {sel.assignment ? `Last team searched at ${pct(sel.assignment.pod)} POD. A sector can always be searched again.` : 'No team has searched this sector yet.'}
                  </div>
                )}
              </div>
            ) : (
              <p className="hint" style={{ marginTop: 10 }}>
                Click a sector for its numbers and to assign a team. Click a marker to review it. {pct(data.outside)} of the probability is outside this map
                {data.outside > 0.2 ? ', which is high: consider a wider search area.' : '.'}
              </p>
            )}
            {data.map.basemap && <p className="note-line" style={{ marginTop: 8 }}>Basemap © OpenStreetMap contributors, Protomaps. {data.attribution}</p>}
          </div>
        </section>

        <div className="stack">
          {report && (
            <section className="card">
              <header>
                <h2>Report a sighting or clue</h2>
                <span className="spacer" />
                <div className="seg">
                  {['sighting', 'clue'].map((k) => (
                    <button key={k} aria-pressed={report.kind === k} onClick={() => setReport({ ...report, kind: k })}>
                      {k === 'sighting' ? 'Sighting' : 'Clue'}
                    </button>
                  ))}
                </div>
              </header>
              <div className="body" style={{ display: 'grid', gap: 12 }}>
                <p className="hint">Click the map where it was seen or found, or type the coordinates.</p>
                <div className="row2">
                  <label>
                    Latitude
                    <input type="text" className="mono" value={report.lat} onChange={(e) => setReport({ ...report, lat: e.target.value })} placeholder={coord(data.lkp.lat)} />
                  </label>
                  <label>
                    Longitude
                    <input type="text" className="mono" value={report.lon} onChange={(e) => setReport({ ...report, lon: e.target.value })} placeholder={coord(data.lkp.lon)} />
                  </label>
                </div>
                <label>
                  What was seen or found, and by whom
                  <textarea value={report.note} onChange={(e) => setReport({ ...report, note: e.target.value })} placeholder="Red jacket seen near the creek crossing, reported by Team 2" />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Btn kind="primary" busy={busy === 'report'} disabled={!free || !report.lat || !report.lon || report.note.trim().length < 3} onClick={fileReport}>
                    File report
                  </Btn>
                  <Btn kind="ghost" onClick={() => setReport(null)}>
                    Cancel
                  </Btn>
                </div>
              </div>
            </section>
          )}
          <Review data={data} current={current} position={position} total={queueIds.length} deciding={deciding} onDecide={decide} onStep={step} onHelp={() => setHelp(true)} />
          <NextMove data={data} busy={busy} free={free} onAssign={assign} onHover={setHoverSector} onSelect={setSelSector} />
        </div>
      </div>

      <div className="cols">
        <Sectors data={data} selected={selSector} onSelect={setSelSector} onHover={setHoverSector} />
        <Timeline events={data.events} />
      </div>
      <Detections data={data} selectedId={current?.id} onSelect={setSelId} />

      <div className="footer-row">
        <span>Sightline reports how thoroughly each sector was searched (POD). It never declares an area empty.</span>
        <span className="spacer" />
        {data.simulatedPath && <span>Training data: real aerial test photos on a simulated flight path. No real person is missing.</span>}
      </div>

      {confirmEnd && (
        <Dialog title={training ? 'Reset the training mission?' : 'End this mission?'} onClose={() => setConfirmEnd(false)}>
          <p>
            {training
              ? 'This deletes every issue the training mission created in this project (label sightline-training) and its map. It cannot be undone.'
              : 'Its issues stay in Jira as the record. The map and recommendations are removed, so write the after-action report first.'}
          </p>
          <footer>
            <Btn kind="ghost" onClick={() => setConfirmEnd(false)}>
              Cancel
            </Btn>
            <Btn kind={training ? 'danger' : 'primary'} onClick={endMission}>
              {training ? 'Delete and reset' : 'End mission'}
            </Btn>
          </footer>
        </Dialog>
      )}
      {help && (
        <Dialog title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <div className="keys">
            <kbd>P</kbd>
            <span>Person, or credible lead</span>
            <kbd>N</kbd>
            <span>Not a person, or not credible</span>
            <kbd>U</kbd>
            <span>Unsure</span>
            <kbd>J</kbd>
            <span>Next in the review queue</span>
            <kbd>K</kbd>
            <span>Previous in the review queue</span>
            <kbd>?</kbd>
            <span>Show or hide this list</span>
          </div>
          <p className="hint">Click inside the page first so it has the keyboard.</p>
          <footer>
            <Btn onClick={() => setHelp(false)}>Close</Btn>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
