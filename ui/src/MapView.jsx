/**
 * The mission map. Three layers in one square:
 *   1. a basemap image (training mission: real terrain around Mount Seymour, pre-rendered and
 *      bundled, so nothing is fetched from a map server) or a plain grid,
 *   2. a small canvas holding one pixel per cell, scaled up smoothly, for probability or for
 *      how thoroughly each cell has been searched,
 *   3. an SVG with sector lines and labels, detections, reports and the last known point.
 *
 * Hover shows a sector's numbers; click selects a sector or a detection; in "pick" mode a click
 * returns the clicked coordinates instead (used by the report form).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { pct, coord, toXY, toLatLon, sectorAt, sectorBox, decisionInfo, DECISION_VAR, teamWords, sectorFeatureWords, segmentShapes, segmentAt, shortName } from './format.js';
import { animate } from './motion.js';
import { upsample, chanceContours } from '../../src/lib/contours.js';
import { elevationAt, pathLength, walkOutlines, walkMinutesAt, walkReach, walkWords } from '../../src/lib/terrain.js';
import { useTerrain, paintShade } from './terrain.js';

/** Pixels per cell on the heat canvas: the cell grid is resampled smoothly to about 320 px a side. */
const scaleFor = (grid) => Math.max(2, Math.min(10, Math.round(320 / Math.max(grid.cols, grid.rows))));
/** The chance contours drawn on the probability layer: smallest areas holding these shares. */
const CONTOUR_SHARES = [0.5, 0.8];
import seymourLight from './assets/seymour-light.png';
import seymourDark from './assets/seymour-dark.png';

const BASEMAPS = { seymour: { light: seymourLight, dark: seymourDark } };

// Probability ramps, low to high. Light theme: pale yellow to deep red-purple (dark = likely).
// Dark theme: violet through magenta and orange to amber (bright = likely). Low and middle stops
// are cool or saturated hues on purpose: a half-transparent yellow or orange over dark terrain
// reads as muddy olive or brown. Low probability is transparent so terrain shows.
const RAMP = {
  light: [
    [255, 214, 102],
    [247, 127, 0],
    [200, 36, 48],
    [112, 20, 92],
  ],
  dark: [
    [110, 40, 170],
    [200, 45, 130],
    [246, 90, 48],
    [255, 178, 64],
  ],
};
// Opacity for a cell at relative probability rel (0..1). Dark theme: no floor and a steeper start,
// so unlikely ground stays plain terrain instead of a brown wash, and likely ground is near opaque.
const ALPHA = {
  light: (rel) => Math.min(0.82, 0.04 + Math.pow(rel, 0.8) * 0.8),
  dark: (rel) => Math.min(0.95, Math.pow(rel, 0.6)),
};
const SEARCHED = { light: [29, 122, 252], dark: [87, 157, 255] };

function rampColor(stops, t) {
  const x = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
}
/** Fill an ImageData with one pixel per cell for the probability or the searched layer. */
function paintCells(img, p, missed, layer, mode, maxIn = null) {
  let max = maxIn ?? 0;
  if (maxIn == null) for (let i = 0; i < p.length; i++) if (p[i] > max) max = p[i];
  const d = img.data;
  for (let i = 0; i < p.length; i++) {
    let rgb;
    let a;
    if (layer === 'searched') {
      rgb = SEARCHED[mode];
      a = (1 - missed[i]) * 0.78;
    } else {
      // Colour follows the square root of relative probability, so mid values are distinguishable;
      // opacity follows the probability itself, so unlikely ground stays see-through terrain.
      const rel = max > 0 ? p[i] / max : 0;
      rgb = rampColor(RAMP[mode], Math.sqrt(rel));
      a = ALPHA[mode](rel);
    }
    const o = i * 4;
    d[o] = rgb[0];
    d[o + 1] = rgb[1];
    d[o + 2] = rgb[2];
    d[o + 3] = Math.round(a * 255);
  }
}
const fmtDelta = (d) => {
  const a = Math.abs(d);
  return `${d < 0 ? '\u2212' : '+'}${a < 10 ? a.toFixed(1) : Math.round(a)} pts`;
};

export const rampCss = (mode) => `linear-gradient(90deg, ${RAMP[mode].map((c) => `rgb(${c.join(',')})`).join(', ')})`;

export const useColorMode = () => {
  const read = () => (document.documentElement.getAttribute('data-color-mode') === 'dark' ? 'dark' : 'light');
  const [mode, setMode] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setMode(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
    return () => obs.disconnect();
  }, []);
  return mode;
};

/** The team part of the hover line, only while a team is out or back. */
const teamOutWords = (a, found) => (a.status === 'searched' || a.status === 'recalled' ? '' : found ? ' · team still out' : a.returned ? ' · team back, result needed' : ' · team out');

