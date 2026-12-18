/**
 * Mission state and the operations behind every button.
 *
 * Storage layout (Forge Key-Value Store), one mission per Jira project:
 *   m:<PROJECT>                 mission record: kind, start time, waves released, issue type
 *   m:<PROJECT>:det:<ID>        one detection: issue key, decision, who decided, when
 *   m:<PROJECT>:asg:<SECTOR>    one sector assignment: issue key, status, POD when searched
 * Each decision has its own key, so two people deciding at once never overwrite each other.
 * The probability map is not stored: it is recomputed from these records on every read, which keeps
 * it consistent with what the team has actually decided.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import training from '../data/training-mission.js';
import {
  initialState,
  applyNegativeSearch,
  recordMissed,
  cellsInSector,
  sectorLabels,
  rankSectors,
  sectorProbabilities,
  sectorCoverage,
} from '../lib/searchmap.js';
import * as jira from './jira.js';
import { renderMapSvg } from './mapsvg.js';

const LABEL = 'sightline';
const LABEL_TRAINING = 'sightline-training';
const LABEL_DETECTION = 'sightline-detection';
const LABEL_ASSIGNMENT = 'sightline-assignment';
const DECISION_LABELS = {
  confirmed: 'sightline-confirmed',
  dismissed: 'sightline-dismissed',
  unsure: 'sightline-unsure',
};
export const PROPERTY = 'sightline';
const TEAM_POD_DEFAULT = 0.6;
const POD_CHOICES = [0.3, 0.5, 0.7, 0.9];

const missionKey = (p) => `m:${p}`;
const detKey = (p, id) => `m:${p}:det:${id}`;
const asgKey = (p, s) => `m:${p}:asg:${s}`;

const detectionById = new Map(training.detections.map((d) => [d.id, d]));

async function listByPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function load(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) return { mission: null, decisions: {}, assignments: {} };
  const [dets, asgs] = await Promise.all([
    listByPrefix(`${missionKey(projectKey)}:det:`),
    listByPrefix(`${missionKey(projectKey)}:asg:`),
  ]);
  const decisions = Object.fromEntries(dets.map((r) => [r.key.split(':det:')[1], r.value]));
  const assignments = Object.fromEntries(asgs.map((r) => [r.key.split(':asg:')[1], r.value]));
  return { mission, decisions, assignments };
}

/** Rebuild the probability map from the mission's records. */
function computeMap(mission, decisions, assignments) {
  const { grid, sectorsPerSide, params } = training;
  let state = initialState(training);
  let missed = Array(state.p.length).fill(1);
  const apply = (cells) => {
    state = applyNegativeSearch(state, cells);
    missed = recordMissed(missed, cells);
  };
  for (const wave of training.waves.slice(0, mission.wavesReleased)) apply(wave.cells);
  const reviewPod = Math.min(params.reviewPod, params.podCap);
  for (const [id, d] of Object.entries(decisions)) {
    if (d.decision === 'dismissed') apply(detectionById.get(id).cells.map((c) => [c, reviewPod]));
  }
  for (const [sector, a] of Object.entries(assignments)) {
    if (a.status === 'searched') apply(cellsInSector(grid, sectorsPerSide, sector).map((c) => [c, a.pod]));
  }
  return { state, missed, grid, sectorsPerSide };
}

function releasedDetections(mission) {
  return training.waves.slice(0, mission.wavesReleased).flatMap((w) => w.detections);
}

function recommend(map, decisions, assignments) {
  const open = Object.entries(assignments).filter(([, a]) => a.status !== 'searched').map(([s]) => s);
  const ranked = rankSectors(map.state, map.missed, training.prior, map.grid, map.sectorsPerSide, {
    teamPod: TEAM_POD_DEFAULT,
    exclude: open,
  });
  const confirmedSectors = new Set(
    Object.entries(decisions)
      .filter(([, d]) => d.decision === 'confirmed')
      .map(([id]) => detectionById.get(id).sector),
  );
  return ranked.slice(0, 3).map((r) => ({
    ...r,
    teamPod: TEAM_POD_DEFAULT,
    confirmedSighting: confirmedSectors.has(r.sector),
    reason:
      `${pct(r.poa)} chance the person is in ${r.sector}; searched so far to ${pct(r.coverage)} POD. ` +
      `A team searching it at ${pct(TEAM_POD_DEFAULT)} POD would find them with ${pct(r.pos)} probability.`,
  }));
}

const pct = (x) => `${Math.round(x * 1000) / 10}%`;

// ---------- reads ----------

