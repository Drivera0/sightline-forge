/**
 * Field reports in plain words, read with Forge LLMs. The regex commands in fieldcomment.js stay the
 * fast path; this only runs when a comment on an assignment issue has no command but reads like a
 * report ("back from B2, covered it pretty well, maybe 70 percent, found a glove at 49.371 -122.944").
 *
 * The model fills one tool, extract_field_report, and the result is checked against the comment: a
 * POD, spacing or coordinate that does not appear in the comment's own numbers is dropped, so the
 * model cannot add a number nobody wrote. Nothing here writes to the mission. The caller stores the
 * result as a proposal and asks a person to confirm it.
 */

/**
 * Fallback model id only. The model actually used is picked at runtime from Forge LLMs list(): the
 * cheapest active Haiku the site offers (see pickModel below). This id is used when list() fails or
 * returns nothing, and in tests that swap in a fake chat().
 */
export const MODEL = 'claude-haiku-4-5-20251001';
export const TIMEOUT_MS = 15000;
export const POD_VALUES = [30, 50, 70, 90];

// Loaded on first use: @forge/llm needs the Forge runtime as soon as it is imported.
const realChat = async (prompt) => (await import('@forge/llm')).chat(prompt);
let chatImpl = realChat;

/** Pick the cheapest active Haiku model this site offers (Forge LLMs list()), once per instance. */
let pickedModel = null;
export const pickModel = (models) => {
  const active = (models ?? []).filter((m) => m?.model && m.status !== 'deprecated');
  const cost = (m) => (m.pricing?.inputCreditsPerMillionTokens ?? 1e9) + (m.pricing?.outputCreditsPerMillionTokens ?? 1e9);
  const pool = active.filter((m) => m.class === 'haiku');
  const best = (pool.length ? pool : active).sort((x, y) => cost(x) - cost(y))[0];
  return best?.model ?? MODEL;
};
async function currentModel() {
  if (pickedModel) return pickedModel;
  if (chatImpl !== realChat) return MODEL;
  try {
    pickedModel = pickModel((await (await import('@forge/llm')).list())?.models);
  } catch {
    pickedModel = MODEL;
  }
  return pickedModel;
}
/** Tests swap in a fake chat(); pass null to restore the real one. */
export function setChat(fn) {
  chatImpl = fn ?? realChat;
}

const WORDS = /\b(search(?:ed|ing)?|pod|percent|found|clue|sighting|glove|track(?:s)?|footprints?|coordinates?|covered|swept|grid)\b|%|\d/i;

/** Cheap check before spending a model call: does the comment read like a field report at all? */
export function looksLikeFieldReport(text) {
  const t = String(text ?? '').trim();
  if (t.length < 8 || t.length > 4000) return false;
  return WORDS.test(t);
}

const REPORT_WORDS = /\b(search(?:ed|ing)?|pod|percent|found|clue|sighting|covered|swept|spacing|sweep|coordinates?)\b|%/i;

/**
 * Stricter than looksLikeFieldReport: a report word and a number, as in "covered it, call it 70
 * percent". Only such a comment gets a reply saying the model was unavailable; "Searched the creek,
 * nothing" does not.
 */
export function clearlyFieldReport(text) {
  const t = String(text ?? '');
  return looksLikeFieldReport(t) && REPORT_WORDS.test(t) && /\d/.test(t);
}

