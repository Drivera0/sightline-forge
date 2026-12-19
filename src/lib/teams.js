/**
 * Teams for "plan several teams" and "plan the shift": how many to plan, their names and sizes from a
 * plain list ("Team A 4 people, Team B 2 people"), and the expected POD a team of a given size can
 * reach in a sector, from the coverage model the app already uses for returned teams
 * (POD = 1 - e^(-W/S), src/lib/searchmap.js podFromEffort).
 *
 * The expected POD is a planning estimate on stated assumptions, never a measured result:
 *   - effective sweep width W = 20 m for one ground searcher (a planning figure; a team's measured W
 *     replaces it when they report their effort);
 *   - each searcher covers 1 km of search track an hour;
 *   - the team walks to the sector centre in a straight line from the last known point at 3 km/h,
 *     and that walk comes out of the hours available;
 *   - 4 hours available when the user gives none.
 * Total track L = people x 1 km/h x search hours; spread over the sector's area A, the track spacing
 * is S = A / L, so coverage is W / S and POD = 1 - e^(-W/S), held at the mission's POD ceiling.
 *
 * Pure functions.
 */
import { podFromEffort } from './searchmap.js';

export const DEFAULT_TEAMS = 3;
export const MAX_TEAMS = 6;
export const ASSUMED = { sweepWidthM: 20, searchKmh: 1, walkKmh: 3, hours: 4 };
const MAX_PEOPLE = 50;
const MAX_HOURS = 24;

const blank = (v) => v == null || (typeof v === 'string' && /^\s*(null|undefined)?\s*$/i.test(v));
const PEOPLE_WORD = '(?:people|persons?|searchers?|members?|ppl|pax)';

/**
 * Team names and sizes from a plain list. Teams are separated by commas, semicolons, new lines or
 * "and"; in each, the size is the number followed by a word like "people" (or else the last number),
 * and the rest is the name. "Team A 4 people, Team B (2)" -> [{name: 'Team A', people: 4},
 * {name: 'Team B', people: 2}]. A team with no readable size has people null.
 */
export function parseTeamNotes(text) {
  if (blank(text)) return [];
  const chunks = String(text)
    .split(/[,;\n]+|\s+and\s+|\s*\+\s*/i)
    .map((c) => c.trim())
    .filter(Boolean);
  return chunks.map((chunk, i) => {
    let m = new RegExp(`(\\d+)\\s*${PEOPLE_WORD}\\b`, 'i').exec(chunk);
    // "Team 2" alone is a name, not a team of two.
    if (!m && !/^team\s*\d+$/i.test(chunk)) {
      const all = [...chunk.matchAll(/\((\d+)\)|(\d+)\s*$/g)];
      m = all.length ? all[all.length - 1] : null;
    }
    const n = m ? Number(m[1] ?? m[2]) : NaN;
    const people = Number.isInteger(n) && n >= 1 && n <= MAX_PEOPLE ? n : null;
    const name = (m ? chunk.slice(0, m.index) + chunk.slice(m.index + m[0].length) : chunk)
      .replace(/[():-]+/g, ' ')
      .replace(/\b(with|of|has)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    return { name: name || `Team ${i + 1}`, people };
  });
}

/**
 * How many teams to plan, the same rule for plan-teams and plan-shift: 1 to 6; blank means 3 (or the
 * number of teams in teamNotes); a number outside 1 to 6 is held at the nearest end and `note` says
 * so; a fraction is rounded. `teams` may also be the team list itself ("Team A 4 people, ...").
 * Returns { count, asked, note, teams: [{ name, people }] } with `teams` of length `count`.
 */
export function teamCount({ teams, teamNotes } = {}) {
  let notes = blank(teamNotes) ? null : String(teamNotes);
  let raw = blank(teams) ? null : teams;
  // The model put the team list in teams: read it as the list.
  if (raw != null && typeof raw === 'string' && /[a-z]/i.test(raw) && !Number.isFinite(Number(raw))) {
    if (!notes && parseTeamNotes(raw).some((t) => t.people)) {
      notes = raw;
      raw = null;
    }
  }
  const listed = parseTeamNotes(notes);
  const notesParts = [];
  let count;
  let asked = null;
  if (raw != null) {
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isFinite(n)) {
      count = listed.length || DEFAULT_TEAMS;
      notesParts.push(`"${String(raw).slice(0, 40)}" is not a number of teams, so Sightline planned ${count}${listed.length ? ', the teams in the list' : ', the default'}.`);
    } else {
      asked = n;
      count = Math.round(n);
      if (count !== n && count >= 1 && count <= MAX_TEAMS) notesParts.push(`Planned ${count} teams (asked for ${n}, rounded).`);
    }
  } else {
    count = listed.length || DEFAULT_TEAMS;
  }
  if (listed.length && listed.length > count) {
    notesParts.push(`The team list names ${listed.length} teams, so Sightline planned ${listed.length}.`);
    count = listed.length;
  }
  if (count > MAX_TEAMS) {
    notesParts.push(`Planned ${MAX_TEAMS} teams, the most Sightline plans at once (asked for ${asked ?? count}).`);
    count = MAX_TEAMS;
  } else if (count < 1) {
    notesParts.push(`Planned 1 team, the fewest Sightline plans (asked for ${asked ?? count}).`);
    count = 1;
  }
  const list = Array.from({ length: count }, (_, i) => listed[i] ?? { name: `Team ${i + 1}`, people: null });
  return { count, asked, note: notesParts.length ? notesParts.join(' ') : null, teams: list };
}

