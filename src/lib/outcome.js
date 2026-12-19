/**
 * What the team searches so far were worth, and what the same effort would have been worth sent out
 * in map order: the one number that shows on screen what ranking sectors by chance buys.
 *
 * Both figures are measured on the mission's starting map (the chance each cell held before any
 * search), so they are comparable and neither depends on how the map was later redistributed:
 *
 *   teamChance  the chance the recorded team searches would have found the person, wherever the
 *               starting map put them: sum over cells of prior x (1 - product of (1 - POD)).
 *   topChance   the same searches sent, one at a time, to the sector where each adds the most chance:
 *               the upper yardstick, so the page shows how close the teams came, not only how far
 *               ahead of map order they are.
 *   gridChance  the same number of searches at the same PODs, sent to sectors in map order instead
 *               (A1, A2, ... or the segments in their listed order), each whole sector at its POD.
 *
 * Drone sweeps and photo review are left out of both: this compares where the teams were sent.
 * A model figure, not field evidence: it says how the two orders score on this mission's own map.
 * Pure functions; no Forge imports.
 */

/** Chance that team searches of `pods`, sent to `labels` in order (wrapping round), would have found the person. */
export function gridOrderChance(sectorPrior, labels, pods, podCap = 1) {
  if (!labels.length) return 0;
  const missed = Object.fromEntries(labels.map((l) => [l, 1]));
  pods.forEach((pod, k) => {
    const s = labels[k % labels.length];
    missed[s] = Math.max(1 - podCap, missed[s] * (1 - pod));
  });
  return labels.reduce((sum, l) => sum + (sectorPrior[l] ?? 0) * (1 - missed[l]), 0);
}

/**
 * The upper yardstick: the same searches at the same PODs, each sent in turn to the whole sector where
 * it adds the most chance of a find on the starting map (a sector already searched counts for less).
 * One search at a time, so it is a strong plan for this map, not a proven best.
 */
export function topOrderChance(sectorPrior, labels, pods, podCap = 1) {
  if (!labels.length) return 0;
  const missed = Object.fromEntries(labels.map((l) => [l, 1]));
  const after = (l, pod) => Math.max(1 - podCap, missed[l] * (1 - pod));
  // The most thorough searches are handed out first, so a weak search is never spent on the best sector.
  for (const pod of [...pods].sort((a, b) => b - a)) {
    let best = labels[0];
    let gain = -1;
    for (const l of labels) {
      const g = (sectorPrior[l] ?? 0) * (missed[l] - after(l, pod));
      if (g > gain) [best, gain] = [l, g];
    }
    missed[best] = after(best, pod);
  }
  return labels.reduce((sum, l) => sum + (sectorPrior[l] ?? 0) * (1 - missed[l]), 0);
}

/** Chance that the team searches actually recorded would have found the person. `looks` are [[cell, pod], ...] lists. */
export function teamSearchChance(prior, looks, podCap = 1) {
  const missed = new Float64Array(prior.length).fill(1);
  for (const cells of looks) for (const [c, pod] of cells) missed[c] = Math.max(1 - podCap, missed[c] * (1 - pod));
  let sum = 0;
  for (let c = 0; c < prior.length; c++) sum += prior[c] * (1 - missed[c]);
  return sum;
}

/**
 * The comparison for a mission: `searches` are the recorded team searches, oldest first, each
 * { sector, pod, cells: [[cell, pod], ...] }. Returns null when no team search is recorded yet.
 */
export function searchOutcome({ prior, sectorPrior, labels, searches, podCap = 1 }) {
  if (!searches.length) return null;
  const teamChance = teamSearchChance(prior, searches.map((x) => x.cells), podCap);
  const gridChance = gridOrderChance(sectorPrior, labels, searches.map((x) => x.pod), podCap);
  return {
    searches: searches.length,
    teamChance,
    gridChance,
    // The same searches sent, one at a time, to the sector where each adds the most chance.
    // Never below what the teams scored: a track that crosses sectors can beat whole-sector searches.
    topChance: Math.max(teamChance, topOrderChance(sectorPrior, labels, searches.map((x) => x.pod), podCap)),
    // The sectors map order would have sent those teams to, for the words on the page.
    gridSectors: searches.map((_, k) => labels[k % labels.length]),
  };
}

/**
 * When the person is found: which team (in the order teams were sent) first went to the sector they
 * were found in, and which team map order would have sent there. `dispatches` are { sector, at },
 * any order; only teams sent before the find count. Returns null if no team was sent to that sector.
 */
export function foundStory({ foundSector, foundAt, dispatches, labels }) {
  const sent = dispatches.filter((d) => !foundAt || d.at <= foundAt).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const k = sent.findIndex((d) => d.sector === foundSector);
  const g = labels.indexOf(foundSector);
  if (k === -1 || g === -1) return null;
  return { teamNumber: k + 1, gridNumber: g + 1, sectors: labels.length };
}

/** Training only: how long after a team is sent to a confirmed person's sector the simulated radio call comes in. */
export const RADIO_DELAY_MS = 20_000;

/**
 * Training only: the simulated radio call. A team is out in a sector that holds a detection a
 * reviewer confirmed and the training data labels a real person; RADIO_DELAY_MS after the later of
 * the two (team sent, detection confirmed) the team "radios" that it reached them. Returns
 * { sector, detectionId, issueKey, at } for the earliest such call due by `now`, else null.
 * `teams` are { sector, sentAt }, `confirmed` are { id, sector, decidedAt, issueKey } (true persons only).
 */
export function radioCall({ teams, confirmed, now }) {
  let best = null;
  for (const t of teams) {
    for (const d of confirmed) {
      if (d.sector !== t.sector) continue;
      const since = Math.max(Date.parse(t.sentAt) || 0, Date.parse(d.decidedAt) || 0);
      const at = since + RADIO_DELAY_MS;
      if (at <= now && (!best || at < best.atMs)) best = { sector: t.sector, detectionId: d.id, issueKey: d.issueKey ?? null, atMs: at };
    }
  }
  return best ? { sector: best.sector, detectionId: best.detectionId, issueKey: best.issueKey, at: new Date(best.atMs).toISOString() } : null;
}
