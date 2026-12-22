/**
 * Field reports by Jira comment. Forge UI does not render in the Jira mobile app, but comments do,
 * so a team in the field can report from a phone by commenting on its assignment issue:
 *
 *   POD 70                       or  searched 70%        the sector was searched at that POD
 *   spacing 20 sweep 25                                  track spacing and sweep width in metres
 *   POD 70 spacing 20 sweep 25                           both: the map uses the lower of the two
 *   clue 49.3712,-122.9441 glove by the creek            files a clue report at that point
 *   sighting 49.37 -122.94 person in red jacket          files a sighting report
 *   assign B3                                            creates the assignment for sector B3,
 *                                                        assigned to the person who commented
 *   sightline help                                       explains the commands
 *
 * Only the first line counts. On an assignment issue the command can be written as is; anywhere
 * else in the project it must start with "sightline" or "#sl". Without that prefix a line counts only
 * when the command word is followed by its argument (a number for POD, searched and spacing,
 * coordinates for clue and sighting) or is exactly "help", so ordinary notes such as "Searched the
 * creek, nothing" are left alone. Sightline answers with one comment, and records a result only for
 * someone who may change the mission (Create issues and Transition issues in the project).
 *
 * A comment with no command on an assignment issue may still be a report in plain words. Sightline
 * then reads it with Forge LLMs (llm-fieldreport.js), records nothing, and replies with what it read;
 * "confirm" from someone with permission records it through the same paths as the commands. If the
 * model is unavailable (quota, timeout), Sightline replies once that it could not read the comment.
 * A sector is never called clear: the reply says how thoroughly it was searched (POD).
 *
 * When a search result is recorded (a POD command, or "confirm"), the one reply also carries a short
 * "Coordinator proposes" block (propose.js): the next sector(s) and the top review item, proposed
 * only. "assign B3" on any Sightline issue of the mission acts on it, with the same checks as above.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import * as mission from './mission.js';
import * as jira from './jira.js';
import { crossCheckPod, podNote } from '../lib/coverage.js';
import { checkAccessAs } from './access.js';
import { leadingCoord } from '../lib/coords.js';
import { coordinatorProposal } from './propose.js';
import { looksLikeFieldReport, clearlyFieldReport, extractFieldReport, hasRecordable, summarize } from './llm-fieldreport.js';

const CHOICES = mission.POD_CHOICES.map((p) => Math.round(p * 100)); // [30, 50, 70, 90]
const REPLY_MARK = 'Sightline reply';
const NUM = '(-?\\d+(?:\\.\\d+)?)';

export const HELP_TEXT =
  `Report from the field with one line, as the first line of a comment on the team's assignment issue: ` +
  `"POD 70" (or "searched 70%") when the team is back and found nobody, with POD one of ${CHOICES.join(', ')}; ` +
  `"spacing 20 sweep 25" for track spacing and sweep width in metres (or "POD 70 spacing 20 sweep 25" for both; the map uses the lower); ` +
  `"clue 49.3712,-122.9441 glove by the creek" or "sighting 49.37 -122.94 what was seen" to file a report at a point; ` +
  `"assign B3" on any Sightline issue of the mission to create the assignment for that sector, assigned to you. ` +
  `On any other issue in the project, start the line with "sightline" or "#sl".`;

const help = (addressed, reason) => ({ type: 'help', addressed, ...(reason ? { reason } : {}) });

/**
 * Read a comment. Returns { type: 'pod', pod } (pod as a fraction, one of 0.3/0.5/0.7/0.9),
 * { type: 'effort', spacingM, sweepWidthM }, { type: 'sighting' | 'clue', lat, lon, note },
 * { type: 'help', reason? }, or null when the comment is not addressed to Sightline.
 * Every result carries `addressed`: true when the line started with "sightline" or "#sl".
 * A POD that is not one of the recordable values gives help, never a rounded value.
 */