export async function getMission(projectKey) {
  const { mission, decisions, assignments } = await load(projectKey);
  if (!mission) return { started: false, name: training.name, totalWaves: training.waves.length };
  const map = computeMap(mission, decisions, assignments);
  const poa = sectorProbabilities(map.state, map.grid, map.sectorsPerSide);
  const coverage = sectorCoverage(map.missed, training.prior, map.grid, map.sectorsPerSide);
  const released = releasedDetections(mission);
  const detections = released.map((id) => {
    const d = detectionById.get(id);
    const rec = decisions[id] ?? {};
    return {
      id,
      sector: d.sector,
      confidence: d.confidence,
      issueKey: rec.issueKey ?? null,
      decision: rec.decision ?? 'pending',
      decidedBy: rec.decidedBy ?? null,
      decidedAt: rec.decidedAt ?? null,
    };
  });
  const events = [
    ...detections.filter((d) => d.decidedAt).map((d) => ({ at: d.decidedAt, by: d.decidedBy, what: `${d.id} ${d.decision}`, issueKey: d.issueKey })),
    ...Object.entries(assignments).flatMap(([s, a]) => [
      { at: a.createdAt, by: a.createdBy, what: `Sector ${s} assigned`, issueKey: a.issueKey },
      ...(a.searchedAt ? [{ at: a.searchedAt, by: a.searchedBy, what: `Sector ${s} searched at ${pct(a.pod)} POD`, issueKey: a.issueKey }] : []),
    ]),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 12);
  // Review queue: the most confident undecided detection first, so the likeliest sightings are seen first.
  const pendingList = detections.filter((d) => d.decision === 'pending' && d.issueKey).sort((a, b) => b.confidence - a.confidence);
  const next = pendingList[0];
  const queue = next
    ? {
        id: next.id,
        issueKey: next.issueKey,
        confidence: next.confidence,
        sector: next.sector,
        crop: `data:image/jpeg;base64,${detectionById.get(next.id).crop}`,
        remaining: pendingList.length,
        highConfidence: pendingList.filter((d) => d.confidence >= 0.5).length,
      }
    : null;
  return {
    started: true,
    queue,
    name: training.name,
    simulatedPath: training.simulatedPath,
    attribution: training.attribution,
    startedAt: mission.startedAt,
    wavesReleased: mission.wavesReleased,
    totalWaves: training.waves.length,
    outside: map.state.outside,
    sectors: sectorLabels(map.sectorsPerSide).map((s) => ({
      sector: s,
      poa: poa[s],
      coverage: coverage[s],
      assignment: assignments[s] ? { issueKey: assignments[s].issueKey, status: assignments[s].status, pod: assignments[s].pod ?? null } : null,
    })),
    detections,
    recommendations: recommend(map, decisions, assignments),
    events,
    mapSvg: renderMapSvg({
      state: map.state,
      grid: map.grid,
      sectorsPerSide: map.sectorsPerSide,
      lkp: training.lkp,
      detections: detections.map((d) => ({ ...d, lat: detectionById.get(d.id).lat, lon: detectionById.get(d.id).lon })),
      assignments,
    }),
  };
}

/** What the issue panel needs for one issue. */
export async function getIssueView(projectKey, issueKey) {
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (!prop) return { kind: 'none' };
  const { mission, decisions, assignments } = await load(projectKey);
  if (!mission) return { kind: 'stale' };
  if (prop.kind === 'detection') {
    const d = detectionById.get(prop.id);
    const rec = decisions[prop.id] ?? {};
    return {
      kind: 'detection',
      id: d.id,
      confidence: d.confidence,
      sector: d.sector,
      lat: d.lat,
      lon: d.lon,
      frame: d.frame,
      crop: `data:image/jpeg;base64,${d.crop}`,
      decision: rec.decision ?? 'pending',
      decidedBy: rec.decidedBy ?? null,
      decidedAt: rec.decidedAt ?? null,
      reviewPod: Math.min(training.params.reviewPod, training.params.podCap),
      simulatedPath: training.simulatedPath,
      attribution: training.attribution,
    };
  }
  if (prop.kind === 'assignment') {
    const a = assignments[prop.sector] ?? {};
    const map = computeMap(mission, decisions, assignments);
    const coverage = sectorCoverage(map.missed, training.prior, map.grid, map.sectorsPerSide);
    const poa = sectorProbabilities(map.state, map.grid, map.sectorsPerSide);
    return {
      kind: 'assignment',
      sector: prop.sector,
      status: a.status ?? 'open',
      pod: a.pod ?? null,
      searchedBy: a.searchedBy ?? null,
      searchedAt: a.searchedAt ?? null,
      coverage: coverage[prop.sector],
      poa: poa[prop.sector],
      podChoices: POD_CHOICES,
    };
  }
  return { kind: 'none' };
}

