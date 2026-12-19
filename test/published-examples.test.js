/**
 * The map arithmetic against published worked examples: J. R. Frost, "The Theory of Search: A
 * Simplified Explanation" (Soza & Company for the U.S. Coast Guard Office of Search and Rescue,
 * October 1996), sections 2.5, 2.8 and 2.9.
 * https://navcen.uscg.gov/sites/default/files/pdf/Theory_of_Search.pdf
 *
 * Frost keeps the probability left after a search un-normalised (it sums to less than 1). Sightline
 * rescales the map to sum to 1 after every search. The tests show both forms and that they agree.
 * This checks the arithmetic only. It says nothing about how well the app works in a real search.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { applyNegativeSearch, recordMissed, total } from "../src/lib/searchmap.js";

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("Frost 2.5: searches at POD 0.6 and 0.7 of one area give cumulative POD 0.88", () => {
  let missed = [1];
  missed = recordMissed(missed, [[0, 0.6]]);
  missed = recordMissed(missed, [[0, 0.7]]);
  close(1 - missed[0], 0.88);
});

test("Frost 2.8: an area holding 60% searched at POD 75% keeps 15%", () => {
  const before = { p: [0.6], outside: 0.4 };
  const pos = before.p[0] * 0.75; // chance this search finds the person
  const after = applyNegativeSearch(before, [[0, 0.75]]);
  close(pos, 0.45);
  close(total(after), 1);
  // Sightline's rescaled value, and Frost's un-normalised 15% recovered from it.
  close(after.p[0], 0.15 / 0.55);
  close(after.p[0] * (1 - pos), 0.15);
});

test("Frost 2.9: area at 0.75, POD 0.6 then 0.7: POS 0.45 then 0.21, cumulative 0.66, 0.34 left", () => {
  const start = { p: [0.75], outside: 0.25 };

  const pos1 = start.p[0] * 0.6;
  const s1 = applyNegativeSearch(start, [[0, 0.6]]);
  close(pos1, 0.45);
  close(s1.p[0], 0.3 / 0.55);
  close(s1.outside, 0.25 / 0.55);

  // The second search's chance of success, given the first found nobody, times the chance the
  // first found nobody, is Frost's un-normalised 0.21.
  const pos2Given = s1.p[0] * 0.7;
  const pos2 = pos2Given * (1 - pos1);
  const s2 = applyNegativeSearch(s1, [[0, 0.7]]);
  close(pos2, 0.21);
  close(pos1 + pos2, 0.66);

  const left = 1 - (pos1 + pos2); // probability neither search found the person
  close(left, 0.34);
  close(s2.p[0], 0.09 / 0.34);
  close(s2.outside, 0.25 / 0.34);
  close(s2.p[0] * left, 0.09); // still in the area, un-normalised
  close(s2.outside * left, 0.25); // outside the area, un-normalised
  close(total(s2), 1);
});