export const SYSTEM_PROMPT = [
  'You read one comment a search-and-rescue field team wrote on its sector assignment in Jira, and fill the extract_field_report tool. Always call the tool exactly once.',
  'Rules:',
  '- Never invent numbers or coordinates. Use null for anything the comment does not state. Copy numbers exactly as written.',
  '- pod is how thoroughly the team says it searched the sector, in percent, and only when the comment states 30, 50, 70 or 90. Otherwise null. Ask which of 30, 50, 70 or 90 is closest only when the comment gives neither a POD nor both track spacing and sweep width.',
  '- spacingM and sweepWidthM are track spacing and sweep width in metres, only when both are written.',
  '- reports lists each clue (an object, track or sign) or sighting (the person seen) that has a latitude and longitude written in the comment. Leave out anything without coordinates and say so in question.',
  '- personFound is true only if the comment says plainly that the missing person was found. Otherwise false.',
  '- heard: one short sentence restating what the team said it did and saw, using only facts in the comment, for example "Team walked B3 in lines about 15 m apart, saw nobody, and found a blue glove near the creek (no coordinates)". Visibility or "can see N m" is not a sweep width.',
  '- question: a short question if anything is unclear, otherwise null.',
  '- Never say or imply that an area is clear, empty or that the person is not there.',
].join('\n');

export const TOOL = {
  type: 'function',
  function: {
    name: 'extract_field_report',
    description: 'The field report found in the comment. Null for anything not stated.',
    parameters: {
      type: 'object',
      properties: {
        pod: { type: ['integer', 'null'], description: 'POD percent the team states: 30, 50, 70 or 90, or null.' },
        spacingM: { type: ['number', 'null'], description: 'Track spacing in metres, or null.' },
        sweepWidthM: { type: ['number', 'null'], description: 'Sweep width in metres, or null.' },
        reports: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['clue', 'sighting'] },
              lat: { type: 'number' },
              lon: { type: 'number' },
              note: { type: 'string', description: 'What was found or seen, in the team\'s words.' },
            },
            required: ['kind', 'lat', 'lon', 'note'],
          },
        },
        personFound: { type: 'boolean', description: 'True only if the comment plainly says the person was found.' },
        heard: { type: ['string', 'null'], description: 'One short sentence restating what the team reported, only facts the comment states.' },
        question: { type: ['string', 'null'], description: 'A short question if anything is unclear, else null.' },
      },
      required: ['pod', 'spacingM', 'sweepWidthM', 'reports', 'personFound', 'heard', 'question'],
    },
  },
};

/** Words Sightline never uses about an area. */
const NOT_SAID = /\b(clear(?:ed)?|empty|not (?:there|here)|no one (?:is )?there)\b/i;

