/**
 * Focus mode: while the quick start leads, the panel the current step needs is outlined and labelled
 * ("Step 2 of 7"), the panels that help with it stay as they are, and the rest are dimmed. Nothing is
 * hidden or disabled: a click or Tab into a dimmed panel reveals it. The page keeps one choice per
 * browser (on by default, a judge who turns it off keeps it off).
 *
 * Plain JS (no JSX) so the planning logic is testable in node.
 */

/** Every panel Focus mode may dim, by element id. Banners, toasts and the top bar are never dimmed. */
export const FOCUS_PANELS = ['teams-panel', 'sectors-mini', 'map-card', 'mission-record', 'needs-now', 'review-card', 'next-move', 'insights'];

/**
 * For each quick start step (its `go` key): the panels to show, most important first. The first one
 * on the page is the highlighted panel; the others stay undimmed. A selector that starts with '.' or
 * contains a space is a CSS selector, anything else an element id.
 */
export const FOCUS_ZONES = {
  review: ['review-card', 'map-card'],
  assign: ['next-move', 'map-card', 'sectors-mini'],
  pod: ['teams-panel', 'needs-now', 'map-card'],
  plan: ['next-move', 'map-card'],
  ask: ['next-move', 'needs-now'],
  found: ['review-card', 'map-card'],
  report: ['.page > section.found'],
};

/** The map is the main picture of the page: it stays at full strength in every step. */
export const NEVER_DIM = 'map-card';

/**
 * What Focus mode does for one step: `primary` (the panel to outline, or null), `keep` (panels left
 * as they are) and `dim` (the rest). `present(sel)` says whether a panel is on the page; `revealed`
 * holds the ids the user opened by clicking or tabbing into them.
 */
export function focusPlan(go, present, revealed = new Set()) {
  const zone = (FOCUS_ZONES[go] ?? []).filter(present);
  const primary = zone[0] ?? null;
  const keep = new Set(zone.slice(1));
  const dim = FOCUS_PANELS.filter((id) => id !== NEVER_DIM && present(id) && !zone.includes(id) && !revealed.has(id));
  return { primary, keep: [...keep], dim };
}

/** The highlighted panel's label, e.g. "Step 2 of 7 · Assign a team". */
export const focusLabel = (qs) => `Step ${qs.next + 1} of ${qs.steps.length} · ${qs.steps[qs.next].label}`;

const FOCUS_KEY = 'sightline.focus';
const DONE_KEY = 'sightline.focus.doneShown';
// Forge iframes can block storage, so every access is guarded; without it the defaults apply each visit.
const read = (k) => {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k, v) => {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    // Storage blocked: the choice lasts for this visit only.
  }
};

/** Focus mode is on unless this browser turned it off. */
export const readFocusOn = () => read(FOCUS_KEY) !== 'off';
export const writeFocusOn = (on) => write(FOCUS_KEY, on ? 'on' : 'off');
/** The "You've seen the core loop" message shows once per browser. */
export const readLoopShown = () => read(DONE_KEY) === '1';
export const writeLoopShown = () => write(DONE_KEY, '1');

const TRIED_KEY = 'sightline.tried';
const BLANK_TRIED = { plan: false, todo: false };
/**
 * The quick start steps the mission itself does not record (planning the shift, asking the Coordinator),
 * kept per mission in this browser, so a reload keeps them and another mission starts without them.
 */
export function readTried(missionId) {
  try {
    const kept = JSON.parse(read(TRIED_KEY) ?? 'null');
    return missionId && kept?.id === missionId ? { plan: !!kept.plan, todo: !!kept.todo } : { ...BLANK_TRIED };
  } catch {
    return { ...BLANK_TRIED };
  }
}
export function writeTried(missionId, step) {
  if (missionId) write(TRIED_KEY, JSON.stringify({ id: missionId, ...readTried(missionId), [step]: true }));
}

