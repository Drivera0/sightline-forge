/**
 * Agent accountability for the after-action report: how many of the mission's recorded actions came
 * through each channel (the Sightline page, the Rovo agent, a field team's Jira comment), of what
 * kind, and who approved the agent's.
 *
 * Rovo chat shows the signed-in person an approval card before every write action runs, and the
 * action runs as that person, so each agent write is stored with that person's account id and
 * `via: 'rovo'`. Earlier builds offered an outside MCP server; writes made through it are stored with `via: 'mcp'`: that client decided how to confirm, so those writes are
 * counted as requested by the person named, never as approved in Rovo.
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

export const KINDS = ['missionStart', 'import', 'sighting', 'decision', 'assignment', 'searchResult', 'found', 'afterActionReport', 'command'];

const NOUN = {
  missionStart: ['mission start', 'mission starts'],
  import: ['imported detection', 'imported detections'],
  sighting: ['field report', 'field reports'],
  decision: ['decision on a detection or report', 'decisions on detections and reports'],
  assignment: ['sector assignment', 'sector assignments'],
  searchResult: ['search result', 'search results'],
  found: ['person-found record', 'person-found records'],
  afterActionReport: ['after-action report', 'after-action reports'],
  command: ['command decision', 'command decisions'],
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
      if (x.status === 'recalled' && x.recalledAt) add('command', x.recalledBy, x.recalledVia);
    }
  }
  // Command decisions in the decision log: each counts once, so this total matches the log's lines
  // for them (a handover is one action though the log shows both sides of it).
  for (const h of mission?.leadLog ?? []) add('command', h.by, h.via);
  for (const x of mission?.suspendLog ?? []) {
    add('command', x.by, x.via);
    if (x.resumedAt) add('command', x.resumedBy, x.resumedVia);
  }
  for (const t of mission?.tasks ?? []) {
    add('command', t.createdBy, t.via);
    if (t.closedAt) add('command', t.closedBy, t.closedVia);
  }
  // A withdrawn find was still a recorded action, by the person and channel that reported it.
  for (const r of mission?.reopenLog ?? []) {
    add('found', r.foundBy, r.foundVia);
    add('command', r.by, r.via);
  }
  for (const x of mission?.lkpLog ?? []) add('command', x.by, x.via);
  for (const t of mission?.travelLog ?? []) add('command', t.by, t.via);
  for (const b of mission?.briefingLog ?? []) add('command', b.by, b.via);
  for (const x of mission?.contactLog ?? []) add('command', x.by, x.via);
  for (const x of mission?.periods ?? []) add('command', x.by, x.via);
  for (const c of mission?.consensusLog ?? []) add('command', c.by, c.via);
  if (mission?.found) add('found', mission.found.by, mission.found.via);
  const report = thisReport ?? mission?.report;
  if (report) add('afterActionReport', report.by, report.via);
  return out;
}

/** The Search Coordinator's channels: a Rovo agent action, or the same tool from an outside MCP client. */
const isAgent = (via) => via === 'rovo' || via === 'mcp';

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
  const agent = writes.filter((w) => isAgent(w.via));
  const inRovo = agent.filter((w) => w.via === 'rovo').length;
  const viaMcp = agent.length - inRovo;
  const fromComments = writes.filter((w) => w.via === 'comment');
  const inPage = writes.length - agent.length - fromComments.length;
  const commentKinds = {};
  for (const w of fromComments) commentKinds[w.kind] = (commentKinds[w.kind] ?? 0) + 1;
  const byKind = {};
  for (const kind of KINDS) {
    const all = writes.filter((w) => w.kind === kind);
    if (!all.length) continue;
    const mcp = all.filter((w) => w.via === 'mcp').length;
    byKind[kind] = { total: all.length, viaRovo: all.filter((w) => w.via === 'rovo').length, ...(mcp ? { viaMcp: mcp } : {}) };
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
      inRovo ? `${inRovo} through the Rovo agent` : 'none through the Rovo agent',
      ...(viaMcp ? [`${viaMcp} through an outside MCP client`] : []),
    ];
    lines.push(`Of the ${plural(total, 'recorded action', 'recorded actions')}: ${listOf(parts)}.`);
    const kinds = KINDS.filter((k) => commentKinds[k]).map((k) => plural(commentKinds[k], noun(k, 1), noun(k, 2)));
    lines.push(`From field team comments: ${kinds.join(', ')}, each recorded under the person who wrote the comment.`);
  } else if (agent.length === 0) {
    lines.push(`None of the ${plural(total, 'recorded action', 'recorded actions')} came through the Rovo agent; each was made directly in the Sightline page by the person named in the decision log.`);
  } else if (viaMcp === 0) {
    lines.push(`${agent.length} of ${plural(total, 'recorded action', 'recorded actions')} came through the Rovo agent; each was approved in Rovo by the person named.`);
  } else {
    lines.push(`${agent.length} of ${plural(total, 'recorded action', 'recorded actions')} came through the Search Coordinator: ${inRovo} in Rovo chat and ${viaMcp} through an outside MCP client.`);
  }
  if (agent.length > 0) {
    if (inRovo && (fromComments.length > 0 || viaMcp)) lines.push('Each Rovo agent action was approved in Rovo by the person named: Rovo chat shows an approval card before each write.');
    if (viaMcp) lines.push(`${viaMcp === 1 ? 'The MCP action was' : `Each of the ${viaMcp} MCP actions was`} requested through an outside MCP client by the person named; that client decides how to confirm.`);
    const through = (k) => (byKind[k]?.viaRovo ?? 0) + (byKind[k]?.viaMcp ?? 0);
    const parts = KINDS.filter((k) => through(k)).map((k) => `${through(k)} of ${byKind[k].total} ${noun(k, byKind[k].total)}`);
    lines.push(`Through the agent: ${parts.join(', ')}.`);
    if (byPerson.some((p) => !p.accountId)) {
      const n = byPerson.find((p) => !p.accountId).count;
      lines.push(`${n} agent action${n === 1 ? ' has' : 's have'} no approving account on record.`);
    }
  }
  // What the total is made of, so it can be checked against the decision log and the tables above.
  if (total > 1) lines.push(`Counted: ${listOf(KINDS.filter((k) => byKind[k]).map((k) => plural(byKind[k].total, noun(k, 1), noun(k, 2))))}.`);
  if (byKind.decision) lines.push('Each detection keeps its latest decision only, so a call that was changed counts once, under the person and channel of the latest call.');
  return { total, viaRovo: inRovo, viaMcp, viaAgent: agent.length, viaComment: fromComments.length, inPage, byKind, commentKinds, byPerson, lines };
}

