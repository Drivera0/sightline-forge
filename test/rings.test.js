import test from "node:test";
import assert from "node:assert/strict";
import { buildScenario, validateMissionInput, validateRings, discRectArea, LIMITS, RING_QUANTILES } from "../src/lib/scenario.js";

const base = { name: "Ring search", lat: 49.37, lon: -122.945, radiusM: 1000, priorScaleM: 400 };
const INSIDE = 1 - LIMITS.outsidePrior;
// A grid only stores one number per cell, so "mass inside a ring" can be read two ways:
//  1. Exact bracket: cells wholly inside the ring must hold at most q × inside-map mass, and cells that
//     touch the ring's disc at least that much. This holds for any ring, even one smaller than a cell.
//  2. Even-within-cell reading (each cell's mass spread over the cell): within TOL of q for rings at
//     least 3 cells wide. The gap comes only from the cells the ring cuts through.
const TOL = 0.02;

/** Mass inside radius rho, taking each cell's mass as spread evenly over the cell. */
function massWithin(s, rho) {
  const { cellM, rows, cols } = s.grid;
  const R = (cols * cellM) / 2;
  let m = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * cellM - R;
      const y0 = r * cellM - R;
      m += s.prior[r * cols + c] * (discRectArea(rho, x0, x0 + cellM, y0, y0 + cellM) / (cellM * cellM));
    }
  }
  return m;
}

/** Mass of the cells wholly inside radius rho, and of the cells that touch its disc. */
function bracket(s, rho) {
  const { cellM, rows, cols } = s.grid;
  const R = (cols * cellM) / 2;
  let lo = 0;
  let hi = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * cellM - R;
      const y0 = r * cellM - R;
      const far = Math.hypot(Math.max(Math.abs(x0), Math.abs(x0 + cellM)), Math.max(Math.abs(y0), Math.abs(y0 + cellM)));
      const p = s.prior[r * cols + c];
      if (far <= rho) lo += p;
      if (discRectArea(rho, x0, x0 + cellM, y0, y0 + cellM) > 0) hi += p;
    }
  }
  return { lo, hi };
}

/** Mass of the cells whose centre lies inside radius rho (the coarsest reading of the grid). */
function massByCentre(s, rho) {
  const { cellM, rows, cols } = s.grid;
  const R = (cols * cellM) / 2;
  let m = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Math.hypot((c + 0.5) * cellM - R, (r + 0.5) * cellM - R) <= rho) m += s.prior[r * cols + c];
    }
  }
  return m;
}

test("disc-rectangle areas are exact", () => {
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, b), `${a} != ${b}`);
  close(discRectArea(300, -1000, 1000, -1000, 1000), Math.PI * 300 * 300);
  close(discRectArea(300, 0, 1000, 0, 1000), (Math.PI * 300 * 300) / 4);
  close(discRectArea(1000, -1000, 1000, -1000, 1000) + 0, Math.PI * 1e6);
  close(discRectArea(2000, -1000, 1000, -1000, 1000), 4e6);
  close(discRectArea(100, 200, 300, 0, 50), 0);
  // A cell cut by the circle, checked against a fine point count.
  const [x0, x1, y0, y1, rho] = [150, 250, 120, 220, 260];
  let hits = 0;
  const N = 1000;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      if (Math.hypot(x0 + ((i + 0.5) * (x1 - x0)) / N, y0 + ((j + 0.5) * (y1 - y0)) / N) <= rho) hits++;
    }
  }
  assert.ok(Math.abs(discRectArea(rho, x0, x1, y0, y1) - (hits / (N * N)) * 1e4) < 1);
});

const CASES = [
  { radiusM: 1000, rings: [150, 400, 700, 1000] },
  { radiusM: 2000, rings: [300, 700, 1200, 1900] },
  { radiusM: 1000, rings: [20, 60, 300, 950] }, // inner rings smaller than one 50 m cell
  { radiusM: 5000, rings: [1100, 2000, 3500, 4800] },
];

