/**
 * Agent accountability for the after-action report: how many of the mission's recorded actions came
 * through each channel (the Sightline page, the Rovo agent, a field team's Jira comment), of what
 * kind, and who approved the agent's.
 *
 * Rovo asks the signed-in person to approve every write action before it runs, and the action runs
 * as that person, so each agent write is stored with that person's account id and `via: 'rovo'`.
 * A result or report a field team sends by commenting on its Jira issue is stored with the comment
 * author's account id and `via: 'comment'`. Anything else was done in the Sightline page.
 * This module only counts what the stored records say; it reads nothing and writes nothing.
 *
 * Input: the records the report already has from snapshot():
 *   mission      the mission record (startedBy, found, report)
 *   decisions    { [detectionOrReportId]: record } as stored under m:<P>:det:<ID>
 *   assignments  { [sector]: record } as stored under m:<P>:asg:<SECTOR>, with `earlier` rounds
 *   thisReport   optional { by, via } for the report being written now (it is not stored yet)
 */
import { adf } from './jira.js';

export const KINDS = ['missionStart', 'import', 'sighting', 'decision', 'assignment', 'searchResult', 'found', 'afterActionReport'];

const NOUN = {
  missionStart: ['mission start', 'mission starts'],
  import: ['imported detection', 'imported detections'],
  sighting: ['field report', 'field reports'],
  decision: ['decision on a detection or report', 'decisions on detections and reports'],
  assignment: ['sector assignment', 'sector assignments'],
  searchResult: ['search result', 'search results'],
  found: ['person-found record', 'person-found records'],
  afterActionReport: ['after-action report', 'after-action reports'],
};
const noun = (kind, n) => NOUN[kind][n === 1 ? 0 : 1];

