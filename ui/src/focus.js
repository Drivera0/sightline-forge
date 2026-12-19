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

/**
 * What Focus mode does for one step: `primary` (the panel to outline, or null), `keep` (panels left
 * as they are) and `dim` (the rest). `present(sel)` says whether a panel is on the page; `revealed`
 * holds the ids the user opened by clicking or tabbing into them.
 */
export function focusPlan(go, present, revealed = new Set()) {
  const zone = (FOCUS_ZONES[go] ?? []).filter(present);
  const primary = zone[0] ?? null;
  const keep = new Set(zone.slice(1));
  const dim = FOCUS_PANELS.filter((id) => present(id) && !zone.includes(id) && !revealed.has(id));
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
  if (plan.primary) want.set(find(plan.primary), 'on');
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
