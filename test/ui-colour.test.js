/** One colour, one meaning: blue for the primary action, orange for "needs a person", green for success, red for danger, purple for the guide outline. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r/g, "");
const css = read("ui/src/styles.css") + "\n" + read("ui/src/detect/detect.css");
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const using = (v) => rules.filter((r) => new RegExp(`var\\(${v}\\b`).test(r.body));

test("the primary button is ADS brand blue, not orange", () => {
  const primary = rules.find((r) => r.sel === ".btn.primary");
  assert.match(primary.body, /background: var\(--primary\)/);
  assert.match(css, /--primary: var\(--ds-background-brand-bold, #0c66e4\)/);
  assert.match(css, /--primary: var\(--ds-background-brand-bold, #579dff\)/);
});

test("Sightline orange is the logo only; the old --accent colour is gone", () => {
  assert.doesNotMatch(css, /var\(--accent\b/);
  const orange = css.split("\n").filter((l) => /#c9460b|#ff8b3d/i.test(l));
  assert.ok(orange.every((l) => /^\s*--brand:/.test(l)), orange.join("\n"));
  assert.equal(using("--brand").length, 0, "no stylesheet rule paints with the brand colour");
});

test("purple (the guide colour) marks the guided-view outline and nothing else", () => {
  for (const r of using("--guide(-bg)?")) assert.match(r.sel, /data-focus|data-unlocked|@keyframes|^\d+%$|^(from|to)$/, r.sel);
});

test("red is for destructive actions and errors only", () => {
  for (const r of using("--danger")) assert.match(r.sel, /danger|error|wrong|bad/, r.sel);
});

test("green is for success: found, done, a confirmed person or lead", () => {
  for (const r of using("--(lead|ok|success-bold)(-bg|-hover)?")) {
    assert.match(r.sel, /found|done|lead|ok|success|yes|good|confirmed|toast|preflight|qs-meter|score-track|clock\.stopped|goal/, r.sel);
  }
});

test("buttons: no primary is painted as a warning, and the guided view has one primary next step", () => {
  const jsx = ["App.jsx", "panels.jsx", "Brief.jsx", "PlanInsights.jsx", "Start.jsx"].map((f) => read(`ui/src/${f}`)).join("\n");
  for (const m of jsx.matchAll(/kind=(?:"([^"]*)"|\{([^}]*)\})/g)) {
    const k = m[1] ?? m[2];
    if (/primary/.test(k)) assert.doesNotMatch(k, /review|warn|danger|success/, k);
  }
  const panels = read("ui/src/panels.jsx");
  assert.match(panels, /<Btn kind=\{guided \|\| plan\?\.plan\?\.length \|\| shift\?\.writesToApprove\?\.length \? '' : 'primary'\} data-qs="assign"/);
  assert.match(read("ui/src/Brief.jsx"), /kind=\{`\$\{quiet \? '' : 'primary '\}lg brief-cta`\}/);
  assert.match(read("ui/src/App.jsx"), /guided=\{brief\}/);
});