/** Every number written in the text. */
function numbersIn(text) {
  return [...String(text).matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}
const written = (nums, v) => Number.isFinite(v) && nums.some((n) => Math.abs(n - v) < 1e-9);

/**
 * Keep only what the comment supports. Returns { pod, spacingM, sweepWidthM, reports, personFound,
 * heard, question, dropped } where dropped counts values removed because they were not in the comment.
 */
export function sanitize(raw, text) {
  const nums = numbersIn(text);
  let dropped = 0;
  const keep = (v, ok) => {
    if (v == null) return null;
    if (ok) return v;
    dropped++;
    return null;
  };
  const podN = raw?.pod == null ? null : Number(raw.pod);
  const pod = keep(podN, POD_VALUES.includes(podN) && (written(nums, podN) || written(nums, podN / 100)));
  let spacingM = keep(raw?.spacingM == null ? null : Number(raw.spacingM), Number(raw?.spacingM) > 0 && written(nums, Number(raw?.spacingM)));
  let sweepWidthM = keep(raw?.sweepWidthM == null ? null : Number(raw.sweepWidthM), Number(raw?.sweepWidthM) > 0 && written(nums, Number(raw?.sweepWidthM)));
  if (spacingM == null || sweepWidthM == null) spacingM = sweepWidthM = null; // one without the other gives no POD
  const reports = [];
  for (const r of Array.isArray(raw?.reports) ? raw.reports.slice(0, 5) : []) {
    const lat = Number(r?.lat);
    const lon = Number(r?.lon);
    const note = String(r?.note ?? '').trim().slice(0, 500);
    const ok =
      (r?.kind === 'clue' || r?.kind === 'sighting') &&
      Math.abs(lat) <= 90 && Math.abs(lon) <= 180 &&
      written(nums, lat) && written(nums, lon) && note.length >= 3;
    if (ok) reports.push({ kind: r.kind, lat, lon, note });
    else dropped++;
  }
  const question = typeof raw?.question === 'string' && raw.question.trim() ? raw.question.trim().slice(0, 300) : null;
  // The playback is dropped if it adds a number the comment does not have or calls an area clear or empty.
  let heard = typeof raw?.heard === 'string' && raw.heard.trim() ? raw.heard.trim().replace(/\s+/g, ' ').slice(0, 300) : null;
  if (heard && (numbersIn(heard).some((v) => !written(nums, v)) || NOT_SAID.test(heard))) {
    heard = null;
    dropped++;
  }
  return { pod, spacingM, sweepWidthM, reports, personFound: raw?.personFound === true, heard, question, dropped };
}

// The timer is cleared as soon as the call settles, so nothing is left pending after it.
const withTimeout = (p, ms) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Forge LLM timed out'), { code: 'TIMEOUT' })), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};

/** Why a model call gave no report: 'quota' (usage quota or 429), 'timeout', 'no-tool-call' or 'error'. */
function failureReason(e) {
  const code = String(e?.code ?? '');
  if (code === 'TIMEOUT') return 'timeout';
  if (code === 'FORGE_LLMS_USAGE_QUOTA_EXCEEDED' || e?.status === 429 || /quota/i.test(String(e?.message ?? ''))) return 'quota';
  return 'error';
}

/**
 * Ask the model. Returns { report, usage } when the model filled the tool, or
 * { report: null, reason } on any failure (reason as in failureReason): the model is unavailable and
 * nothing was read. The caller decides what to tell the team.
 */
export async function extractFieldReport(text, { timeoutMs = TIMEOUT_MS, label = '' } = {}) {
  try {
    const model = await currentModel();
    const res = await withTimeout(
      chatImpl({
        model,
        max_completion_tokens: 600,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: String(text).slice(0, 4000) },
        ],
        tools: [TOOL],
        tool_choice: { type: 'function', function: { name: 'extract_field_report' } },
      }),
      timeoutMs,
    );
    const u = res?.usage ?? {};
    console.log(`forge llm ${model}${label ? ` ${label}` : ''}: input_tokens=${u.input_tokens ?? '?'} output_tokens=${u.output_tokens ?? '?'} total_tokens=${u.total_tokens ?? '?'}`);
    const callArgs = res?.choices?.[0]?.message?.tool_calls?.find((t) => t?.function?.name === 'extract_field_report')?.function?.arguments;
    if (!callArgs) {
      console.warn(`forge llm gave no extract_field_report call${label ? ` for ${label}` : ''}`);
      return { report: null, reason: 'no-tool-call' };
    }
    const raw = typeof callArgs === 'string' ? JSON.parse(callArgs) : callArgs;
    return { report: sanitize(raw, text), usage: u };
  } catch (e) {
    const code = e?.code ?? e?.status ?? e?.name ?? 'error';
    console.warn(`forge llm not used${label ? ` for ${label}` : ''} (${code}): ${e?.message ?? e}`);
    return { report: null, reason: failureReason(e) };
  }
}

/** Is there anything in the report that confirm could record? */
export const hasRecordable = (r) => !!r && (r.pod != null || (r.spacingM != null && r.sweepWidthM != null) || r.reports.length > 0);

/** The report in plain words, for the reply that asks for confirmation. Never calls an area clear. */
export function summarize(r, sector) {
  const parts = [];
  const where = sector ? `sector ${sector}` : 'the sector';
  const effort = r.spacingM != null ? `track spacing ${r.spacingM} m and sweep width ${r.sweepWidthM} m` : null;
  if (r.pod != null) parts.push(`${where} searched at ${r.pod}% POD${effort ? ` with ${effort} (the map uses the lower of the team's POD and the coverage POD)` : ''}, nobody found`);
  else if (effort) parts.push(`${where} searched with ${effort}, nobody found`);
  for (const x of r.reports) parts.push(`a ${x.kind} at ${x.lat}, ${x.lon}: "${x.note}"`);
  return parts.join('; ');
}