// ---------- writes ----------

export async function startTraining(projectKey, accountId) {
  const existing = await kvs.get(missionKey(projectKey));
  if (existing) throw new Error('A mission is already running in this project. Reset it first.');
  const issueTypeId = await jira.pickIssueType(projectKey);
  await kvs.set(missionKey(projectKey), {
    kind: 'training',
    startedAt: new Date().toISOString(),
    startedBy: accountId,
    wavesReleased: 0,
    issueTypeId,
  });
  return releaseNextWave(projectKey);
}

/** Release the next drone sweep wave: its coverage goes on the map and its detections become issues. */
export async function releaseNextWave(projectKey) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error('No mission is running in this project.');
  if (mission.wavesReleased >= training.waves.length) return { done: true, wavesReleased: mission.wavesReleased };
  const wave = training.waves[mission.wavesReleased];
  await kvs.set(missionKey(projectKey), { ...mission, wavesReleased: mission.wavesReleased + 1 });

  const created = [];
  // Three at a time keeps well inside the resolver time limit and Jira's rate limits.
  for (let i = 0; i < wave.detections.length; i += 3) {
    const batch = wave.detections.slice(i, i + 3);
    created.push(...(await Promise.all(batch.map((id) => createDetectionIssue(projectKey, mission.issueTypeId, id, wave.wave)))));
  }
  return { done: mission.wavesReleased + 1 >= training.waves.length, wavesReleased: mission.wavesReleased + 1, created };
}

async function createDetectionIssue(projectKey, issueTypeId, id, waveNumber) {
  const d = detectionById.get(id);
  const conf = Math.round(d.confidence * 100);
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId,
    summary: `Detection ${d.id}: possible person, ${conf}% confidence, sector ${d.sector}`,
    labels: [LABEL, LABEL_TRAINING, LABEL_DETECTION],
    properties: { [PROPERTY]: { kind: 'detection', id: d.id, sector: d.sector, mission: 'training' } },
    description: {
      type: 'doc',
      version: 1,
      content: [
        jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Real HERIDAL photo on a simulated flight path; no real search.')),
        jira.adf.p(
          jira.adf.text(
            `The drone detector flagged a possible person in sweep wave ${waveNumber}, photo ${d.frame}, ` +
              `at ${d.lat.toFixed(5)}, ${d.lon.toFixed(5)} (sector ${d.sector}), with ${conf}% confidence.`,
          ),
        ),
        jira.adf.p(jira.adf.text('Open the Sightline detection panel on this issue to confirm, dismiss, or mark it unsure.')),
      ],
    },
  });
  await kvs.set(detKey(projectKey, id), { issueKey });
  try {
    await jira.attachJpeg(issueKey, `${d.id}-${d.frame}.jpg`, d.crop);
  } catch (e) {
    // The panel shows the crop from the app bundle, so a failed attachment is not fatal.
    console.warn(`attachment failed for ${issueKey}: ${e.message}`);
  }
  return issueKey;
}

export async function decide(projectKey, issueKey, decision, accountId) {
  if (!DECISION_LABELS[decision]) throw new Error(`Unknown decision "${decision}"`);
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (prop?.kind !== 'detection') throw new Error('This issue is not a Sightline detection.');
  const key = detKey(projectKey, prop.id);
  const previous = (await kvs.get(key)) ?? { issueKey };
  if (previous.decision === decision) return getIssueView(projectKey, issueKey);
  const at = new Date().toISOString();
  await kvs.set(key, { ...previous, issueKey, decision, decidedBy: accountId, decidedAt: at });

  const d = detectionById.get(prop.id);
  const effect = {
    confirmed: `Marked as a person. Sector ${d.sector} is flagged as a confirmed sighting for a ground team to verify; the map keeps its probability there.`,
    dismissed: `Marked as not a person. The cells around it now count as reviewed at ${pct(Math.min(training.params.reviewPod, training.params.podCap))} POD, and the map moves probability elsewhere.`,
    unsure: 'Marked unsure. It stays held for review: the map gives its cells no search credit until someone decides.',
  }[decision];
  await Promise.all([
    jira.updateLabels(
      issueKey,
      [DECISION_LABELS[decision]],
      Object.values(DECISION_LABELS).filter((l) => l !== DECISION_LABELS[decision]),
    ),
    jira.addComment(issueKey, [
      jira.adf.p(jira.adf.strong('Sightline decision: '), jira.adf.mention(accountId), jira.adf.text(` set ${d.id} to ${decision}.`)),
      jira.adf.p(jira.adf.text(effect)),
      ...(previous.decision ? [jira.adf.p(jira.adf.text(`Previous decision: ${previous.decision}.`))] : []),
    ]),
  ]);
  return getIssueView(projectKey, issueKey);
}