const pctOf = (x) => `${Math.round(x * 1000) / 10}%`;

/**
 * Every write made through the Rovo agent, one row each, newest first: when, who approved it in Rovo
 * (the action runs as that person), what kind of write, what it changed in plain words, and the Jira
 * issue it made or changed. Same records and same channel rule as agentAccountability; reads nothing.
 * A detection keeps only its latest decision, so a decision later changed in the page is not listed.
 * Returns [{ at, by, kind, what, issueKey }].
 */
export function agentLog({ mission, decisions = {}, assignments = {} } = {}) {
  const out = [];
  // An MCP write says so in its row: that client, not Rovo chat, decided how to confirm it.
  let via = null;
  const add = (at, kind, by, what, issueKey) =>
    out.push({ at: at ?? null, by: by ?? null, kind, what: via === 'mcp' ? `${what} (through an outside MCP client)` : what, issueKey: issueKey ?? null });
  const viaRovo = (v) => {
    via = v;
    return isAgent(v);
  };
  if (mission?.startedAt && viaRovo(mission.startedVia)) add(mission.startedAt, 'missionStart', mission.startedBy, 'Started the mission', null);
  for (const [id, rec] of Object.entries(decisions ?? {})) {
    if (!rec) continue;
    if (rec.imported && viaRovo(rec.imported.via)) add(rec.imported.importedAt, 'import', rec.imported.importedBy, `Imported detection ${id} in sector ${rec.imported.sector}`, rec.issueKey);
    if (rec.report && viaRovo(rec.report.via)) add(rec.report.reportedAt, 'sighting', rec.report.reportedBy, `Filed ${rec.report.kind === 'clue' ? 'clue' : 'sighting'} report ${id} in sector ${rec.report.sector}`, rec.issueKey);
    if (rec.decidedAt && rec.decision && viaRovo(rec.via)) add(rec.decidedAt, 'decision', rec.decidedBy, `Recorded ${id} as ${rec.decision}`, rec.issueKey);
  }
  for (const [sector, a] of Object.entries(assignments ?? {})) {
    if (!a) continue;
    for (const x of [...(a.earlier ?? []), a]) {
      if ((x.createdAt || x.createdBy) && viaRovo(x.via)) add(x.createdAt, 'assignment', x.createdBy, `Assigned a team to sector ${sector}`, x.issueKey);
      const searched = x === a ? a.status === 'searched' : x.pod > 0;
      if (searched && x.pod > 0 && viaRovo(x.searchedVia)) add(x.searchedAt, 'searchResult', x.searchedBy, `Recorded sector ${sector} searched at ${pctOf(x.pod)} POD, nobody found`, x.issueKey);
      if (x.status === 'recalled' && x.recalledAt && viaRovo(x.recalledVia)) add(x.recalledAt, 'command', x.recalledBy, `Recalled the team from sector ${sector}, no search result recorded`, x.issueKey);
    }
  }
  for (const t of mission?.tasks ?? []) {
    const label = `${t.kind === 'route' ? 'route' : t.kind === 'containment' ? 'containment' : 'other'} task ${t.id}`;
    if (viaRovo(t.via)) add(t.createdAt, 'command', t.createdBy, `Started ${label}: ${t.what}`, t.issueKey);
    if (t.closedAt && viaRovo(t.closedVia)) add(t.closedAt, 'command', t.closedBy, `Ended ${label}${t.result ? `: ${t.result}` : ''}`, t.issueKey);
  }
  for (const r of mission?.reopenLog ?? []) {
    if (viaRovo(r.foundVia)) add(r.foundAt, 'found', r.foundBy, `Marked the person found in sector ${r.sector} (later withdrawn)`, null);
  }
  const f = mission?.found;
  if (f && viaRovo(f.via)) add(f.at, 'found', f.by, `Marked the person found in sector ${f.sector}${f.detectionId ? ` (${f.detectionId})` : ''}`, f.issueKey);
  const r = mission?.report;
  if (r && viaRovo(r.via)) add(r.at, 'afterActionReport', r.by, 'Wrote the after-action report', r.issueKey);
  return out.sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? '')));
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
          adf.p(adf.strong(acc.viaMcp ? 'Requested through the Search Coordinator (Rovo or MCP) by:' : 'Approved in Rovo by:')),
          bullets(acc.byPerson.map((p) => [p.accountId ? adf.mention(p.accountId) : adf.text('no account on record'), adf.text(` — ${p.count} action${p.count === 1 ? '' : 's'}`)])),
        ]
      : []),
    ...rest.map((l) => adf.p(adf.text(l))),
  ];
}