for (const { radiusM, rings } of CASES) {
  test(`rings ${rings.join("/")} m in a ${radiusM} m radius hit 25/50/75/95% of the mapped mass`, () => {
    const geo = validateMissionInput({ ...base, radiusM, rings });
    const s = buildScenario(geo);
    const total = s.prior.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - INSIDE) < 1e-9, `total ${total}`);
    assert.ok(s.prior.every((p) => p >= 0));
    rings.forEach((rho, k) => {
      const want = RING_QUANTILES[k] * INSIDE;
      const { lo, hi } = bracket(s, rho);
      assert.ok(lo <= want + 1e-12 && want <= hi + 1e-12, `ring ${rho} m: ${lo} <= ${want} <= ${hi}`);
      if (rho >= 3 * s.grid.cellM) {
        const got = massWithin(s, rho) / INSIDE;
        assert.ok(Math.abs(got - RING_QUANTILES[k]) < TOL, `ring ${rho} m holds ${got}, expected ${RING_QUANTILES[k]}`);
      }
    });
    assert.deepEqual(s.params.rings, rings);
  });
}

test("on cell centres alone, wide rings still land within a few percent", () => {
  const s = buildScenario(validateMissionInput({ ...base, rings: [150, 400, 700, 1000] }));
  [150, 400, 700, 1000].forEach((rho, k) => {
    const got = massByCentre(s, rho) / INSIDE;
    assert.ok(Math.abs(got - RING_QUANTILES[k]) < 0.05, `ring ${rho} m holds ${got} by cell centre`);
  });
});

test("mass is even by area inside a band: two cells in the same band have the same prior", () => {
  const s = buildScenario(validateMissionInput({ ...base, rings: [150, 400, 700, 1000] }));
  const n = s.grid.cols;
  // Cells wholly between 400 m and 700 m: (row 20, col 30) spans 500-550 m east, 0-50 m south.
  const a = s.prior[20 * n + 30];
  const b = s.prior[30 * n + 20];
  assert.ok(Math.abs(a - b) < 1e-15);
  assert.ok(s.prior[20 * n + 20] > a, "the LKP cell is denser than the 400-700 m band");
});

test("bad rings are rejected with a readable message", () => {
  const bad = (rings, re, radiusM = 1000) => assert.throws(() => validateMissionInput({ ...base, radiusM, rings }), re);
  bad([100, 200, 300], /all four/);
  bad(["100", "", "300", "400"], /all four/);
  bad([0, 200, 300, 400], /25% ring must be a positive number/);
  bad([100, "far", 300, 400], /50% ring must be a positive number/);
  bad([100, 300, 200, 400], /must increase/);
  bad([100, 200, 300, 300], /must increase/);
  bad([100, 200, 300, 1200], /95% ring \(1200 m\) must fit inside the search radius \(1000 m\).*at least 1200 m/);
  bad([1000, 2000, 4000, 19000], /largest search radius is 10000 m/, 5000);
  assert.deepEqual(validateRings("100, 200 300;400", 1000), [100, 200, 300, 400]);
  assert.equal(validateRings(["", " ", "", ""], 1000), null);
  assert.equal(validateRings("", 1000), null);
});

test("without rings the prior is exactly what it was before", () => {
  // The original falloff, copied from buildScenario before rings existed.
  const n = LIMITS.cellsPerSide;
  const cellM = (2 * base.radiusM) / n;
  const raw = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      raw.push(Math.exp(-Math.hypot((c + 0.5) * cellM - base.radiusM, (r + 0.5) * cellM - base.radiusM) / base.priorScaleM));
    }
  }
  const total = raw.reduce((a, b) => a + b, 0);
  const before = raw.map((v) => (v / total) * INSIDE);

  const geo = validateMissionInput(base);
  assert.deepEqual(geo, base, "no rings key is added");
  for (const input of [geo, { ...base, rings: null }, validateMissionInput({ ...base, rings: ["", "", "", ""] })]) {
    const s = buildScenario(input);
    assert.deepEqual(s.prior, before);
    assert.equal("rings" in s.params, false);
  }
});
