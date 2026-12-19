/**
 * Field reports in plain words (src/backend/llm-fieldreport.js and the free-text path of
 * src/backend/fieldcomment.js), with a fake Forge LLM from test/helpers/fake-forge.js. The model only
 * proposes: nothing reaches the mission until someone with permission replies "confirm".
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import { handleFieldComment, LLM_MIN_INTERVAL_MS, UNREAD_TEXT } from "../src/backend/fieldcomment.js";
import { looksLikeFieldReport, sanitize, extractFieldReport, MODEL, summarize } from "../src/backend/llm-fieldreport.js";

console.error = () => {};
console.warn = () => {};
console.log = () => {};

const ME = "user-1";
const LIVE = { name: "LLM search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const CLEAR = /\bclear(ed)?\b/i;
let n = 0;
const fresh = () => install(`L${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);
let cid = 5000;

const commentEvent = (issueKey, text, { author = { accountId: ME, accountType: "atlassian" } } = {}) => ({
  eventType: "avi:jira:commented:issue",
  atlassianId: author.accountId,
  issue: { key: issueKey, fields: { project: { key: issueKey.split("-")[0] } } },
  comment: { id: String(cid++), author, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
});

const toolResponse = (args) => ({
  choices: [
    {
      finish_reason: "tool_use",
      message: { role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", index: 0, function: { name: "extract_field_report", arguments: args } }] },
    },
  ],
  usage: { input_tokens: 512, output_tokens: 64, total_tokens: 576 },
});
const EMPTY = { pod: null, spacingM: null, sweepWidthM: null, reports: [], personFound: false, question: null };

/** Mission state without the comment handler's own bookkeeping (seen comments, rate limit, proposals). */
const missionState = (site) =>
  JSON.stringify([...site.store].filter(([k]) => !/^(fc|llmr|llmp):/.test(k) && !k.endsWith(":agent")).sort(([a], [b]) => (a < b ? -1 : 1)));
const allComments = (site, key) => site.issues.get(key).comments;

async function teamOut(site) {
  const P = site.projectKey;
  await mission.startLive(P, ME, LIVE);
  const sector = (await mission.getMission(P)).recommendations[0].sector;
  const { issueKey } = await mission.createAssignment(P, sector, ME);
  return { P, sector, issueKey };
}

const TEXT = "Back at base. Covered the whole sector pretty well, call it 70 percent. Found a blue glove at 49.371, -122.944 near the creek.";
const READ = { ...EMPTY, pod: 70, reports: [{ kind: "clue", lat: 49.371, lon: -122.944, note: "blue glove near the creek" }] };

test("the heuristic only spends a model call on comments that read like a report", () => {
  assert.equal(looksLikeFieldReport(TEXT), true);
  assert.equal(looksLikeFieldReport("covered the north half, found tracks"), true);
  assert.equal(looksLikeFieldReport("Thanks, heading back now"), false);
  assert.equal(looksLikeFieldReport("ok"), false);
});

test("values the comment does not contain are dropped: the model cannot add numbers", () => {
  const r = sanitize(
    { pod: 90, spacingM: 20, sweepWidthM: null, reports: [{ kind: "clue", lat: 49.5, lon: -122.9, note: "glove" }, { kind: "clue", lat: 49.371, lon: -122.944, note: "glove" }], personFound: "yes", question: "" },
    "searched about 70 percent, spacing 20, glove at 49.371 -122.944",
  );
  assert.equal(r.pod, null, "90 is not in the comment");
  assert.equal(r.spacingM, null, "spacing without a sweep width gives nothing");
  assert.deepEqual(r.reports, [{ kind: "clue", lat: 49.371, lon: -122.944, note: "glove" }]);
  assert.equal(r.personFound, false, "only boolean true counts");
  assert.equal(r.question, null);
  assert.equal(r.dropped, 2);
  assert.equal(sanitize({ ...EMPTY, pod: 65 }, "about 65 percent").pod, null, "only 30, 50, 70 or 90");
  assert.doesNotMatch(summarize(READ, "B2"), CLEAR);
});

