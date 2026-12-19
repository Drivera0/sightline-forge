/** The page leads with plain words: field acronyms (POA, POD, POS, PSR) are never a heading or a button label. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../ui/src/", import.meta.url);
const files = [...readdirSync(dir).filter((f) => f.endsWith(".jsx")), ...readdirSync(new URL("detect/", dir)).filter((f) => f.endsWith(".jsx")).map((f) => `detect/${f}`)];
const src = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(f, dir), "utf8")]));
const ACRONYM = /\b(POA|POD|POS|PSR)\b/;

test("no card heading is a bare acronym, and none contains one", () => {
  for (const [f, text] of Object.entries(src)) {
    for (const m of text.matchAll(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/g)) {
      assert.doesNotMatch(m[2], ACRONYM, `${f}: heading "${m[2].trim()}"`);
    }
    for (const m of text.matchAll(/<(?:Card|Folded|Disclosure)\b[^>]*?\b(?:title|label)="([^"]*)"/g)) {
      assert.doesNotMatch(m[1], ACRONYM, `${f}: card title "${m[1]}"`);
    }
  }
});

test("buttons and quick start steps use plain words, not acronyms", () => {
  const panels = src["panels.jsx"];
  assert.doesNotMatch(panels, /'Record POD'/);
  assert.doesNotMatch(panels, /prompt="(Searched at )?POD:"/);
  assert.match(panels, /label: 'Record a search result',/);
});

test("the map help explains the three numbers in plain words, acronym second", () => {
  const brief = src["Brief.jsx"];
  for (const [words, acr] of [
    ["Chance person is here", "POA"],
    ["Searched so far", "POD"],
    ["Chance a team finds them", "POS"],
  ]) {
    assert.match(brief, new RegExp(`${words}<abbr className="acr" title="[^"]+">${acr}</abbr>`), words);
  }
});

test("method notes sit behind a link, not in the card by default", () => {
  assert.match(src["PlanInsights.jsx"], /<Popover label="How this is costed"[\s\S]*?\{cheap\.assumptions\}/);
  assert.doesNotMatch(src["panels.jsx"], /\{r\.reason && <div className="note-line">\{r\.reason\}<\/div>\}/, "plan picks are one line each");
});

test("a tied top pick says so on the card, not only behind 'Why this sector?'", () => {
  const src = readFileSync(new URL("../ui/src/panels.jsx", import.meta.url), "utf8");
  assert.match(src, /Equal first with \{top\.tiedSectors/);
});