const find = (sel) => (/[.\s>#[]/.test(sel) ? document.querySelector(sel) : document.getElementById(sel));

/**
 * Put the plan on the page as data attributes (data-focus="on" | "dim", data-focus-label on the
 * highlighted panel). Data attributes, not classes, so React re-renders never wipe them. With `go`
 * null every mark is removed.
 */
export function applyFocus(go, label, revealed) {
  const marked = document.querySelectorAll('[data-focus]');
  if (!go) {
    marked.forEach((el) => {
      el.removeAttribute('data-focus');
      el.removeAttribute('data-focus-label');
    });
    return;
  }
  const plan = focusPlan(go, (sel) => !!find(sel), revealed);
  const want = new Map();
  // Marking the person found belongs to Review only while a confirmed lead there offers it; over a
  // detection still to answer, that label would name the wrong thing to do.
  const offers = go !== 'found' || plan.primary !== 'review-card' || !!document.querySelector('#review-card [data-found-here]');
  if (plan.primary && offers) want.set(find(plan.primary), 'on');
  plan.dim.forEach((id) => want.set(find(id), 'dim'));
  marked.forEach((el) => {
    if (!want.has(el)) {
      el.removeAttribute('data-focus');
      el.removeAttribute('data-focus-label');
    }
  });
  want.forEach((v, el) => {
    if (!el) return;
    if (el.getAttribute('data-focus') !== v) el.setAttribute('data-focus', v);
    if (v === 'on') {
      if (el.getAttribute('data-focus-label') !== label) el.setAttribute('data-focus-label', label);
    } else el.removeAttribute('data-focus-label');
  });
}

/* ------------------------------------------------------------------------------------------------
 * Mission Brief: the first screen of a mission while the quick start leads. The map shows large with
 * one plain sentence and one button; panels appear as the steps happen, each with a short "New"
 * mark. It is built on the same quick start steps and focus zones as Focus mode above. "Full
 * console" (kept per browser) shows every panel; hiding or finishing the quick start does too, so
 * an experienced user, or a real mission that starts with no photos, is never held on the brief.
 * ---------------------------------------------------------------------------------------------- */

/** Panels a finished step unlocks, on top of the panels its own focus zone already shows. */
export const BRIEF_UNLOCKS = {
  review: ['teams-panel'],
  assign: ['needs-now', 'mission-record'],
  pod: ['sectors-mini'],
  plan: ['insights'],
};

/**
 * The step the brief leads with: the quick start's next step, except that a review step with nothing
 * to review gives way to the first step after it that is not done (a real mission starts with no
 * photos, so it begins with an assignment). The tip step never leads while a later step is done,
 * the same rule as the quick start itself.
 */
export function briefStep(qs, hasQueue) {
  const { steps } = qs;
  // Once the person is found the search is over: only the report is left, whatever was skipped.
  if (steps.some((x) => x.go === 'found' && x.done)) {
    const r = steps.findIndex((x) => x.go === 'report' && !x.done);
    return r === -1 ? null : { ...steps[r], index: r };
  }
  const i = steps.findIndex((s, k) => !s.done && !(s.go === 'review' && !hasQueue) && !(s.tip && steps.slice(k + 1).some((x) => x.done)));
  return i === -1 ? null : { ...steps[i], index: i };
}

/**
 * The panels the brief shows: the map; every panel of a finished step (its focus zone and its
 * unlocks); the focus zone of the step it leads with (Review only after "Start reviewing", so the
 * first screen is the map alone); and anything the user opened. Only ids in FOCUS_PANELS.
 */
export function briefPanels(qs, { hasQueue = false, reviewing = false, revealed = [] } = {}) {
  const on = new Set(['map-card']);
  const add = (id) => FOCUS_PANELS.includes(id) && on.add(id);
  for (const s of qs.steps) {
    if (!s.done) continue;
    (FOCUS_ZONES[s.go] ?? []).forEach(add);
    (BRIEF_UNLOCKS[s.go] ?? []).forEach(add);
  }
  const step = briefStep(qs, hasQueue);
  if (step && (step.go !== 'review' || reviewing)) (FOCUS_ZONES[step.go] ?? []).forEach(add);
  if (reviewing) add('review-card');
  [...revealed].forEach(add);
  return FOCUS_PANELS.filter((id) => on.has(id));
}

/** The panels in `now` that were not in `before`: the ones to mark "New". */
export const newlyUnlocked = (before, now) => (before ? now.filter((id) => !before.includes(id)) : []);

const VIEW_KEY = 'sightline.view';
/** "console" once this browser picked Full console; the brief otherwise. */
export const readConsoleChosen = () => read(VIEW_KEY) === 'console';
export const writeConsoleChosen = (on) => write(VIEW_KEY, on ? 'console' : 'brief');
