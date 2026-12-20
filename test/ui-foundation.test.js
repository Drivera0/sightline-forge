/** The visual foundation: one type scale, one set of weights, one set of corners, an even spacing grid. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../ui/src/styles.css", import.meta.url), "utf8").replace(/\r/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
// Map drawings and single glyphs (the chart ticks, a caret, the close cross) size themselves.
const page = rules.filter((r) => !/svg|strategy-chart|dlg-x|caret|chip button|contour-label/.test(r.sel));
const decl = (name) => page.flatMap((r) => [...r.body.matchAll(new RegExp(`(?:^|[;\\s])${name}: ([^;]+);`, "g"))].map((m) => ({ sel: r.sel, value: m[1].trim() })));

test("every font size comes from the type scale", () => {
  assert.match(css, /--fs-micro: 11px;\s*--fs-small: 12px;\s*--fs-ui: 13px;\s*--fs-body: 14px;\s*--fs-title: 16px;\s*--fs-h3: 20px;\s*--fs-h2: 24px;\s*--fs-h1: 30px;/);
  for (const d of decl("font-size")) assert.match(d.value, /^(var\(--fs-(micro|small|ui|body|title|h3|h2|h1)\)|inherit|0)$/, `${d.sel}: ${d.value}`);
});

test("weights are regular, medium or semibold: nothing heavier", () => {
  for (const d of decl("font-weight")) assert.match(d.value, /^(var\(--w-(medium|semibold)\)|400|normal|inherit)$/, `${d.sel}: ${d.value}`);
});

test("corners come from three sizes, or are fully round", () => {
  for (const d of decl("border-radius")) assert.doesNotMatch(d.value, /\b(?!999px)\d+px/, `${d.sel}: ${d.value}`);
});

test("gaps and padding sit on the spacing grid", () => {
  const grid = new Set([0, 1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 48]);
  for (const name of ["gap", "padding"]) {
    for (const d of decl(name)) for (const m of d.value.matchAll(/\b(\d+)px/g)) assert.ok(grid.has(Number(m[1])), `${d.sel}: ${name}: ${d.value}`);
  }
});

test("labels are written in sentence case, and panels are separated by a border, not a drop shadow", () => {
  assert.doesNotMatch(css, /text-transform: uppercase/);
  assert.doesNotMatch(css, /box-shadow: var\(--shadow\);/);
});