test("a plain-words report on an assignment gives one reply and a stored proposal, and writes nothing to the mission", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  const before = missionState(site);
  const nComments = allComments(site, issueKey).length;

  const r = await handleFieldComment(commentEvent(issueKey, TEXT));
  assert.equal(r.did, "proposed");
  assert.equal(r.usage.total_tokens, 576);
  assert.equal(site.llmCalls.length, 1);
  const prompt = site.llmCalls[0];
  assert.equal(prompt.model, MODEL);
  assert.equal(prompt.tools[0].function.name, "extract_field_report");
  assert.deepEqual(prompt.tool_choice, { type: "function", function: { name: "extract_field_report" } });
  assert.match(prompt.messages[0].content, /Never invent numbers or coordinates/);

  assert.equal(missionState(site), before, "nothing written to the mission before confirm");
  const prop = site.store.get(`llmp:${issueKey}`);
  assert.equal(prop.missionId, (await mission.missionRecord(P)).id ?? (await mission.missionRecord(P)).startedAt);
  assert.equal(prop.report.pod, 70);
  const added = allComments(site, issueKey).slice(nComments);
  assert.equal(added.length, 1);
  assert.match(added[0], /Sightline read this as: /);
  assert.match(added[0], new RegExp(`sector ${sector} searched at 70% POD`));
  assert.match(added[0], /Reply \\"confirm\\" to record it, or correct it with a command like POD 70/);
  assert.doesNotMatch(added[0], CLEAR);
  assert.equal(site.commentsBy.at(-1)[1], "app");
});

test('"confirm" records the proposal through the command paths, in one reply, and forgets it', async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  await handleFieldComment(commentEvent(issueKey, TEXT));
  const nComments = allComments(site, issueKey).length;

  const r = await handleFieldComment(commentEvent(issueKey, "Confirm."));
  assert.equal(r.did, "confirmed");
  assert.deepEqual(r.results.map((x) => x.did), ["search", "report"]);
  const a = site.store.get(`m:${P}:asg:${sector}`);
  assert.equal(a.status, "searched");
  assert.equal(a.pod, 0.7);
  assert.equal(a.searchedVia, "comment");
  const m = await mission.getMission(P);
  assert.ok(m.detections.some((d) => d.source === "report" && (d.kind ?? d.reportKind) === "clue" && /glove/.test(d.note)), "clue filed");
  assert.equal(site.store.has(`llmp:${issueKey}`), false);
  const added = allComments(site, issueKey).slice(nComments);
  assert.equal(added.length, 1, "one reply on the assignment");
  assert.match(added[0], /recorded sector/);
  assert.match(added[0], /Confirmed by/);
  // The confirmed result carries the proposal in the same reply, and nothing more is assigned.
  assert.match(added[0], /Coordinator proposes/);
  assert.match(added[0], /Proposed only; nothing was assigned\./);
  assert.ok(r.proposed?.length >= 1);
  assert.doesNotMatch(added[0], CLEAR);
  assert.equal(site.llmCalls.length, 1, "confirm needs no model call");

  // A second confirm finds nothing to confirm.
  const again = await handleFieldComment(commentEvent(issueKey, "#sl confirm"));
  assert.equal(again.handled, false);
});

test("effort from the model flows to the coverage cross-check on confirm", async () => {
  const site = fresh();
  const { P, sector, issueKey } = await teamOut(site);
  site.llm = async () => toolResponse({ ...EMPTY, pod: 90, spacingM: 20, sweepWidthM: 25 });
  await handleFieldComment(commentEvent(issueKey, "we did about 90 percent, tracks 20 m apart, sweep width 25"));
  await handleFieldComment(commentEvent(issueKey, "confirm"));
  const a = site.store.get(`m:${P}:asg:${sector}`);
  assert.equal(a.podTeam, 0.9);
  assert.equal(Math.round(a.pod * 1000) / 1000, 0.713, "the lower of team and coverage POD");
});

test("confirm from someone without permission records nothing", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  await handleFieldComment(commentEvent(issueKey, TEXT));
  const before = missionState(site);
  site.userPermissions = { "user-2": { BROWSE_PROJECTS: true } };
  const r = await handleFieldComment(commentEvent(issueKey, "confirm", { author: { accountId: "user-2", accountType: "atlassian" } }));
  assert.equal(r.did, "no-permission");
  assert.equal(missionState(site), before);
  assert.ok(site.store.has(`llmp:${issueKey}`), "the proposal waits for someone who may confirm it");
});

