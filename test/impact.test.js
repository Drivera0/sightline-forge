/**
 * The agent's get-detections gives each pending photo detection the same "Not a person" impact the
 * review card shows on the page, and can put the largest drop first.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import * as mission from "../src/backend/mission.js";
import * as rovo from "../src/rovo.js";

console.error = () => {};
console.warn = () => {};

const ME = "user-1";
const CTX = { accountId: ME };
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
let n = 0;
const fresh = () => install(`I${String.fromCharCode(65 + (n++ % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`);

test("get-detections gives each pending photo the page's Not a person impact, in the page's numbers", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const page = await mission.getMission(P);
  const onPage = new Map(page.detections.filter((d) => d.ifNotAPerson).map((d) => [d.id, d.ifNotAPerson]));
  assert.ok(onPage.size > 0, "the training mission has pending photos with an impact");

  const r = await rovo.getDetections({ projectKey: P, decision: "pending" }, CTX);
  assert.equal(r.error, undefined);
  const withImpact = r.detections.filter((d) => d.ifNotAPerson);
  assert.ok(withImpact.length > 0);
  for (const d of r.detections) {
    const ref = onPage.get(d.id);
    if (!ref) {
      assert.equal(d.ifNotAPerson, undefined, `${d.id} has no impact on the page either`);
      continue;
    }
    assert.equal(d.ifNotAPerson.sector, ref.sector);
    assert.equal(d.ifNotAPerson.chanceHereNow, pct(ref.poaNow));
    assert.equal(d.ifNotAPerson.chanceHereAfter, pct(ref.poaAfter));
    assert.equal(d.ifNotAPerson.says, `Not a person moves ${ref.sector} from ${pct(ref.poaNow)} to ${pct(ref.poaAfter)}`);
    assert.ok(d.ifNotAPerson.dropInPercentagePoints >= 0);
  }
  assert.doesNotMatch(JSON.stringify(r), /\bclear(ed)?\b/i);
});

test("order impact puts the largest drop first; the default order is unchanged (by confidence)", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const page = await mission.getMission(P);
  const drop = new Map(page.detections.filter((d) => d.ifNotAPerson).map((d) => [d.id, d.ifNotAPerson.poaNow - d.ifNotAPerson.poaAfter]));

  const byImpact = await rovo.getDetections({ projectKey: P, decision: "pending", order: "impact" }, CTX);
  assert.equal(byImpact.order, "impact");
  const drops = byImpact.detections.map((d) => drop.get(d.id) ?? -1);
  for (let i = 1; i < drops.length; i++) assert.ok(drops[i - 1] >= drops[i] - 1e-15, `impact order broken at ${i}`);
  // The best one has the largest drop among every pending photo on the page.
  assert.ok(Math.abs(drops[0] - Math.max(...drop.values())) < 1e-15);

  const byDefault = await rovo.getDetections({ projectKey: P, decision: "pending" }, CTX);
  assert.equal(byDefault.order, "confidence");
  const conf = byDefault.detections.map((d) => d.confidence ?? 0);
  for (let i = 1; i < conf.length; i++) assert.ok(conf[i - 1] >= conf[i]);

  const bad = await rovo.getDetections({ projectKey: P, order: "sideways" }, CTX);
  assert.match(bad.error, /order must be impact or confidence/);
});

test("once decided, a detection no longer carries an impact, and the map moved by what was quoted", async () => {
  const site = fresh();
  const P = site.projectKey;
  await mission.startTraining(P, ME);
  const r = await rovo.getDetections({ projectKey: P, decision: "pending", order: "impact" }, CTX);
  const top = r.detections[0];
  assert.ok(top.ifNotAPerson);
  await mission.decide(P, top.issueKey, "dismissed", ME);
  const m = await mission.getMission(P);
  assert.equal(pct(m.sectors.find((s) => s.sector === top.ifNotAPerson.sector).poa), top.ifNotAPerson.chanceHereAfter);
  const after = await rovo.getDetections({ projectKey: P }, CTX);
  assert.equal(after.detections.find((d) => d.id === top.id).ifNotAPerson, undefined);
});