/** Every recorded action as { kind, by, via }. */
function writesOf({ mission, decisions = {}, assignments = {}, thisReport } = {}) {
  const out = [];
  const add = (kind, by, via) => out.push({ kind, by: by ?? null, via: via ?? null });
  if (mission?.startedAt) add('missionStart', mission.startedBy, mission.startedVia);
  for (const rec of Object.values(decisions ?? {})) {
    if (!rec) continue;
    if (rec.imported) add('import', rec.imported.importedBy, rec.imported.via);
    if (rec.report) add('sighting', rec.report.reportedBy, rec.report.via);
    // Only a record someone has decided on is a decision; a released detection starts with none.
    if (rec.decidedAt && rec.decision) add('decision', rec.decidedBy, rec.via);
  }
  for (const a of Object.values(assignments ?? {})) {
    if (!a) continue;
    for (const x of [...(a.earlier ?? []), a]) {
      if (x.createdAt || x.createdBy) add('assignment', x.createdBy, x.via);
      // A search result is stored on the assignment it closed. `searchedVia` is the channel of the
      // search result itself; `via` on the same record is the channel of the assignment.
      const searched = x === a ? a.status === 'searched' : x.pod > 0;
      if (searched && x.pod > 0) add('searchResult', x.searchedBy, x.searchedVia);
    }
  }
  if (mission?.found) add('found', mission.found.by, mission.found.via);
  const report = thisReport ?? mission?.report;
  if (report) add('afterActionReport', report.by, report.via);
  return out;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const listOf = (parts) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * Count the mission's recorded actions by channel.
 * Returns { total, viaRovo, viaComment, inPage, byKind: { [kind]: { total, viaRovo } },
 * commentKinds: { [kind]: count }, byPerson: [{ accountId, count }], lines }.
 * byPerson lists who approved the agent's writes, most first. lines are plain sentences for any reader.
 */
export function agentAccountability(records = {}) {
  const writes = writesOf(records);
  const agent = writes.filter((w) => w.via === 'rovo');
  const fromComments = writes.filter((w) => w.via === 'comment');
  const inPage = writes.length - agent.length - fromComments.length;
  const commentKinds = {};
  for (const w of fromComments) commentKinds[w.kind] = (commentKinds[w.kind] ?? 0) + 1;
  const byKind = {};
  for (const kind of KINDS) {
    const all = writes.filter((w) => w.kind === kind);
    if (all.length) byKind[kind] = { total: all.length, viaRovo: all.filter((w) => w.via === 'rovo').length };
  }
  const counts = new Map();
  for (const w of agent) counts.set(w.by, (counts.get(w.by) ?? 0) + 1);
  const byPerson = [...counts]
    .map(([accountId, count]) => ({ accountId, count }))
    .sort((a, b) => b.count - a.count || String(a.accountId).localeCompare(String(b.accountId)));

  const total = writes.length;
  const lines = [];
  if (total === 0) {
    lines.push('No actions are on record for this mission yet.');
  } else if (fromComments.length > 0) {
    // Three channels: say how many came through each, in one sentence.
    const parts = [
      ...(inPage ? [`${inPage} made in the Sightline page`] : []),
      `${fromComments.length} from ${fromComments.length === 1 ? 'a field team comment on a Jira issue' : 'field team comments on Jira issues'}`,
      agent.length ? `${agent.length} through the Rovo agent` : 'none through the Rovo agent',
    ];
    lines.push(`Of the ${plural(total, 'recorded action', 'recorded actions')}: ${listOf(parts)}.`);
    const kinds = KINDS.filter((k) => commentKinds[k]).map((k) => plural(commentKinds[k], noun(k, 1), noun(k, 2)));
    lines.push(`From field team comments: ${kinds.join(', ')}, each recorded under the person who wrote the comment.`);
  } else if (agent.length === 0) {
    lines.push(`None of the ${plural(total, 'recorded action', 'recorded actions')} came through the Rovo agent; each was made directly in the Sightline page by the person named in the decision log.`);
  } else {
    lines.push(`${agent.length} of ${plural(total, 'recorded action', 'recorded actions')} came through the Rovo agent; each was approved in Rovo by the person named.`);
  }
  if (agent.length > 0) {
    if (fromComments.length > 0) lines.push('Each agent action was approved in Rovo by the person named.');
    const parts = KINDS.filter((k) => byKind[k]?.viaRovo).map((k) => `${byKind[k].viaRovo} of ${byKind[k].total} ${noun(k, byKind[k].total)}`);
    lines.push(`Through the agent: ${parts.join(', ')}.`);
    if (byPerson.some((p) => !p.accountId)) {
      const n = byPerson.find((p) => !p.accountId).count;
      lines.push(`${n} agent action${n === 1 ? ' has' : 's have'} no approving account on record.`);
    }
  }
  if (byKind.decision) lines.push('Each detection keeps its latest decision only, so a call that was changed counts once, under the person and channel of the latest call.');
  return { total, viaRovo: agent.length, viaComment: fromComments.length, inPage, byKind, commentKinds, byPerson, lines };
}

/** The report section, as ADF nodes to spread into the report's content. Uses the report's own node shapes. */
export function accountabilitySection(acc) {
  const heading = (level, t) => ({ type: 'heading', attrs: { level }, content: [adf.text(t)] });
  const bullets = (items) => ({ type: 'bulletList', content: items.map((content) => ({ type: 'listItem', content: [adf.p(...content)] })) });
  const [first, ...rest] = acc.lines;
  return [
    heading(2, 'Agent accountability'),
    adf.p(adf.text(first)),
    ...(acc.byPerson.length
      ? [
          adf.p(adf.strong('Approved in Rovo by:')),
          bullets(acc.byPerson.map((p) => [p.accountId ? adf.mention(p.accountId) : adf.text('no account on record'), adf.text(` — ${p.count} action${p.count === 1 ? '' : 's'}`)])),
        ]
      : []),
    ...rest.map((l) => adf.p(adf.text(l))),
  ];
}
