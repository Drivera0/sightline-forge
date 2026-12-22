/**
 * Plan sensitivity: what would change the plan, and how cheaply that could be found out.
 *
 * The plan is planTeams (src/lib/searchmap.js) on the map rebuilt from the mission's looks: drone sweep
 * waves, dismissed photo reviews and team searches, replayed in the same order with the same POD
 * ceiling credit (capLook) as the mission's own map. Every function here changes one input on a copy,
 * re-plans, and reports only what moves the plan's order. Nothing is stored; nothing is estimated by
 * a model.
 *
 *   fragility        for each recorded team search: if that team's POD was overstated (cut to the
 *                    lower cross-check figure when one exists and is lower, else to 0.6 x the figure),
 *                    would the plan change? Only searches that change the order are listed.
 *                    groupFragility folds searches with the same effect into one line.
 *   cheapestSearch   every free sector x {30, 50, 70}% POD, costed in minutes (walk in plus the search
 *                    hours a team needs for that POD, src/lib/teams.js): the cheapest search after
 *                    which, if nobody is found, pick 1 changes.
 *   questions        for up to 4 unknowns (a team back with no POD, a field report not judged yet, the
 *                    number of teams, the hours), the plan at both ends of each; only the ones whose
 *                    ends give different plans, largest swing first.
 *
 * A plan context `ctx` holds: prior, grid, sectorsPerSide, podCap, distance (metres by sector, the
 * tie-break), teams, teamPod, exclude (sectors with a team out), first (sectors holding an active
 * lead, in ranking order), and for costs areaKm2, travelKm (by sector) and people.
 * A look is { kind: 'wave' | 'review' | 'search', cells: [[cell, pod]], sector?, ref?, pod?,
 * podTeam?, podCoverage? }, raw (before the ceiling): replay applies capLook in order.
 *
 * Pure.
 */
import { initialState, applyNegativeSearch, recordMissed, capLook, cellsInSector, planTeams, rankSectors, TIE_TOLERANCE } from './searchmap.js';
import { hoursToReach, expectedPod, ASSUMED, MAX_TEAMS } from './teams.js';

/** Cut applied to a reported POD when there is no lower cross-check figure: "if it was nearer 60% of that". */
export const DOUBT_FACTOR = 0.6;
/** The POD levels tried for the cheapest search that would change the plan. */
export const PROBE_PODS = [0.3, 0.5, 0.7];
export const PROBE_WORD = { 0.3: 'hasty', 0.5: 'moderate', 0.7: 'thorough' };
/** Team size the probe searches are costed for when the user gave none. */
export const PROBE_PEOPLE = 4;
export const NOTHING_CHANGES_LINE = 'Nothing else you could tell me changes this plan.';

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
export const minutesText = (m) => {
  const r = Math.round(m);
  if (r < 60) return `${r}-minute`;
  const h = Math.floor(r / 60);
  const mm = r % 60;
  return mm ? `${h} h ${mm} min` : `${h} h`;
};

/** The map after a list of looks, from the starting map. */
export function replay(ctx, looks) {
  let state = initialState({ prior: ctx.prior });
  let missed = ctx.prior.map(() => 1);
  for (const look of looks) {
    if (!look.cells?.length) continue;
    const credited = capLook(missed, look.cells, ctx.podCap ?? 1);
    state = applyNegativeSearch(state, credited);
    missed = recordMissed(missed, credited);
  }
  return { state, missed };
}

/** planTeams on a map, with the context's settings and any overrides. */
export function planOn(ctx, map, over = {}) {
  const o = { ...ctx, ...over };
  return planTeams(map.state, map.missed, o.prior, o.grid, o.sectorsPerSide, {
    teams: o.teams,
    teamPod: o.teamPod,
    exclude: o.exclude ?? [],
    first: o.first ?? [],
    podCap: o.podCap ?? 1,
    distance: o.distance ?? null,
  });
}

const order = (plan) => plan.map((p) => p.sector);
const chanceOf = (plan) => (plan.length ? plan[plan.length - 1].cumulativePos : 0);
export const sameOrder = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** "B3 would be pick 1 instead of C2": the first place two plans differ, or null when they agree. */
export function firstDifference(before, after) {
  const n = Math.max(before.length, after.length);
  for (let k = 0; k < n; k++) {
    if (before[k] !== after[k]) return { pick: k + 1, was: before[k] ?? null, now: after[k] ?? null };
  }
  return null;
}
const differenceText = (d) =>
  d.now && d.was ? `${d.now} would be pick ${d.pick} instead of ${d.was}` : d.now ? `${d.now} would be added as pick ${d.pick}` : `pick ${d.pick} (${d.was}) would drop out`;