export function parseFieldComment(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const first = (lines.find((l) => l.trim() !== '') ?? '').trim();
  if (!first) return null;
  if (first.toLowerCase().startsWith(REPLY_MARK.toLowerCase()) || first.toLowerCase().startsWith('sightline read this as') || first.toLowerCase().startsWith('sightline could not read this comment')) return null; // the app's own answers
  const pre = /^(?:sightline|#sl)\b[\s:,.-]*/i.exec(first);
  const addressed = !!pre;
  const line = (pre ? first.slice(pre[0].length) : first).trim().replace(/[.!]+$/, '').trim();
  const lower = line.toLowerCase();

  if (lower === '' || lower === '?') return addressed ? help(true) : null;

  // Only lines that start with a command word are read; anything else is ordinary conversation.
  const word = /^(pod|searched|spacing|clue|sighting|help|assign)\b/.exec(lower)?.[1];
  if (!word) return null;

  // Without the prefix, a command word counts only with its argument right after it: a number for
  // pod / searched / spacing, coordinates for clue / sighting, or nothing at all for "help".
  if (!addressed) {
    const arg = {
      help: /^help$/,
      pod: /^pod\s*[:=]?\s*-?\.?\d/,
      searched: /^searched(?:\s+at)?(?:\s+pod)?\s*[:=]?\s*-?\.?\d/,
      spacing: /^spacing\s*[:=]?\s*\.?\d/,
      clue: /^clue\s*[:=]?\s*-?\d/,
      sighting: /^sighting\s*[:=]?\s*-?\d/,
      assign: /^assign\s+(?:sector\s+)?[a-z]\d{1,2}$|^assign\s+(?:sector|segment)\s+\S.{0,39}$/,
    }[word];
    if (!arg.test(lower)) return null;
  }

  let m;
  if (word === 'help') return help(addressed);

  if (word === 'assign') {
    m = /^assign\s+(?:sector\s+)?([a-z]\d{1,2})$/.exec(lower) ?? /^assign\s+(?:(?:sector|segment)\s+)?(\S.{0,39})$/.exec(lower);
    if (!m) return help(addressed, 'Write the sector after "assign", for example "assign B3".');
    return { type: 'assign', sector: m[1].toUpperCase(), addressed };
  }

  const EFFORT = `spacing\\s*[:=]?\\s*${NUM}\\s*m?\\s*[,;]?\\s*(?:and\\s+)?sweep(?:\\s*width)?\\s*[:=]?\\s*${NUM}\\s*m?`;

  if (word === 'pod' || word === 'searched') {
    // "POD 70 spacing 20 sweep 25": the team's estimate and the effort, both kept; the map uses the lower.
    let effort = null;
    let podPart = lower;
    const tail = new RegExp(`\\s*[,;]?\\s*(?:and\\s+|with\\s+)?(${EFFORT})$`).exec(lower);
    if (tail) {
      const e = new RegExp(`^${EFFORT}$`).exec(tail[1]);
      if (!(Number(e[1]) > 0) || !(Number(e[2]) > 0)) {
        return help(addressed, 'Write the effort as "spacing 20 sweep 25": track spacing and sweep width in metres, both positive.');
      }
      effort = { spacingM: Number(e[1]), sweepWidthM: Number(e[2]) };
      podPart = lower.slice(0, tail.index).trim();
    }
    m =
      new RegExp(`^pod\\s*[:=]?\\s*${NUM}\\s*%?$`).exec(podPart) ??
      new RegExp(`^searched(?:\\s+at)?\\s*${NUM}\\s*%?(?:\\s*pod)?$`).exec(podPart) ??
      new RegExp(`^searched(?:\\s+at)?\\s+pod\\s*${NUM}\\s*%?$`).exec(podPart);
    if (!m) return help(addressed, `Write the POD as a number, for example "POD 70". It must be one of ${CHOICES.join(', ')}.`);
    const v = Number(m[1]);
    const percent = v > 0 && v < 1 ? v * 100 : v; // 0.7 means 70%; anything else is a percentage
    const hit = CHOICES.find((c) => Math.abs(c - percent) < 1e-9);
    if (hit === undefined) {
      return help(addressed, `POD ${m[1]} is not one of the values Sightline records (${CHOICES.join(', ')}). Nothing was recorded. Reply with the closest value the team agrees it reached, or give the track spacing and sweep width.`);
    }
    return effort ? { type: 'pod', pod: hit / 100, effort, addressed } : { type: 'pod', pod: hit / 100, addressed };
  }

  if (word === 'spacing') {
    m = new RegExp(`^${EFFORT}$`).exec(lower);
    if (!m || !(Number(m[1]) > 0) || !(Number(m[2]) > 0)) {
      return help(addressed, 'Write the effort as "spacing 20 sweep 25": track spacing and sweep width in metres, both positive.');
    }
    return { type: 'effort', spacingM: Number(m[1]), sweepWidthM: Number(m[2]), addressed };
  }

  // clue / sighting: latitude and longitude, then what was seen or found
  m = new RegExp(`^(clue|sighting)\\s*[:=]?\\s*${NUM}\\s*(?:,\\s*|\\s+)${NUM}\\s*[,;:-]?\\s*(.*)$`, 'i').exec(line);
  // Teams often radio a grid reference: UTM ("10U 503712 5469345") or MGRS / USNG ("10U EV 0371 6934").
  const grid = m ? null : leadingCoord(line.replace(/^(clue|sighting)\s*[:=]?\s*/i, ''));
  if (grid && grid.format !== 'decimal') m = [line, word, String(grid.lat), String(grid.lon), grid.rest.replace(/^[,;:-]\s*/, '')];
  if (!m) return help(addressed, `Give the location as latitude and longitude, or as a UTM or MGRS grid reference, for example "${word} 49.3712,-122.9441 what was found" or "${word} 10U 503712 5469345 what was found".`);
  const lat = Number(m[2]);
  const lon = Number(m[3]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return help(addressed, 'Latitude must be between -90 and 90 and longitude between -180 and 180, in decimal degrees.');
  let note = m[4].trim();
  if (!note) note = lines.slice(lines.indexOf(lines.find((l) => l.trim() !== '')) + 1).join(' ').trim();
  if (note.length < 3) return help(addressed, `Say what was ${word === 'clue' ? 'found' : 'seen'} after the coordinates, for example "${word} 49.3712,-122.9441 glove by the creek".`);
  return { type: m[1].toLowerCase(), lat, lon, note: note.slice(0, 500), addressed };
}

// ---------- the event ----------

/** Plain text of a comment body: a string, or Atlassian Document Format. */
export function commentText(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  const out = [];
  const walk = (n, depth) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'text') out.push(n.text ?? '');
    else if (n.type === 'mention') out.push(n.attrs?.text ?? '@');
    else if (n.type === 'hardBreak') out.push('\n');
    (n.content ?? []).forEach((c) => walk(c, depth + 1));
    if (depth > 0 && ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type)) out.push('\n');
  };
  walk(body, 0);
  return out.join('');
}

