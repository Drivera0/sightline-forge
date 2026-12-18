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
import { pct, coord, toXY, toLatLon, sectorAt, sectorBox, decisionInfo, DECISION_VAR } from './format.js';
import seymourLight from './assets/seymour-light.png';
import seymourDark from './assets/seymour-dark.png';

const BASEMAPS = { seymour: { light: seymourLight, dark: seymourDark } };

// Probability ramps, low to high. Light theme: pale yellow to deep red-purple (dark = likely).
// Dark theme: rust to cream (bright = likely). Low probability is transparent so terrain shows.
const RAMP = {
  light: [
    [255, 214, 102],
    [247, 127, 0],
    [200, 36, 48],
    [112, 20, 92],
  ],
  dark: [
    [140, 52, 20],
    [234, 88, 12],
    [250, 204, 21],
    [255, 247, 214],
  ],
};
const SEARCHED = { light: [29, 122, 252], dark: [87, 157, 255] };

function rampColor(stops, t) {
  const x = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
}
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
}) {
  const { grid, sectorsPerSide: n, p, missed, basemap } = data.map;
  const mode = useColorMode();
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [tip, setTip] = useState(null);
  const sectors = useMemo(() => Object.fromEntries(data.sectors.map((s) => [s.sector, s])), [data.sectors]);

  // Paint one pixel per cell; the browser's smoothing turns it into a soft heat surface.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    cv.width = grid.cols;
    cv.height = grid.rows;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(grid.cols, grid.rows);
    const max = Math.max(...p);
    for (let i = 0; i < p.length; i++) {
      let rgb;
      let a;
      if (layer === 'searched') {
        const pod = 1 - missed[i];
        rgb = SEARCHED[mode];
        a = pod * 0.78;
      } else {
        // Colour follows the square root of relative probability, so mid values are distinguishable;
        // opacity follows the probability itself, so unlikely ground stays see-through terrain.
        const rel = max > 0 ? p[i] / max : 0;
        rgb = rampColor(RAMP[mode], Math.sqrt(rel));
        a = Math.min(0.82, 0.04 + Math.pow(rel, 0.8) * 0.8);
      }
      img.data.set([rgb[0], rgb[1], rgb[2], Math.round(a * 255)], i * 4);
    }
    ctx.putImageData(img, 0, 0);
  }, [p, missed, layer, mode, grid.cols, grid.rows]);

  const fractions = (e) => {
    const r = wrapRef.current.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, r];
  };
  const onMove = (e) => {
    const [fx, fy, r] = fractions(e);
    if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return setTip(null);
    const left = Math.min(e.clientX - r.left + 14, r.width - 200);
    const top = Math.min(e.clientY - r.top + 14, r.height - 110);
    setTip({ kind: 'sector', sector: sectorAt(n, fx, fy), ...toLatLon(grid, fx, fy), left, top });
  };
  const onClick = (e) => {
    const [fx, fy] = fractions(e);
    if (picking) return onPick(toLatLon(grid, fx, fy));
    onSelectSector(sectorAt(n, fx, fy));
  };

  const [lx, ly] = toXY(grid, data.lkp.lat, data.lkp.lon);
  const lines = Array.from({ length: n + 1 }, (_, k) => (k / n) * 1000);
  const hovered = tip?.kind === 'sector' ? tip.sector : hoverSector;
  const src = basemap && BASEMAPS[basemap]?.[mode];

  return (
    <div
      className="map-wrap"
      ref={wrapRef}
      onMouseMove={onMove}
      onMouseLeave={() => setTip(null)}
      onClick={onClick}
      role="group"
      aria-label="Search probability map. Click a sector for its numbers and actions."
    >
      {src ? <img className="base" src={src} alt="" draggable="false" /> : <div className="plain" />}
      <canvas ref={canvasRef} aria-hidden="true" />
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
        {lines.map((v) => (
          <g key={v}>
            <line className="sector-line" x1={v} y1="0" x2={v} y2="1000" />
            <line className="sector-line" x1="0" y1={v} x2="1000" y2={v} />
          </g>
        ))}
        {data.sectors.map((s) => {
          const b = sectorBox(n, s.sector);
          const cls = ['sector-hit', hovered === s.sector && 'hover', bestSector === s.sector && 'best', selectedSector === s.sector && 'sel']
            .filter(Boolean)
            .join(' ');
          const status = s.assignment ? (s.assignment.status === 'searched' ? `searched ${pct(s.assignment.pod)}` : s.assignment.returned ? 'result needed' : 'team out') : null;
          return (
            <g key={s.sector}>
              <rect className={cls} x={b.x * 1000 + 2} y={b.y * 1000 + 2} width={b.w * 1000 - 4} height={b.w * 1000 - 4} rx="6" />
              {flash?.sector === s.sector && <rect key={`f-${flash.id}`} className="flash" x={b.x * 1000 + 2} y={b.y * 1000 + 2} width={b.w * 1000 - 4} height={b.w * 1000 - 4} rx="6" />}
              <text x={b.x * 1000 + 14} y={b.y * 1000 + 38} fontSize="27" fontWeight="700">
                {s.sector}
              </text>
              <text x={b.x * 1000 + 14} y={b.y * 1000 + 68} fontSize="21" fontWeight="600">
                {pct(s.poa)}
              </text>
              {status && (
                <text x={b.x * 1000 + 14} y={b.y * 1000 + 94} fontSize="19" fontWeight="600">
                  {status}
                </text>
              )}
            </g>
          );
        })}
        {/* Last known point */}
        <g transform={`translate(${lx * 1000} ${ly * 1000})`}>
          <path d="M0 -17 L15 12 L-15 12 Z" fill="var(--map-ink)" stroke="var(--map-halo)" strokeWidth="3" />
          <text x="20" y="9" fontSize="21" fontWeight="700">
            LKP
          </text>
        </g>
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
      </svg>
      {picking && <div className="pick-banner">Click the map where it was seen or found</div>}
      {tip?.kind === 'sector' && sectors[tip.sector] && !picking && (
        <div className="tip" style={{ left: tip.left, top: tip.top }}>
          <b>Sector {tip.sector}</b>
          <div className="row">
            <span>Chance person is here</span>
            <span>{pct(sectors[tip.sector].poa)}</span>
          </div>
          <div className="row">
            <span>Searched so far</span>
            <span>{pct(sectors[tip.sector].coverage)} POD</span>
          </div>
          <div className="mono muted">
            {coord(tip.lat)}, {coord(tip.lon)}
          </div>
        </div>
      )}
      {tip?.kind === 'sector' && picking && (
        <div className="tip" style={{ left: tip.left, top: tip.top }}>
          <b>Sector {tip.sector}</b>
          <div className="mono">
            {coord(tip.lat)}, {coord(tip.lon)}
          </div>
        </div>
      )}
      {tip?.kind === 'det' && (
        <div className="tip" style={{ left: tip.left, top: tip.top }}>
          <b>{tip.d.id}</b> <span className={`badge ${decisionInfo(tip.d).cls}`}>{decisionInfo(tip.d).text}</span>
          <div className="row">
            <span>{tip.d.source === 'report' ? `Field report (${tip.d.kind})` : 'Drone detection'}</span>
            <span>{tip.d.confidence == null ? '' : pct(tip.d.confidence)}</span>
          </div>
          <div className="muted">Sector {tip.d.sector}. Click to review.</div>
        </div>
      )}
    </div>
  );
}
