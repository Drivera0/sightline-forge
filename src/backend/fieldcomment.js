/**
 * Field reports by Jira comment. Forge UI does not render in the Jira mobile app, but comments do,
 * so a team in the field can report from a phone by commenting on its assignment issue:
 *
 *   POD 70                       or  searched 70%        the sector was searched at that POD
 *   spacing 20 sweep 25                                  track spacing and sweep width in metres
 *   clue 49.3712,-122.9441 glove by the creek            files a clue report at that point
 *   sighting 49.37 -122.94 person in red jacket          files a sighting report
 *   sightline help                                       explains the commands
 *
 * Only the first line counts. On an assignment issue the command can be written as is; anywhere
 * else in the project it must start with "sightline" or "#sl". Without that prefix a line counts only
 * when the command word is followed by its argument (a number for POD, searched and spacing,
 * coordinates for clue and sighting) or is exactly "help", so ordinary notes such as "Searched the
 * creek, nothing" are left alone. Sightline answers with one comment, and records a result only for
 * someone who may change the mission (Create issues and Transition issues in the project).
 * A sector is never called clear: the reply says how thoroughly it was searched (POD).
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import * as mission from './mission.js';
import * as jira from './jira.js';
import { podFromEffort } from '../lib/searchmap.js';
import { checkAccessAs } from './access.js';

const CHOICES = mission.POD_CHOICES.map((p) => Math.round(p * 100)); // [30, 50, 70, 90]
const REPLY_MARK = 'Sightline reply';
const NUM = '(-?\\d+(?:\\.\\d+)?)';

export const HELP_TEXT =
  `Report from the field with one line, as the first line of a comment on the team's assignment issue: ` +
  `"POD 70" (or "searched 70%") when the team is back and found nobody, with POD one of ${CHOICES.join(', ')}; ` +
  `"spacing 20 sweep 25" for track spacing and sweep width in metres; ` +
  `"clue 49.3712,-122.9441 glove by the creek" or "sighting 49.37 -122.94 what was seen" to file a report at a point. ` +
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
  if (first.toLowerCase().startsWith(REPLY_MARK.toLowerCase())) return null; // the app's own answer
  const pre = /^(?:sightline|#sl)\b[\s:,.-]*/i.exec(first);
  const addressed = !!pre;
  const line = (pre ? first.slice(pre[0].length) : first).trim().replace(/[.!]+$/, '').trim();
  const lower = line.toLowerCase();

  if (lower === '' || lower === '?') return addressed ? help(true) : null;

  // Only lines that start with a command word are read; anything else is ordinary conversation.
  const word = /^(pod|searched|spacing|clue|sighting|help)\b/.exec(lower)?.[1];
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
    }[word];
    if (!arg.test(lower)) return null;
  }

  let m;
  if (word === 'help') return help(addressed);

  if (word === 'pod' || word === 'searched') {
    m =
      new RegExp(`^pod\\s*[:=]?\\s*${NUM}\\s*%?$`).exec(lower) ??
      new RegExp(`^searched(?:\\s+at)?\\s*${NUM}\\s*%?(?:\\s*pod)?$`).exec(lower) ??
      new RegExp(`^searched(?:\\s+at)?\\s+pod\\s*${NUM}\\s*%?$`).exec(lower);
    if (!m) return help(addressed, `Write the POD as a number, for example "POD 70". It must be one of ${CHOICES.join(', ')}.`);
    const v = Number(m[1]);
    const percent = v > 0 && v < 1 ? v * 100 : v; // 0.7 means 70%; anything else is a percentage
    const hit = CHOICES.find((c) => Math.abs(c - percent) < 1e-9);
    if (hit === undefined) {
      return help(addressed, `POD ${m[1]} is not one of the values Sightline records (${CHOICES.join(', ')}). Nothing was recorded. Reply with the closest value the team agrees it reached, or give the track spacing and sweep width.`);
    }
    return { type: 'pod', pod: hit / 100, addressed };
  }

  if (word === 'spacing') {
    m = new RegExp(`^spacing\\s*[:=]?\\s*${NUM}\\s*m?\\s*[,;]?\\s*(?:and\\s+)?sweep(?:\\s*width)?\\s*[:=]?\\s*${NUM}\\s*m?$`).exec(lower);
    if (!m || !(Number(m[1]) > 0) || !(Number(m[2]) > 0)) {
      return help(addressed, 'Write the effort as "spacing 20 sweep 25": track spacing and sweep width in metres, both positive.');
    }
    return { type: 'effort', spacingM: Number(m[1]), sweepWidthM: Number(m[2]), addressed };
  }

  // clue / sighting: latitude and longitude, then what was seen or found
  m = new RegExp(`^(clue|sighting)\\s*[:=]?\\s*${NUM}\\s*(?:,\\s*|\\s+)${NUM}\\s*[,;:-]?\\s*(.*)$`, 'i').exec(line);
  if (!m) return help(addressed, `Give the location as latitude and longitude, for example "${word} 49.3712,-122.9441 what was found".`);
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
  const parsed = parseFieldComment(commentText(body));
  if (!parsed) return { handled: false, why: 'not a Sightline command' };

  const prop = await jira.getIssueProperty(issueKey, mission.PROPERTY);
  const onAssignment = prop?.kind === 'assignment';
  if (!parsed.addressed && !onAssignment) return { handled: false, why: 'not addressed to Sightline and not on an assignment issue' };

  // The same comment delivered twice is handled once.
  if (comment.id) {
    if (await kvs.get(seenKey(comment.id))) return { handled: false, why: 'already handled', duplicate: true };
    await kvs.set(seenKey(comment.id), { at: new Date().toISOString(), issueKey });
  }

  const projectKey = event.issue?.fields?.project?.key ?? issueKey.split('-')[0];
  const who = accountId ? [jira.adf.mention(accountId)] : [jira.adf.text('The team')];

  if (parsed.type === 'help') {
    await reply(issueKey, jira.adf.text(`${parsed.reason ? `${parsed.reason} ` : ''}${HELP_TEXT}`));
    return { handled: true, did: 'help', reason: parsed.reason ?? null };
  }

  // The trigger runs as the app, which may do more than the person who wrote the comment. Record
  // nothing unless the author may change the mission, as the mission page requires.
  try {
    await checkAccessAs(projectKey, accountId);
  } catch (e) {
    console.warn(`field comment on ${issueKey} not acted on: ${e.message}`);
    await reply(issueKey, jira.adf.text(`you do not have permission to record results in project ${projectKey}. Nothing was recorded.`));
    return { handled: true, did: 'no-permission' };
  }

  // A comment on an issue from an earlier mission must not change the mission running now.
  if (onAssignment || prop?.kind === 'detection' || prop?.kind === 'report') {
    const current = await mission.missionRecord(projectKey);
    const rec = current ? await mission.recordForIssue(projectKey, prop) : null;
    if (current && !mission.issueInMission(current, prop, rec, issueKey)) {
      await reply(issueKey, jira.adf.text('this issue belongs to an earlier Sightline mission in this project, not the one running now. Nothing was recorded.'));
      return { handled: true, did: 'earlier-mission' };
    }
  }

  const before = await mission.getMission(projectKey);
  if (!before?.started) {
    await reply(issueKey, jira.adf.text(`no Sightline mission is running in project ${projectKey}. Nothing was recorded.`));
    return { handled: true, did: 'no-mission' };
  }
  if (before.found) {
    await reply(
      issueKey,
      jira.adf.text(`the search has ended: the person was marked found in sector ${before.found.sector}. Nothing was recorded from this comment.`),
    );
    return { handled: true, did: 'ended' };
  }

  if (parsed.type === 'pod' || parsed.type === 'effort') {
    if (!onAssignment) {
      await reply(issueKey, jira.adf.text(`a search result is recorded on the team's assignment issue ("Search sector ..."), not here. Nothing was recorded. ${HELP_TEXT}`));
      return { handled: true, did: 'help', reason: 'not an assignment issue' };
    }
    let pod = parsed.pod;
    let effortNote = '';
    if (parsed.type === 'effort') {
      const e = podFromEffort({ spacingM: parsed.spacingM, sweepWidthM: parsed.sweepWidthM });
      if (!e.recordAs) {
        await reply(
          issueKey,
          jira.adf.text(
            `spacing ${parsed.spacingM} m and sweep width ${parsed.sweepWidthM} m give a POD of ${Math.round(e.pod * 100)}%, below the lowest value Sightline records (30%). Nothing was recorded. Reply "POD 30" only if the team agrees it searched at least that well.`,
          ),
        );
        return { handled: true, did: 'help', reason: 'effort below 30%' };
      }
      pod = e.recordAs;
      effortNote = ` Spacing ${parsed.spacingM} m and sweep width ${parsed.sweepWidthM} m give POD 1 - exp(-W/S) = ${Math.round(e.pod * 100)}%, recorded as ${Math.round(pod * 100)}%, the nearest value that does not overstate it.`;
    }
    let sector;
    try {
      ({ sector } = await mission.resolveAssignment(projectKey, issueKey));
      await mission.completeAssignment(projectKey, issueKey, pod, accountId, 'comment');
    } catch (e) {
      await reply(issueKey, jira.adf.text(`nothing was recorded: ${e.message}`));
      return { handled: true, did: 'error', error: e.message };
    }
    const after = await mission.getMission(projectKey);
    const poa = (m) => m?.sectors?.find((x) => x.sector === sector)?.poa;
    await reply(
      issueKey,
      jira.adf.text('recorded sector '),
      jira.adf.strong(sector),
      jira.adf.text(` as searched at ${pc(pod)} POD from the comment by `),
      ...who,
      jira.adf.text(
        `.${effortNote} Nobody was found there, so the map moves probability to other sectors; the sector is not declared empty. Chance the person is in ${sector}: ${pc(poa(before))} before, ${pc(poa(after))} now.${nextLine(after)}`,
      ),
    );
    return { handled: true, did: 'search', sector, pod, poaBefore: poa(before), poaAfter: poa(after), next: after?.recommendations?.[0]?.sector ?? null };
  }

  // clue or sighting
  let filed;
  try {
    filed = await mission.reportSighting(projectKey, accountId, { kind: parsed.type, lat: parsed.lat, lon: parsed.lon, note: parsed.note }, 'comment');
  } catch (e) {
    await reply(issueKey, jira.adf.text(`nothing was filed: ${e.message}`));
    return { handled: true, did: 'error', error: e.message };
  }
  const now = await mission.getMission(projectKey);
  await reply(
    issueKey,
    jira.adf.text(`filed ${parsed.type} report ${filed.id} in sector ${filed.sector} as `),
    jira.adf.text(filed.issueKey),
    jira.adf.text(`, reported by `),
    ...who,
    jira.adf.text(`. It waits for review: open ${filed.issueKey} to mark it credible, not credible or unsure.${nextLine(now)}`),
  );
  return { handled: true, did: 'report', ...filed };
}