/** The POD to test a search against: the lower cross-check figure if it is lower, else DOUBT_FACTOR x the figure. */
export function doubtedPod(look) {
  const cross = [look.podTeam, look.podCoverage].filter((x) => x != null && x > 0);
  if (cross.length === 2 && Math.min(...cross) < look.pod - 1e-9) return { pod: Math.min(...cross), basis: 'cross-check' };
  return { pod: look.pod * DOUBT_FACTOR, basis: 'doubt' };
}

/**
 * Plan fragility: which recorded team searches the plan rests on. For each search look, its POD is cut
 * (doubtedPod) and the map replayed; an item is returned only when the plan's order changes.
 * @returns {Array<{sector, issueKey, reportedPod, testedPod, basis, pick, was, now, topChanges, planNow, planIf, says}>}
 */
export function fragility(ctx, looks) {
  const base = order(planOn(ctx, replay(ctx, looks)));
  const items = [];
  looks.forEach((look, idx) => {
    if (look.kind !== 'search' || !(look.pod > 0)) return;
    const d = doubtedPod(look);
    const changed = looks.map((x, j) => (j === idx ? { ...x, cells: x.cells.map(([c]) => [c, d.pod]) } : x));
    const alt = order(planOn(ctx, replay(ctx, changed)));
    const diff = firstDifference(base, alt);
    if (!diff) return;
    const why = d.basis === 'cross-check' ? 'the lower of the team estimate and the coverage figure' : `${Math.round(DOUBT_FACTOR * 100)}% of what was reported`;
    items.push({
      sector: look.sector,
      issueKey: look.ref ?? null,
      reportedPod: look.pod,
      testedPod: d.pod,
      basis: d.basis,
      pick: diff.pick,
      was: diff.was,
      now: diff.now,
      topChanges: diff.pick === 1,
      planNow: base,
      planIf: alt,
      says: `The plan rests on ${look.sector}'s ${pct(look.pod)}: if that search was nearer ${pct(d.pod)} (${why}), ${differenceText(diff)}.`,
    });
  });
  // Pick 1 first, then by the pick that changes, then by sector.
  return items.sort((a, b) => a.pick - b.pick || a.sector.localeCompare(b.sector));
}

/**
 * Fragility items grouped by effect, so four searches that each would put their own sector at pick 2
 * read as one line. Items group when they change the same pick, displace the same sector, were tested
 * on the same basis, and the sector that moves up is either each item's own sector or the same one.
 * A group of one keeps the item's own sentence. Every group keeps its items (each with its sector and
 * issue key) so a verification search can still be offered per sector.
 * @returns {Array<{says, pick, was, now, basis, topChanges, sectors, items}>} in the order of `items`.
 */
export function groupFragility(items) {
  const groups = new Map();
  for (const f of items) {
    const self = f.now === f.sector;
    const key = `${f.pick}|${f.was ?? ''}|${f.basis}|${self ? '@self' : (f.now ?? '')}`;
    if (!groups.has(key)) groups.set(key, { self, list: [] });
    groups.get(key).list.push(f);
  }
  return [...groups.values()].map(({ self, list }) => {
    const f = list[0];
    const base = { pick: f.pick, was: f.was, now: self && list.length > 1 ? null : f.now, basis: f.basis, topChanges: f.topChanges, sectors: list.map((x) => x.sector), items: list };
    if (list.length === 1) return { ...base, says: f.says };
    const why = f.basis === 'cross-check' ? 'the lower of its team estimate and coverage figure' : `${Math.round(DOUBT_FACTOR * 100)}% of what was reported`;
    const effect = self
      ? f.was
        ? `that sector would be pick ${f.pick} instead of ${f.was}`
        : `that sector would be added as pick ${f.pick}`
      : differenceText(f);
    const named = list.map((x) => `${x.sector} ${pct(x.reportedPod)}`).join(', ');
    return { ...base, says: `The plan rests on ${list.length} earlier searches (${named}): if any of them was nearer ${why}, ${effect}.` };
  });
}

/** A sector's area in km² from a plan context: one number for equal grid sectors, or a number per segment. */
const areaOf = (ctx, sector) => (ctx.areaKm2 !== null && typeof ctx.areaKm2 === 'object' ? ctx.areaKm2[sector] : ctx.areaKm2);