const pc = (x) => (x == null ? '?' : `${Math.round(x * 1000) / 10}%`);
const seenKey = (id) => `fc:${id}`;

/**
 * Post the one answer, always as the app (a trigger has no user behind it), so the platform's
 * ignoreSelf filter skips it. This is the only comment Sightline posts for a field comment: the
 * mission code is told the action came from a comment and leaves the comment to this reply.
 */
async function reply(issueKey, ...content) {
  await jira.addComment(issueKey, [jira.adf.p(jira.adf.strong(`${REPLY_MARK}: `), ...content)], { asApp: true });
}

/** The comment's body if the event did not carry it. */
async function fetchBody(issueKey, commentId) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment/${commentId}`);
    if (!res.ok) return '';
    return JSON.parse(await res.text())?.body ?? '';
  } catch {
    return '';
  }
}

const nextLine = (m) => {
  const r = m?.recommendations?.[0];
  return r ? ` Next recommended sector: ${r.sector}, ${pc(r.poa)} chance the person is there, searched so far to ${pc(r.coverage)} POD.` : '';
};
/**
 * Handle one avi:jira:commented:issue event. Returns what was done, for logs and tests:
 * { handled: false, why } when the comment is not for Sightline, else { handled: true, did, ... }.
 */
export async function handleFieldComment(event) {
  const issueKey = event?.issue?.key;
  const comment = event?.comment;
  if (!issueKey || !comment) return { handled: false, why: 'no issue or comment' };
  const author = comment.author ?? {};
  if (event.selfGenerated === true || author.accountType === 'app') return { handled: false, why: 'written by an app' };
  const accountId = event.atlassianId ?? author.accountId ?? null;

  let body = comment.body;
  if (body == null && comment.id) body = await fetchBody(issueKey, comment.id);
  const text = commentText(body);
  const parsed = parseFieldComment(text) ?? (await assignByName(event, issueKey, text));
  if (!parsed) return handleFreeText(event, issueKey, comment, accountId, text);

  const prop = await jira.getIssueProperty(issueKey, mission.PROPERTY);
  const onAssignment = prop?.kind === 'assignment';
  const onSightlineIssue = ['assignment', 'detection', 'report'].includes(prop?.kind);
  // "assign B3" works on any Sightline issue of the mission; the other commands need the prefix off an assignment issue.
  if (parsed.type === 'assign' && !onSightlineIssue && !parsed.addressed) return { handled: false, why: 'assign is not on a Sightline issue' };
  if (!parsed.addressed && !onAssignment && parsed.type !== 'assign') return { handled: false, why: 'not addressed to Sightline and not on an assignment issue' };

  // The same comment delivered twice is handled once.
  if (await alreadySeen(comment.id, issueKey)) return { handled: false, why: 'already handled', duplicate: true };

  const projectKey = projectOf(event, issueKey);
  const who = accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('The team')];

  if (parsed.type === 'help') {
    // Answered only for someone who may record in this project: anyone else gets no reply from the app.
    try {
      await checkAccessAs(projectKey, accountId);
    } catch {
      return { handled: false, why: 'help asked by someone who may not record results here' };
    }
    await reply(issueKey, jira.adf.text(`${parsed.reason ? `${parsed.reason} ` : ''}${HELP_TEXT}`));
    return { handled: true, did: 'help', reason: parsed.reason ?? null };
  }

  const gate = await missionGate(projectKey, issueKey, prop, accountId);
  if (gate.stop) {
    await reply(issueKey, jira.adf.text(gate.stop.text));
    return { handled: true, did: gate.stop.did };
  }
  const ctx = { projectKey, issueKey, accountId, who, onAssignment, before: gate.before };

  if (parsed.type === 'assign') {
    const out = onSightlineIssue ? await assignFromComment(ctx, parsed) : { content: [jira.adf.text(`"assign" works on a Sightline issue of the mission (an assignment, detection or report). Nothing was assigned.`)], result: { handled: true, did: 'help', reason: 'not a Sightline issue' } };
    await reply(issueKey, ...out.content);
    return out.result;
  }
  if (parsed.type === 'pod' || parsed.type === 'effort') {
    const out = await recordSearch(ctx, parsed, { next: false });
    const proposed = out.result.did === 'search' ? await proposalAfterResult(projectKey) : null;
    await reply(issueKey, ...out.content, ...(proposed?.content ?? []));
    return proposed?.proposal ? { ...out.result, proposed: proposed.proposal.sectors, proposedReview: proposed.proposal.review?.id ?? null } : out.result;
  }
  const out = await fileReport(ctx, parsed);
  await reply(issueKey, ...out.content);
  return out.result;
}

/**
 * What follows a recorded result in the same reply: the "Coordinator proposes" block, or, when there
 * is nothing to propose, the next recommended sector line. Returns { content, proposal }.
 */
async function proposalAfterResult(projectKey) {
  const proposal = await coordinatorProposal(projectKey);
  if (proposal) return { content: [jira.adf.text(` ${proposal.text}`)], proposal };
  return { content: [jira.adf.text(nextLine(await mission.getMission(projectKey)))], proposal: null };
}

/**
 * "assign Cedar Flats", as Sightline's own replies suggest it, on a map with named segments. Without
 * the "sightline" prefix or the word "sector" it counts only on a Sightline issue, and only when the
 * words are exactly a sector of the mission running now; "assign someone to this" stays conversation.
 */
async function assignByName(event, issueKey, text) {
  const name = /^assign\s+(\S.{0,79})$/i.exec(firstLineOf(text))?.[1]?.replace(/[.!]+$/, '').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const prop = await jira.getIssueProperty(issueKey, mission.PROPERTY);
  if (!['assignment', 'detection', 'report'].includes(prop?.kind)) return null;
  const m = await mission.getMission(projectOf(event, issueKey));
  const hit = m?.started && m.sectors.find((s) => s.sector.toLowerCase() === name.toLowerCase());
  return hit ? { type: 'assign', sector: hit.sector, addressed: false } : null;
}

/**
 * "assign B3": create the assignment for that sector through the same path as the page, assigned to
 * the person who commented. The caller has already run missionGate (Create issues and Transition
 * issues for the commenter, the issue is in the mission running now, the search has not ended).
 */
async function assignFromComment({ projectKey, accountId, who }, parsed) {
  const t = jira.adf.text;
  let r;
  try {
    r = await mission.createAssignment(projectKey, parsed.sector, accountId, 'comment', accountId);
  } catch (e) {
    return { content: [t(`nothing was assigned: ${e.message}`)], result: { handled: true, did: 'error', error: e.message } };
  }
  return {
    content: [
      t(`created ${r.issueKey}: search sector `),
      jira.adf.strong(r.sector),
      t(r.assignedTo ? ', assigned to ' : ', requested by '),
      ...who,
      t(`.${r.assignedTo ? '' : ' Jira did not accept the assignee, so nobody is assigned.'} The team records its POD on ${r.issueKey} when it is back.`),
    ],
    result: { handled: true, did: 'assign', issueKey: r.issueKey, sector: r.sector, assignedTo: r.assignedTo ?? null },
  };
}

const projectOf = (event, issueKey) => event.issue?.fields?.project?.key ?? issueKey.split('-')[0];

/** True if this comment was handled already; otherwise marks it handled. */
async function alreadySeen(commentId, issueKey) {
  if (!commentId) return false;
  if (await kvs.get(seenKey(commentId))) return true;
  // Written only if absent, checked by the storage itself: the same comment delivered twice at once is handled once.
  try {
    await kvs.set(seenKey(commentId), { at: new Date().toISOString(), issueKey }, { keyPolicy: 'FAIL_IF_EXISTS' });
    return false;
  } catch (e) {
    if ((await kvs.get(seenKey(commentId))) !== undefined) return true;
    throw e;
  }
}

/**
 * The checks every recording comment passes: the author may change the mission, the issue belongs
 * to the mission running now, and that mission is still searching. Returns { before } or
 * { stop: { did, text } } with the reply to post.
 */
async function missionGate(projectKey, issueKey, prop, accountId) {
  // The trigger runs as the app, which may do more than the person who wrote the comment. Record
  // nothing unless the author may change the mission, as the mission page requires.
  try {
    await checkAccessAs(projectKey, accountId);
  } catch (e) {
    console.warn(`field comment on ${issueKey} not acted on: ${e.message}`);
    return { stop: { did: 'no-permission', text: `you do not have permission to record results in project ${projectKey}. Nothing was recorded.` } };
  }
  // A comment on an issue from an earlier mission must not change the mission running now.
  if (prop?.kind === 'assignment' || prop?.kind === 'detection' || prop?.kind === 'report') {
    const current = await mission.missionRecord(projectKey);
    const rec = current ? await mission.recordForIssue(projectKey, prop) : null;
    if (current && !mission.issueInMission(current, prop, rec, issueKey)) {
      return { stop: { did: 'earlier-mission', text: 'this issue belongs to an earlier Sightline mission in this project, not the one running now. Nothing was recorded.' } };
    }
  }
  const before = await mission.getMission(projectKey);
  if (!before?.started) return { stop: { did: 'no-mission', text: `no Sightline mission is running in project ${projectKey}. Nothing was recorded.` } };
  if (before.found) {
    return { stop: { did: 'ended', text: `the search has ended: the person was marked found in sector ${before.found.sector}. Nothing was recorded from this comment.` } };
  }
  return { before };
}

/**
 * Record a team's search result (POD, or track spacing and sweep width) on its assignment.
 * Returns { content, result }: the reply's ADF content and what was done. `next: false` leaves out
 * the next-sector line, for a reply that gives it once at the end.
 */
async function recordSearch({ projectKey, issueKey, accountId, who, onAssignment, before }, parsed, { next = true } = {}) {
  const t = jira.adf.text;
  if (!onAssignment) {
    return {
      content: [t(`a search result is recorded on the team's assignment issue ("Search sector ..."), not here. Nothing was recorded. ${HELP_TEXT}`)],
      result: { handled: true, did: 'help', reason: 'not an assignment issue' },
    };
  }
  // The team's estimate (one of the presets), the effort, or both. With effort the mission credits the
  // coverage POD 1 - e^(-W/S), or the lower of the two when both are given (src/lib/coverage.js).
  const teamPod = parsed.type === 'pod' ? parsed.pod : null;
  const effort = parsed.type === 'effort' ? { spacingM: parsed.spacingM, sweepWidthM: parsed.sweepWidthM } : parsed.effort ?? null;
  let sector;
  let view;
  try {
    ({ sector } = await mission.resolveAssignment(projectKey, issueKey));
    view = await mission.completeAssignment(projectKey, issueKey, teamPod, accountId, 'comment', effort ? { effort } : {});
  } catch (e) {
    return { content: [t(`nothing was recorded: ${e.message}`)], result: { handled: true, did: 'error', error: e.message } };
  }
  const after = await mission.getMission(projectKey);
  const pod = view?.pod ?? after?.sectors?.find((x) => x.sector === sector)?.assignment?.pod ?? teamPod;
  const note = view?.podNote ?? (effort ? podNote(crossCheckPod({ podTeam: teamPod, effort })) : null);
  const effortNote = note ? ` ${note}.` : '';
  const poa = (m) => m?.sectors?.find((x) => x.sector === sector)?.poa;
  return {
    content: [
      t('recorded sector '),
      jira.adf.strong(sector),
      t(` as searched at ${pc(pod)} POD from the comment by `),
      ...who,
      t(
        `.${effortNote} Nobody was found there, so the map moves probability to other sectors; the sector is not declared empty. Chance the person is in ${sector}: ${pc(poa(before))} before, ${pc(poa(after))} now.${next ? nextLine(after) : ''}`,
      ),
    ],
    result: { handled: true, did: 'search', sector, pod, poaBefore: poa(before), poaAfter: poa(after), next: after?.recommendations?.[0]?.sector ?? null },
  };
}

