/**
 * Sightline mission control: the Jira project page.
 * The workspace: a sidebar holds the mission, the views (Map, Inbox, Teams, Sectors, Activity,
 * Insights) and where the mission stands. One view shows at a time beside it.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { call, seedCrop, crop, subscribeLive } from './api.js';
import { pct, coord, ago, duration, needsNow, mapMovedText, reportInForce } from './format.js';
import { missionGeoJSON } from './geojson.js';
import { podNote } from '../../src/lib/coverage.js';
import { gridBox } from '../../src/lib/coords.js';
import MapView, { rampCss, useColorMode } from './MapView.jsx';
import Start from './Start.jsx';
import Receipt from './Receipt.jsx';
import {
  Btn,
  NeedsNow,
  PodRecorder,
  TeamNamer,
  TaskList,
  Menu,
  Tabs,
  TabPanel,
  NextMove,
  Review,
  Sectors,
  Detections,
  Timeline,
  Goals,
  Folded,
  quickStart,
  readQuickStartHidden,
  writeQuickStartHidden,
  Toasts,
  Dialog,
  IssueLink,
  FoundBanner,
  Scorecard,
  AgentLog,
  StrategyCard,
  TeamsPanel,
  SectorsMini,
} from './panels.jsx';
import GeoJsonImport from './GeoJsonImport.jsx';
import AnalysePhoto from './detect/AnalysePhoto.jsx';
import { WhoCanGoFold, useWhoCanGo } from './WhoCanGo.jsx';
import AskCoordinator from './AskCoordinator.jsx';
import { reducedMotion } from './motion.js';
import {
  applyFocus,
  focusLabel,
  readFocusOn,
  writeFocusOn,
  readLoopShown,
  writeLoopShown,
  FOCUS_PANELS,
  FOCUS_ZONES,
  briefStep,
  briefPanels,
  newlyUnlocked,
  readConsoleChosen,
  writeConsoleChosen,
  readTried,
  writeTried,
} from './focus.js';
import { briefCopy, keepSkipped, decisionInfo } from './format.js';
import { MissionBrief, StatusSentence, StageTrack, MapHelp, Credits, OutcomeStrip, useMissionMinutes } from './Brief.jsx';
import Replay from './Replay.jsx';
import PlanInsights from './PlanInsights.jsx';
import { pushSnapshot, readRing, replayData, writeRing } from './replay.js';

let toastId = 0;

/** At this app width and above (Jira full screen, or the sidebar collapsed) the page is a three-column console. */
const WIDE_MIN = 1100;

/**
 * True while the element is at least `min` pixels wide. Watches the app's own box with a
 * ResizeObserver, not the window: inside Jira the iframe width is what counts.
 */
function useWide(el, min) {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!el) return undefined;
    const check = (w) => setWide(w >= min);
    const measure = () => check(el.getBoundingClientRect().width);
    measure();
    // The iframe resizing also fires the window's resize event: a backup for when the observer is late.
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => check(entries[0].borderBoxSize?.[0]?.inlineSize ?? entries[0].contentRect.width));
    ro?.observe(el);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [el, min]);
  return wide;
}

/**
 * The dock beside the map shows one group of panels at a time. Anything that sends the user to a
 * control first brings that control's group to the front, so nothing is scrolled to while hidden.
 */
let dockShow = null;
const revealDock = (el) => {
  const panel = el?.closest?.('[data-dock]');
  if (panel?.hidden && dockShow) dockShow(panel.dataset.dock);
};

/** Scroll a part of the page into view and give it the keyboard. */
const jumpTo = (id) => {
  const el = document.getElementById(id);
  if (!el) return;
  revealDock(el);
  el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
};

/**
 * Take the user to a control and make it obvious for a moment: scroll it to the middle, give it (or the
 * first enabled button inside it) the keyboard, and pulse an outline for about two seconds. Returns
 * false when the element is missing or not rendered, so the caller can try a fallback.
 */
const spotlight = (el) => {
  revealDock(el);
  if (!el || !el.getClientRects().length) return false;
  el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
  const target = el.matches('button, a, input, select, textarea, [tabindex]') ? el : el.querySelector('button:not(:disabled)') ?? el;
  if (target === el && !el.matches('button, a, input, select, textarea, [tabindex]')) el.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  el.classList.remove('qs-spot');
  void el.offsetWidth; // restart the pulse if it is already running
  el.classList.add('qs-spot');
  setTimeout(() => el.classList.remove('qs-spot'), 2200);
  return true;
};

/** Where each quick start step's control is, then a fallback if that control is not on the page. */
const QS_FALLBACK = { review: 'review-card', assign: 'next-move', pod: 'map-card', plan: 'next-move', ask: 'todo', found: 'found', report: 'more' };

const NAV_ICONS = {
  map: 'M1.5 4.2 5.7 2.5l4.6 1.7 4.2-1.7v9.3l-4.2 1.7-4.6-1.7-4.2 1.7zM5.7 2.5v9.3M10.3 4.2v9.3',
  inbox: 'M2 9.5 3.6 3.2h8.8L14 9.5v3.3H2zM2 9.5h3.6l.8 1.6h3.2l.8-1.6H14',
  teams: 'M6 7.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM1.8 13.2c.3-2.2 2-3.6 4.2-3.6s3.9 1.4 4.2 3.6M10.6 7.2a2.1 2.1 0 1 0 0-4.2M11.9 9.8c1.3.4 2.1 1.5 2.3 3.2',
  sectors: 'M2.5 2.5h11v11h-11zM2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11',
  activity: 'M1.5 8.5h3l2-5 3 9 2-4h3',
  insights: 'M2.5 13.5v-4M6.2 13.5v-8M9.8 13.5v-6M13.5 13.5v-11',
};
const NavIcon = ({ k }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={NAV_ICONS[k]} />
  </svg>
);

// An S drawn as a trail that ends at the person.
const Logo = () => (
  <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
    <rect width="30" height="30" rx="7" fill="var(--brand)" />
    <path d="M6.7 22.9H18.3a3.95 3.95 0 0 0 0-7.9h-6.6a3.95 3.95 0 0 1 0-7.9h3.5" fill="none" stroke="var(--on-brand)" strokeWidth="3.6" strokeLinecap="round" />
    <circle cx="22.3" cy="7.1" r="3" fill="var(--on-brand)" />
  </svg>
);

const GRID_HINT = 'Decimal degrees. Or enter a whole position here: UTM (10U 503712 5469345), MGRS / USNG (10U EV 0371 6934), or "lat, lon". It is converted when you paste it or leave the box.';