export async function createAssignment(projectKey, sector, accountId) {
  const mission = await kvs.get(missionKey(projectKey));
  if (!mission) throw new Error('No mission is running in this project.');
  if (!sectorLabels(training.sectorsPerSide).includes(sector)) throw new Error(`No sector ${sector}`);
  const existing = await kvs.get(asgKey(projectKey, sector));
  if (existing && existing.status !== 'searched') {
    throw new Error(`Sector ${sector} already has an open assignment: ${existing.issueKey}`);
  }
  const { decisions, assignments } = await load(projectKey);
  const map = computeMap(mission, decisions, assignments);
  const poa = sectorProbabilities(map.state, map.grid, map.sectorsPerSide)[sector];
  const coverage = sectorCoverage(map.missed, training.prior, map.grid, map.sectorsPerSide)[sector];
  const issueKey = await jira.createIssue({
    projectKey,
    issueTypeId: mission.issueTypeId,
    summary: `Search sector ${sector}`,
    labels: [LABEL, LABEL_TRAINING, LABEL_ASSIGNMENT],
    properties: { [PROPERTY]: { kind: 'assignment', sector, mission: 'training' } },
    description: {
      type: 'doc',
      version: 1,
      content: [
        jira.adf.p(jira.adf.strong('Training mission. '), jira.adf.text('Sector search assignment.')),
        jira.adf.p(
          jira.adf.text(
            `When assigned: ${pct(poa)} chance the person is in sector ${sector}; searched so far to ${pct(coverage)} POD.`,
          ),
        ),
        jira.adf.p(
          jira.adf.text('When the team is back, open the Sightline panel on this issue and record how thoroughly they searched (POD).'),
        ),
      ],
    },
  });
  const at = new Date().toISOString();
  await kvs.set(asgKey(projectKey, sector), { issueKey, status: 'open', createdBy: accountId, createdAt: at, poaAtAssign: poa });
  await jira.addComment(issueKey, [
    jira.adf.p(jira.adf.strong('Sightline: '), jira.adf.mention(accountId), jira.adf.text(` assigned sector ${sector}.`)),
  ]);
  return { issueKey };
}

export async function completeAssignment(projectKey, issueKey, pod, accountId) {
  if (!POD_CHOICES.includes(pod)) throw new Error(`POD must be one of ${POD_CHOICES.join(', ')}`);
  const prop = await jira.getIssueProperty(issueKey, PROPERTY);
  if (prop?.kind !== 'assignment') throw new Error('This issue is not a Sightline assignment.');
  const key = asgKey(projectKey, prop.sector);
  const a = await kvs.get(key);
  if (!a) throw new Error('This assignment is not part of the current mission.');
  if (a.status === 'searched') throw new Error(`Sector ${prop.sector} was already recorded as searched.`);
  const at = new Date().toISOString();
  await kvs.set(key, { ...a, status: 'searched', pod, searchedBy: accountId, searchedAt: at });
  await jira.addComment(issueKey, [
    jira.adf.p(
      jira.adf.strong('Sightline: '),
      jira.adf.mention(accountId),
      jira.adf.text(` recorded sector ${prop.sector} as searched at ${pct(pod)} POD. Nobody was found; the map moves probability to other sectors. The sector is not declared empty.`),
    ),
  ]);
  return getIssueView(projectKey, issueKey);
}

/** Delete every issue the training mission created in this project and all stored mission data. */
export async function resetMission(projectKey) {
  const keys = await jira.searchKeys(`project = "${projectKey}" AND labels = "${LABEL_TRAINING}"`);
  const stored = [...(await listByPrefix(`${missionKey(projectKey)}:`))];
  const storedIssueKeys = stored.map((r) => r.value?.issueKey).filter(Boolean);
  const all = [...new Set([...keys, ...storedIssueKeys])];
  const failed = [];
  for (let i = 0; i < all.length; i += 5) {
    await Promise.all(
      all.slice(i, i + 5).map((k) =>
        jira.deleteIssue(k).catch((e) => {
          if (!String(e.message).startsWith('Jira 404')) failed.push(`${k}: ${e.message}`);
        }),
      ),
    );
  }
  await Promise.all([...stored.map((r) => kvs.delete(r.key)), kvs.delete(missionKey(projectKey))]);
  return { deleted: all.length - failed.length, failed };
}
