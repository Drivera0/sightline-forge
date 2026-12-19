/**
 * Coverage cross-check for a returned team's search result.
 *
 * A team's own POD estimate is a judgement made at the end of a long day, and search managers find it
 * subjective. Search theory gives a second figure from the effort itself: a team walking parallel
 * tracks S metres apart with an effective sweep width W metres achieves coverage C = W / S, and with
 * Koopman's exponential detection function its POD is 1 - e^(-C) (US Coast Guard / NavCen, "Theory
 * of Search").
 *
 * Policy, used everywhere a search result is recorded:
 *   - effort only           -> the map uses the coverage POD (continuous, not rounded to a preset);
 *   - team estimate only    -> the map uses the team's POD, as before;
 *   - both                  -> the map uses the LOWER of the two, so a sector is never credited with
 *                              more searching than either figure supports. Both are kept and shown.
 * The coverage POD is held at the mission's POD ceiling (podCap), like every other POD in the app.
 *
 * Pure functions, shared by the backend and the mission page.
 */
import { podFromEffort } from './searchmap.js';

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const metres = (x) => `${Math.round(Number(x) * 10) / 10} m`;
const onePlace = (x) => `${Math.round(x * 1000) / 10}%`;

/**
 * The POD a search result is credited with on the map.
 * @param {{podTeam?: number|null, effort?: {spacingM: number, sweepWidthM: number}|null, podCap?: number}} input
 * @returns {{pod: number, podTeam: number|null, podCoverage: number|null, coverage: number|null,
 *   effort: {spacingM: number, sweepWidthM: number}|null, basis: 'team'|'coverage'|'lower-of-two'}}
 */
export function crossCheckPod({ podTeam = null, effort = null, podCap = 1 } = {}) {
  const team = podTeam != null && podTeam > 0 ? Number(podTeam) : null;
  let podCoverage = null;
  let coverage = null;
  let eff = null;
  if (effort) {
    const r = podFromEffort(effort);
    eff = { spacingM: Number(effort.spacingM), sweepWidthM: Number(effort.sweepWidthM) };
    coverage = round6(r.coverage);
    podCoverage = round6(Math.min(r.pod, podCap));
  }
  if (team == null && podCoverage == null) throw new Error('Give the team\'s POD estimate, or the track spacing and sweep width, or both.');
  if (team == null) return { pod: podCoverage, podTeam: null, podCoverage, coverage, effort: eff, basis: 'coverage' };
  if (podCoverage == null) return { pod: team, podTeam: team, podCoverage: null, coverage: null, effort: null, basis: 'team' };
  return { pod: Math.min(team, podCoverage), podTeam: team, podCoverage, coverage, effort: eff, basis: 'lower-of-two' };
}

/**
 * One line that shows where the credited POD came from, or null for a team-only result (nothing to
 * cross-check). Coverage only: "Coverage says 71.3% (sweep 25 m, spacing 20 m); no team estimate given". Both: "Team estimate 70% · coverage says 55% (sweep 25 m, spacing 20 m) · map uses 55%".
 * @param {{pod: number, podTeam?: number|null, podCoverage?: number|null, effort?: object|null}} rec
 * @param {(x: number) => string} fmt percentage formatter (default: one decimal place)
 */
export function podNote(rec, fmt = onePlace) {
  if (!rec || rec.podCoverage == null || !rec.effort) return null;
  const effort = `sweep ${metres(rec.effort.sweepWidthM)}, spacing ${metres(rec.effort.spacingM)}`;
  if (rec.podTeam == null) return `Coverage says ${fmt(rec.podCoverage)} (${effort}); no team estimate given`;
  const parts = [`Team estimate ${fmt(rec.podTeam)}`];
  parts.push(`coverage says ${fmt(rec.podCoverage)} (${effort})`);
  parts.push(`map uses ${fmt(rec.pod)}`);
  const line = parts.join(' · ');
  return line[0].toUpperCase() + line.slice(1);
}
