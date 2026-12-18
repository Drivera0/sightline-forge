/** Formatting and small helpers shared by the views. */

/** Whole percent; one decimal only under 10%, where the difference between sectors matters. */
export const pct = (x) => {
  const v = x * 100;
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}%`;
};

/** Always one decimal, the same rounding the backend uses in the text it writes (e.g. plan reasons). */
export const pct1 = (x) => `${Math.round(x * 1000) / 10}%`;

export const coord =(v) => v.toFixed(5);

export function ago(iso, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const M_PER_DEG_LAT = 111320;
const mPerDegLon = (lat) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/** Position on the map as fractions 0..1 from the north-west corner. Same projection as the backend. */
export function toXY(grid, lat, lon) {
  const east = (lon - grid.originNW.lon) * mPerDegLon(grid.originNW.lat);
  const south = (grid.originNW.lat - lat) * M_PER_DEG_LAT;
  return [east / (grid.cellM * grid.cols), south / (grid.cellM * grid.rows)];
}
export function toLatLon(grid, fx, fy) {
  return {
    lat: grid.originNW.lat - (fy * grid.cellM * grid.rows) / M_PER_DEG_LAT,
    lon: grid.originNW.lon + (fx * grid.cellM * grid.cols) / mPerDegLon(grid.originNW.lat),
  };
}
export const sectorAt = (n, fx, fy) =>
  String.fromCharCode(65 + Math.min(n - 1, Math.floor(fy * n))) + String(Math.min(n - 1, Math.floor(fx * n)) + 1);
export const sectorBox = (n, label) => {
  const r = label.charCodeAt(0) - 65;
  const c = Number(label.slice(1)) - 1;
  return { x: c / n, y: r / n, w: 1 / n };
};

/** Words and colour class for a decision, by source. */
export function decisionInfo(d) {
  const report = d.source === 'report';
  return {
    pending: { text: 'Needs review', cls: 'review' },
    confirmed: { text: report ? 'Credible lead' : 'Person', cls: 'lead' },
    dismissed: { text: report ? 'Not credible' : 'Not a person', cls: '' },
    unsure: { text: 'Unsure', cls: 'unsure' },
  }[d.decision];
}
export const DECISION_VAR = { pending: '--review', confirmed: '--lead', dismissed: '--dismiss', unsure: '--unsure' };

const AVATAR = ['#0c66e4', '#1f845a', '#8270db', '#c9460b', '#227d9b', '#943d73'];
export const avatarColor = (id = '') => AVATAR[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
export const initials = (name) =>
  (name ?? '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';