/** Minutes for a team of `people` to walk in and search `sector` to `pod`. */
export function probeMinutes(ctx, sector, pod, people = ctx.people ?? PROBE_PEOPLE) {
  const walkH = (ctx.travelKm?.[sector] ?? 0) / ASSUMED.walkKmh;
  const searchH = hoursToReach({ people, pod, areaKm2: areaOf(ctx, sector) }) ?? 0;
  return (walkH + searchH) * 60;
}

/**
 * The cheapest search that would change pick 1 if it finds nobody. Tries every free sector at each of
 * PROBE_PODS. Searching a sector that holds an active lead also handles that lead, so it leaves `first`.
 * Also returns the costliest search that changes nothing (a thorough one), as the contrast, and whether
 * the top two are tied (within TIE_TOLERANCE) today.
 */
export function cheapestSearch(ctx, looks, { map = null } = {}) {
  const now = map ?? replay(ctx, looks);
  const plan = planOn(ctx, now);
  if (!plan.length) return null;
  const top = plan[0].sector;
  const ranked = rankSectors(now.state, now.missed, ctx.prior, ctx.grid, ctx.sectorsPerSide, { teamPod: ctx.teamPod, exclude: ctx.exclude ?? [], podCap: ctx.podCap ?? 1, distance: ctx.distance ?? null });
  const topTwoTied = ranked.length > 1 && !(ctx.first ?? []).length && ranked[0].pos - ranked[1].pos <= TIE_TOLERANCE;
  const people = ctx.people ?? PROBE_PEOPLE;
  const options = [];
  for (const r of ranked) {
    const cells = cellsInSector(ctx.grid, ctx.sectorsPerSide, r.sector);
    for (const pod of PROBE_PODS) {
      const credited = capLook(now.missed, cells.map((c) => [c, pod]), ctx.podCap ?? 1);
      const after = { state: applyNegativeSearch(now.state, credited), missed: recordMissed(now.missed, credited) };
      const p = planOn(ctx, after, { first: (ctx.first ?? []).filter((x) => x !== r.sector) });
      options.push({ sector: r.sector, pod, minutes: probeMinutes(ctx, r.sector, pod, people), newTop: p[0]?.sector ?? null, changes: (p[0]?.sector ?? null) !== top });
    }
  }
  const cheapest = options.filter((o) => o.changes).sort((a, b) => a.minutes - b.minutes || a.pod - b.pod || a.sector.localeCompare(b.sector))[0] ?? null;
  const contrast =
    options.filter((o) => !o.changes && o.pod === PROBE_PODS[PROBE_PODS.length - 1]).sort((a, b) => b.minutes - a.minutes || a.sector.localeCompare(b.sector))[0] ?? null;
  const word = (o) => PROBE_WORD[o.pod] ?? '';
  const costText = (o) => `A ${minutesText(o.minutes)}`;
  let says;
  if (cheapest) {
    const lead = (ctx.first ?? []).includes(cheapest.sector) ? ` (the same search also checks the lead in ${cheapest.sector})` : '';
    says =
      `${costText(cheapest)} ${word(cheapest)} search of ${cheapest.sector} at ${pct(cheapest.pod)} is the cheapest search that could change the top pick: if nobody is found there, ${cheapest.newTop} becomes pick 1${lead}.` +
      (contrast ? ` A ${word(contrast)} search of ${contrast.sector} at ${pct(contrast.pod)} (${minutesText(contrast.minutes).replace(/-minute$/, ' min')}) would change nothing.` : '');
  } else {
    says = `No single search of 30, 50 or 70% POD that finds nobody would move ${top} off pick 1.`;
  }
  return {
    top,
    topTwoTied,
    people,
    cheapest: cheapest ? { ...cheapest, minutes: Math.round(cheapest.minutes) } : null,
    contrast: contrast ? { ...contrast, minutes: Math.round(contrast.minutes) } : null,
    says,
    assumptions: `Costed for a team of ${people}: walk in at ${ASSUMED.walkKmh} km/h from the last known point, then ${ASSUMED.searchKmh} km of track per searcher per hour with a ${ASSUMED.sweepWidthM} m sweep width (POD = 1 - e^(-W/S)).`,
  };
}