export default function App() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [busy, setBusy] = useState(null);
  const [deciding, setDeciding] = useState(null);
  const [layer, setLayer] = useState('probability');
  const [liveOn, setLiveOn] = useState(false); // live updates subscribed (else the 10 second poll alone)
  const [ringMode, setRingMode] = useState('distance'); // rings round the last known point: metres or walking time
  const [reviewAfterFound, setReviewAfterFound] = useState(false);
  const [reach, setReach] = useState(null); // the walked-since-last-seen outline: { minutes, share, drawn }
  const [walkReady, setWalkReady] = useState(null); // walking minutes to each map cell, once the terrain is loaded
  const [selSector, setSelSector] = useState(null);
  const [hoverSector, setHoverSector] = useState(null);
  const [selId, setSelId] = useState(null);
  const [flash, setFlash] = useState(null);
  const [report, setReport] = useState(null); // open report form: { kind, lat, lon, note }
  const [confirmEnd, setConfirmEnd] = useState(false);
  // Single-key shortcuts (P, N, U, J, K) can be turned off, for people who use speech input (WCAG 2.1.4).
  const [keysOn, setKeysOn] = useState(() => {
    try {
      return window.localStorage.getItem('sightline-keys') !== 'off';
    } catch {
      return true;
    }
  });
  const setKeys = (on) => {
    setKeysOn(on);
    try {
      window.localStorage.setItem('sightline-keys', on ? 'on' : 'off');
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
  };
  const [confirmReopen, setConfirmReopen] = useState(false);
  // Dialogs for a search that changes hands or stops: { reason }, { people, to, note }, { sector, issueKey, reason }.
  const [suspendDlg, setSuspendDlg] = useState(null);
  const [taskDlg, setTaskDlg] = useState(null);
  const [handDlg, setHandDlg] = useState(null);
  const [recallDlg, setRecallDlg] = useState(null);
  const [periodDlg, setPeriodDlg] = useState(null); // a new operational period: { objectives }
  const [noteDlg, setNoteDlg] = useState(null); // a free-text log entry: { text }
  const [briefDlg, setBriefDlg] = useState(null); // subject, hazards, radio for every team briefing
  const [lkpDlg, setLkpDlg] = useState(null); // move the last known point: { lat, lon, reason }
  const [help, setHelp] = useState(false);
  const [wroteReport, setWroteReport] = useState(false);
  const [sweepStalled, setSweepStalled] = useState(null);
  const [plan, setPlan] = useState(null);
  const [shift, setShift] = useState(null); // the result of Plan the shift (shiftPlan), or null
  const [tried, setTried] = useState({ plan: false, todo: false }); // quick start steps the mission itself does not record
  const [briefing, setBriefing] = useState(null); // { sector, text } radio briefing for the selected sector
  const [importDlg, setImportDlg] = useState(null);
  const [photoDlg, setPhotoDlg] = useState(false); // "Analyse a photo" in a dialog (live mission, guided view)
  const [exportDlg, setExportDlg] = useState(null);
  // Starting chances from the planners' consensus (real missions): { planners: [{ planner, scores }], error }
  const [consensusDlg, setConsensusDlg] = useState(null);
  const [handover, setHandover] = useState(null);
  const [todo, setTodo] = useState(null); // next-steps list // { hours, data } shift handover // GeoJSON text of the mission for a map tool // { text, result }
  const [foundDlg, setFoundDlg] = useState(null); // open "person found" form: { choice, sector, note }
  const [callout, setCallout] = useState(null); // { id, sector, pod, poa, next }: a team result just recorded
  const [moreOpen, setMoreOpen] = useState(false); // the More menu in the top bar
  const [insightsTab, setInsightsTab] = useState(null); // 'score' | 'strategy' | 'agent'; null = the default for the mission
  const [recordTab, setRecordTab] = useState(null); // Mission record: 'sectors' | 'detections' | 'log'; null = the layout's default
  const [detFilter, setDetFilter] = useState('all'); // filter in Mission record > Detections and reports
  // While the quick start leads, secondary panels start folded so the first screen stays calm.
  const [qsHidden, setQsHidden] = useState(readQuickStartHidden);
  // Focus mode: while the quick start leads, dim the panels the current step does not need (focus.js).
  const [focusOn, setFocusOn] = useState(readFocusOn);
  const [recordAll, setRecordAll] = useState(false); // Mission record: show every tab while the quick start leads
  const [insightsOpen, setInsightsOpen] = useState(false); // Insights unfolded while the quick start leads
  const [openPlan, setOpenPlan] = useState(0); // bumped to open Plan several teams from the quick start
  // Mission Brief (focus.js): the calm first screen while the quick start leads, unless this browser chose Full console.
  const [consoleChosen, setConsoleChosen] = useState(readConsoleChosen);
  const [reviewing, setReviewing] = useState(false); // "Start reviewing" pressed: the Review card joins the brief
  const [briefRevealed, setBriefRevealed] = useState([]); // panels opened from the brief (a status figure, a step)
  const [reviewFx, setReviewFx] = useState(null); // { id, sector, decision, report, stamp }: the answer just given, for the leaving card
  const shownBefore = useRef(null); // the brief's panels on the last render, to mark the new ones
  const minutes = useMissionMinutes(data?.startedAt, data?.found);
  // Replay of this session (replay.js): a snapshot of the map each time it changes while this tab is open.
  const [ring, setRing] = useState(readRing);
  const [replayAt, setReplayAt] = useState(null); // index into ring.items while scrubbing; null = live
  // What belongs to one mission is dropped when that mission ends or another starts, so a new mission
  // never opens with the last one's plan, callout or quick start ticks.
  const missionId = data?.started ? (data.startedAt ?? '') : null;
  const missionSeen = useRef(null);
  useEffect(() => {
    if (missionSeen.current !== null && missionSeen.current !== missionId) {
      setWroteReport(false);
      setPlan(null);
      setShift(null);
      setCallout(null);
      setBriefing(null);
      setSelSector(null);
      setSelId(null);
      setReplayAt(null);
      setReviewAfterFound(false);
      setReviewing(false);
      setBriefRevealed([]);
    }
    if (missionSeen.current !== missionId) setTried(readTried(missionId));
    missionSeen.current = missionId;
  }, [missionId]);
  // A briefing or what-if on show quotes the map's figures: put it away once they have moved.
  const mapFigures = (data?.sectors ?? []).map((s) => `${s.poa}:${s.coverage}`).join();
  useEffect(() => setBriefing(null), [mapFigures]);
  const markTried = (step) => {
    setTried((t) => ({ ...t, [step]: true }));
    writeTried(missionId, step);
  };
  useEffect(() => {
    if (!data?.started || !data.map?.p) return;
    setRing((r) => {
      const next = pushSnapshot(r, data, { missionId: data.startedAt ?? '' });
      if (next !== r) writeRing(next);
      return next;
    });
  }, [data]);
  const onJumpRef = useRef(null); // the latest onJump, for a jump that waits one render for its panel
  const releasing = useRef(false);
  const prev = useRef(null);
  const seq = useRef(0);
  const mode = useColorMode();
  const [rootEl, setRootEl] = useState(null);
  const wideBox = useWide(rootEl, WIDE_MIN);
  const [dockTab, setDockTab] = useState('map'); // which group of panels the dock shows
  const reportOpen = !!report;
  useEffect(() => {
    if (reportOpen) setDockTab('map'); // the report form is in the Now group
  }, [reportOpen]);
  useEffect(() => {
    dockShow = (k) => flushSync(() => setDockTab(k));
    return () => {
      dockShow = null;
    };
  }, []);
  // Who can go: one shared list for the status strip (people with no open assignment) and the Who can go fold. The key
  // changes with the assignments, so counts reload by themselves.
  const whoKey = data?.started
    ? `${data.teamsSent ?? ''}|${data.sectors
        .filter((s) => s.assignment)
        .map((s) => `${s.assignment.issueKey}:${s.assignment.status}`)
        .sort()
        .join(',')}`
    : '';
  const who = useWhoCanGo(whoKey, !!data?.started);
  const peopleFree = who.data ? who.data.people.filter((p) => p.openAssignments === 0).length : null;

  const toast = useCallback((text, opts = {}) => {
    const id = ++toastId;
    setToasts((t) => [...t.slice(-2), { id, text, ...opts }]);
    // A toast that carries an issue link stays long enough to reach it.
    if (!opts.error) setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), opts.issueKey ? 20000 : 7000);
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
          toast(mapMovedText(moved.sector, moved.from, moved.to));
        }
      }
      // A team's result was just recorded (here, in Rovo or by a field comment): say next to the
      // recommendation what that search did to the map. It stays until the next move, so the buttons
      // under it do not shift while someone reaches for them.
      if (fresh?.started && prev.current?.started && !fresh.found) {
        const was = Object.fromEntries(prev.current.sectors.map((s) => [s.sector, s.assignment]));
        // The last callout has had its say once the advice in it is out of date.
        setCallout((c) => (c && c.next !== (fresh.recommendations?.[0]?.sector ?? null) ? null : c));
        const done = fresh.sectors.find((s) => s.assignment?.status === 'searched' && (was[s.sector]?.status !== 'searched' || was[s.sector]?.issueKey !== s.assignment.issueKey));
        if (done) {
          const id = Date.now();
          setCallout({ id, sector: done.sector, pod: done.assignment.pod, poa: done.poa, next: fresh.recommendations?.[0]?.sector ?? null });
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
  const lastPoll = useRef(0);
  const pollOnce = useRef(null);
  pollOnce.current = async () => {
    if (!idle.current) return;
    lastPoll.current = Date.now();
    const order = ++asked.current;
    try {
      const fresh = await call('getMission');
      if (!idle.current) return; // the user acted meanwhile: their own refresh will follow
      if (order < applied.current) return; // a later read is already shown, and has said what is new
      // Compared with what is on screen now, not when this read began: two reads can overlap, and the
      // first to land has already announced the change.
      const before = prev.current?.events?.[0]?.at ?? '';
      const news = (fresh?.events ?? []).filter((e) => e.at > before);
      apply(fresh, news.length > 0, order);
      if (news.length && before) {
        const e = news[0]; // events are newest first
        toast(`Updated from Jira: ${e.what.replace(/\.+$/, '')}${news.length > 1 ? ` (and ${news.length - 1} more)` : ''}.`, e.issueKey ? { issueKey: e.issueKey } : undefined);
      }
    } catch {
      // A missed poll is harmless; the next one tries again.
    }
  };
  useEffect(() => {
    if (!data?.started) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') pollOnce.current();
    }, 10000);
    // Coming back to the page (from Rovo chat, the board or another tab) reads the mission at once, so
    // a write approved elsewhere shows without waiting for the next poll.
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastPoll.current > 1500) pollOnce.current();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [data?.started]);

  // Live updates: the backend says when the mission changed (a teammate's click, an approval in Rovo
  // chat, a team marked back on the board), and the page reads it again at once. The poll above
  // stays as the fallback. The token is renewed a minute before it runs out.
  useEffect(() => {
    if (!data?.started) return undefined;
    let live = true;
    let sub = null;
    let renew = null;
    let soon = null;
    let said = false; // the subscribe result is reported to the server log once
    const onChange = () => {
      clearTimeout(soon);
      soon = setTimeout(() => document.visibilityState === 'visible' && pollOnce.current(), 250);
    };
    const connect = async () => {
      try {
        const next = await subscribeLive(onChange);
        sub?.unsubscribe();
        if (!live) return next.unsubscribe();
        sub = next;
        setLiveOn(true);
        if (!said) call('liveState', { ok: true }).catch(() => {});
        said = true;
        const ms = next.expiresAt ? next.expiresAt * 1000 - Date.now() - 60000 : 10 * 60000;
        renew = setTimeout(connect, Math.max(30000, Math.min(ms, 30 * 60000)));
      } catch (e) {
        console.warn(`Live updates off, polling instead: ${e?.message ?? e}`);
        setLiveOn(false);
        if (!said) call('liveState', { ok: false, error: String(e?.message ?? e) }).catch(() => {});
        said = true;
        if (live) renew = setTimeout(connect, 5 * 60000);
      }
      return undefined;
    };
    connect();
    return () => {
      live = false;
      clearTimeout(renew);
      clearTimeout(soon);
      sub?.unsubscribe();
    };
  }, [data?.started]);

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
    // Show the answer land: the card leaves with its answer, and its sector on the map flashes (blue as
    // the chance drains for Not a person, orange as it brightens for a lead). The numbers follow from the server.
    const stamp = Date.now();
    setReviewFx({ id: d.id, sector: d.sector, decision, report: d.source === 'report', stamp });
    setTimeout(() => setReviewFx((f) => (f?.stamp === stamp ? null : f)), 2600);
    setFlash({ sector: d.sector, id: stamp, kind: decision === 'confirmed' ? 'lead' : decision === 'dismissed' ? 'drain' : 'unsure' });
    setTimeout(() => setFlash((f) => (f?.id === stamp ? null : f)), 1800);
    setPlan(null);
    setShift(null);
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
      const answered = fresh?.detections?.find((x) => x.id === d.id);
      const label = answered?.labelledPerson;
      if (answered?.labelInDoubt && decision !== 'unsure') {
        toast(`Training check: ${d.id} has no person label in the dataset, but the photo may show one, so it is not scored.`);
      }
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
  keyState.current = { current, decide, step, started: data?.started, modal: !!(confirmReopen || foundDlg || importDlg || exportDlg || consensusDlg || handover || todo || confirmEnd || help || moreOpen || photoDlg), found: !!data?.found, reviewHidden: keyState.current?.reviewHidden ?? false };
  useEffect(() => {
    const onKey = (e) => {
      const s = keyState.current;
      if (!s.started || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(input|textarea|select)$/i.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (e.repeat) return; // a held key must not answer several items
      if (k === '?') return setHelp((h) => !h);
      if (s.modal) return; // a dialog is open: keys belong to it
      if (s.keysOff) return; // turned off in the shortcuts dialog
      if (document.getElementById('review-card')?.closest('[data-dock]')?.hidden) return; // the dock is showing another group: never answer an item out of sight
      if (s.reviewHidden) return; // the brief has not shown the Review card yet: never answer an item out of sight
      if (k === 'j') return s.step(1);
      if (k === 'k') return s.step(-1);
      const decision = { p: 'confirmed', n: 'dismissed', u: 'unsure' }[k];
      // Keys answer only items still waiting; changing an earlier answer takes a deliberate click.
      if (decision && s.current?.decision === 'pending') s.decide(s.current, decision);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Focus mode. The render below fills focusNow (the step to focus, or null) after the early returns, so
  // these hooks stay above them; every render starts from null so a page without the console has no marks.
  const focusNow = useRef(null);
  focusNow.current = null;
  const revealed = useRef(new Set()); // panels the user opened by clicking or tabbing into them, for this step
  const focusGo = useRef(null);
  const qsWas = useRef(null);
  useLayoutEffect(() => {
    const f = focusNow.current;
    const go = f?.go ?? null;
    if (go !== focusGo.current) revealed.current = new Set();
    focusGo.current = go;
    applyFocus(go, f?.label, revealed.current);
  });
  useEffect(() => {
    const now = focusNow.current?.qs ?? null;
    const was = qsWas.current;
    qsWas.current = now;
    // The quick start just finished here: Focus mode has nothing left to point at, so say so once.
    if (was?.active && now && !now.active && now.finished && !readLoopShown()) {
      writeLoopShown();
      toast("You've seen the core loop: review, assign, record a search result, plan, mark found, report. The guide is finished and every panel is open.");
    }
  });
  // Mission Brief: a panel that just joined the brief gets a short "New" mark (data-unlocked, removed
  // after 2.6 s). Filled by the render below like focusNow; null when the brief is not showing.
  const briefNow = useRef(null);
  briefNow.current = null;
  useEffect(() => {
    const now = briefNow.current;
    const fresh = now ? newlyUnlocked(shownBefore.current, now) : [];
    shownBefore.current = now;
    for (const id of fresh) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.setAttribute('data-unlocked', 'New');
      setTimeout(() => el.removeAttribute('data-unlocked'), 2600);
    }
  });

  /** A click or Tab into a dimmed panel reveals it (the click itself still does its job). */
  const onReveal = (e) => {
    const el = e.target?.closest?.('[data-focus="dim"]');
    if (!el) return;
    if (el.id) revealed.current.add(el.id);
    el.removeAttribute('data-focus');
  };

  const assign = (sector) =>
    data?.suspended
      ? toast('The search is suspended. Resume it to send a team.', { error: true })
      : run(`assign-${sector}`, async () => {
      setPlan(null);
      setShift(null);
      setCallout(null);
      const a = await call('createAssignment', { sector });
      setSelSector(sector);
      toast(`Team assigned to sector ${a.sector}. Record how thoroughly they searched when they are back:`, { issueKey: a.issueKey });
    }, false);

  /**
   * Record a returned team's result. `pod` is the team's estimate (or null for effort only); `eff`
   * ({ spacingM, sweepWidthM }) adds the coverage cross-check, and the map then uses the lower POD.
   */
  const recordPod = (s, pod, eff = null, debrief = null, track = null) =>
    run(`pod-${s.sector}`, async () => {
      setPlan(null);
      setShift(null);
      // debrief: the team's optional ICS 204 debrief (completed false, clues, notCovered), or null.
      // track: the team's GPS track ({ text, sweepWidthM }); the map is credited cell by cell along it.
      const body = track ? { trackText: track.text, sweepWidthM: track.sweepWidthM } : { ...(pod != null ? { pod } : {}), ...(eff ?? {}) };
      await call('completeFromPage', { issueKey: s.assignment.issueKey, ...body, ...(debrief ?? {}) });
    });

  /** The full to-do list from the server (it also flags teams out longer than expected). */
  const openTodo = async () => {
    const t = await run('todo', () => call('nextSteps', {}), false);
    if (t?.steps) {
      setTodo(t);
      markTried('todo');
    }
  };

  const openHandover = async () => {
    const h = await run('handover', () => call('handover', { since: 12 }), false);
    if (h?.since) setHandover({ hours: 12, data: h });
  };

  // opts: optional { teamNotes, hoursAvailable } from the Team sizes and Hours fields (the agent's inputs).
  const makePlan = async (teams, opts = {}) => {
    setBusy('plan');
    try {
      const made = await call('planTeams', { teams, ...opts });
      if (made.plan.length) {
        setPlan(made);
        setShift(null); // one plan on show at a time
        markTried('plan');
      }
      const note = [made.teamsNote, made.message].filter(Boolean).join(' ');
      if (note) toast(note, { error: !made.plan.length });
    } catch (e) {
      toast(e.message, { error: true });
    } finally {
      setBusy(null);
    }
  };

  const assignSectors = async (sectors, label, clear) => {
    const r = await run(label, () => call('assignPlan', { sectors }), false);
    if (r) {
      clear();
      const skipped = r.skipped?.length ? ` ${r.skipped.length} skipped: ${r.skipped.map((x) => `${x.sector} (${x.reason})`).join('; ')}.` : '';
      toast(`${r.created.length} teams assigned: sectors ${r.created.map((x) => x.sector).join(', ')}.${skipped}`, { error: !r.created.length });
    }
  };
  const assignPlan = () => assignSectors(plan.plan.map((x) => x.sector), 'assign-plan', () => setPlan(null));

  /** Plan the shift: the same read as the agent's plan-shift action. Writes nothing. */
  const makeShift = async (teams, opts = {}) => {
    setBusy('shift');
    try {
      const made = await call('shiftPlan', { teams, ...opts });
      if (made?.started === false) toast(made.message, { error: true });
      else {
        setShift(made);
        setPlan(null); // one plan on show at a time
        markTried('plan');
        if (made.message) toast(made.message, { error: !made.plan?.length });
      }
    } catch (e) {
      toast(e.message, { error: true });
    } finally {
      setBusy(null);
    }
  };
  const assignShift = () => assignSectors(shift.writesToApprove.map((w) => w.inputs.sector), 'assign-shift', () => setShift(null));

  /** Training: the team radioed that it reached a confirmed person. One click marks the person found. */
  const radioFound = async () => {
    const r = data?.radio;
    if (!r) return;
    const done = await run('found', () => call('markFound', { detectionId: r.detectionId, note: `The team in ${r.sector} radioed that it reached the person (training radio call).` }), false);
    if (done) {
      setReport(null);
      setPlan(null);
      setShift(null);
    }
  };

  // A find recorded elsewhere (another person, Rovo, the board) reaches this page by a refresh: close
  // the forms and overlays the server would now refuse.
  const foundAt = data?.found?.at ?? null;
  useEffect(() => {
    if (!foundAt) return;
    setReport(null);
    setPlan(null);
    setShift(null);
    setImportDlg(null);
    setConsensusDlg(null);
  }, [foundAt]);

  const openFound = (fromId) => {
    const leads = (data?.detections ?? []).filter((d) => d.decision === 'confirmed');
    setFoundDlg({ choice: (typeof fromId === 'string' && fromId) || leads[0]?.id || 'sector', sector: selSector ?? data.recommendations[0]?.sector ?? data.sectors[0].sector, note: '', lat: '', lon: '', condition: '' });
  };

  const markFound = async () => {
    const f = foundDlg;
    setFoundDlg(null);
    const extra = { note: f.note.trim() || undefined, lat: f.lat.trim() || undefined, lon: f.lon.trim() || undefined, condition: f.condition || undefined };
    const payload = f.choice === 'sector' ? { sector: f.sector, ...extra } : { detectionId: f.choice, ...extra };
    const r = await run('found', () => call('markFound', payload), false);
    if (r) {
      setReport(null);
      setPlan(null);
      setShift(null);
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
    const r = await run('aar', () => call('createAfterActionReport', { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }), false);
    if (r) {
      setWroteReport(true);
      toast('After-action report written:', { issueKey: r.issueKey });
    }
  };

  const recallTeams = async () => {
    const r = await run('recall', () => call('recallTeams'), false);
    if (r) {
      const n = r.recalled?.length ?? 0;
      const t = r.tasksEnded?.length ?? 0;
      const ended = t ? ` ${t} route or containment ${t === 1 ? 'task' : 'tasks'} ended: ${r.tasksEnded.map((x) => x.id).join(', ')}.` : '';
      toast((n ? `${n} ${n === 1 ? 'team' : 'teams'} recalled: sectors ${r.recalled.map((x) => x.sector).join(', ')}. No search result was recorded for ${n === 1 ? 'it' : 'them'}.` : t ? 'No sector team was still out.' : 'No team was still out.') + ended);
    }
  };

  const saveTeam = async (s, name, type) => {
    const r = await run(`team-${s.sector}`, () => call('setTeam', { issueKey: s.assignment.issueKey, name, type: type || undefined }), false);
    if (r) toast(`Team for ${s.sector} saved: ${name}.`);
  };
  const addTeam = async (s, name, type) => {
    const r = await run(`team-${s.sector}`, () => call('setTeam', { issueKey: s.assignment.issueKey, name, type: type || undefined, add: true }), false);
    if (r) toast(`${name} added to ${s.sector}. Record one combined result for the sector when the teams are back.`);
    return !!r;
  };
  const removeTeam = async (s, name) => {
    const r = await run(`team-${s.sector}`, () => call('setTeam', { issueKey: s.assignment.issueKey, name, remove: true }), false);
    if (r) toast(`${name} taken off ${s.sector}.`);
  };
  const moveLkp = async () => {
    const { lat, lon, reason, recentre } = lkpDlg;
    const r = await run('lkp', () => call('moveLastKnownPoint', { lat, lon, reason, recentre: recentre !== false }), false);
    if (r) {
      setLkpDlg(null);
      const mv = r.lkpMove;
      toast(mv?.withdrawn ? mv.notes.join(' ') : mv?.recentred === false ? `Last known point recorded. ${mv.notes.join(' ')}` : mv ? `Last known point moved ${mv.movedM >= 1000 ? `${(mv.movedM / 1000).toFixed(1)} km` : `${mv.movedM} m`} ${mv.bearing}. ${mv.notes.join(' ')}` : 'Last known point moved.');
    }
  };
  const openBrief = () => setBriefDlg({ subject: data.briefing?.subject ?? '', hazards: data.briefing?.hazards ?? '', radio: data.briefing?.radio ?? '', checkInMin: String(data.checkInMin ?? 30) });
  const savePeriod = async () => {
    const r = await run('period', () => call('startPeriod', { objectives: periodDlg.objectives }), false);
    if (r) {
      setPeriodDlg(null);
      toast(`Operational period ${r.period?.n ?? ''} started. It goes on every assignment and task issued from now on.`);
    }
  };
  const saveNote = async () => {
    const r = await run('note', () => call('addLogNote', { text: noteDlg.text }), false);
    if (r) {
      setNoteDlg(null);
      toast('Log entry added. It is in the decision log and goes into the after-action report.');
    }
  };
  const logContact = async (ref) => {
    const r = await run(`contact-${ref}`, () => call('recordContact', { ref }), false);
    if (r) toast(`Check-in logged for ${/^T-/.test(ref) ? `task ${ref}` : `the team in ${ref}`}. Their clock starts again.`);
  };
  const saveBrief = async () => {
    const r = await run('brief', () => call('setBriefing', briefDlg), false);
    if (r) {
      setBriefDlg(null);
      toast('Briefing notes saved. They go on every assignment and task issued from now on.');
    }
  };
  const addTask = async () => {
    const t = taskDlg;
    const r = await run('task', () => call('createTask', { kind: t.kind, what: t.what.trim(), team: t.team.trim() || undefined }), false);
    if (r) {
      setTaskDlg(null);
      toast(`${r.newTask?.id ?? 'Task'} started. It is tracked here and in the log; it gives no search credit on the map.`, r.newTask?.issueKey ? { issueKey: r.newTask.issueKey } : undefined);
    }
  };
  const endTask = async () => {
    const t = taskDlg;
    const r = await run(`task-${t.end}`, () => call('closeTask', { id: t.end, result: t.result.trim() || undefined }), false);
    if (r) {
      setTaskDlg(null);
      toast(`Task ${t.end} ended.`);
    }
  };
  const suspendSearch = async () => {
    const reason = suspendDlg.reason;
    const r = await run('suspend', () => call('suspendSearch', { reason }), false);
    if (r) {
      setSuspendDlg(null);
      toast('Search suspended. No team can be sent until it is resumed; the map and every record are kept.');
    }
  };
  const resumeSearch = async () => {
    const r = await run('resume', () => call('resumeSearch'), false);
    if (r) toast('Search resumed. Teams can be sent again.');
  };
  const openHandOver = async () => {
    setHandDlg({ people: null, to: '', note: '' });
    try {
      const r = await call('availableSearchers');
      const others = (r?.people ?? []).filter((p) => p.accountId !== data.lead);
      setHandDlg((d) => d && { ...d, people: others, note: others.length ? '' : 'Nobody else on this project can take over yet. Add a teammate to this Jira project with permission to create and edit issues, then open this again.' });
    } catch (e) {
      setHandDlg((d) => d && { ...d, people: [], note: e.message });
    }
  };
  const handOver = async () => {
    const to = handDlg.to;
    const name = handDlg.people?.find((p) => p.accountId === to)?.name ?? 'the next search manager';
    const r = await run('handover', () => call('handOverMission', { to }), false);
    if (r) {
      setHandDlg(null);
      toast(`Mission handed to ${name}. Only they can now suspend or end it, or withdraw a find.`);
    }
  };
  const recallTeam = async () => {
    const { issueKey, sector, reason } = recallDlg;
    const r = await run(`pod-${sector}`, () => call('recallTeam', { issueKey, reason }), false);
    if (r) {
      setRecallDlg(null);
      toast(`Team for ${sector} recalled. No search result was recorded; the sector can be assigned again.`);
    }
  };

  const reopenSearch = async () => {
    setConfirmReopen(false);
    const r = await run('reopen', () => call('reopenSearch'), false);
    if (r) toast('Find withdrawn. The search is open again; teams recalled after it can be sent again.');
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
      const kept = r.keptUnrecognised ? ` ${r.keptUnrecognised} other ${r.keptUnrecognised === 1 ? 'issue' : 'issues'} with the training label, not created by this mission, ${r.keptUnrecognised === 1 ? 'was' : 'were'} left alone.` : '';
      toast(training ? `Training mission reset: ${r.deleted} issues deleted.${failed}${kept}` : 'Mission ended. Its issues are kept as the record.', { error: nFailed > 0 });
    }
  };

  const dismiss = (id) => setToasts((t) => t.filter((x) => x.id !== id));
  // The snapshot shown while scrubbing, when it fits this mission's grid; otherwise the live map.
  const replaySnap = replayAt != null && ring?.items?.[replayAt]?.cells?.length === data?.map?.p?.length ? ring.items[replayAt] : null;
  const mapData = useMemo(() => replayData(data, replaySnap), [data, replaySnap]);

  if (!data && !loadError) {
    // Shaped like the page that is coming: header, status line, quick start, then map and rail.
    return (
      <div className="page" ref={setRootEl} aria-busy="true" aria-label="Loading the mission">
        <div className="sk-top">
          <div className="skeleton" style={{ width: 30, height: 30 }} />
          <div className="sk-lines">
            <div className="skeleton" style={{ width: 260, height: 20 }} />
            <div className="skeleton" style={{ width: 420, height: 14 }} />
          </div>
          <span className="spacer" />
          <div className="skeleton" style={{ width: 300, height: 32 }} />
        </div>
        <div className="skeleton" style={{ height: 36 }} />
        <div className="cols main">
          <div className="skeleton sk-map" />
          <div className="stack">
            <div className="skeleton" style={{ height: 130 }} />
            <div className="skeleton" style={{ height: 220 }} />
            <div className="skeleton" style={{ height: 160 }} />
          </div>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page" ref={setRootEl}>
        <section className="card load-error" role="alert">
          <div className="body">
            <h2>Couldn’t load the mission</h2>
            <p className="hint">{loadError}</p>
            <div>
              <Btn kind="primary" onClick={() => refresh()}>
                Try again
              </Btn>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (!data.started) {
    return (
      <div className="page" ref={setRootEl}>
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
          onLive={(form) =>
            run('live', () => call('startLive', form), false).then((r) => {
              // Segments from CalTopo or SARTopo: say how many became sectors, and what was left out or renamed.
              if (r?.segments) toast([`${r.segments} segments imported as sectors.`, ...(r.segmentNotes ?? [])].join(' '));
            })
          }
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

  const teamsOutCount = data.sectors.filter((s) => s.assignment && s.assignment.status !== 'searched' && s.assignment.status !== 'recalled').length;
  const queue = needsNow(data, 3, Date.now()); // re-read on every render; the mission clock re-renders the page each 30 s
  const score = training && data.scorecard ? data.scorecard : null;
  const insights = insightsTab ?? (score ? 'score' : 'agent');
  const busyMenu = ['handover', 'aar', 'reset'].includes(busy);
  const qs = quickStart(data, { wroteReport, planned: tried.plan, askedTodo: tried.todo, hidden: qsHidden });
  // The Mission Brief leads while the quick start does, unless this browser chose Full console. When the
  // guide is hidden or finished every panel shows, so nobody is ever held on the brief.
  const brief = qs.active && !consoleChosen;
  // The desk (map and dock) always has the Teams and Sectors groups, at any width; only the guided view still depends on the width.
  const wide = brief ? wideBox : true;
  const hasQueue = queueIds.length > 0;
  const bStep = brief ? briefStep(qs, hasQueue) : null;
  const shownIds = brief ? briefPanels(qs, { hasQueue, reviewing, revealed: briefRevealed }) : null;
  const has = (id) => !shownIds || shownIds.includes(id);
  // After the find the review queue is no longer work to do: one line says what was left, and it opens on request.
  const reviewOver = Boolean(data.found) && !reviewAfterFound && queueIds.length > 0;
  briefNow.current = shownIds;
  keyState.current.reviewHidden = (brief && !has('review-card')) || reviewOver;
  keyState.current.keysOff = !keysOn;
  const focusing = qs.active && focusOn && !brief;
  focusNow.current = { go: focusing ? qs.steps[qs.next].go : null, label: focusing ? focusLabel(qs) : null, qs };
  /** Open a panel the brief has not shown yet (from a status figure, a step or a link). */
  const reveal = (id) => {
    if (!brief || !FOCUS_PANELS.includes(id) || has(id)) return false;
    if (id === 'review-card') setReviewing(true);
    setBriefRevealed((r) => (r.includes(id) ? r : [...r, id]));
    return true;
  };
  const toggleConsole = () => {
    writeConsoleChosen(brief);
    setConsoleChosen(brief);
  };
  const calm = qs.active; // fold Insights, the extra Mission record tabs and the shift plan details
  const showInsights = !brief || !calm || insightsOpen || insightsTab !== null;
  // Console layout: the record sits under the map as a compact log strip, every tab shown, log first.
  const recTab = recordTab ?? (wide ? 'log' : 'sectors');
  const showAllRecord = wide || !calm || recordAll || recTab !== 'sectors';
  const agentWrites = data.agentLog?.entries?.length ?? 0;

  /** The quick start's call to action: open what the step needs, then scroll to its control and highlight it. */
  const goTo = (key) => {
    if (key === 'pod' && !document.querySelector('[data-qs="pod"]')) {
      const out = data.sectors.find((s) => s.assignment && s.assignment.status !== 'searched' && s.assignment.status !== 'recalled');
      if (out) setSelSector(out.sector);
    }
    if (key === 'plan') setOpenPlan((n) => n + 1);
    if (key === 'review') setReviewing(true);
    (FOCUS_ZONES[key] ?? []).slice(0, 1).forEach(reveal);
    setTimeout(() => {
      const fb = QS_FALLBACK[key];
      if (spotlight(document.querySelector(`[data-qs="${key}"]`))) return;
      if (spotlight(document.querySelector(`[data-qs="${fb}"]`))) return;
      if (fb === 'more') return spotlight(document.querySelector('.menu-wrap > button'));
      spotlight(document.getElementById(fb));
    }, 60);
  };

  /** Where each count in the status line takes you. */
  const onJump = (what, again = false) => {
    // In the brief, open the panel first, then jump on the next render.
    const target = { review: 'review-card', needs: 'needs-now', teams: wide ? 'teams-panel' : 'mission-record', free: wide ? 'teams-panel' : 'next-move', leads: 'mission-record' }[what];
    if (!again && target && reveal(target)) return setTimeout(() => onJumpRef.current(what, true), 40);
    if (what === 'review') return jumpTo('review-card');
    if (what === 'needs') return jumpTo('needs-now');
    if (what === 'teams' && wide) return jumpTo('teams-panel');
    if (what === 'teams') {
      setRecordTab('sectors');
      return setTimeout(() => jumpTo('mission-record'), 0);
    }
    if (what === 'free') return jumpTo(wide ? 'teams-panel' : 'next-move');
    if (what === 'leads') {
      setRecordTab('detections');
      setDetFilter('confirmed');
      return setTimeout(() => jumpTo('mission-record'), 0);
    }
    if (what === 'searched') {
      setLayer('searched');
      return jumpTo('map-card');
    }
  };
  onJumpRef.current = onJump;

  /** The brief's one button. */
  const briefAct = (cta) => {
    if (cta.act === 'review') return goTo('review');
    if (cta.act === 'assign') return cta.sector ? assign(cta.sector) : goTo('assign');
    if (cta.act === 'pod' || cta.act === 'plan') return goTo(cta.act);
    if (cta.act === 'ask') return openTodo();
    if (cta.act === 'found') return openFound();
    if (cta.act === 'radio') return radioFound();
    if (cta.act === 'report') return writeReport();
  };
  const copy = brief ? briefCopy(data, { go: bStep?.go, mode, minutes: minutes ?? 0, reviewing, sweeping: sweeping && !found }) : null;
  const briefBusy = copy?.cta ? busy === (copy.cta.act === 'assign' ? `assign-${copy.cta.sector}` : copy.cta.act === 'report' ? 'aar' : copy.cta.act === 'ask' ? 'todo' : copy.cta.act === 'radio' ? 'found' : '') : false;

  // Analyse a photo (the in-browser person detector): live missions only, until the person is found. In the
  // full console it is a card under Review; in the guided view, or from More and Import detections, a dialog.
  const canAnalyse = data.kind === 'live' && !found;
  const photoInline = canAnalyse && !brief;
  const openPhoto = () => {
    setImportDlg(null);
    if (photoInline) return jumpTo('analyse-photo');
    setPhotoDlg(true);
  };
  const analysePhoto = (
    <AnalysePhoto
      disabled={!free}
      lkp={data.lkp}
      map={data.map}
      onAdd={async (hits, meta) => {
        const r = await call('importDetections', { text: meta.csv });
        if (r.created.length) {
          refresh(false);
          toast(`Added ${r.created.length} detection${r.created.length > 1 ? 's' : ''} from the photo for review.`);
        }
        return r; // the component shows what was created and skipped
      }}
    />
  );

  const moreItems = [
    { label: 'Shift handover summary', onSelect: openHandover, disabled: !free, title: 'What changed in the last hours, for the next search manager' },
    { label: 'Export map', onSelect: () => setExportDlg(JSON.stringify(missionGeoJSON(data), null, 1)), title: 'Sectors with their chances and how well each was searched, assignments and detections as GeoJSON for CalTopo, SARTopo or another map tool' },
    ...(!found && !training ? [{ label: 'Import detections', onSelect: () => setImportDlg({ text: '', result: null }), title: "Add detections from any detector's output" }] : []),
    ...(!found && !training
      ? [{ label: 'Starting chances', onSelect: () => setConsensusDlg({ planners: data.consensus?.planners?.length ? data.consensus.planners.map((p) => ({ ...p, scores: { ...p.scores } })) : [blankPlanner(data, 1)], error: null }), disabled: !free, title: "Set each sector's starting chance from your planners' ratings (consensus)" }]
      : []),
    ...(canAnalyse ? [{ label: 'Analyse a photo', onSelect: openPhoto, title: 'Run the person detector on an aerial photo in this browser; the photo is not uploaded' }] : []),
    ...(!found ? [{ label: 'Write after-action report', onSelect: writeReport, disabled: !free }] : []),
    ...(!found ? [{ label: 'Add a route or containment task', onSelect: () => setTaskDlg({ kind: 'route', what: '', team: '' }), disabled: !free || !!data.suspended, title: data.suspended ? 'The search is suspended. Resume it to send a team.' : 'A trail or drainage to run, or a point to hold: tracked and logged, with no search credit on the map' }] : []),
    { label: 'Add a log entry', onSelect: () => setNoteDlg({ text: '' }), disabled: !free, title: 'Radio traffic, a phone call, anything worth a time stamp: it goes in the decision log and the after-action report' },
    ...(!found ? [{ label: 'Start a new operational period', onSelect: () => setPeriodDlg({ objectives: '' }), disabled: !free || (data.period?.n ?? 1) >= 30, title: (data.period?.n ?? 1) >= 30 ? 'This mission is in period 30, the most it keeps' : 'A new shift or day: number it, set its objectives, and put both on every assignment and task issued in it' }] : []),
    ...(!found ? [{ label: 'Subject and briefing notes', onSelect: openBrief, disabled: !free, title: 'Who the teams are looking for, the hazards and the radio channel: they go on every assignment and task' }] : []),
    ...(!found && !training
      ? [{ label: 'Move the last known point', onSelect: () => setLkpDlg({ lat: '', lon: '', reason: '', recentre: true }), disabled: !free, title: 'New evidence (a confirmed sighting, a phone ping): rebuild the starting chances around a new point' }]
      : []),
    ...(!found && !training
      ? [
          data.suspended
            ? { label: 'Resume the search', onSelect: resumeSearch, disabled: !free, title: 'Teams can be sent again' }
            : { label: 'Suspend the search', onSelect: () => setSuspendDlg({ reason: '' }), disabled: !free, title: 'Stop sending teams without a find, with the reason on the record' },
        ]
      : []),
    ...(!training ? [{ label: 'Hand over the mission', onSelect: openHandOver, disabled: !free, title: 'Put the next search manager in charge (shift change)' }] : []),
    ...(found ? [{ label: 'Withdraw the find', onSelect: () => setConfirmReopen(true), disabled: !free, title: 'The report that the person was found was wrong: reopen the search' }] : []),
    { sep: true },
    { label: training ? 'Reset mission' : 'End mission', onSelect: () => setConfirmEnd(true), disabled: !free, danger: true, title: sweeping && !found ? 'Stops the drone sweep and resets' : undefined },
  ];

  /* The page's parts, placed by the layout below: a three-column console when the app is wide, the
     stacked page otherwise. Each part is one element, so ids and quick start markers stay unique. */
  const inspectPart = sel ? (
              <div className="inspect">
                <div className={sel.sector.length > 3 ? "tag long" : "tag"} title={sel.sector}>{sel.sector}</div>
                <div className="nums">
                  <span>
                    Chance person is here <Receipt key={sel.sector} sector={sel.sector} poa={sel.poa} />
                  </span>
                  <span>
                    Searched so far <b>{pct(sel.coverage)}</b>
                  </span>
                  <span>
                    {detections.filter((d) => d.sector === sel.sector && d.decision === 'pending').length} to review here
                  </span>
                </div>
                <div className="act">
                  {found ? null : !sel.assignment || sel.assignment.status === 'searched' ? (
                    <Btn busy={busy === `assign-${sel.sector}`} disabled={!free || !!data.suspended} title={data.suspended ? 'The search is suspended. Resume it to send a team.' : undefined} onClick={() => assign(sel.sector)}>
                      {sel.assignment ? 'Search again' : 'Assign a team'}
                    </Btn>
                  ) : (
                    <IssueLink k={sel.assignment.issueKey} />
                  )}
                  {!found && <Btn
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
                  </Btn>}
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
                        {briefing.whatIf.topTied ? ` (${briefing.whatIf.topTied.replace(/\.$/, '')}).` : briefing.whatIf.topChanges ? ' (the top pick changes).' : ' (same top pick).'}
                      </p>
                    ) : (
                      <p>{briefing.text}</p>
                    )}
                    <div>
                      {briefing.text && (
                        <Btn
                          kind="ghost"
                          onClick={() =>
                            navigator.clipboard?.writeText(briefing.text).then(
                              () => toast('Briefing copied.'),
                              () => toast('Copy is blocked here. Select the text and copy it.'),
                            )
                          }
                        >
                          Copy
                        </Btn>
                      )}
                      <Btn kind="ghost" onClick={() => setBriefing(null)}>
                        Close
                      </Btn>
                    </div>
                  </div>
                )}
                {!found && sel.assignment && sel.assignment.status !== 'searched' && sel.assignment.status !== 'recalled' ? (
                  <>
                    <TeamNamer key={`team-${sel.sector}-${sel.assignment.issueKey}`} s={sel} free={free} busy={busy} onSave={saveTeam} onAdd={addTeam} onRemove={removeTeam} />
                    {!sel.assignment.returned && sel.assignment.contactAt && (
                      <p className="hint contact-line">
                        Last heard from {Math.max(0, Math.floor((Date.now() - Date.parse(sel.assignment.contactAt)) / 60000))} min ago · check-in every {data.checkInMin ?? 30} min{' '}
                        <button type="button" className="linklike" disabled={!free} onClick={() => logContact(sel.sector)} title="Log that you heard from this team. Its check-in clock starts again.">
                          Log a check-in
                        </button>
                      </p>
                    )}
                    <PodRecorder key={sel.sector} s={sel} busy={busy} free={free} onRecord={recordPod} grid={data.map.grid} />
                    <button type="button" className="linklike" disabled={!free} onClick={() => setRecallDlg({ sector: sel.sector, issueKey: sel.assignment.issueKey, reason: '' })} title="Call this team back before it finished. No search result is recorded.">
                      Recall this team…
                    </button>
                  </>
                ) : (
                  <div className="hint">
                    {sel.assignment?.status === 'searched'
                      ? sel.assignment.track
                        ? `Last team's GPS track: ${sel.assignment.track.lengthM >= 1000 ? `${(sel.assignment.track.lengthM / 1000).toFixed(1)} km` : `${sel.assignment.track.lengthM} m`} walked, sweep width ${sel.assignment.track.sweepWidthM} m, ${Math.round(sel.assignment.track.touchedShare * 100)}% of the sector covered; ${pct(sel.assignment.pod)} searched overall. The map credits each cell along the path, so the part they did not reach keeps its chance.`
                        : `Last team searched it ${pct(sel.assignment.pod)} thoroughly${podNote(sel.assignment, pct) ? ` (${podNote(sel.assignment, pct)})` : ''}.${found ? '' : ' A sector can always be searched again.'}`
                      : sel.assignment?.status === 'recalled'
                        ? `The last team was recalled before a result was recorded.${found ? '' : ' A sector can always be searched again.'}`
                        : found && sel.assignment
                          ? 'A team is still out here. Recall it from the banner at the top.'
                          : 'No team has searched this sector yet.'}
                  </div>
                )}
              </div>
            ) : null;
  const mapCard = (
        <section className="card" id="map-card" tabIndex={-1} aria-labelledby="map-h">
          <header>
            <h2 id="map-h">Search map</h2>
            <span className="spacer" />
            <div className="seg" role="group" aria-label="Map layer">
              <button aria-pressed={layer === 'probability'} onClick={() => setLayer('probability')}>
                Where they may be
              </button>
              <button aria-pressed={layer === 'searched'} onClick={() => setLayer('searched')}>
                What was searched
              </button>
            </div>
            <MapHelp data={data} layer={layer} />
          </header>
          <div className="body">
            <MapView
              data={mapData}
              layer={layer}
              selectedSector={selSector}
              hoverSector={hoverSector}
              bestSector={replaySnap ? null : best}
              flash={flash}
              selectedId={current?.id}
              picking={!!report}
              onSelectSector={(s) => setSelSector(s === selSector ? null : s)}
              onSelectDetection={(id) => {
                setSelId(id);
                reveal('review-card');
              }}
              onPick={({ lat, lon }) => setReport((r) => ({ ...r, lat: lat.toFixed(5), lon: lon.toFixed(5) }))}
              scanning={sweeping && !found && !sweepStalled}
              plan={replaySnap ? undefined : plan?.plan}
              drained={callout?.sector ?? null}
              ringMode={ringMode}
              onWalkReady={setWalkReady}
              onReach={setReach}
            />
            <div className="map-foot">
              {layer === 'probability' ? (
                <>
                  <span className="ramp">
                    less likely <i style={{ background: rampCss(mode) }} /> more likely
                  </span>
                  <span className="contour-key" title="Traced on the map smoothed by about one cell, so a line is close to, not exactly, that share">
                    <i className="solid" /> 50% <i className="dashed" /> 80% of the chance on the map lies inside
                  </span>
                </>
              ) : (
                <span className="ramp">
                  not searched <i style={{ background: 'linear-gradient(90deg, transparent, var(--searched))' }} /> searched thoroughly
                </span>
              )}
              {reach && (
                <span className="legend-reach" title="How far a person could walk over this terrain in the time since they were last seen. A limit on walking, not where they are. It does not change the chances.">
                  <i />
                  {(() => {
                    const ago = reach.minutes >= 60 ? `${Math.floor(reach.minutes / 60)} h ${reach.minutes % 60} min` : `${reach.minutes} min`;
                    if (reach.drawn) return `furthest on foot since last seen ${ago} ago (${Math.round(reach.share * 100)}% of the map)`;
                    if (reach.share >= 0.995) return `all of the map is within a walk since last seen ${ago} ago`;
                    return reach.share <= 0.05 ? `last seen ${ago} ago: still close to the last known point on foot` : `${Math.round(reach.share * 100)}% of the map is within a walk since last seen ${ago} ago`;
                  })()}
                </span>
              )}
              {walkReady && (
                <span className="ring-switch" role="group" aria-label="Rings round the last known point">
                  Rings:
                  <button type="button" aria-pressed={ringMode === 'distance'} onClick={() => setRingMode('distance')}>
                    distance
                  </button>
                  <button
                    type="button"
                    aria-pressed={ringMode === 'walk'}
                    onClick={() => setRingMode('walk')}
                    title="How far an average walker gets from the last known point, off path, over this terrain (Tobler's hiking function). A model: it knows nothing of vegetation, water, injury or darkness."
                  >
                    walking time
                  </button>
                </span>
              )}
              {walkReady && data.kind === 'live' && !found && (
                <span className="ring-switch" role="group" aria-label="What the starting map measures distance by">
                  Starting map by:
                  <button
                    type="button"
                    aria-pressed={!data.travel}
                    disabled={!free || !data.travel}
                    title="The starting map falls off with straight-line distance from where the person was last seen."
                    onClick={async () => {
                      if (await run('travel', () => call('setTravelBasis', { off: true }), false)) toast('The starting map is back on straight-line distance. Every search recorded so far still counts.');
                    }}
                  >
                    distance
                  </button>
                  <button
                    type="button"
                    aria-pressed={!!data.travel}
                    disabled={!free || !!data.travel}
                    title="Measure distance from where the person was last seen as walking time over this terrain, so ground that is slow to reach counts as further away. Every chance on the page is recomputed; searches recorded so far still count. A model (Tobler's hiking function, off path): it knows nothing of vegetation, water, injury or darkness."
                    onClick={async () => {
                      if (await run('travel', () => call('setTravelBasis', { minutes: walkReady }), false)) {
                        setRingMode('walk');
                        toast('The starting map now follows walking time over the terrain. Every search recorded so far still counts.');
                      }
                    }}
                  >
                    walking time
                  </button>
                  {data.travel?.setAt && <span title={`Set ${new Date(data.travel.setAt).toLocaleString()}. It is on the mission's record and in the after-action report.`}>set {new Date(data.travel.setAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
                </span>
              )}
            </div>
            {brief ? inspectPart : null}
            <Replay ring={ring} index={replaySnap ? replayAt : null} onIndex={setReplayAt} />
            <Credits data={data} />
          </div>
        </section>
  );
  const teamsCard = (
    <TeamsPanel
      data={data}
      busy={busy}
      free={free}
      onRecord={recordPod}
      onSelect={setSelSector}
      selected={selSector}
      onRecall={recallTeams}
      who={wide && !found ? <WhoCanGoFold w={who} /> : null}
    />
  );
  const sectorsMiniCard = <SectorsMini data={data} selected={selSector} onSelect={setSelSector} onHover={setHoverSector} />;
  const tasksCard = data.tasks?.length > 0 ? (
    <TaskList tasks={data.tasks} free={free} busy={busy} onEnd={(t) => setTaskDlg({ end: t.id, what: t.what, result: '' })} onContact={found ? undefined : logContact} />
  ) : null;
  const reportPart = (
    <>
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
                    <input type="text" className="mono" value={report.lat} onChange={(e) => setReport({ ...report, lat: e.target.value })} {...gridBox((p) => setReport((d) => d && { ...d, ...p }))} placeholder={coord(data.lkp.lat)} title={GRID_HINT} />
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
    </>
  );
  const needsPart = (
    <>
          {/* In the wide console the tasks sit in the left column with the teams: both are people in the field. */}
          {!(wide && !brief) && tasksCard}
          {!found && has('needs-now') && (
            <NeedsNow
              data={data}
              items={queue}
              onContact={logContact}
              busy={busy}
              free={free}
              onRecord={recordPod}
              onReview={() => {
                if (reveal('review-card')) setTimeout(() => jumpTo('review-card'), 40);
                else jumpTo('review-card');
              }}
              onAssign={assign}
              onSelect={setSelSector}
              onFullList={openTodo}
              compact={brief}
            />
          )}
    </>
  );
  const reviewPart = (
    <>
          {has('review-card') && reviewOver && (
            <section className="card review-over" aria-label="Review">
              <div className="body review-over-body">
                <span>
                  <b>The search is over.</b> {queueIds.length} {queueIds.length === 1 ? 'detection or report was' : 'detections and reports were'} not reviewed. Each stays on its Jira issue.
                </span>
                <Btn kind="ghost sm" onClick={() => setReviewAfterFound(true)}>
                  Review them anyway
                </Btn>
              </div>
            </section>
          )}
          {has('review-card') && !reviewOver && (
          <Review
            fx={reviewFx}
            data={data}
            current={current}
            position={position}
            total={queueIds.length}
            deciding={deciding}
            onDecide={decide}
            onStep={step}
            onHelp={() => setHelp(true)}
            onFound={data.found ? null : openFound}
            score={score}
            onScore={() => {
              setInsightsTab('score');
              reveal('insights');
              setTimeout(() => jumpTo('insights'), 40);
            }}
          />
          )}
          {photoInline && !photoDlg && (
            <div className="analyse-card" id="analyse-photo" tabIndex={-1}>
              {analysePhoto}
            </div>
          )}
    </>
  );
  const nextPart = (
    <>
          {has('next-move') && (
          <NextMove
            callout={callout}
            data={data}
            busy={busy}
            free={free}
            onAssign={assign}
            onHover={setHoverSector}
            onSelect={setSelSector}
            plan={plan}
            onPlan={makePlan}
            onAssignPlan={assignPlan}
            onClearPlan={() => setPlan(null)}
            shift={shift}
            onShift={makeShift}
            onAssignShift={assignShift}
            onClearShift={() => setShift(null)}
            openPlan={openPlan}
            calm={calm}
            guided={brief}
            who={wide ? null : <WhoCanGoFold w={who} />}
            ask={
              <div className="ask-row" data-qs="ask">
                <AskCoordinator prompt="What needs doing now?" onOpened={() => markTried('todo')}>
                  Ask the Coordinator: what needs doing now?
                </AskCoordinator>
              </div>
            }
          />
          )}
          {has('next-move') && !found && (
            <PlanInsights
              refreshKey={`${data.events?.[0]?.at ?? ''}:${data.events?.length ?? 0}:${data.sectors.filter((x) => x.assignment).length}`}
              free={free}
              onChanged={() => refresh(false)}
            />
          )}
          {brief && has('teams-panel') && teamsCard}
          {/* In the guided view the Mission record under the map already lists the sectors; one sector table, not two. */}
          {brief && has('sectors-mini') && !has('mission-record') && sectorsMiniCard}
    </>
  );
  const railParts = (
    <>
      {reportPart}
      {needsPart}
      {reviewPart}
      {nextPart}
    </>
  );
  const recordCard = (
        <section className={`card${wide ? ' record-strip' : ''}`} id="mission-record" tabIndex={-1} aria-labelledby="record-h">
          <header>
            <h2 id="record-h">{wide ? 'Activity' : 'Mission record'}</h2>
            <span className="spacer" />
            <Tabs
              id="record"
              label="Mission record"
              value={recTab}
              onChange={setRecordTab}
              tabs={
                wide
                  ? [
                      { key: 'log', label: 'Decision log' },
                      { key: 'detections', label: `Detections ${detections.length}` },
                      { key: 'sectors', label: 'All sectors' },
                    ]
                  : [
                      { key: 'sectors', label: 'Sectors' },
                      ...(showAllRecord
                        ? [
                            { key: 'detections', label: `Detections and reports ${detections.length}` },
                            { key: 'log', label: 'Decision log' },
                          ]
                        : []),
                    ]
              }
            />
          </header>
          {!showAllRecord && (
            <button
              type="button"
              className="fold-line"
              aria-expanded={false}
              onClick={() => {
                setRecordAll(true);
                setTimeout(() => document.getElementById('record-tab-detections')?.focus(), 0);
              }}
            >
              Also here: Detections and reports ({detections.length}), Decision log <span aria-hidden="true">▸</span>
            </button>
          )}
          <TabPanel id="record" k="sectors" value={recTab}>
            <Sectors bare data={data} selected={selSector} onSelect={setSelSector} onHover={setHoverSector} />
          </TabPanel>
          <TabPanel id="record" k="detections" value={showAllRecord ? recTab : 'sectors'}>
            <Detections bare data={data} selectedId={current?.id} onSelect={setSelId} filter={detFilter} setFilter={setDetFilter} />
          </TabPanel>
          <TabPanel id="record" k="log" value={showAllRecord ? recTab : 'sectors'}>
            <Timeline bare compact={wide} events={data.events} />
          </TabPanel>
        </section>
  );
  const insightsCard = showInsights ? (
          <section className="card" id="insights" tabIndex={-1} aria-labelledby="insights-h">
            <header>
              <h2 id="insights-h">Insights</h2>
              <span className="spacer" />
              <Tabs
                id="insights"
                label="Insights"
                value={insights}
                onChange={setInsightsTab}
                tabs={[
                  ...(score ? [{ key: 'score', label: 'Training score' }] : []),
                  { key: 'strategy', label: 'Does re-ranking help?' },
                  { key: 'agent', label: `Agent log${data.agentLog?.entries?.length ? ` ${data.agentLog.entries.length}` : ''}` },
                ]}
              />
            </header>
            {score && (
              <TabPanel id="insights" k="score" value={insights}>
                <Scorecard bare score={score} onSelect={setSelId} sweeping={sweeping && !found} />
              </TabPanel>
            )}
            <TabPanel id="insights" k="strategy" value={insights}>
              <StrategyCard bare />
            </TabPanel>
            <TabPanel id="insights" k="agent" value={insights}>
              <AgentLog bare log={data.agentLog} />
            </TabPanel>
          </section>
        ) : (
          <Folded
            id="insights"
            title="Insights"
            what={`${score ? 'Training score, ' : ''}Does re-ranking help? and the Agent log${agentWrites ? ` (${agentWrites})` : ''}`}
            onOpen={() => {
              setInsightsOpen(true);
              setTimeout(() => document.getElementById('insights')?.focus({ preventScroll: true }), 0);
            }}
          />
        );

  const inboxCount = found ? 0 : queueIds.length + queue.filter((it) => it.kind === 'result' || it.kind === 'contact' || it.kind === 'lead').length;
  const views = [
    {
      key: 'map',
      label: 'Map',
      n: 0,
      body: (
        <>
          <div className="view-stage">{mapCard}</div>
          <aside className="inspector" aria-label="Where to search next">
            {inspectPart}
            {reportPart}
            {nextPart}
            <OutcomeStrip outcome={data.outcome} found={!!found} />
          </aside>
        </>
      ),
    },
    {
      key: 'inbox',
      label: 'Inbox',
      n: inboxCount,
      hot: true,
      body: (
        <>
          <div className="inbox-col">{needsPart}</div>
          <div className="inbox-detail">{reviewPart}</div>
        </>
      ),
    },
    { key: 'teams', label: 'Teams', n: teamsOutCount, body: <>{teamsCard}{tasksCard}</> },
    { key: 'sectors', label: data.map?.segments ? 'Segments' : 'Sectors', n: 0, body: <Sectors data={data} selected={selSector} onSelect={(x) => { setSelSector(x); setDockTab('map'); }} onHover={setHoverSector} /> },
    { key: 'activity', label: 'Activity', n: 0, body: recordCard },
    { key: 'insights', label: 'Insights', n: 0, body: insightsCard },
  ];
  const viewNow = views.find((v) => v.key === dockTab) ?? views[0];

  return (
    <div className={`page ws${wideBox ? ' wide' : ''}${focusing ? ' focusing' : ''}`} ref={setRootEl} onClickCapture={onReveal} onFocusCapture={onReveal}>
      {/* The workspace: a sidebar with the mission, the views and where it stands; one view at a time beside it. */}
      <div className="shell">
        <aside className="side" aria-label="Mission">
          <div className="side-head">
        <div className="brand">
          <Logo />
          <div className="brand-text">
            <div className="title-row">
              <h1>{data.name}</h1>
              {training && (
                <span className="badge unsure" title="Training mission: real aerial test photos on a simulated flight path. No real person is missing.">
                  Training
                </span>
              )}
              <span className={`badge state ${found ? 'lead' : data.suspended ? 'review' : 'ok'}`}>{found ? 'Person found' : data.suspended ? 'Suspended' : 'Search in progress'}</span>
            </div>
            <div className="sub mission-sub">
              {training ? 'Training mission' : 'Search mission'}
              {data.startedAt ? ` · started ${new Date(data.startedAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
              {` · ${data.sectors.length} ${data.map?.segments ? 'segments' : 'sectors'}`}
              {data.period?.n > 1 ? ` · operational period ${data.period.n}` : ''}
            </div>
          </div>
        </div>
          </div>
          {!brief && (
            <nav className="side-nav" aria-label="Views">
              {views.map((v) => (
                <button key={v.key} type="button" id={`view-tab-${v.key}`} aria-current={dockTab === v.key ? 'page' : undefined} onClick={() => setDockTab(v.key)}>
                  <NavIcon k={v.key} />
                  <span>{v.label}</span>
                  {v.n > 0 && <span className={`nav-n${v.hot ? ' hot' : ''}`}>{v.n}</span>}
                </button>
              ))}
            </nav>
          )}
          <section className="side-sec" aria-label="Mission status">
            <h3 className="side-h">Status</h3>
            <StatusSentence data={data} onJump={onJump} free={peopleFree} />
          </section>
          <section className="side-sec" aria-label="Progress">
            <h3 className="side-h">Progress</h3>
            <StageTrack data={data} training={training} onJump={onJump} />
          </section>
          <div className="side-brief">
      {!found && data.period?.n > 1 && (
        <p className="brief-line">
          <span>
            <b>Operational period {data.period.n}</b> since{' '}
            {new Date(data.period.startedAt).toDateString() === new Date().toDateString() ? '' : `${new Date(data.period.startedAt).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, `}
            {new Date(data.period.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
          {data.period.objectives && (
            <span>
              <b>Objectives</b> {data.period.objectives}
            </span>
          )}
        </p>
      )}
      {!found &&
        (data.briefing ? (
          <p className="brief-line">
            {data.briefing.subject && (
              <span>
                <b>Subject</b> {data.briefing.subject}
              </span>
            )}
            {data.briefing.hazards && (
              <span>
                <b>Hazards</b> {data.briefing.hazards}
              </span>
            )}
            {data.briefing.radio && (
              <span>
                <b>Radio</b> {data.briefing.radio}
              </span>
            )}
            <button type="button" className="linkish" onClick={openBrief} disabled={!free}>
              Edit
            </button>
          </p>
        ) : (
          !training && (
            <p className="brief-line none">
              Teams are being briefed without a description of the subject.
              <button type="button" className="linkish" onClick={openBrief} disabled={!free}>
                Add one
              </button>
            </p>
          )
        ))}
          </div>
      {!brief && (
      <Goals
        qs={qs}
        onGo={goTo}
        focus={focusOn}
        onFocus={() => {
          writeFocusOn(!focusOn);
          setFocusOn(!focusOn);
        }}
        onHide={() => {
          writeQuickStartHidden();
          setQsHidden(true);
        }}
      />
      )}
        </aside>
        <div className="main">
          <header className="topbar">
            <h2 className="view-title">{brief ? 'Guided view' : viewNow.label}</h2>
            <span className="spacer" />
        <div className="actions">
          {qs.active && (
            <Btn
              kind="ghost view-toggle"
              aria-pressed={!brief}
              onClick={toggleConsole}
              title={brief ? 'Show every panel at once. The choice is kept in this browser.' : 'Back to the guided view: the map first, panels as you need them.'}
            >
              {brief ? 'Full console' : 'Guided view'}
            </Btn>
          )}
          {!found && (
            <Btn aria-pressed={!!report} onClick={() => setReport(report ? null : { kind: 'sighting', lat: '', lon: '', note: '' })}>
              {report ? 'Cancel report' : 'Report a sighting or clue'}
            </Btn>
          )}
          <Menu id="more-menu" label="More" open={moreOpen} setOpen={setMoreOpen} items={moreItems} busy={busyMenu} />
          {!found && (
            <Btn kind="found-quiet" data-qs="found" busy={busy === 'found'} disabled={!free} onClick={openFound}>
              Mark person found
            </Btn>
          )}
        </div>
          </header>
          <div className="main-body">
      <Toasts items={toasts} dismiss={dismiss} />
      <div className="alerts">

      {found && <FoundBanner found={found} report={reportInForce(data)} earlier={reportInForce(data) ? null : data.report} busy={busy} onReport={writeReport} teamsOut={teamsOutCount + (data.tasks ?? []).filter((t) => t.open).length} onRecall={recallTeams} training={training} onClose={() => setConfirmEnd(true)} canClose={free} />}
      {!found && data.suspended && (
        <section className="suspended" role="status">
          <div className="grow">
            <b>Search suspended</b> since {new Date(data.suspended.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}. Reason: {data.suspended.reason}
            <div className="hint">No team can be sent until the search is resumed. The map and every record are kept as they are.</div>
          </div>
          <Btn onClick={resumeSearch} disabled={!free} busy={busy === 'resume'}>
            Resume the search
          </Btn>
        </section>
      )}
      {data.radio && !found && (
        <div className="radio-found" role="alert">
          <div className="grow">
            <b>Radio from the team in {data.radio.sector}:</b> “We have reached the person seen in {data.radio.detectionId}.” <span className="muted">Simulated: this is a training mission.</span>
          </div>
          <Btn kind="success" busy={busy === 'found'} disabled={!!busy} onClick={radioFound}>
            Mark person found
          </Btn>
        </div>
      )}
      {brief && <OutcomeStrip outcome={data.outcome} found={!!found} />}
      {sweeping && !found && sweepStalled && (
        <div className="sweep" role="alert">
          <div className="grow">
            <b>The drone sweep paused at wave {data.wavesReleased} of {data.totalWaves}.</b> {sweepStalled}
          </div>
          <Btn onClick={() => setSweepStalled(null)}>Resume sweep</Btn>
        </div>
      )}
      {sweeping && !found && !sweepStalled && !brief && (
        <div className="sweep" role="status">
          <span className="live-dot" aria-hidden="true" />
          <div className="grow">
            <b>Drone sweep in progress.</b> Wave {data.wavesReleased} of {data.totalWaves} flown, {detections.length} detections so far. Each one is created as a Jira issue.
            <div className="meter">
              <i style={{ width: `${(data.wavesReleased / data.totalWaves) * 100}%` }} />
            </div>
          </div>
        </div>
      )}
      </div>

      {brief ? (
        <div className="guided">
          <MissionBrief copy={copy} step={bStep} total={qs.steps.length} busy={briefBusy} onAct={briefAct} quiet={!!(plan?.plan?.length || shift?.writesToApprove?.length)} />
          {/* The brief: the map large, and only the panels the steps so far have unlocked beside it. */}
          <div className={`brief-grid${shownIds.some((id) => id !== 'map-card' && id !== 'mission-record' && id !== 'insights') || report ? '' : ' solo'}`}>
            <div className="stack brief-main">
              {mapCard}
              {has('mission-record') && recordCard}
            </div>
            <div className="col-right stack rail" aria-label="Needs you">
              {railParts}
            </div>
          </div>
          {has('insights') && insightsCard}
          <p className="brief-more">
            More panels open as the mission moves on.{' '}
            <button type="button" className="linkish" onClick={toggleConsole}>
              Show the full console now
            </button>
          </p>
        </div>
      ) : (
        views.map((v) => (
          <div key={v.key} role="region" id={`view-${v.key}`} aria-labelledby={`view-tab-${v.key}`} data-dock={v.key} hidden={dockTab !== v.key} className={`view view-${v.key}`}>
            {v.body}
          </div>
        ))
      )}
      <div className="footer-row">
        <span>Sightline reports how thoroughly each sector was searched (POD). It never declares an area empty.</span>
        <span className="spacer" />
        {data.simulatedPath && <span>Training data: real aerial test photos on a simulated flight path. No real person is missing.</span>}
      </div>

          </div>
        </div>
      </div>

      {periodDlg && (
        <Dialog title={`Start operational period ${(data.period?.n ?? 1) + 1}`} onClose={() => setPeriodDlg(null)}>
          <p>A new shift or a new day. The period number and its objectives go on every assignment and task issued from now on, and the start is stamped in the decision log. Nothing on the map changes, and teams already out keep their assignments.</p>
          <label>
            Objectives for this period (optional)
            <textarea rows={2} maxLength={300} value={periodDlg.objectives} onChange={(e) => setPeriodDlg({ objectives: e.target.value })} placeholder="Finish the creek drainage, hold the road gate, re-search the basin with a dog team." />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setPeriodDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" busy={busy === 'period'} disabled={!free} onClick={savePeriod}>
              Start the period
            </Btn>
          </footer>
        </Dialog>
      )}
      {noteDlg && (
        <Dialog title="Add a log entry" onClose={() => setNoteDlg(null)}>
          <p>Radio traffic, a phone call, a decision made off the page. It is stamped with the time and your name, shown in the decision log and written into the after-action report. It changes nothing on the map.</p>
          <label>
            Entry
            <textarea rows={3} maxLength={300} value={noteDlg.text} onChange={(e) => setNoteDlg({ text: e.target.value })} placeholder="Team 2 on radio: at the second bridge, nothing seen, continuing north." />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setNoteDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" busy={busy === 'note'} disabled={!free || noteDlg.text.trim().length < 3} onClick={saveNote}>
              Add to the log
            </Btn>
          </footer>
        </Dialog>
      )}
      {briefDlg && (
        <Dialog title="Subject and briefing notes" onClose={() => setBriefDlg(null)}>
          <p>What every team needs before it leaves. These go on each assignment and task issued from now on, into the radio briefing and into the after-action report. Issues already created keep what they said.</p>
          <label>
            Subject: name, age, build, clothing, medical, will they answer a call
            <textarea rows={3} maxLength={500} value={briefDlg.subject} onChange={(e) => setBriefDlg({ ...briefDlg, subject: e.target.value })} placeholder="Sam, 34, tall, red jacket, grey pack. Diabetic. Answers to Sam." />
          </label>
          <label>
            Hazards and safety
            <textarea rows={2} maxLength={300} value={briefDlg.hazards} onChange={(e) => setBriefDlg({ ...briefDlg, hazards: e.target.value })} placeholder="Creek is high. Cliffs above 600 m. Turn back by 16:30." />
          </label>
          <label>
            Radio channel and check-in
            <textarea rows={1} maxLength={80} value={briefDlg.radio} onChange={(e) => setBriefDlg({ ...briefDlg, radio: e.target.value })} placeholder="Channel 4, check in every 30 min" />
          </label>
          <label>
            Minutes a team may go without a check-in before this page raises it
            <input type="text" inputMode="numeric" value={briefDlg.checkInMin} onChange={(e) => setBriefDlg({ ...briefDlg, checkInMin: e.target.value })} style={{ display: 'block', width: 90, marginTop: 4 }} />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setBriefDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" busy={busy === 'brief'} disabled={!free} onClick={saveBrief}>
              Save the notes
            </Btn>
          </footer>
        </Dialog>
      )}
      {lkpDlg && (
        <Dialog title="Move the last known point" onClose={() => setLkpDlg(null)}>
          <p>
            Use this when new evidence puts the person somewhere else: a confirmed sighting, a phone ping, a clue that is surely theirs. The starting chances are rebuilt around the new point and every recorded search
            and review is applied again on top. The sectors do not move, so no search loses the ground it covered. The point must be on this map; the move and its reason go in the decision log. A UTM or MGRS / USNG
            grid reference typed or pasted into the latitude box fills both boxes.
          </p>
          {data.detections.some((d) => d.lat != null && d.lon != null) && (
            <label>
              Use the position of{' '}
              <select
                value=""
                onChange={(e) => {
                  const d = data.detections.find((x) => x.id === e.target.value);
                  if (d) setLkpDlg({ ...lkpDlg, lat: Number(d.lat).toFixed(5), lon: Number(d.lon).toFixed(5), reason: lkpDlg.reason || `${d.source === 'report' ? 'Field report' : 'Detection'} ${d.id} in sector ${d.sector}` });
                }}
                aria-label="Use the position of a report or detection"
              >
                <option value="">a report or detection…</option>
                {data.detections
                  .filter((d) => d.lat != null && d.lon != null)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id} · sector {d.sector} · {decisionInfo(d).text}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <div className="row">
            <label>
              Latitude
              <input type="text" inputMode="decimal" value={lkpDlg.lat} onChange={(e) => setLkpDlg({ ...lkpDlg, lat: e.target.value })} {...gridBox((p) => setLkpDlg((d) => d && { ...d, ...p }))} title={GRID_HINT} placeholder={data.lkp ? data.lkp.lat.toFixed(5) : '49.37120'} />
            </label>
            <label>
              Longitude
              <input type="text" inputMode="decimal" value={lkpDlg.lon} onChange={(e) => setLkpDlg({ ...lkpDlg, lon: e.target.value })} placeholder={data.lkp ? data.lkp.lon.toFixed(5) : '-122.94300'} />
            </label>
          </div>
          <label>
            Reason (goes on the record)
            <textarea maxLength={500} value={lkpDlg.reason} onChange={(e) => setLkpDlg({ ...lkpDlg, reason: e.target.value })} placeholder="Phone ping at 14:20 placed the phone near the north trailhead" />
          </label>
          <label className="check">
            <input type="checkbox" checked={lkpDlg.recentre !== false} onChange={(e) => setLkpDlg({ ...lkpDlg, recentre: e.target.checked })} /> Rebuild the starting chances around the new point
          </label>
          <p className="hint">
            Untick to record the point only. The map then keeps its chances centred on the planning point, as the distance statistics are measured from where the person was first known to be, and shows the new point
            as a marker. To take a recorded point off again, move the point back to the planning point with the box ticked.
          </p>
          <footer>
            <Btn kind="ghost" onClick={() => setLkpDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" onClick={moveLkp} disabled={!lkpDlg.lat.trim() || !lkpDlg.lon.trim() || lkpDlg.reason.trim().length < 3} busy={busy === 'lkp'}>
              {lkpDlg.recentre !== false ? 'Move the point' : 'Record the point'}
            </Btn>
          </footer>
        </Dialog>
      )}
      {taskDlg && !taskDlg.end && (
        <Dialog title="Add a route or containment task" onClose={() => setTaskDlg(null)}>
          <p>
            For work that is not an area search of a sector: a team running a trail or drainage, or holding a trailhead or road junction. The task gets its own Jira issue, a line in the decision log and a row in the
            after-action report. It gives no search credit on the map. If a route team searched ground worth counting, record that as an incomplete search of the sector.
          </p>
          <label>
            Type{' '}
            <select value={taskDlg.kind} onChange={(e) => setTaskDlg({ ...taskDlg, kind: e.target.value })} aria-label="Task type">
              <option value="route">Route (trail, drainage, road)</option>
              <option value="containment">Containment (hold a point)</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            What
            <input type="text" maxLength={200} value={taskDlg.what} onChange={(e) => setTaskDlg({ ...taskDlg, what: e.target.value })} placeholder={taskDlg.kind === 'containment' ? 'Hold the Lynn Valley Road gate' : 'Creek trail from the trailhead to the falls'} />
          </label>
          <label>
            Team (optional)
            <input type="text" maxLength={60} value={taskDlg.team} onChange={(e) => setTaskDlg({ ...taskDlg, team: e.target.value })} placeholder="Team 3" />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setTaskDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" onClick={addTask} disabled={taskDlg.what.trim().length < 3} busy={busy === 'task'}>
              Start the task
            </Btn>
          </footer>
        </Dialog>
      )}
      {taskDlg?.end && (
        <Dialog title={`End task ${taskDlg.end}?`} onClose={() => setTaskDlg(null)}>
          <p>{taskDlg.what}</p>
          <label>
            What the team reported (optional, goes on the record)
            <textarea maxLength={300} value={taskDlg.result} onChange={(e) => setTaskDlg({ ...taskDlg, result: e.target.value })} placeholder="Nothing seen; boot print at the second bridge reported separately" />
          </label>
          <p className="hint">Report any clue with Report a sighting or clue, so it becomes its own issue. Ending a task gives no search credit on the map.</p>
          <footer>
            <Btn kind="ghost" onClick={() => setTaskDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" onClick={endTask} busy={busy === `task-${taskDlg.end}`}>
              End the task
            </Btn>
          </footer>
        </Dialog>
      )}
      {suspendDlg && (
        <Dialog title="Suspend the search?" onClose={() => setSuspendDlg(null)}>
          <p>
            Use this when the search stops without a find: weather, darkness, or no further leads. No team can be sent while it is suspended. The map, the searches and every decision are kept, and the after-action
            report records the suspension and its reason. Teams still out must be back first: record their results or recall them. Only the search manager in charge can suspend or resume.
          </p>
          <label>
            Reason (goes on the record)
            <textarea maxLength={500} value={suspendDlg.reason} onChange={(e) => setSuspendDlg({ reason: e.target.value })} placeholder="Nightfall and heavy rain; resume at first light" />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setSuspendDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="danger" onClick={suspendSearch} disabled={suspendDlg.reason.trim().length < 3} busy={busy === 'suspend'}>
              Suspend the search
            </Btn>
          </footer>
        </Dialog>
      )}
      {handDlg && (
        <Dialog title="Hand over the mission" onClose={() => setHandDlg(null)}>
          <p>
            Puts the next search manager in charge, for a shift change. From then on only they can suspend or end the mission, or withdraw a find; everyone else keeps working as before. The handover goes in the decision
            log. Only the person in charge now can hand it over.
          </p>
          {handDlg.people === null ? (
            <p className="hint">Loading who can take over…</p>
          ) : handDlg.people.length === 0 ? (
            <p className="hint">{handDlg.note || 'Nobody else on this project can take over.'}</p>
          ) : (
            <label>
              Hand over to{' '}
              <select value={handDlg.to} onChange={(e) => setHandDlg({ ...handDlg, to: e.target.value })} aria-label="Hand over to">
                <option value="">choose a person</option>
                {handDlg.people.map((p) => (
                  <option key={p.accountId} value={p.accountId}>
                    {p.name ?? p.accountId}
                  </option>
                ))}
              </select>
            </label>
          )}
          <footer>
            <Btn kind="ghost" onClick={() => setHandDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="primary" onClick={handOver} disabled={!handDlg.to} busy={busy === 'handover'}>
              Hand over
            </Btn>
          </footer>
        </Dialog>
      )}
      {recallDlg && (
        <Dialog title={`Recall the team from ${recallDlg.sector}?`} onClose={() => setRecallDlg(null)}>
          <p>
            Use this when a team is called back before it finished: weather, an injury, or a better lead elsewhere. No search result is recorded, so the map does not count {recallDlg.sector} as searched by this team,
            and the sector can be assigned again. If the team searched part of it, record an incomplete search instead.
          </p>
          <label>
            Reason (goes on the record)
            <textarea maxLength={300} value={recallDlg.reason} onChange={(e) => setRecallDlg({ ...recallDlg, reason: e.target.value })} placeholder="Lightning on the ridge" />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setRecallDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="danger" onClick={recallTeam} disabled={recallDlg.reason.trim().length < 3} busy={busy === `pod-${recallDlg.sector}`}>
              Recall the team
            </Btn>
          </footer>
        </Dialog>
      )}
      {confirmReopen && (
        <Dialog title="Withdraw the find and reopen the search?" onClose={() => setConfirmReopen(false)}>
          <p>
            Use this only if the report that the person was found in sector {found?.sector} was wrong. The map, the searches and every decision are kept as they were. Teams recalled after the find stay recalled and
            can be sent again. The withdrawn find stays in the decision log.
            {training ? '' : ' Only the search manager in charge can do this.'}
          </p>
          <footer>
            <Btn kind="ghost" onClick={() => setConfirmReopen(false)}>
              Cancel
            </Btn>
            <Btn kind="danger" onClick={reopenSearch}>
              Withdraw the find
            </Btn>
          </footer>
        </Dialog>
      )}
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
            <Btn kind="danger" onClick={endMission}>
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
                {d.openTasks?.length > 0 && (
                  <>
                    <h3>Route and containment tasks still open ({d.openTasks.length})</h3>
                    <ul>
                      {d.openTasks.map((t) => (
                        <li key={t.id}>
                          {t.id}: {t.what}
                          {t.team ? ` (${t.team})` : ''}, <IssueLink k={t.issueKey} />, started {ago(t.startedAt)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <h3>Teams still out ({d.teamsOut.length})</h3>
                {d.teamsOut.length ? (
                  <ul>
                    {d.teamsOut.map((t) => (
                      <li key={t.sector}>
                        Sector {t.sector}, <IssueLink k={t.issueKey} />, sent {ago(t.sentAt)}
                        {t.backAndWaitingForPod && !found ? ' · back, result needed' : ''}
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
                        <th>Searched so far</th>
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
                  {d.waitingForReview} to review, {d.unsure} unsure.{d.droneSweep ? ` Drone sweep still running: ${d.droneSweep}.` : ''}{d.nextRecommendations[0] ? ` Next: ${d.nextRecommendations[0].reason}` : ''}
                </p>
                <h3>What happened ({d.events.length})</h3>
                <ul className="handover-log">
                  {d.events.filter((e) => !/^Check-in logged with/.test(e.what)).slice(-30).map((e, i) => (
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
      {consensusDlg && (
        <Dialog title="Starting chances from your planners" onClose={() => setConsensusDlg(null)}>
          <p className="hint">
            Each planner rates every sector from 1 (least likely) to 9 (most likely), on their own. Sightline turns each planner's
            ratings into shares and averages them (the proportional consensus method). If every planner also rates the rest of the world, the ground off this map, that sets how much of the chance lies off the map; left empty, the map keeps its own figure. Within a sector the chance still leans towards the last known point. Every search,
            photo answer and report recorded so far is applied to the new starting chances, so nothing recorded is lost.
          </p>
          {data.consensus && (
            <p className="hint">
              Now set from {data.consensus.planners.length} planner{data.consensus.planners.length === 1 ? '' : 's'} ({data.consensus.planners.map((p) => p.planner).join(', ')}), set {ago(data.consensus.setAt)}.
            </p>
          )}
          {consensusDlg.planners.map((pl, pi) => (
            <fieldset key={pi} className="consensus-planner">
              <legend>
                <input
                  aria-label={`Planner ${pi + 1} name`}
                  placeholder={`Planner ${pi + 1}`}
                  value={pl.planner}
                  maxLength={40}
                  onChange={(e) => setConsensusDlg((d) => ({ ...d, planners: d.planners.map((x, i) => (i === pi ? { ...x, planner: e.target.value } : x)) }))}
                />
                {consensusDlg.planners.length > 1 && (
                  <Btn kind="ghost" onClick={() => setConsensusDlg((d) => ({ ...d, planners: d.planners.filter((_, i) => i !== pi) }))}>
                    Remove
                  </Btn>
                )}
              </legend>
              <div className={`consensus-grid${data.map.sectorsPerSide ? '' : ' named'}`} style={data.map.sectorsPerSide ? { gridTemplateColumns: `repeat(${data.map.sectorsPerSide}, minmax(5.5em, 1fr))` } : undefined}>
                {data.sectors.map(({ sector }) => (
                  <label key={sector} title={sector}>
                    <span>{sector}</span>
                    <input
                      type="number"
                      min={1}
                      max={9}
                      step={1}
                      value={pl.scores[sector] ?? 5}
                      onChange={(e) => setConsensusDlg((d) => ({ ...d, planners: d.planners.map((x, i) => (i === pi ? { ...x, scores: { ...x.scores, [sector]: e.target.value } } : x)) }))}
                    />
                  </label>
                ))}
                <label title="The ground off this map. Leave empty to keep the map's own figure.">
                  <span>Rest of world</span>
                  <input
                    type="number"
                    min={1}
                    max={9}
                    step={1}
                    placeholder="–"
                    value={pl.outside ?? ''}
                    onChange={(e) => setConsensusDlg((d) => ({ ...d, planners: d.planners.map((x, i) => (i === pi ? { ...x, outside: e.target.value } : x)) }))}
                  />
                </label>
              </div>
            </fieldset>
          ))}
          {consensusDlg.error && <p className="hint load-error" role="alert">{consensusDlg.error}</p>}
          <footer>
            <Btn kind="ghost" onClick={() => setConsensusDlg(null)}>
              Cancel
            </Btn>
            {consensusDlg.planners.length < 8 && (
              <Btn onClick={() => setConsensusDlg((d) => ({ ...d, planners: [...d.planners, blankPlanner(data, d.planners.length + 1)] }))}>Add a planner</Btn>
            )}
            <Btn
              kind="primary"
              disabled={!free}
              onClick={async () => {
                try {
                  const planners = consensusDlg.planners.map((p) => ({ planner: p.planner, scores: Object.fromEntries(Object.entries(p.scores).map(([k, v]) => [k, Number(v)])), ...(p.outside != null && String(p.outside).trim() !== '' ? { outside: Number(p.outside) } : {}) }));
                  await call('setConsensus', { planners });
                  setConsensusDlg(null);
                  refresh(false);
                  toast(`Starting chances set from ${planners.length} planner${planners.length === 1 ? '' : 's'}.`);
                } catch (e) {
                  setConsensusDlg((d) => ({ ...d, error: e.message }));
                }
              }}
            >
              Use the average
            </Btn>
          </footer>
        </Dialog>
      )}
      {exportDlg && (
        <Dialog title="Export the map for a map tool" onClose={() => setExportDlg(null)}>
          <p className="hint">
            GeoJSON of the sectors (chance the person is there, how well searched so far, assignment and issue), the last known point, detections and reports. Import it into CalTopo, SARTopo or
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
              {importDlg.result.skipped.length > 0 && `Skipped ${importDlg.result.skipped.length}: ${importDlg.result.skipped.slice(0, 4).map((x) => `line ${x.line} ${x.reason}`).join('; ')}${importDlg.result.skipped.length > 4 ? '; …' : ''}. Only the skipped entries are left in the box, so importing again cannot file the others twice.`}
            </p>
          )}
          <GeoJsonImport disabled={!free} onDone={(r) => { refresh(false); toast(r.message); }} />
          {canAnalyse && (
            <p className="hint">
              Have a photo rather than a detector's output?{' '}
              <button type="button" className="linklike" onClick={openPhoto}>
                Analyse a photo
              </button>{' '}
              runs the person detector in this browser.
            </p>
          )}
          <footer>
            <Btn kind="ghost" onClick={() => setImportDlg(null)}>Close</Btn>
            <Btn
              kind="primary"
              busy={busy === 'import'}
              disabled={!free || !importDlg.text.trim()}
              onClick={async () => {
                const r = await run('import', () => call('importDetections', { text: importDlg.text }));
                if (r) {
                  setImportDlg((d) => d && { text: keepSkipped(d.text, r.skipped), result: r });
                  if (r.created.length) toast(`Imported ${r.created.length} detection${r.created.length > 1 ? 's' : ''} for review.`);
                }
              }}
            >
              Import
            </Btn>
          </footer>
        </Dialog>
      )}
      {photoDlg && canAnalyse && (
        <Dialog title="Analyse a photo" onClose={() => setPhotoDlg(false)}>
          {analysePhoto}
          <footer>
            <Btn kind="ghost" onClick={() => setPhotoDlg(false)}>Close</Btn>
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
          <div className="row">
            <label>
              Latitude of the find (optional)
              <input type="text" inputMode="decimal" value={foundDlg.lat} onChange={(e) => setFoundDlg({ ...foundDlg, lat: e.target.value })} {...gridBox((p) => setFoundDlg((d) => d && { ...d, ...p }))} title={GRID_HINT} placeholder="or UTM / MGRS" />
            </label>
            <label>
              Longitude
              <input type="text" inputMode="decimal" value={foundDlg.lon} onChange={(e) => setFoundDlg({ ...foundDlg, lon: e.target.value })} />
            </label>
          </div>
          <label>
            Condition (optional){' '}
            <select value={foundDlg.condition} onChange={(e) => setFoundDlg({ ...foundDlg, condition: e.target.value })} aria-label="Condition when found">
              <option value="">not stated</option>
              <option value="well">Alive and well</option>
              <option value="injured">Injured or ill</option>
              <option value="deceased">Deceased</option>
            </select>
          </label>
          <label>
            Note (optional)
            <textarea value={foundDlg.note} onChange={(e) => setFoundDlg({ ...foundDlg, note: e.target.value })} placeholder="Found by Team 2 near the creek, cold but walking" />
          </label>
          <footer>
            <Btn kind="ghost" onClick={() => setFoundDlg(null)}>
              Cancel
            </Btn>
            <Btn kind="success" onClick={markFound} disabled={!foundDlg.lat.trim() !== !foundDlg.lon.trim()}>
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
          <label className="keys-toggle">
            <input type="checkbox" checked={keysOn} onChange={(e) => setKeys(e.target.checked)} /> Single-key shortcuts on (P, N, U, J, K)
          </label>
          <p className="hint">Click inside the page first so it has the keyboard. Turn the shortcuts off if you use speech input; ? still opens this list.</p>
          <footer>
            <Btn onClick={() => setHelp(false)}>Close</Btn>
          </footer>
        </Dialog>
      )}
    </div>
  );
}

/** A planner row for the consensus dialog, every sector at the middle rating. */
function blankPlanner(data, n) {
  return { planner: '', scores: Object.fromEntries(data.sectors.map((s) => [s.sector, 5])), _n: n };
}