test("a proposal from another mission is ignored on confirm", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  await handleFieldComment(commentEvent(issueKey, TEXT));
  const p = site.store.get(`llmp:${issueKey}`);
  site.store.set(`llmp:${issueKey}`, { ...p, missionId: "an-earlier-mission" });
  const before = missionState(site);
  const nComments = allComments(site, issueKey).length;
  const r = await handleFieldComment(commentEvent(issueKey, "confirm"));
  assert.equal(r.handled, false);
  assert.equal(missionState(site), before);
  assert.equal(allComments(site, issueKey).length, nComments);
  assert.equal(site.store.has(`llmp:${issueKey}`), false);
});

test("an assignment issue from an earlier mission is never sent to the model", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  site.issues.get(issueKey).properties.sightline.missionId = "an-earlier-mission";
  const r = await handleFieldComment(commentEvent(issueKey, TEXT));
  assert.equal(r.handled, false);
  assert.equal(site.llmCalls.length, 0);
});

test("when the model quota is used up, a report-like comment gets one short reply and nothing is recorded", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  const before = missionState(site);
  const nComments = allComments(site, issueKey).length;
  site.llm = null; // FORGE_LLMS_USAGE_QUOTA_EXCEEDED, 429
  const ev = commentEvent(issueKey, TEXT);
  const r = await handleFieldComment(ev);
  assert.deepEqual(r, { handled: true, did: "model-unavailable", reason: "quota" });
  assert.equal(site.llmCalls.length, 1);
  const added = allComments(site, issueKey).slice(nComments);
  assert.equal(added.length, 1, "one reply");
  assert.equal(JSON.parse(added[0]).content[0].content[0].text, UNREAD_TEXT);
  assert.match(added[0], /Nothing was recorded/);
  assert.doesNotMatch(added[0], CLEAR);
  assert.equal(site.commentsBy.at(-1)[1], "app", "posted as the app");
  assert.equal(site.store.has(`llmp:${issueKey}`), false);
  assert.equal(missionState(site), before);

  // The same comment delivered again is not answered twice, and the app's own reply is never read.
  assert.equal((await handleFieldComment(ev)).handled, false);
  assert.equal((await handleFieldComment(commentEvent(issueKey, UNREAD_TEXT))).handled, false);
  assert.equal(allComments(site, issueKey).length, nComments + 1);
  assert.equal(site.llmCalls.length, 1);
});

test("when the model times out, a report-like comment gets the same one reply", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  const nComments = allComments(site, issueKey).length;
  const before = missionState(site);
  site.llm = () => new Promise(() => {});
  const timeout = await extractFieldReport(TEXT, { timeoutMs: 20 });
  assert.deepEqual(timeout, { report: null, reason: "timeout" });

  // Through the comment handler: a model call that throws Forge's timeout error.
  site.llm = async () => {
    throw Object.assign(new Error("Forge LLM timed out"), { code: "TIMEOUT" });
  };
  const r = await handleFieldComment(commentEvent(issueKey, TEXT));
  assert.deepEqual(r, { handled: true, did: "model-unavailable", reason: "timeout" });
  const added = allComments(site, issueKey).slice(nComments);
  assert.equal(added.length, 1);
  assert.equal(JSON.parse(added[0]).content[0].content[0].text, UNREAD_TEXT);
  assert.equal(missionState(site), before);

  site.llm = async () => ({ choices: [{ message: { role: "assistant", content: "I think it was 70%" } }] });
  assert.deepEqual(await extractFieldReport(TEXT), { report: null, reason: "no-tool-call" }, "no tool call");
});

test("model unavailable: comments that do not read like a report, or fail a check, still get no reply", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = null;
  const nComments = allComments(site, issueKey).length;
  assert.equal((await handleFieldComment(commentEvent(issueKey, "Thanks, heading back now"))).handled, false);
  // Reads a little like a report (one model call is spent) but gives no number: no reply.
  const vague = await handleFieldComment(commentEvent(issueKey, "Searched the creek, nothing"));
  assert.deepEqual(vague, { handled: false, why: "model not available" });
  site.store.delete(`llmr:${issueKey}`); // past the one-call-per-minute limit
  site.llmCalls.length = 0;
  site.permissions.CREATE_ISSUES = false; // the author may not record results
  assert.equal((await handleFieldComment(commentEvent(issueKey, TEXT))).why, "author may not record results");
  assert.equal(allComments(site, issueKey).length, nComments);
  assert.equal(site.llmCalls.length, 0);
});