/**
 * Hours a team can spend, from the user's input: 0.5 to 24, or the assumed 4 with a note.
 * Returns { hours, given, note }.
 */
export function hoursFrom(input) {
  if (blank(input)) return { hours: ASSUMED.hours, given: false, note: null };
  const h = parseFloat(String(input));
  if (Number.isFinite(h) && h >= 0.5 && h <= MAX_HOURS) return { hours: h, given: true, note: null };
  return { hours: ASSUMED.hours, given: false, note: `hoursAvailable "${String(input).slice(0, 20)}" is not 0.5 to ${MAX_HOURS} hours, so ${ASSUMED.hours} hours were assumed.` };
}

/**
 * Expected POD for a team of `people` searching one sector, on the assumptions above.
 * @returns {{pod: number, searchHours: number, walkMinutes: number, trackKm: number, spacingM: number|null, coverage: number}}
 */
export function expectedPod({ people, hours, areaKm2, travelKm, podCap = 1, assumed = ASSUMED }) {
  const walkHours = travelKm / assumed.walkKmh;
  const searchHours = Math.max(0, hours - walkHours);
  const trackKm = people * assumed.searchKmh * searchHours;
  const walkMinutes = Math.round(walkHours * 60);
  const hoursToCap = podCap < 1 ? hoursToReach({ people, pod: podCap, areaKm2, assumed }) : null;
  if (!(trackKm > 0)) return { pod: 0, searchHours, walkMinutes, trackKm: 0, spacingM: null, coverage: 0, capped: false, hoursToCap };
  const spacingM = (areaKm2 * 1e6) / (trackKm * 1000);
  const { pod, coverage } = podFromEffort({ spacingM, sweepWidthM: assumed.sweepWidthM });
  return { pod: Math.min(pod, podCap), searchHours, walkMinutes, trackKm, spacingM, coverage, capped: pod >= podCap, hoursToCap };
}

/**
 * Hours of searching a team of `people` needs to reach `pod` in a sector of `areaKm2`, on the same
 * assumptions: coverage W/S = -ln(1 - pod), so the track needed is -ln(1 - pod) x A / W.
 */
export function hoursToReach({ people, pod, areaKm2, assumed = ASSUMED }) {
  if (!(people > 0) || !(pod > 0 && pod < 1)) return null;
  const trackM = (-Math.log(1 - pod) * areaKm2 * 1e6) / assumed.sweepWidthM;
  return trackM / 1000 / (people * assumed.searchKmh);
}
