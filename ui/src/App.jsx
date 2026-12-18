/**
 * Sightline mission control: the Jira project page.
 * Left: the map. Right: what needs a decision now. Below: the full record.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, seedCrop, crop } from './api.js';
import { pct, coord, ago } from './format.js';
import { missionGeoJSON } from './geojson.js';
import { podFromEffort } from '../../src/lib/searchmap.js';
import MapView, { rampCss, useColorMode } from './MapView.jsx';
import Start from './Start.jsx';
import { Btn, Stats, NextMove, Review, Sectors, Detections, Timeline, Goals, Toasts, Dialog, IssueLink, FoundBanner, Scorecard, StrategyCard } from './panels.jsx';
import GeoJsonImport from './GeoJsonImport.jsx';
import WhoCanGo from './WhoCanGo.jsx';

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
  const [sweepStalled, setSweepStalled] = useState(null);
  const [plan, setPlan] = useState(null);
  const [tried, setTried] = useState({ plan: false, todo: false }); // quick start steps the mission itself does not record
  const [briefing, setBriefing] = useState(null); // { sector, text } radio briefing for the selected sector
  const [importDlg, setImportDlg] = useState(null);
  const [exportDlg, setExportDlg] = useState(null);
  const [handover, setHandover] = useState(null);
  const [todo, setTodo] = useState(null); // next-steps list // { hours, data } shift handover // GeoJSON text of the mission for a map tool // { text, result }
  const [foundDlg, setFoundDlg] = useState(null); // open "person found" form: { choice, sector, note }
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
  const asked = useRef(0);
  const applied = useRef(0);
  const apply = useCallback(
    (fresh, explain, order = ++asked.current) => {
      if (order < applied.current) return; // an older answer arrived late: a newer one is already shown
      applied.current = order;
      if (fresh?.queue) seedCrop(fresh.queue.id, fresh.queue.crop);
      if (explain && fresh?.started && prev.current?.started) {
        const before = Object.fromEntries(prev.current.sectors.map((s) => [s.sector, s.poa]));
        const moved = fresh.sectors
          .map((s) => ({ sector: s.sector, from: before[s.sector] ?? s.poa, to: s.poa }))
          .sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from))[0];
        if (moved && Math.abs(moved.to - moved.from) >= 0.0005) {
          const id = Date.now();
          setFlash({ sector: moved.sector, id });
          setTimeout(() => setFlash((f) => (f?.id === id ? null : f)), 1800);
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
      const order = ++asked.current;
      try {
        apply(await call('getMission'), explain, order);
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

  // Stay live: while the page is visible and idle, fetch the mission every 10 seconds, so a change
  // made elsewhere (an approval in Rovo chat, an assignment moved to Done on the board, a teammate's
  // review) shows up here on its own, with the map morphing and a note saying what happened.
  const acting = useRef(false);
  acting.current = !!busy || !!deciding;
  const idle = { get current() { return !acting.current && !releasing.current; } };
  useEffect(() => {
    if (!data?.started) return undefined;
    const t = setInterval(async () => {
      if (document.visibilityState !== 'visible' || !idle.current) return;
      const before = prev.current?.events?.[0]?.at ?? '';
      const order = ++asked.current;
      try {
        const fresh = await call('getMission');
        if (!idle.current) return; // the user acted meanwhile: their own refresh will follow
        const news = (fresh?.events ?? []).filter((e) => e.at > before);
        apply(fresh, news.length > 0, order);
        if (news.length && before) {
          const e = news[0]; // events are newest first
          toast(`Updated from Jira: ${e.what}${news.length > 1 ? ` (and ${news.length - 1} more)` : ''}.`, e.issueKey ? { issueKey: e.issueKey } : undefined);
        }
      } catch {
        // A missed poll is harmless; the next one tries again.
      }
    }, 10000);
    return () => clearInterval(t);
  }, [data?.started, apply, toast]);

  // The server releases drone sweep waves on its own clock: every read of the mission releases any
  // wave that is due. While a sweep is in flight this page only reads a little more often than the
  // 10-second poll, so detections appear as a live flight's would. Closing the page does not stall
  // the sweep; Rovo or a teammate reading the mission moves it on too.
  const sweepStop = useRef(false);
  useEffect(() => {
    if (!data?.started || data.found || data.wavesReleased >= data.totalWaves || releasing.current || sweepStalled) return;
    releasing.current = true;
    sweepStop.current = false;
    (async () => {
      let failures = 0;
      try {
        let done = false;
        while (!done && !sweepStop.current) {
          await new Promise((r) => setTimeout(r, 2200 * (failures + 1)));
          if (sweepStop.current) break;
          const order = ++asked.current;
          try {
            const fresh = await call('getMission');
            failures = 0;
            if (sweepStop.current) break;
            apply(fresh, false, order);
            done = !fresh?.started || !!fresh.found || fresh.wavesReleased >= fresh.totalWaves;
          } catch (e) {
            if (sweepStop.current) break;
            if (++failures >= 3) {
              setSweepStalled(e.message);
              break;
            }
          }
        }
      } finally {
        releasing.current = false;
      }
    })();
  }, [data?.started, data?.found, data?.wavesReleased, data?.totalWaves, apply, sweepStalled]);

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
    setPlan(null);
    setData((cur) => ({
      ...cur,
      detections: cur.detections.map((x) => (x.id === d.id ? { ...x, decision } : x)),
      queueIds: cur.queueIds.filter((id) => id !== d.id),
    }));
    setSelId(nextId);
    try {
      const fresh = await call('decideFromPage', { issueKey: d.issueKey, decision });
      if (mine === seq.current) apply(fresh, true);
      // Training: say at once whether the call matches the dataset label.
      const label = fresh?.detections?.find((x) => x.id === d.id)?.labelledPerson;
      if (label !== undefined && decision !== 'unsure') {
        const right = (decision === 'confirmed') === label;
        toast(
          right
            ? `Training check: ${d.id} is ${label ? 'a labelled person' : 'not labelled as a person'} in the dataset. Your call matches.`
            : label
              ? `Training check: ${d.id} is a labelled person. Dismissing it would have missed them.`
              : `Training check: ${d.id} is not labelled as a person in the dataset, so a team would likely have gone there for nothing.`,
          right ? undefined : { warn: true, issueKey: d.issueKey },
        );
      }
    } catch (e) {
      toast(`${d.id} was not saved: ${e.message}`, { error: true });
      await refresh();
    } finally {
      setDeciding(null);
    }
  };

  // Keyboard: P / N / U answer the current item, J / K move, ? shows the list.
  const keyState = useRef({});
  keyState.current = { current, decide, step, started: data?.started, modal: !!(foundDlg || importDlg || exportDlg || handover || todo || confirmEnd || help), found: !!data?.found };
  useEffect(() => {
    const onKey = (e) => {
      const s = keyState.current;
      if (!s.started || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(input|textarea|select)$/i.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (e.repeat) return; // a held key must not answer several items
      if (k === '?') return setHelp((h) => !h);
      if (s.modal) return; // a dialog is open: keys belong to it
      if (k === 'j') return s.step(1);
      if (k === 'k') return s.step(-1);
      const decision = { p: 'confirmed', n: 'dismissed', u: 'unsure' }[k];
      // Keys answer only items still waiting; changing an earlier answer takes a deliberate click.
      if (decision && s.current?.decision === 'pending') s.decide(s.current, decision);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const assign = (sector) =>
    run(`assign-${sector}`, async () => {
      setPlan(null);
      const a = await call('createAssignment', { sector });
      setSelSector(sector);
      toast(`Team assigned to sector ${a.sector}. Record how thoroughly they searched when they are back:`, { issueKey: a.issueKey });
    }, false);

  const recordPod = (s, pod) =>
    run(`pod-${s.sector}`, async () => {
      setPlan(null);
      await call('completeFromPage', { issueKey: s.assignment.issueKey, pod });
    });

  const makePlan = async (teams) => {
    setBusy('plan');
    try {
      const made = await call('planTeams', { teams });
      if (made.plan.length) {
        setPlan(made);
        setTried((t) => ({ ...t, plan: true }));
      }
      if (made.message) toast(made.message, { error: !made.plan.length });
    } catch (e) {
      toast(e.message, { error: true });
    } finally {
      setBusy(null);
    }
  };

  const assignPlan = async () => {
    const r = await run('assign-plan', () => call('assignPlan', { sectors: plan.plan.map((x) => x.sector) }), false);
    if (r) {
      setPlan(null);
      const skipped = r.skipped?.length ? ` ${r.skipped.length} skipped: ${r.skipped.map((x) => `${x.sector} (${x.reason})`).join('; ')}.` : '';
      toast(`${r.created.length} teams assigned: sectors ${r.created.map((x) => x.sector).join(', ')}.${skipped}`, { error: !r.created.length });
    }
  };

  const openFound = (fromId) => {
    const leads = (data?.detections ?? []).filter((d) => d.decision === 'confirmed');
    setFoundDlg({ choice: (typeof fromId === 'string' && fromId) || leads[0]?.id || 'sector', sector: selSector ?? data.recommendations[0]?.sector ?? data.sectors[0].sector, note: '' });
  };

  const markFound = async () => {
    const f = foundDlg;
    setFoundDlg(null);
    const payload = f.choice === 'sector' ? { sector: f.sector, note: f.note.trim() || undefined } : { detectionId: f.choice, note: f.note.trim() || undefined };
    const r = await run('found', () => call('markFound', payload), false);
    if (r) {
      setReport(null);
      setPlan(null);
    }
  };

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

  const recallTeams = async () => {
    const r = await run('recall', () => call('recallTeams'), false);
    if (r) {
      const n = r.recalled?.length ?? 0;
      toast(n ? `${n} ${n === 1 ? 'team' : 'teams'} recalled: sectors ${r.recalled.map((x) => x.sector).join(', ')}. No search result was recorded for ${n === 1 ? 'it' : 'them'}.` : 'No team was still out.');
    }
  };

  const endMission = async () => {
    const training = data.kind === 'training';
    setConfirmEnd(false);
    sweepStop.current = true;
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
          onSample={() => run('sample', () => call('startSample'), false)}
        />
      </div>
    );
  }

  const training = data.kind === 'training';
  const sweeping = data.totalWaves > 0 && data.wavesReleased < data.totalWaves;
  const free = !busy;
  const sel = selSector ? data.sectors.find((s) => s.sector === selSector) : null;
  const found = data.found ?? null;
  const best = found ? null : data.recommendations[0]?.sector ?? null;
  const leads = detections.filter((d) => d.decision === 'confirmed');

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
              <MissionClock startedAt={data.startedAt} stoppedAt={found?.at} />
            </div>
          </div>
        </div>
        <span className="spacer" />
        {/* One group, so the buttons wrap together; the primary action sits last, on the right. */}
        <div className="actions">
          <Btn kind="ghost" busy={busy === 'reset'} disabled={!free} onClick={() => setConfirmEnd(true)} title={sweeping ? 'Stops the drone sweep and resets' : undefined}>
            {training ? 'Reset mission' : 'End mission'}
          </Btn>
          <Btn
            busy={busy === 'todo'}
            disabled={!free}
            title="What needs doing now, most urgent first"
            onClick={async () => {
              const t = await run('todo', () => call('nextSteps', {}), false);
              if (t?.steps) {
                setTodo(t);
                setTried((x) => ({ ...x, todo: true }));
              }
            }}
          >
            To do
          </Btn>
          <Btn
            busy={busy === 'handover'}
            disabled={!free}
            title="What changed in the last hours, for the next search manager"
            onClick={async () => {
              const h = await run('handover', () => call('handover', { since: 12 }), false);
              if (h?.since) setHandover({ hours: 12, data: h });
            }}
          >
            Handover
          </Btn>
          <Btn onClick={() => setExportDlg(JSON.stringify(missionGeoJSON(data), null, 1))} title="Sectors, POA, POD, assignments and detections as GeoJSON for CalTopo, SARTopo or another map tool">
            Export map
          </Btn>
          {!found && !training && (
            <Btn onClick={() => setImportDlg({ text: '', result: null })} title="Add detections from any detector's output">
              Import detections
            </Btn>
          )}
          {!found && (
            <>
              <Btn busy={busy === 'aar'} disabled={!free} onClick={writeReport}>
                Write after-action report
              </Btn>
              <Btn onClick={() => setReport(report ? null : { kind: 'sighting', lat: '', lon: '', note: '' })}>{report ? 'Cancel report' : 'Report a sighting or clue'}</Btn>
              <Btn kind="success" busy={busy === 'found'} disabled={!free} onClick={openFound}>
                Person found
              </Btn>
            </>
          )}
        </div>
      </div>

      <Toasts items={toasts} dismiss={dismiss} />

      {found && (
        <FoundBanner
          found={found}
          report={data.report}
          busy={busy}
          onReport={writeReport}
          teamsOut={data.sectors.filter((s) => s.assignment && s.assignment.status !== 'searched' && s.assignment.status !== 'recalled').length}
          onRecall={recallTeams}
        />
      )}
      {sweeping && !found && sweepStalled && (
        <div className="sweep" role="alert">
          <div className="grow">
            <b>The drone sweep paused at wave {data.wavesReleased} of {data.totalWaves}.</b> {sweepStalled}
          </div>
          <Btn onClick={() => setSweepStalled(null)}>Resume sweep</Btn>
        </div>
      )}
      {sweeping && !found && !sweepStalled && (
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
      <Goals data={data} wroteReport={wroteReport} planned={tried.plan} askedTodo={tried.todo} />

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
              scanning={sweeping && !found && !sweepStalled}
              plan={plan?.plan}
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
                  {found ? null : !sel.assignment || sel.assignment.status === 'searched' ? (
                    <Btn kind="primary" busy={busy === `assign-${sel.sector}`} disabled={!free} onClick={() => assign(sel.sector)}>
                      {sel.assignment ? 'Search again' : 'Assign a team'}
                    </Btn>
                  ) : (
                    <IssueLink k={sel.assignment.issueKey} />
                  )}
                  <Btn
                    kind="ghost"
                    busy={busy === `brief-${sel.sector}`}
                    disabled={!free}
                    title="A briefing for the team going to this sector, ready to read over the radio"
                    onClick={async () => {
                      const b = await run(`brief-${sel.sector}`, () => call('teamBriefing', { sector: sel.sector }), false);
                      if (b?.radioBriefing) setBriefing({ sector: sel.sector, text: b.radioBriefing });
                    }}
                  >
                    Team briefing
                  </Btn>
                  {!found && (
                    <Btn
                      kind="ghost"
                      busy={busy === `whatif-${sel.sector}`}
                      disabled={!free}
                      title="What the map would do if a team searched this sector at 70% and found nobody. Nothing is recorded."
                      onClick={async () => {
                        const w = await run(`whatif-${sel.sector}`, () => call('whatIf', { sector: sel.sector, pod: 70 }), false);
                        if (w?.searchedSector) setBriefing({ sector: sel.sector, whatIf: w });
                      }}
                    >
                      What if searched?
                    </Btn>
                  )}
                </div>
                {briefing?.sector === sel.sector && (
                  <div className="briefing" role="region" aria-label={`Radio briefing for sector ${sel.sector}`}>
                    {briefing.whatIf ? (
                      <p>
                        <b>If a team searched {sel.sector} at 70% and found nobody</b> (nothing is recorded): {sel.sector} {briefing.whatIf.searchedSector.chancePersonIsHere.replace('->', '→')};{' '}
                        {briefing.whatIf.sectorsThatGainMost.map((g) => `${g.sector} ${g.chancePersonIsHere.replace('->', '→')}`).join(', ')}. Next to search:{' '}
                        {briefing.whatIf.rankingAfter.map((r) => r.sector).join(', ')}
                        {briefing.whatIf.topChanges ? ' (the top pick changes).' : ' (same top pick).'}
                      </p>
                    ) : (
                      <p>{briefing.text}</p>
                    )}
                    <div>
                      {briefing.text && <Btn
                        kind="ghost"
                        onClick={() =>
                          navigator.clipboard?.writeText(briefing.text).then(
                            () => toast('Briefing copied.'),
                            () => toast('Copy is blocked here. Select the text and copy it.'),
                          )
                        }
                      >
                        Copy
                      </Btn>}
                      <Btn kind="ghost" onClick={() => setBriefing(null)}>
                        Close
                      </Btn>
                    </div>
                  </div>
                )}
                {!found && sel.assignment && sel.assignment.status !== 'searched' ? (
                  <div className="podrow">
                    <span>{sel.assignment.returned ? 'Marked done in Jira. How thoroughly did they search:' : 'Team back? How thoroughly did they search:'}</span>
                    {POD_CHOICES.map((pod) => (
                      <Btn key={pod} busy={busy === `pod-${sel.sector}`} disabled={!free} onClick={() => recordPod(sel, pod)}>
                        {pct(pod)}
                      </Btn>
                    ))}
                    <EffortPod onRecord={(pod) => recordPod(sel, pod)} disabled={!free} />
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
                <div className="seg" role="group" aria-label="Kind of report">
                  {['sighting', 'clue'].map((k) => (
                    <button key={k} aria-pressed={report.kind === k} onClick={() => setReport({ ...report, kind: k })}>
                      {k === 'sighting' ? 'Sighting' : 'Clue'}
                    </button>
                  ))}
                </div>
              </header>
              <div className="body" style={{ display: 'grid', gap: 12 }}>
                <p className="hint">Click the map to place it, or type the coordinates.</p>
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
          <Review data={data} current={current} position={position} total={queueIds.length} deciding={deciding} onDecide={decide} onStep={step} onHelp={() => setHelp(true)} onFound={data.found ? null : openFound} />
          <NextMove data={data} busy={busy} free={free} onAssign={assign} onHover={setHoverSector} onSelect={setSelSector} plan={plan} onPlan={makePlan} onAssignPlan={assignPlan} onClearPlan={() => setPlan(null)} />
          <WhoCanGo
            assignmentsKey={`${data.teamsSent ?? ''}|${data.sectors
              .filter((s) => s.assignment)
              .map((s) => `${s.assignment.issueKey}:${s.assignment.status}`)
              .sort()
              .join(',')}`}
          />
          {data.scorecard && <Scorecard score={data.scorecard} onSelect={setSelId} />}
          <StrategyCard />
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
      {todo && (
        <Dialog title="What needs doing now" onClose={() => setTodo(null)}>
          <ol className="todo">
            {todo.steps.map((st, i) => (
              <li key={i} className={`p${st.priority}`}>
                <span>{st.what}</span> {st.issueKey && <IssueLink k={st.issueKey} />}
                {st.sector && (
                  <Btn
                    kind="ghost"
                    onClick={() => {
                      setSelSector(st.sector);
                      setTodo(null);
                    }}
                  >
                    Show {st.sector}
                  </Btn>
                )}
              </li>
            ))}
          </ol>
          <p className="hint">Teams out longer than {todo.overdueAfterHours} h are flagged. The Rovo agent gives the same list and can do each step with your approval.</p>
          <footer>
            <Btn kind="ghost" onClick={() => setTodo(null)}>
              Close
            </Btn>
          </footer>
        </Dialog>
      )}
      {handover && (
        <Dialog title="Shift handover" onClose={() => setHandover(null)}>
          <div className="row-tight">
            <span className="hint">Since</span>
            {[2, 6, 12, 24].map((h) => (
              <Btn
                key={h}
                kind={handover.hours === h ? 'primary' : 'ghost'}
                busy={busy === `handover-${h}`}
                onClick={async () => {
                  const d = await run(`handover-${h}`, () => call('handover', { since: h }), false);
                  if (d?.since) setHandover({ hours: h, data: d });
                }}
              >
                {h} h
              </Btn>
            ))}
          </div>
          {(() => {
            const d = handover.data;
            return (
              <div className="handover">
                <h3>Teams still out ({d.teamsOut.length})</h3>
                {d.teamsOut.length ? (
                  <ul>
                    {d.teamsOut.map((t) => (
                      <li key={t.sector}>
                        Sector {t.sector}, <IssueLink k={t.issueKey} />, sent {ago(t.sentAt)}
                        {t.backAndWaitingForPod ? ' · back, POD needed' : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">None.</p>
                )}
                <h3>Map changes</h3>
                <p className="hint">Chance the searching so far would have found the person: {d.overallChanceFoundBySearchingSoFar.replace('->', '→')}</p>
                {d.mapChanges.length ? (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Sector</th>
                        <th>Chance person is here</th>
                        <th>Searched (POD)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.mapChanges.map((m) => (
                        <tr key={m.sector}>
                          <td>{m.sector}</td>
                          <td>{m.chancePersonIsHere.replace('->', '→')}</td>
                          <td>{m.searchedPod.replace('->', '→')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="hint">No decision or search in this window moved the map.</p>
                )}
                <h3>Waiting</h3>
                <p className="hint">
                  {d.waitingForReview} to review, {d.unsure} unsure.{d.nextRecommendations[0] ? ` Next: ${d.nextRecommendations[0].reason}` : ''}
                </p>
                <h3>What happened ({d.events.length})</h3>
                <ul className="handover-log">
                  {d.events.slice(-30).map((e, i) => (
                    <li key={i}>
                      <span className="hint">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> {e.what} {e.issueKey && <IssueLink k={e.issueKey} />}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })()}
          <footer>
            <Btn kind="ghost" onClick={() => setHandover(null)}>
              Close
            </Btn>
          </footer>
        </Dialog>
      )}
      {exportDlg && (
        <Dialog title="Export the map for a map tool" onClose={() => setExportDlg(null)}>
          <p className="hint">
            GeoJSON of the sectors (POA, POD so far, assignment and issue), the last known point, detections and reports. Import it into CalTopo, SARTopo or
            any GIS tool to see the same numbers next to your team's own map. It is built in this page; nothing is sent anywhere.
          </p>
          <textarea className="import-box" readOnly value={exportDlg} aria-label="Mission GeoJSON" onFocus={(e) => e.target.select()} />
          <footer>
            <Btn kind="ghost" onClick={() => setExportDlg(null)}>
              Close
            </Btn>
            <Btn
              onClick={() => {
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([exportDlg], { type: 'application/geo+json' }));
                a.download = `sightline-${(data.name ?? 'mission').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.geojson`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 5000);
              }}
            >
              Download .geojson
            </Btn>
            <Btn
              kind="primary"
              onClick={() =>
                navigator.clipboard?.writeText(exportDlg).then(
                  () => toast('GeoJSON copied.'),
                  () => toast('Copy is blocked here. Click in the box, select all and copy.'),
                )
              }
            >
              Copy
            </Btn>
          </footer>
        </Dialog>
      )}
      {importDlg && (
        <Dialog title="Import detections" onClose={() => setImportDlg(null)}>
          <p className="hint">
            Paste the output of any person detector: one detection per line as <code>lat, lon, confidence, note</code> (a header row is fine), or a JSON array of
            objects with those fields. Up to 50 at a time. Each becomes a detection issue for a person to review.
          </p>
          <textarea
            className="import-box"
            value={importDlg.text}
            onChange={(e) => setImportDlg({ ...importDlg, text: e.target.value })}
            placeholder={`lat, lon, confidence, note\n${data.lkp.lat.toFixed(5)}, ${data.lkp.lon.toFixed(5)}, 0.82, frame 0412 red jacket`}
            aria-label="Detections to import"
          />
          {importDlg.result && (
            <p className="hint" role="status">
              Created {importDlg.result.created.length}.{' '}
              {importDlg.result.skipped.length > 0 && `Skipped ${importDlg.result.skipped.length}: ${importDlg.result.skipped.slice(0, 4).map((x) => `line ${x.line} ${x.reason}`).join('; ')}${importDlg.result.skipped.length > 4 ? '; …' : ''}.`}
            </p>
          )}
          <GeoJsonImport disabled={!free} onDone={(r) => { refresh(false); toast(r.message); }} />
          <footer>
            <Btn kind="ghost" onClick={() => setImportDlg(null)}>Close</Btn>
            <Btn
              kind="primary"
              busy={busy === 'import'}
              disabled={!free || !importDlg.text.trim()}
              onClick={async () => {
                const r = await run('import', () => call('importDetections', { text: importDlg.text }));
                if (r) {
                  setImportDlg((d) => d && { text: r.skipped.length ? d.text : '', result: r });
                  if (r.created.length) toast(`Imported ${r.created.length} detection${r.created.length > 1 ? 's' : ''} for review.`);
                }
              }}
            >
              Import
            </Btn>
          </footer>
        </Dialog>
      )}
      {foundDlg && (
        <Dialog title="Mark the person found" onClose={() => setFoundDlg(null)}>
          <p>This ends the search: no more teams can be assigned. The time to find and the search effort are recorded for the after-action report.</p>
          <div className="choice">
            {leads.map((d) => (
              <label key={d.id}>
                <input type="radio" name="found" checked={foundDlg.choice === d.id} onChange={() => setFoundDlg({ ...foundDlg, choice: d.id })} />
                <span>
                  At <b>{d.id}</b>, sector {d.sector} ({d.source === 'report' ? 'credible field report' : 'detection reviewed as a person'})
                </span>
              </label>
            ))}
            <label>
              <input type="radio" name="found" checked={foundDlg.choice === 'sector'} onChange={() => setFoundDlg({ ...foundDlg, choice: 'sector' })} />
              <span>{leads.length ? 'Somewhere else, in sector' : 'In sector'}</span>
              <select value={foundDlg.sector} onChange={(e) => setFoundDlg({ ...foundDlg, choice: 'sector', sector: e.target.value })} aria-label="Sector">
                {data.sectors.map((x) => x.sector).sort().map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Note (optional)
            <textarea value={foundDlg.note} onChange={(e) => setFoundDlg({ ...foundDlg, note: e.target.value })} placeholder="Found by Team 2 near the creek, cold but walking" />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setFoundDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="success" onClick={markFound}>
              Mark person found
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

/** Time since the mission started, ticking each second; frozen at the moment the person was found. */
function MissionClock({ startedAt, stoppedAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (stoppedAt) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [stoppedAt]);
  if (!startedAt) return null;
  const end = stoppedAt ? Date.parse(stoppedAt) : now;
  const s = Math.max(0, Math.floor((end - Date.parse(startedAt)) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (v) => String(v).padStart(2, '0');
  return (
    <span className={`clock${stoppedAt ? ' stopped' : ''}`} title={stoppedAt ? 'Time from mission start until the person was found' : 'Time since the mission started'}>
      <i aria-hidden="true" />
      <b className="mono">{h ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`}</b> {stoppedAt ? 'to find' : 'elapsed'}
    </span>
  );
}

/** POD from effort: track spacing and sweep width, Koopman's 1 - exp(-W/S), rounded down to a recordable value. */
function EffortPod({ onRecord, disabled }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState('');
  const [w, setW] = useState('');
  if (!open)
    return (
      <Btn kind="ghost" onClick={() => setOpen(true)} title="Work out POD from track spacing and sweep width">
        From spacing…
      </Btn>
    );
  let r = null;
  try {
    if (s && w) r = podFromEffort({ spacingM: s, sweepWidthM: w });
  } catch {
    r = null;
  }
  return (
    <div className="effort">
      <label>
        Track spacing <input type="number" min="1" value={s} onChange={(e) => setS(e.target.value)} aria-label="Track spacing in metres" /> m
      </label>
      <label>
        Sweep width <input type="number" min="1" value={w} onChange={(e) => setW(e.target.value)} aria-label="Sweep width in metres" /> m
      </label>
      {r && (
        <span>
          POD ≈ {pct(r.pod)}
          {r.recordAs ? (
            <>
              {' '}
              → <Btn disabled={disabled} onClick={() => onRecord(r.recordAs)}>Record {pct(r.recordAs)}</Btn>
            </>
          ) : (
            ' (below 30%)'
          )}
        </span>
      )}
    </div>
  );
}