/** File a clue or sighting report at a point. Returns { content, result } like recordSearch. */
async function fileReport({ projectKey, accountId, who }, parsed, { next = true } = {}) {
  const t = jira.adf.text;
  let filed;
  try {
    filed = await mission.reportSighting(projectKey, accountId, { kind: parsed.type, lat: parsed.lat, lon: parsed.lon, note: parsed.note }, 'comment');
  } catch (e) {
    return { content: [t(`nothing was filed: ${e.message}`)], result: { handled: true, did: 'error', error: e.message } };
  }
  const now = next ? await mission.getMission(projectKey) : null;
  return {
    content: [
      t(`filed ${parsed.type} report ${filed.id} in sector ${filed.sector} as `),
      t(filed.issueKey),
      t(`, reported by `),
      ...who,
      t(`. It waits for review: open ${filed.issueKey} to mark it credible, not credible or unsure.${next ? nextLine(now) : ''}`),
    ],
    result: { handled: true, did: 'report', ...filed },
  };
}

// ---------- field reports in plain words (Forge LLMs) ----------

/** "confirm", optionally after "sightline" or "#sl", as the whole first line. */
const CONFIRM = /^(?:(?:sightline|#sl)\b[\s:,.-]*)?confirm(?:ed)?[\s.!]*$/i;
export const READ_MARK = 'Sightline read this as';
export const UNREAD_MARK = 'Sightline could not read this comment';
export const UNREAD_TEXT =
  `${UNREAD_MARK} in plain words right now. Nothing was recorded. Write the result as a command, for example "POD 70" or "POD 70 spacing 20 sweep 25", or record it on the Sightline panel.`;
const proposalKey = (issueKey) => `llmp:${issueKey}`;
const rateKey = (issueKey) => `llmr:${issueKey}`;
export const LLM_MIN_INTERVAL_MS = 60 * 1000;
export const PROPOSAL_TTL_MS = 6 * 60 * 60 * 1000;
const missionIdOf = (m) => m?.id ?? m?.startedAt ?? null;
const firstLineOf = (text) => (String(text ?? '').replace(/\r/g, '').split('\n').find((l) => l.trim() !== '') ?? '').trim();

/**
 * A comment with no command. On an assignment issue of the mission running now it can still be a
 * field report in plain words, or "confirm" for one Sightline read earlier. Anything else is left
 * alone. If the model is unavailable for a comment that passed every check, one short reply says so.
 */
async function handleFreeText(event, issueKey, comment, accountId, text) {
  const ignore = (why = 'not a Sightline command') => ({ handled: false, why });
  const first = firstLineOf(text);
  if (first.toLowerCase().startsWith(READ_MARK.toLowerCase()) || first.toLowerCase().startsWith(UNREAD_MARK.toLowerCase())) return ignore();
  const isConfirm = CONFIRM.test(first);
  if (!isConfirm && !looksLikeFieldReport(text)) return ignore();

  const prop = await jira.getIssueProperty(issueKey, mission.PROPERTY);
  if (prop?.kind !== 'assignment') return ignore();
  const projectKey = projectOf(event, issueKey);
  return isConfirm ? confirmProposal(projectKey, issueKey, prop, comment, accountId) : proposeFromText(projectKey, issueKey, prop, comment, accountId, text);
}

/** Read a plain-words comment with the model and ask for confirmation. Writes nothing to the mission. */
async function proposeFromText(projectKey, issueKey, prop, comment, accountId, text) {
  const ignore = (why) => ({ handled: false, why });
  const current = await mission.missionRecord(projectKey);
  if (!current) return ignore('no mission running');
  const rec = await mission.recordForIssue(projectKey, prop);
  if (!mission.issueInMission(current, prop, rec, issueKey)) return ignore('issue from an earlier mission');
  if (!rec || !mission.isTeamOut(rec) || rec.issueKey !== issueKey) return ignore('assignment not open');
  if (current.found) return ignore('search ended');

  // At most one model call per issue per minute.
  const last = await kvs.get(rateKey(issueKey));
  if (last?.at && Date.now() - Date.parse(last.at) < LLM_MIN_INTERVAL_MS) return ignore('rate limited');
  try {
    await checkAccessAs(projectKey, accountId);
  } catch {
    return ignore('author may not record results');
  }
  if (await alreadySeen(comment.id, issueKey)) return { handled: false, why: 'already handled', duplicate: true };
  await kvs.set(rateKey(issueKey), { at: new Date().toISOString() });

  const read = await extractFieldReport(text, { label: issueKey });
  if (!read?.report) {
    // The comment clearly reads like a report and passed every check, but the model is unavailable
    // (quota, timeout, no answer): say so once, so the team does not wait for a reply that is not coming.
    if (!clearlyFieldReport(text)) return ignore('model not available');
    await jira.addComment(issueKey, [jira.adf.p(jira.adf.text(UNREAD_TEXT))], { asApp: true });
    return { handled: true, did: 'model-unavailable', reason: read?.reason ?? 'error' };
  }
  const r = read.report;
  const recordable = hasRecordable(r);
  if (!recordable && !r.personFound && !r.question) return ignore('nothing to record');

  const t = jira.adf.text;
  const content = [];
  if (r.heard) content.push(t(`${r.heard.replace(/[.\s]+$/, '')}. `));
  if (recordable) {
    await kvs.set(proposalKey(issueKey), {
      missionId: missionIdOf(current),
      issueKey,
      sector: prop.sector,
      report: r,
      readFrom: accountId,
      commentId: comment.id ?? null,
      at: new Date().toISOString(),
    });
    const s = summarize(r, prop.sector);
    content.push(t(`${r.heard ? 'To record: ' : ''}${s}. Reply "confirm" to record it, or correct it with a command like POD 70.`));
  } else {
    content.push(t(r.heard ? 'Nothing Sightline can record yet.' : 'nothing Sightline can record yet.'));
  }
  if (r.question) content.push(t(` Question: ${r.question}`));
  if (r.personFound) content.push(t(' If the person was found, use Person found on the Sightline mission page; a comment never marks the person found.'));
  content.push(t(' Nothing has been recorded.'));
  await jira.addComment(issueKey, [jira.adf.p(jira.adf.strong(`${READ_MARK}: `), ...content)], { asApp: true });
  return { handled: true, did: recordable ? 'proposed' : 'asked', report: r, usage: read.usage };
}

/** "confirm": record the stored reading through the same paths the commands use, then forget it. */
async function confirmProposal(projectKey, issueKey, prop, comment, accountId) {
  const proposal = await kvs.get(proposalKey(issueKey));
  if (!proposal) return { handled: false, why: 'nothing to confirm' };
  if (await alreadySeen(comment.id, issueKey)) return { handled: false, why: 'already handled', duplicate: true };

  if (!(Date.now() - Date.parse(proposal.at) < PROPOSAL_TTL_MS)) {
    await kvs.delete(proposalKey(issueKey));
    await reply(issueKey, jira.adf.text('the reading Sightline proposed has expired. Nothing was recorded. Write the result as a command, for example "POD 70".'));
    return { handled: true, did: 'expired' };
  }
  const current = await mission.missionRecord(projectKey);
  if (!current || proposal.missionId !== missionIdOf(current)) {
    await kvs.delete(proposalKey(issueKey));
    return { handled: false, why: 'proposal from another mission' };
  }

  const gate = await missionGate(projectKey, issueKey, prop, accountId);
  if (gate.stop) {
    await reply(issueKey, jira.adf.text(gate.stop.text));
    return { handled: true, did: gate.stop.did };
  }
  const who = proposal.readFrom ? [jira.adf.mention(proposal.readFrom)] : [jira.adf.text('the team')];
  const ctx = { projectKey, issueKey, accountId, who, onAssignment: true, before: gate.before };
  const r = proposal.report;
  const steps = [];
  const effort = r.spacingM != null && r.sweepWidthM != null ? { spacingM: r.spacingM, sweepWidthM: r.sweepWidthM } : null;
  if (r.pod != null) steps.push(['search', { type: 'pod', pod: r.pod / 100, ...(effort ? { effort } : {}) }]);
  else if (effort) steps.push(['search', { type: 'effort', ...effort }]);
  for (const x of r.reports) steps.push(['report', { type: x.kind, lat: x.lat, lon: x.lon, note: x.note }]);

  const content = [];
  const results = [];
  for (const [kind, parsed] of steps) {
    const out = kind === 'search' ? await recordSearch(ctx, parsed, { next: false }) : await fileReport(ctx, parsed, { next: false });
    if (content.length) content.push(jira.adf.text(' Also '));
    content.push(...out.content);
    results.push(out.result);
  }
  await kvs.delete(proposalKey(issueKey));
  content.push(jira.adf.text(` Confirmed by `), ...(accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('someone')]), jira.adf.text('.'));
  // A recorded search result gets the proposal block; a report alone keeps the next-sector line.
  const searched = results.some((x) => x.did === 'search');
  const proposed = searched ? await proposalAfterResult(projectKey) : { content: [jira.adf.text(nextLine(await mission.getMission(projectKey)))], proposal: null };
  content.push(...proposed.content);
  await reply(issueKey, ...content);
  return { handled: true, did: 'confirmed', results, ...(proposed.proposal ? { proposed: proposed.proposal.sectors } : {}) };
}
