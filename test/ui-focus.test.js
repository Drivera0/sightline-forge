/** Focus mode: which panel each quick start step outlines, which stay as they are, and which are dimmed. */
import test from "node:test";
import assert from "node:assert/strict";
import { focusPlan, focusLabel, FOCUS_PANELS, FOCUS_ZONES } from "../ui/src/focus.js";

const wide = new Set(FOCUS_PANELS);
const narrow = new Set(FOCUS_PANELS.filter((id) => id !== "teams-panel" && id !== "sectors-mini"));
const on = (set) => (sel) => set.has(sel);

test("every quick start step has a focus zone", () => {
  for (const go of ["review", "assign", "pod", "plan", "ask", "found", "report"]) assert.ok(FOCUS_ZONES[go], go);
});

test("review outlines the Review card, keeps the map and dims the rest", () => {
  const p = focusPlan("review", on(wide));
  assert.equal(p.primary, "review-card");
  assert.deepEqual(p.keep, ["map-card"]);
  assert.ok(!p.dim.includes("review-card") && !p.dim.includes("map-card"));
  assert.ok(p.dim.includes("teams-panel") && p.dim.includes("next-move") && p.dim.includes("insights"));
});

test("recording a result falls back to Needs you now when the Teams column is not on the page", () => {
  assert.equal(focusPlan("pod", on(wide)).primary, "teams-panel");
  const p = focusPlan("pod", on(narrow));
  assert.equal(p.primary, "needs-now");
  assert.ok(!p.dim.includes("teams-panel"), "absent panels are never listed");
});

test("a panel the user revealed is not dimmed again", () => {
  const p = focusPlan("assign", on(wide), new Set(["teams-panel"]));
  assert.equal(p.primary, "next-move");
  assert.ok(!p.dim.includes("teams-panel"));
});

test("the report step dims the panels and outlines the found banner when it is there", () => {
  const p = focusPlan("report", (sel) => sel === ".page > section.found" || wide.has(sel));
  assert.equal(p.primary, ".page > section.found");
  assert.equal(p.dim.length, FOCUS_PANELS.length - 1);
  assert.ok(!p.dim.includes("map-card"), "the map is never dimmed");
});

test("no step ever dims the map", () => {
  for (const go of [...Object.keys(FOCUS_ZONES), "ask"]) assert.ok(!focusPlan(go, on(wide)).dim.includes("map-card"), go);
});

test("the label names the step and its place in the guide", () => {
  const qs = { next: 1, steps: ["Review a detection", "Assign a team", "c", "d", "e", "f", "g"].map((label) => ({ label })) };
  assert.equal(focusLabel(qs), "Step 2 of 7 · Assign a team");
});