export default function MapView({
  data,
  layer,
  selectedSector,
  hoverSector,
  bestSector,
  flash,
  selectedId,
  picking,
  onSelectSector,
  onSelectDetection,
  onPick,
  scanning = false,
  plan = null,
  drained = null, // sector whose team result just landed: its badge is the one to notice
  ringMode = 'distance', // 'distance': rings in metres round the last known point; 'walk': walking-time outlines
  onWalkReady = null, // given the walking minutes to each map cell once the terrain is loaded (null before)
  onReach = null, // given { minutes, share, drawn } for the walked-since-last-seen outline, or null
}) {
  // n: sectors per side of a grid mission; null for a mission started from segments (see `shapes`).
  const { grid, sectorsPerSide: n, p, missed, basemap } = data.map;
  const mode = useColorMode();
  const canvasRef = useRef(null);
  // Hillshade and contour lines: from public elevation tiles on a real mission, from the app's own
  // bundled elevation file on the training mission (which fetches nothing from outside).
  const terrain = useTerrain(grid, Boolean(basemap));
  const shadeRef = useRef(null);
  useEffect(() => {
    const cv = shadeRef.current;
    if (!cv || !terrain) return;
    cv.width = terrain.size;
    cv.height = terrain.size;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(terrain.size, terrain.size);
    paintShade(img, terrain.shade, mode);
    ctx.putImageData(img, 0, 0);
  }, [terrain, mode]);
  // One label per index contour, at the middle of its longest line, kept off the map edge.
  const topoLabels = useMemo(() => {
    if (!terrain) return [];
    const out = [];
    for (const lv of terrain.contours.levels) {
      if (!lv.index) continue;
      const line = [...lv.lines].sort((a, b) => pathLength(b) - pathLength(a))[0];
      const inside = line.filter(([x, y]) => x > 0.08 && x < 0.92 && y > 0.08 && y < 0.92);
      if (inside.length < 3) continue;
      const k = Math.floor(inside.length / 2);
      const [x, y] = inside[k];
      const [x2, y2] = inside[Math.min(inside.length - 1, k + 1)];
      let deg = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      out.push({ level: lv.level, x: x * 1000, y: y * 1000, deg });
    }
    return out;
  }, [terrain]);
  const wrapRef = useRef(null);
  const [tip, setTip] = useState(null);
  const sectors = useMemo(() => Object.fromEntries(data.sectors.map((s) => [s.sector, s])), [data.sectors]);
  // A mission started from CalTopo or SARTopo segments: the segments are drawn instead of grid squares.
  const shapes = useMemo(() => segmentShapes(data.map), [data.map]);
  const hitAt = (fx, fy) => (shapes ? segmentAt(shapes, fx, fy) : sectorAt(n, fx, fy));
  // What runs through each sector (trail, creek), for the hover line. Fixed for the mission.
  const features = useMemo(
    () => Object.fromEntries(data.sectors.map((s) => [s.sector, sectorFeatureWords(grid, n, data.map.scenarioFeatures, s.sector)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.sectors.length, data.map.scenarioFeatures, grid.cols, n],
  );

  // Paint one pixel per cell; the browser's smoothing turns it into a soft heat surface. When the
  // numbers change (a search found nobody, a photo was reviewed) the surface morphs from the old
  // state to the new one, so the eye sees probability drain out of one place and settle elsewhere.
  const shown = useRef(null);
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return undefined;
    // The cells are resampled smoothly (Catmull-Rom) before painting, so the surface has no stretched
    // pixel pattern; the numbers are the cells' own, only the picture between cell centres is smoothed.
    const f = scaleFor(grid);
    cv.width = grid.cols * f;
    cv.height = grid.rows * f;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(grid.cols * f, grid.rows * f);
    const prev = shown.current;
    const same = prev && prev.p.length === p.length && prev.layer === layer && prev.mode === mode;
    const fromP = same ? prev.p : p;
    const fromM = same ? prev.missed : missed;
    const curP = new Float64Array(p.length);
    const curM = new Float64Array(p.length);
    const paint = (t) => {
      for (let i = 0; i < p.length; i++) {
        curP[i] = fromP[i] + (p[i] - fromP[i]) * t;
        curM[i] = fromM[i] + (missed[i] - fromM[i]) * t;
      }
      let max = 0;
      for (let i = 0; i < curP.length; i++) if (curP[i] > max) max = curP[i];
      // Colour is scaled to the highest cell, not the highest smoothed pixel, so it matches the numbers.
      paintCells(img, upsample(curP, grid.cols, grid.rows, f), upsample(curM, grid.cols, grid.rows, f, { hi: 1 }), layer, mode, max);
      ctx.putImageData(img, 0, 0);
      shown.current = { p: Float64Array.from(curP), missed: Float64Array.from(curM), layer, mode };
    };
    // 600 ms: long enough to see probability leave a searched sector, short enough not to hold up
    // the next decision. Reduced motion: animate() paints the end state at once.
    return animate(same ? 600 : 0, paint);
  }, [p, missed, layer, mode, grid.cols, grid.rows]);

  // Chance contours: about the smallest area holding 50% (and 80%) of the chance on the map. The field
  // is blurred by about a cell first, so the lines follow where the chance is concentrated rather than
  // ringing every small searched pocket; loops smaller than about two cells are left out.
  const contours = useMemo(() => chanceContours(p, grid.cols, grid.rows, CONTOUR_SHARES), [p, grid.cols, grid.rows]);

  // When a sector's chance changes, float the change over it for a moment ("−5.2 pts").
  const lastPoa = useRef(null);
  const wasReplaying = useRef(false);
  const deltaTimer = useRef(null);
  const [deltas, setDeltas] = useState({});
  useEffect(() => {
    const now = Object.fromEntries(data.sectors.map((s) => [s.sector, s.poa]));
    const before = lastPoa.current;
    lastPoa.current = now;
    if (!before) return;
    // Moving through the replay, or back to live, is not a search moving the map: no change to float.
    const scrubbed = data.replaying || wasReplaying.current;
    wasReplaying.current = !!data.replaying;
    if (scrubbed) return setDeltas({});
    const moved = {};
    const stamp = Date.now();
    for (const [sec, v] of Object.entries(now)) {
      const d = (v - (before[sec] ?? v)) * 100;
      // Drops show from 0.1 points (that is where probability left); gains only from 1 point, so a
      // search does not fill every other sector with small "+0.3 pts" labels.
      if (d <= -0.1 || d >= 1) moved[sec] = { d, id: stamp };
    }
    if (!Object.keys(moved).length) return; // the timer from the last change keeps running
    setDeltas(moved);
    clearTimeout(deltaTimer.current);
    deltaTimer.current = setTimeout(() => setDeltas({}), 2600);
  }, [data.sectors]);
  useEffect(() => () => clearTimeout(deltaTimer.current), []);

  const planRank = useMemo(() => Object.fromEntries((plan ?? []).map((x, i) => [x.sector, i + 1])), [plan]);
  const found = data.found;
  const foundAt = useMemo(() => {
    if (!found) return null;
    const d = found.detectionId && data.detections.find((x) => x.id === found.detectionId);
    if (d) return toXY(grid, d.lat, d.lon);
    if (shapes) return shapes[found.sector]?.centre ?? null;
    const b = sectorBox(n, found.sector);
    return [b.x + b.w / 2, b.y + b.w / 2];
  }, [found, data.detections, grid, n, shapes]);

  const fractions = (e) => {
    const r = wrapRef.current.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, r];
  };
  const onMove = (e) => {
    const [fx, fy, r] = fractions(e);
    if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return setTip(null);
    // Past the middle, the line sits to the left of the pointer, so it is never cut off at the edge.
    const flip = fx > 0.5;
    const left = flip ? e.clientX - r.left - 14 : Math.min(e.clientX - r.left + 14, r.width - 200);
    const top = Math.min(e.clientY - r.top + 14, r.height - 110);
    setTip({ kind: 'sector', sector: hitAt(fx, fy), ...toLatLon(grid, fx, fy), fx, fy, flip, left, top });
  };
  const onClick = (e) => {
    const [fx, fy] = fractions(e);
    if (picking) return onPick(toLatLon(grid, fx, fy));
    const hit = hitAt(fx, fy);
    if (hit) onSelectSector(hit); // between segments there is nothing to select
  };

  // Keyboard: the sectors are one roving-tabindex group. Tab reaches one sector (the selected one,
  // else the recommended one); arrow keys move in the grid, Home and End jump, Enter or Space selects.
  const labels = data.sectors.map((s) => s.sector);
  const [focusSec, setFocusSec] = useState(null);
  const tabSec = (focusSec && sectors[focusSec] && focusSec) || (selectedSector && sectors[selectedSector] && selectedSector) || (bestSector && sectors[bestSector] && bestSector) || labels[0];
  const hitRefs = useRef({});
  const onSectorKey = (e, sec) => {
    const i = labels.indexOf(sec);
    // Segments are a list, not a grid: arrows step to the previous or next segment.
    const to = shapes
      ? { ArrowRight: Math.min(i + 1, labels.length - 1), ArrowDown: Math.min(i + 1, labels.length - 1), ArrowLeft: Math.max(i - 1, 0), ArrowUp: Math.max(i - 1, 0), Home: 0, End: labels.length - 1 }[e.key]
      : gridStep(e.key, i);
    if (to !== undefined) {
      e.preventDefault();
      setFocusSec(labels[to]);
      hitRefs.current[labels[to]]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!picking) onSelectSector(sec);
    }
  };
  const gridStep = (key, i) => {
    const r = Math.floor(i / n);
    const c = i % n;
    return {
      ArrowRight: c < n - 1 ? i + 1 : i,
      ArrowLeft: c > 0 ? i - 1 : i,
      ArrowDown: r < n - 1 ? i + n : i,
      ArrowUp: r > 0 ? i - n : i,
      Home: 0,
      End: labels.length - 1,
    }[key];
  };
  const sectorLabel = (s) => `${shapes ? 'Segment' : 'Sector'} ${s.sector}: ${pct(s.poa)} chance here, searched ${pct(s.coverage)}, ${teamWords(s.assignment, pct, data.found)}${bestSector === s.sector ? ', recommended next' : ''}`;

  const [lx, ly] = toXY(grid, data.lkp.lat, data.lkp.lon);
  // Walking time from the last known point over the terrain (Tobler's hiking function, off path).
  const walk = useMemo(() => (terrain ? walkOutlines(terrain, lx, ly) : null), [terrain, lx, ly]);
  const walkReady = Boolean(walk?.levels.length);
  // Walking minutes to each map cell's centre (null where it cannot be reached on foot): what the
  // server needs to make the starting map follow walking time (mission.setTravelBasis).
  const cellMinutes = useMemo(() => {
    if (!walkReady) return null;
    const out = [];
    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.cols; c++) {
        const v = walkMinutesAt(walk, terrain.size, (c + 0.5) / grid.cols, (r + 0.5) / grid.rows);
        out.push(v == null ? null : Math.round(v * 10) / 10);
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walk, walkReady, grid.rows, grid.cols]);
  useEffect(() => {
    onWalkReady?.(cellMinutes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellMinutes]);
  const walkOn = ringMode === 'walk' && walkReady;
  // How far the person could have walked since they were last seen (a real mission that was given the
  // time): an outline that grows each minute. A limit on walking, drawn on either ring setting.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const seenAt = data.lastSeenAt && !data.found ? Date.parse(data.lastSeenAt) : null;
  useEffect(() => {
    if (!seenAt) return undefined;
    const t = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(t);
  }, [seenAt]);
  const missingMin = seenAt ? Math.max(0, Math.round((nowMs - seenAt) / 60000)) : null;
  const reach = useMemo(
    () => (missingMin != null && walk?.minutes && terrain ? walkReach(walk, terrain.size, missingMin) : null),
    [walk, terrain, missingMin],
  );
  useEffect(() => {
    onReach?.(reach && missingMin != null ? { minutes: missingMin, share: reach.share, drawn: reach.lines.length > 0 } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reach?.share, reach?.lines.length, missingMin]);
  const lines = shapes ? [] : Array.from({ length: n + 1 }, (_, k) => (k / n) * 1000);
  const hovered = tip?.kind === 'sector' ? tip.sector : hoverSector;
  const src = basemap && BASEMAPS[basemap]?.[mode];
  // Map furniture: a scale bar and distance rings in round metres, so the plain grid of a real
  // mission reads as a map. 1000 SVG units span the whole map width.
  const widthM = grid.cellM * grid.cols;
  const step = [100, 200, 250, 500, 1000, 2000, 2500, 5000].find((m) => m >= widthM / 6) ?? 5000;
  const unit = 1000 / widthM;
  const rings = [1, 2, 3].map((k) => k * step).filter((m) => m * unit < 1000);
  const fmtM = (m) => (m >= 1000 ? `${m / 1000} km` : `${m} m`);

  return (
    <div
      className="map-wrap"
      ref={wrapRef}
      onMouseMove={onMove}
      onMouseLeave={() => setTip(null)}
      onClick={onClick}
      role="group"
      aria-label="Search probability map. Click a sector, or Tab to the sectors and use the arrow keys, for its numbers and actions."
    >
      {src ? <img className="base" src={src} alt="" draggable="false" /> : <div className={terrain ? 'plain faint' : 'plain'} />}
      {terrain && <canvas ref={shadeRef} className="terrain-shade" aria-hidden="true" />}
      {terrain && (
        <svg className={src ? 'topo over-base' : 'topo'} viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
          {terrain.contours.levels.map((lv) =>
            lv.lines.map((l, k) => <path key={`${lv.level}-${k}`} className={lv.index ? 'topo-index' : 'topo-line'} d={'M' + l.map(([x, y]) => `${(x * 1000).toFixed(1)},${(y * 1000).toFixed(1)}`).join('L')} />),
          )}
          {topoLabels.map((t) => (
            <text key={t.level} className="topo-label" x={t.x} y={t.y} transform={`rotate(${t.deg.toFixed(1)} ${t.x.toFixed(1)} ${t.y.toFixed(1)})`} textAnchor="middle" dominantBaseline="middle">
              {Math.round(t.level)}
            </text>
          ))}
        </svg>
      )}
      <canvas ref={canvasRef} aria-hidden="true" />
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
        {lines.map((v) => (
          <g key={v}>
            <line className="sector-line" x1={v} y1="0" x2={v} y2="1000" />
            <line className="sector-line" x1="0" y1={v} x2="1000" y2={v} />
          </g>
        ))}
        {/* Segment missions: each segment's outline from the CalTopo or SARTopo file is the click target. */}
        {shapes &&
          data.sectors.map((s) => {
            const g = shapes[s.sector];
            if (!g) return null;
            const cls = ['sector-hit', 'segment-hit', hovered === s.sector && 'hover', bestSector === s.sector && 'best', selectedSector === s.sector && 'sel'].filter(Boolean).join(' ');
            const [cx, cy] = g.centre;
            return (
              <g key={s.sector}>
                <path
                  ref={(el) => (hitRefs.current[s.sector] = el)}
                  className={cls}
                  d={g.d}
                  fillRule="evenodd"
                  role="button"
                  tabIndex={tabSec === s.sector ? 0 : -1}
                  aria-label={sectorLabel(s)}
                  aria-pressed={selectedSector === s.sector}
                  onKeyDown={(e) => onSectorKey(e, s.sector)}
                  onFocus={() => setFocusSec(s.sector)}
                />
                {flash?.sector === s.sector && <path key={`f-${flash.id}`} className={`flash${flash.kind ? ` ${flash.kind}` : ''}`} d={g.d} fillRule="evenodd" />}
                {planRank[s.sector] && (
                  <g className="plan-mark" style={{ animationDelay: `${(planRank[s.sector] - 1) * 160}ms` }}>
                    <path d={g.d} fillRule="evenodd" />
                    <circle cx={cx * 1000 + 46} cy={cy * 1000 - 40} r="20" />
                    <text x={cx * 1000 + 46} y={cy * 1000 - 33} textAnchor="middle" fontSize="21" fontWeight="800">
                      {planRank[s.sector]}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        {!shapes && data.sectors.map((s) => {
          const b = sectorBox(n, s.sector);
          const cls = ['sector-hit', hovered === s.sector && 'hover', bestSector === s.sector && 'best', selectedSector === s.sector && 'sel']
            .filter(Boolean)
            .join(' ');
          return (
            <g key={s.sector}>
              <rect
                ref={(el) => (hitRefs.current[s.sector] = el)}
                className={cls}
                x={b.x * 1000 + 2}
                y={b.y * 1000 + 2}
                width={b.w * 1000 - 4}
                height={b.w * 1000 - 4}
                rx="6"
                role="button"
                tabIndex={tabSec === s.sector ? 0 : -1}
                aria-label={sectorLabel(s)}
                aria-pressed={selectedSector === s.sector}
                onKeyDown={(e) => onSectorKey(e, s.sector)}
                onFocus={() => setFocusSec(s.sector)}
              />
              {flash?.sector === s.sector && <rect key={`f-${flash.id}`} className={`flash${flash.kind ? ` ${flash.kind}` : ''}`} x={b.x * 1000 + 2} y={b.y * 1000 + 2} width={b.w * 1000 - 4} height={b.w * 1000 - 4} rx="6" />}
              {planRank[s.sector] && (
                <g className="plan-mark" style={{ animationDelay: `${(planRank[s.sector] - 1) * 160}ms` }}>
                  <rect x={b.x * 1000 + 8} y={b.y * 1000 + 8} width={b.w * 1000 - 16} height={b.w * 1000 - 16} rx="8" />
                  <circle cx={b.x * 1000 + b.w * 1000 - 34} cy={b.y * 1000 + b.w * 1000 - 34} r="20" />
                  <text x={b.x * 1000 + b.w * 1000 - 34} y={b.y * 1000 + b.w * 1000 - 27} textAnchor="middle" fontSize="21" fontWeight="800">
                    {planRank[s.sector]}
                  </text>
                </g>
              )}
            </g>
          );
        })}
        {scanning && (
          <g className="scan" aria-hidden="true">
            <defs>
              <linearGradient id="scan-g" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--searched)" stopOpacity="0" />
                <stop offset="0.8" stopColor="var(--searched)" stopOpacity="0.18" />
                <stop offset="1" stopColor="var(--searched)" stopOpacity="0.75" />
              </linearGradient>
            </defs>
            <rect className="scan-band" x="0" y="-180" width="1000" height="180" fill="url(#scan-g)" />
          </g>
        )}
        <g className="map-furniture" aria-hidden="true">
          {reach?.lines.map((l, k) => (
            <path key={`reach${k}`} className="ring reach" d={'M' + l.map(([x, y]) => `${(x * 1000).toFixed(1)},${(y * 1000).toFixed(1)}`).join('L')} />
          ))}
          {walkOn &&
            walk.levels.map((lv) => {
              const longest = lv.lines.reduce((a, b) => (pathLength(b) > pathLength(a) ? b : a));
              // Labelled at its southernmost point: sector names sit at the top of their cells.
              // (Not over the scale bar in the bottom-left corner: its easternmost point is used there.)
              const south = longest.reduce((a, pt) => (pt[1] > a[1] ? pt : a));
              const east = longest.reduce((a, pt) => (pt[0] > a[0] ? pt : a));
              const tag = south[0] < 0.5 && south[1] > 0.86 ? [east[0] - 0.02, east[1] - 0.03] : south;
              return (
                <g key={`w${lv.minutes}`}>
                  {lv.lines.map((l, k) => (
                    <path key={k} className="ring walk" d={'M' + l.map(([x, y]) => `${(x * 1000).toFixed(1)},${(y * 1000).toFixed(1)}`).join('L')} />
                  ))}
                  <text className="ring-label walk" x={Math.min(950, Math.max(50, tag[0] * 1000))} y={Math.min(985, tag[1] * 1000 + 22)} fontSize="18" textAnchor="middle">
                    {walkWords(lv.minutes)}
                  </text>
                </g>
              );
            })}
          {!walkOn && rings.map((m) => (
            <g key={m}>
              <circle className="ring" cx={lx * 1000} cy={ly * 1000} r={m * unit} />
              <text className="ring-label" x={lx * 1000 + m * unit * 0.7071 + 4} y={ly * 1000 - m * unit * 0.7071 - 4} fontSize="17">
                {fmtM(m)}
              </text>
            </g>
          ))}
          <g transform="translate(962 930)">
            <path d="M0 -30 L12 6 L0 0 L-12 6 Z" className="north" />
            <text y="28" textAnchor="middle" fontSize="19" fontWeight="700">
              N
            </text>
          </g>
          <g transform="translate(24 968)">
            <rect className="scale-bg" x="-8" y="-30" width={step * unit + 90} height="42" rx="6" />
            <path d={`M0 0 H${step * unit} M0 -8 V0 M${step * unit} -8 V0`} className="scale" />
            <text x={step * unit + 10} y="5" fontSize="18" fontWeight="600">
              {fmtM(step)}
            </text>
          </g>
        </g>
        {/* Training only: the scenario features the starting map is raised near (a scenario assumption). */}
        {(data.map.scenarioFeatures ?? []).length > 0 && (
          <g className="scenario-features" aria-hidden="true">
            {data.map.scenarioFeatures.map((f) => (
              <polyline
                key={f.kind}
                className={`scenario-${f.kind}`}
                points={f.points.map(([lat, lon]) => toXY(grid, lat, lon).map((v) => (v * 1000).toFixed(1)).join(',')).join(' ')}
              >
                <title>{f.label}</title>
              </polyline>
            ))}
          </g>
        )}
        {/* Chance contours (probability layer): half, and four fifths, of the chance on the map lies inside. */}
        {layer === 'probability' && (
          <g className="chance-contours" aria-hidden="true" pointerEvents="none">
            {contours.map(({ share, lines }) =>
              lines.map((l, i) => {
                const d = `M${l.map(([x, y]) => `${(x * 1000).toFixed(1)} ${(y * 1000).toFixed(1)}`).join('L')}`;
                // Label on the largest loop, kept off the map edge: 50% at its westernmost point, 80% at
                // its southernmost, so the two labels never sit on top of each other.
                const inside = l.filter(([x, y]) => x > 0.06 && x < 0.94 && y > 0.06 && y < 0.94);
                const pick = inside.length ? inside : l;
                const top = share === 0.5 ? pick.reduce((m, q) => (q[0] < m[0] ? q : m), pick[0]) : pick.reduce((m, q) => (q[1] > m[1] ? q : m), pick[0]);
                return (
                  <g key={`${share}-${i}`} className={`contour c${Math.round(share * 100)}`}>
                    <path className="contour-halo" d={d} />
                    <path className="contour-line" d={d} />
                    {i === 0 && (
                      <text x={top[0] * 1000} y={top[1] * 1000 + 5} textAnchor="middle" className="contour-label">
                        {Math.round(share * 100)}%
                      </text>
                    )}
                  </g>
                );
              }),
            )}
          </g>
        )}
        {/* GPS tracks of teams whose search was recorded from the track: the path actually walked. */}
        {(data.map.tracks ?? []).length > 0 && (
          <g className="gps-tracks" aria-hidden="true">
            {data.map.tracks.flatMap((t, ti) =>
              t.line.map((part, pi) => {
                const pts = part.map(([lat, lon]) => toXY(grid, lat, lon).map((v) => (v * 1000).toFixed(1)).join(',')).join(' ');
                return (
                  <g key={`${ti}-${pi}`}>
                    <polyline className="gps-track-halo" points={pts} />
                    <polyline className="gps-track" points={pts}>
                      <title>{`GPS track of the team for ${t.sector}${t.issueKey ? ` (${t.issueKey})` : ''}`}</title>
                    </polyline>
                  </g>
                );
              }),
            )}
          </g>
        )}
        {/* Last known point */}
        <g transform={`translate(${lx * 1000} ${ly * 1000})`}>
          <path d="M0 -17 L15 12 L-15 12 Z" fill="var(--map-ink)" stroke="var(--map-halo)" strokeWidth="3" />
          {/* Where no sector label covers the words: above the point on a segment map, and to its left on a
              grid, whose labels sit in each square's top left corner (so to the right of a point on a line). */}
          <text {...(shapes ? { x: 0, y: -26, textAnchor: 'middle' } : lx > 0.15 ? { x: -20, y: 17, textAnchor: 'end' } : { x: 20, y: 9 })} fontSize="21" fontWeight="700">
            {data.lkpNow ? 'Planning point' : 'Last seen'}
          </text>
        </g>
        {/* Where the mission started, after the chances were re-centred on a later point. */}
        {data.ipp &&
          (() => {
            const [ix, iy] = toXY(grid, data.ipp.lat, data.ipp.lon);
            return (
              <g transform={`translate(${ix * 1000} ${iy * 1000})`}>
                <path d="M0 -12 L10 8 L-10 8 Z" fill="none" stroke="var(--map-ink)" strokeWidth="3" />
                <text {...(shapes ? { x: 0, y: -20, textAnchor: 'middle' } : { x: 15, y: 7 })} fontSize="17" fontWeight="600">
                  Initial planning point
                </text>
              </g>
            );
          })()}
        {/* A later known point recorded without re-centring the chances. */}
        {data.lkpNow &&
          (() => {
            const [nx, ny] = toXY(grid, data.lkpNow.lat, data.lkpNow.lon);
            return (
              <g transform={`translate(${nx * 1000} ${ny * 1000})`}>
                <circle r="11" fill="var(--map-ink)" stroke="var(--map-halo)" strokeWidth="3" />
                <text x="17" y="7" fontSize="19" fontWeight="700">
                  Last known
                </text>
              </g>
            );
          })()}
        {data.detections.map((d) => {
          const [fx, fy] = toXY(grid, d.lat, d.lon);
          const x = fx * 1000;
          const y = fy * 1000;
          const sel = selectedId === d.id;
          const fill = `var(${DECISION_VAR[d.decision]})`;
          const enter = (e) => {
            e.stopPropagation();
            const r = wrapRef.current.getBoundingClientRect();
            setTip({ kind: 'det', d, left: Math.min(e.clientX - r.left + 14, r.width - 220), top: Math.min(e.clientY - r.top + 14, r.height - 90) });
          };
          const props = {
            className: `pin d-${d.decision}${sel ? ' sel' : ''}${picking ? ' inert' : ''}`,
            fill,
            // Named for screen readers; keyboard users reach the same items in the detections table and with J and K.
            role: 'img',
            'aria-label': `${d.source === 'report' ? `Field report (${d.kind})` : data.kind === 'training' ? 'Drone detection' : 'Imported detection'} ${d.id} in sector ${d.sector}: ${decisionInfo(d).text}${sel ? ', selected' : ''}`,
            onMouseMove: enter,
            onClick: (e) => {
              e.stopPropagation();
              if (!picking) onSelectDetection(d.id);
            },
          };
          return (
            <g key={d.id}>
              {sel && <circle className="pulse" cx={x} cy={y} r="14" />}
              {d.source === 'report' ? (
                <path {...props} d={`M${x} ${y - 15} l15 15 l-15 15 l-15 -15 Z`} />
              ) : (
                <circle {...props} cx={x} cy={y} r={sel ? 13 : d.decision === 'pending' ? 10 : 9} />
              )}
              {/* State is shown by shape as well as colour: tick = lead, ? = unsure, hollow = dismissed. */}
              {d.decision === 'confirmed' && <path className="glyph" d={`M${x - 5} ${y} l4 4 l6 -8`} />}
              {d.decision === 'unsure' && (
                <text className="glyph-t" x={x} y={y + 5} textAnchor="middle" fontSize="14" fontWeight="800">
                  ?
                </text>
              )}
            </g>
          );
        })}
        {foundAt && (
          <g className="found-rings" transform={`translate(${foundAt[0] * 1000} ${foundAt[1] * 1000})`} aria-hidden="true">
            {[0, 1, 2].map((k) => (
              <circle key={k} r="16" style={{ animationDelay: `${k * 0.7}s` }} />
            ))}
          </g>
        )}
        {/* Sector labels go last so markers never cover them. A soft backing keeps them readable over
            markers and the heat map; pointer-events: none lets clicks reach the markers beneath. */}
        <g className="sector-labels" aria-hidden="true" pointerEvents="none">
          {/* Segment labels: the name (shortened when long; the hover line and the lists show it in
              full) and the chance, centred on the segment, with the team state under them. */}
          {shapes &&
            data.sectors.map((s) => {
              const g = shapes[s.sector];
              if (!g) return null;
              // The searched layer's own figure already says how well it was searched, so it is not repeated.
              const status = s.assignment ? (s.assignment.status === 'searched' ? (layer === 'searched' ? null : `searched ${pct(s.assignment.pod)}`) : s.assignment.status === 'recalled' ? 'recalled' : data.found ? 'still out' : s.assignment.returned ? 'result needed' : 'team out') : null;
              const name = shortName(s.sector);
              // The figure in the chip follows the layer: the chance here, or how thoroughly it was searched.
            const poa = layer === 'searched' ? pct(s.coverage) : pct(s.poa);
              const w = Math.max(name.length * 18 * 0.6, poa.length * 20 * 0.6, status ? status.length * 15 * 0.6 : 0) + 20;
              const h = status ? 74 : 54;
              const [cx, cy] = [g.centre[0] * 1000, g.centre[1] * 1000];
              const d = deltas[s.sector];
              // The change badge sits centred under the label (above it at the map's lower edge): beside the
              // label it would cover the next segment's name.
              const dw = d ? fmtDelta(d.d).length * 12 + 20 : 0;
              const dy = cy - 30 + h + 38 > 996 ? cy - 68 : cy - 30 + h + 4;
              return (
                <g key={s.sector}>
                  <rect className="label-back" x={cx - w / 2} y={cy - 30} width={w} height={h} rx="4" />
                  <text x={cx} y={cy - 8} textAnchor="middle" fontSize="18" fontWeight="700">
                    {name}
                  </text>
                  <text className="label-poa" x={cx} y={cy + 16} textAnchor="middle" fontSize="20" fontWeight="600">
                    {poa}
                  </text>
                  {status && (
                    <text className={`label-status${s.assignment?.returned ? ' back' : ''}`} x={cx} y={cy + 37} textAnchor="middle" fontSize="15" fontWeight="600">
                      {status}
                    </text>
                  )}
                  {d &&
                    (d.d < 0 ? (
                      <g key={`d-${d.id}`} className={`delta-pill${drained === s.sector ? ' main' : ''}`}>
                        <rect x={cx - dw / 2} y={dy} width={dw} height="34" rx="17" />
                        <text x={cx} y={dy + 24} textAnchor="middle" fontSize="20" fontWeight="700">
                          {fmtDelta(d.d)}
                        </text>
                      </g>
                    ) : (
                      <text key={`d-${d.id}`} className="delta up" x={cx} y={dy + 22} textAnchor="middle" fontSize="18" fontWeight="700">
                        {fmtDelta(d.d)}
                      </text>
                    ))}
                </g>
              );
            })}
          {!shapes && data.sectors.map((s) => {
            const b = sectorBox(n, s.sector);
            const status = s.assignment ? (s.assignment.status === 'searched' ? (layer === 'searched' ? null : `searched ${pct(s.assignment.pod)}`) : s.assignment.status === 'recalled' ? 'recalled' : data.found ? 'still out' : s.assignment.returned ? 'result needed' : 'team out') : null;
            // The figure in the chip follows the layer: the chance here, or how thoroughly it was searched.
            const poa = layer === 'searched' ? pct(s.coverage) : pct(s.poa);
            // One compact line, "B2  13%", with the team state under it when there is one. Rough text
            // width in viewBox units: about 0.6 em a character at the font sizes below.
            const w = Math.max((s.sector.length * 19 + poa.length * 17) * 0.6 + 10, status ? status.length * 15 * 0.58 : 0) + 16;
            const x0 = b.x * 1000 + 14;
            return (
              <g key={s.sector}>
                <rect className="label-back" x={b.x * 1000 + 6} y={b.y * 1000 + 6} width={Math.min(w, b.w * 1000 - 12)} height={status ? 52 : 30} rx="4" />
                <text x={x0} y={b.y * 1000 + 28} fontSize="19" fontWeight="600">
                  {s.sector}
                  <tspan className="label-poa" dx="7" fontSize="17" fontWeight="400">
                    {poa}
                  </tspan>
                </text>
                {status && (
                  <text className={`label-status${s.assignment?.returned ? ' back' : ''}`} x={x0} y={b.y * 1000 + 48} fontSize="15" fontWeight="500">
                    {status}
                  </text>
                )}
                {deltas[s.sector] &&
                  (deltas[s.sector].d < 0 ? (
                    // Probability flowing out (a search found nobody, a photo dismissed): a pill badge.
                    <g key={`d-${deltas[s.sector].id}`} className={`delta-pill${drained === s.sector ? ' main' : ''}`}>
                      <rect
                        x={b.x * 1000 + b.w * 1000 - 14 - (fmtDelta(deltas[s.sector].d).length * 12 + 20)}
                        y={b.y * 1000 + 14}
                        width={fmtDelta(deltas[s.sector].d).length * 12 + 20}
                        height="34"
                        rx="17"
                      />
                      <text x={b.x * 1000 + b.w * 1000 - 24} y={b.y * 1000 + 38} textAnchor="end" fontSize="20" fontWeight="700">
                        {fmtDelta(deltas[s.sector].d)}
                      </text>
                    </g>
                  ) : (
                    <text
                      key={`d-${deltas[s.sector].id}`}
                      className="delta up"
                      x={b.x * 1000 + b.w * 1000 - 14}
                      y={b.y * 1000 + 38}
                      textAnchor="end"
                      fontSize="18"
                      fontWeight="700"
                    >
                      {fmtDelta(deltas[s.sector].d)}
                    </text>
                  ))}
              </g>
            );
          })}
        </g>
      </svg>
      {scanning && <div className="scan-tag">Drone sweep in progress</div>}
      {picking && <div className="pick-banner">Click the map where it was seen or found</div>}
      {tip?.kind === 'sector' && sectors[tip.sector] && !picking && (
        // One plain line: "B3 · 11% chance · searched 40% · trail runs through it".
        <div className="tip tip-line" style={{ left: tip.left, top: tip.top, transform: tip.flip ? 'translateX(-100%)' : undefined }} role="tooltip">
          <b>{tip.sector}</b> · {pct(sectors[tip.sector].poa)} chance · {sectors[tip.sector].coverage > 0 ? `searched ${pct(sectors[tip.sector].coverage)}` : 'not searched yet'}
          {features[tip.sector] ? ` · ${features[tip.sector]}` : ''}
          {terrain && elevationAt(terrain, tip.fx, tip.fy) != null ? ` · elevation ${Math.round(elevationAt(terrain, tip.fx, tip.fy))} m` : ''}
          {walkOn && walkMinutesAt(walk, terrain.size, tip.fx, tip.fy) != null ? ` · about ${walkWords(walkMinutesAt(walk, terrain.size, tip.fx, tip.fy))} on foot` : ''}
          {sectors[tip.sector].assignment ? teamOutWords(sectors[tip.sector].assignment, data.found) : ''}
        </div>
      )}
      {tip?.kind === 'sector' && picking && (
        <div className="tip" style={{ left: tip.left, top: tip.top }}>
          <b>{tip.sector ? `${shapes ? 'Segment' : 'Sector'} ${tip.sector}` : 'Outside the segments'}</b>
          <div className="mono">
            {coord(tip.lat)}, {coord(tip.lon)}
          </div>
        </div>
      )}
      {tip?.kind === 'det' && (
        <div className="tip" style={{ left: tip.left, top: tip.top }}>
          <b>{tip.d.id}</b> <span className={`badge ${decisionInfo(tip.d).cls}`}>{decisionInfo(tip.d).text}</span>
          <div className="row">
            <span>{tip.d.source === 'report' ? `Field report (${tip.d.kind})` : data.kind === 'training' ? 'Drone detection' : 'Imported detection'}</span>
            <span>{tip.d.confidence == null ? '' : pct(tip.d.confidence)}</span>
          </div>
          <div className="muted">Sector {tip.d.sector}. Click to review.</div>
        </div>
      )}
    </div>
  );
}
