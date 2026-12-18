/**
 * Draw the mission map as an SVG data URI, so the UI Kit page can show it with a plain Image and the
 * app needs no map tiles or outside requests.
 *
 * Cells are shaded by probability (darker = more likely the person is there), relative to the most
 * likely cell. Sector lines and labels, the last known point and detection markers go on top.
 */
const PX = 12; // pixels per cell
const PAD = 22; // room for sector labels

// Sequential scale, light to dark (one hue family, readable on white).
const RAMP = ['#f4f1fb', '#e2d9f3', '#c9b8ea', '#ab92dd', '#8c6bcd', '#6f48b8', '#53309a', '#3a1f73'];
const DECISION_COLOR = { pending: '#f5a623', confirmed: '#d0021b', dismissed: '#8a8a8a', unsure: '#2f80ed' };

function project(grid, lat, lon) {
  const mPerDegLat = 111320;
  const mPerDegLon = mPerDegLat * Math.cos((grid.originNW.lat * Math.PI) / 180);
  const east = (lon - grid.originNW.lon) * mPerDegLon;
  const south = (grid.originNW.lat - lat) * mPerDegLat;
  return [PAD + (east / grid.cellM) * PX, PAD + (south / grid.cellM) * PX];
}

export function renderMapSvg({ state, grid, sectorsPerSide, lkp, detections, assignments }) {
  const w = grid.cols * PX;
  const h = grid.rows * PX;
  const max = Math.max(...state.p);
  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w + PAD * 2}" height="${h + PAD * 2}" viewBox="0 0 ${w + PAD * 2} ${h + PAD * 2}" font-family="Arial, sans-serif">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  );
  for (let i = 0; i < state.p.length; i++) {
    const r = Math.floor(i / grid.cols);
    const c = i % grid.cols;
    const t = max > 0 ? state.p[i] / max : 0;
    const color = RAMP[Math.min(RAMP.length - 1, Math.floor(Math.sqrt(t) * RAMP.length))];
    parts.push(`<rect x="${PAD + c * PX}" y="${PAD + r * PX}" width="${PX}" height="${PX}" fill="${color}"/>`);
  }
  const step = w / sectorsPerSide;
  for (let k = 0; k <= sectorsPerSide; k++) {
    parts.push(`<line x1="${PAD + k * step}" y1="${PAD}" x2="${PAD + k * step}" y2="${PAD + h}" stroke="#1d1d1f" stroke-opacity="0.55" stroke-width="1.5"/>`);
    parts.push(`<line x1="${PAD}" y1="${PAD + k * step}" x2="${PAD + w}" y2="${PAD + k * step}" stroke="#1d1d1f" stroke-opacity="0.55" stroke-width="1.5"/>`);
  }
  for (let r = 0; r < sectorsPerSide; r++) {
    for (let c = 0; c < sectorsPerSide; c++) {
      const label = String.fromCharCode(65 + r) + String(c + 1);
      const a = assignments[label];
      const x = PAD + c * step + 6;
      const y = PAD + r * step + 18;
      parts.push(`<text x="${x}" y="${y}" font-size="14" font-weight="bold" fill="#1d1d1f" stroke="#ffffff" stroke-width="3" paint-order="stroke">${label}</text>`);
      if (a) {
        const tag = a.status === 'searched' ? `searched ${Math.round(a.pod * 100)}%` : 'team assigned';
        parts.push(`<text x="${x}" y="${y + 16}" font-size="11" fill="#1d1d1f" stroke="#ffffff" stroke-width="3" paint-order="stroke">${tag}</text>`);
      }
    }
  }
  for (const d of detections) {
    const [x, y] = project(grid, d.lat, d.lon);
    const fill = DECISION_COLOR[d.decision] ?? '#f5a623';
    if (d.source === 'report') {
      // Field reports are diamonds, drone detections are dots.
      parts.push(`<path d="M ${x.toFixed(1)} ${(y - 6).toFixed(1)} l 6 6 l -6 6 l -6 -6 Z" fill="${fill}" stroke="#ffffff" stroke-width="1.5"/>`);
    } else {
      parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${fill}" stroke="#ffffff" stroke-width="1.5"/>`);
    }
  }
  const [lx, ly] = project(grid, lkp.lat, lkp.lon);
  parts.push(
    `<path d="M ${lx} ${ly - 8} L ${lx + 7} ${ly + 6} L ${lx - 7} ${ly + 6} Z" fill="#000000" stroke="#ffffff" stroke-width="1.5"/>`,
    `<text x="${lx + 10}" y="${ly + 5}" font-size="12" font-weight="bold" fill="#000000" stroke="#ffffff" stroke-width="3" paint-order="stroke">LKP</text>`,
    `<text x="${PAD}" y="14" font-size="11" fill="#555555">N up. Grid ${grid.cols} x ${grid.rows} cells of ${Math.round(grid.cellM * 10) / 10} m. Darker = more likely. Dots: drone detections. Diamonds: field reports.</text>`,
    '</svg>',
  );
  return `data:image/svg+xml;base64,${Buffer.from(parts.join('')).toString('base64')}`;
}