/**
 * Questions that change the plan. `unknowns` (at most 4 are used) are:
 *   { kind: 'pod', sector, issueKey }       a team is back and its POD is not recorded: 30% vs 90%
 *   { kind: 'report', id, sector, issueKey } a field report not judged yet: credible lead vs not
 *   { kind: 'teams' }                         the number of teams was not given: 1 vs MAX_TEAMS
 *   { kind: 'hours', people }                 the hours were not given: 1 h vs 12 h of expected POD
 * Each is planned at both ends; only those whose plans differ are returned, largest swing (difference
 * in the plan's chance of a find, in percentage points) first. `rankIndex` orders leads like the ranking.
 * `deadline` (ms timestamp) stops early so an action stays inside its time limit.
 */
export function questionsThatChangeThePlan(ctx, looks, unknowns, { map = null, rankIndex = {}, deadline = Infinity } = {}) {
  const now = map ?? replay(ctx, looks);
  const out = [];
  const leadsWith = (extra) => [...new Set([...(ctx.first ?? []), extra])].sort((a, b) => (rankIndex[a] ?? 99) - (rankIndex[b] ?? 99));
  for (const u of unknowns.slice(0, 4)) {
    if (Date.now() > deadline) break;
    let low;
    let high;
    let ask;
    let lowText;
    let highText;
    if (u.kind === 'pod') {
      const cells = cellsInSector(ctx.grid, ctx.sectorsPerSide, u.sector);
      const at = (pod) => {
        const credited = capLook(now.missed, cells.map((c) => [c, pod]), ctx.podCap ?? 1);
        return planOn(ctx, { state: applyNegativeSearch(now.state, credited), missed: recordMissed(now.missed, credited) }, {
          exclude: (ctx.exclude ?? []).filter((x) => x !== u.sector),
          first: (ctx.first ?? []).filter((x) => x !== u.sector),
        });
      };
      low = at(0.3);
      high = at(0.9);
      ask = `How thoroughly did the team for ${u.sector} search${u.issueKey ? ` (${u.issueKey})` : ''}?`;
      lowText = 'at 30%';
      highText = 'at 90%';
    } else if (u.kind === 'report') {
      low = planOn(ctx, now);
      high = planOn(ctx, now, { first: leadsWith(u.sector) });
      ask = `Is ${u.id} in ${u.sector} a credible lead${u.issueKey ? ` (${u.issueKey})` : ''}?`;
      lowText = 'if not';
      highText = 'if it is';
    } else if (u.kind === 'teams') {
      low = planOn(ctx, now, { teams: 1 });
      high = planOn(ctx, now, { teams: MAX_TEAMS });
      ask = 'How many teams can you send?';
      lowText = 'with 1 team';
      highText = `with ${MAX_TEAMS} teams`;
    } else if (u.kind === 'hours') {
      const top = planOn(ctx, now)[0]?.sector;
      if (!top) continue;
      const podAt = (hours) => Math.max(0.05, expectedPod({ people: u.people ?? PROBE_PEOPLE, hours, areaKm2: areaOf(ctx, top), travelKm: ctx.travelKm?.[top] ?? 0, podCap: ctx.podCap ?? 1 }).pod);
      const pl = podAt(1);
      const ph = podAt(12);
      low = planOn(ctx, now, { teamPod: pl });
      high = planOn(ctx, now, { teamPod: ph });
      ask = 'How many hours do the teams have?';
      lowText = `with 1 h (expected POD about ${pct(pl)})`;
      highText = `with 12 h (about ${pct(ph)})`;
    } else continue;
    const lo = order(low);
    const hi = order(high);
    if (sameOrder(lo, hi)) continue;
    const swing = Math.abs(chanceOf(high) - chanceOf(low));
    const planText = (p) => `${order(p).join(', ')} (${pct(chanceOf(p))} chance of a find)`;
    out.push({
      unknown: u.kind,
      ...(u.sector ? { sector: u.sector } : {}),
      ...(u.id ? { id: u.id } : {}),
      ...(u.issueKey ? { issueKey: u.issueKey } : {}),
      ask,
      ifLow: { assume: lowText, plan: lo, chance: chanceOf(low) },
      ifHigh: { assume: highText, plan: hi, chance: chanceOf(high) },
      swingPoints: Math.round(swing * 1000) / 10,
      says: `${ask} ${lowText[0].toUpperCase()}${lowText.slice(1)}, the plan is ${planText(low)}; ${highText}, it is ${planText(high)}.`,
    });
  }
  out.sort((a, b) => b.swingPoints - a.swingPoints || a.ask.localeCompare(b.ask));
  return { questions: out, line: out.length ? null : NOTHING_CHANGES_LINE };
}
