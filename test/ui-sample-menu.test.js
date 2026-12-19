/** The bundled sample photo for Analyse a photo, the More menu's entry animation, and Focus mode's dim. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r/g, "");
const css = read("ui/src/styles.css");
/** The declarations of the first rule whose selector line is exactly `sel`. */
const rule = (sel) => {
  const i = css.indexOf(`\n${sel} {\n`);
  assert.ok(i >= 0, `no rule ${sel}`);
  return css.slice(i, css.indexOf("\n}", i + 1));
};
const keyframes = (name) => {
  const i = css.indexOf(`@keyframes ${name} {`);
  assert.ok(i >= 0, `no keyframes ${name}`);
  return css.slice(i, css.indexOf("\n}", i + 1));
};

test("the sample aerial photo ships with the app, small, credited, and named in the component", () => {
  const file = "ui/public/samples/heridal-test-BLI_0001.jpg";
  const size = statSync(new URL(`../${file}`, import.meta.url)).size;
  assert.ok(size > 500_000 && size <= 1_500_000, `sample is ${size} bytes`);
  const jpg = readFileSync(new URL(`../${file}`, import.meta.url));
  assert.equal(jpg.readUInt16BE(0), 0xffd8, "a JPEG");
  assert.ok(!jpg.subarray(0, 4096).includes(Buffer.from("Exif")), "no EXIF block (no GPS from the original)");
  const jsx = read("ui/src/detect/AnalysePhoto.jsx");
  assert.match(jsx, /SAMPLE_FILE = 'samples\/heridal-test-BLI_0001\.jpg'/);
  assert.match(jsx, /Sample photo from the HERIDAL test set; not part of this mission&apos;s search area\./);
  assert.match(jsx, /Božić-Štulić, Marušić &amp; Gotovac \(IJCV 2019\)/);
  assert.match(read("ui/public/samples/README.md"), /CC BY 3\.0/);
  assert.match(read("PROVENANCE.md"), /heridal-test-BLI_0001\.jpg/);
  assert.match(read("ui/src/Brief.jsx"), /sample photo in Analyse a photo is HERIDAL/);
});

test("the file input is in the page for keyboards, screen readers and test tools", () => {
  const jsx = read("ui/src/detect/AnalysePhoto.jsx");
  const input = jsx.match(/<input id=\{inputId\}[^>]*type="file"[^>]*\/>/)?.[0];
  assert.ok(input, "file input with an id");
  assert.doesNotMatch(input, /aria-hidden|tabIndex=\{-1\}/);
  assert.match(jsx, /<label htmlFor=\{inputId\}/);
});

test("the More menu and dialogs never start invisible (a paused animation must not hide them)", () => {
  const menu = rule(".menu");
  const name = menu.match(/animation:\s*([\w-]+)/)?.[1];
  if (name) assert.doesNotMatch(keyframes(name), /opacity/, `.menu animation ${name} fades from opacity 0`);
  assert.doesNotMatch(rule(".scrim"), /animation:/);
});

test("cards settle in by movement only: the rise animation never fades from opacity 0", () => {
  assert.doesNotMatch(keyframes("rise"), /opacity/);
});

test("Focus mode dims panels lightly enough to read, in both themes", () => {
  const light = Number(rule(".page [data-focus='dim']").match(/opacity:\s*([\d.]+)/)[1]);
  const dark = Number(rule("html[data-color-mode='dark'] .page [data-focus='dim']").match(/opacity:\s*([\d.]+)/)[1]);
  assert.ok(light >= 0.6 && light < 1, `light ${light}`);
  assert.ok(dark >= 0.75 && dark < 1, `dark ${dark}`);
  for (const sel of [".page [data-focus='dim']", "html[data-color-mode='dark'] .page [data-focus='dim']"]) {
    assert.doesNotMatch(rule(sel), /filter|transition|animation/, `${sel} is a static opacity only`);
  }
});