test("at most one model call per issue per minute", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  await handleFieldComment(commentEvent(issueKey, TEXT));
  const r = await handleFieldComment(commentEvent(issueKey, "also found footprints going north"));
  assert.equal(r.why, "rate limited");
  assert.equal(site.llmCalls.length, 1);
  site.store.set(`llmr:${issueKey}`, { at: new Date(Date.now() - LLM_MIN_INTERVAL_MS - 1000).toISOString() });
  await handleFieldComment(commentEvent(issueKey, "also found footprints going north"));
  assert.equal(site.llmCalls.length, 2);
});

test("person found is never applied from a comment: the reply points to Person found", async () => {
  const site = fresh();
  const { P, issueKey } = await teamOut(site);
  site.llm = async () => toolResponse({ ...EMPTY, personFound: true, question: "Which sector were they found in?" });
  const nComments = allComments(site, issueKey).length;
  const r = await handleFieldComment(commentEvent(issueKey, "We found her! She is cold but talking, at the creek"));
  assert.equal(r.did, "asked");
  const added = allComments(site, issueKey).slice(nComments);
  assert.equal(added.length, 1);
  assert.match(added[0], /use Person found on the Sightline mission page/);
  assert.doesNotMatch(added[0], /Reply \\"confirm\\"/);
  assert.equal(site.store.has(`llmp:${issueKey}`), false);
  assert.ok(!(await mission.getMission(P)).found);
});

test("commands still take the regex path and never call the model", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(READ);
  const r = await handleFieldComment(commentEvent(issueKey, "POD 70"));
  assert.equal(r.did, "search");
  assert.equal(site.llmCalls.length, 0);
  // Prose on an issue that is not an assignment is left alone without a model call.
  site.issues.set(`${site.projectKey}-99`, { labels: [], properties: {}, summary: "Other work", status: "new", assignee: null, comments: [] });
  const plain = await handleFieldComment(commentEvent(`${site.projectKey}-99`, "searched near the creek, found nothing"));
  assert.equal(plain.handled, false);
  assert.equal(site.llmCalls.length, 0);
});

test("the playback keeps only what the comment says", () => {
  const text = "Walked B3 in lines about 15 m apart, could see 20 m either side. Nobody there. Blue glove near the creek.";
  const ok = sanitize({ ...EMPTY, heard: "Team walked B3 in lines about 15 m apart, saw nobody, found a blue glove near the creek (no coordinates)." }, text);
  assert.match(ok.heard, /15 m apart/);
  assert.equal(ok.spacingM, null, "spacing alone gives no POD");
  assert.equal(sanitize({ ...EMPTY, heard: "Team searched B3 at 70% POD." }, text).heard, null, "a number the comment does not have");
  assert.equal(sanitize({ ...EMPTY, heard: "B3 is clear." }, text).heard, null, "never calls an area clear");
  assert.equal(sanitize({ ...EMPTY, heard: "The person is not there." }, text).heard, null);
});

test("a plain-words reply plays back what Sightline understood even when nothing can be recorded", async () => {
  const site = fresh();
  const { issueKey } = await teamOut(site);
  site.llm = async () => toolResponse(JSON.stringify({ ...EMPTY, heard: "Team walked the sector in lines about 15 m apart and saw nobody.", question: "Which POD (30, 50, 70 or 90) is closest?" }));
  const n0 = allComments(site, issueKey).length;
  const res = await handleFieldComment(commentEvent(issueKey, "We walked it in lines about 15 m apart, nobody seen."));
  assert.equal(res.did, "asked");
  const added = allComments(site, issueKey).slice(n0);
  assert.equal(added.length, 1);
  assert.ok(added[0].includes('Sightline read this as: '), added[0]);
  assert.ok(added[0].includes('"text":"Team walked the sector in lines about 15 m apart and saw nobody. "'), added[0]);
  assert.ok(added[0].includes('Nothing Sightline can record yet.'), added[0]);
  assert.doesNotMatch(added[0], CLEAR);
});
