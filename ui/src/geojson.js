/**
 * The mission as GeoJSON for a map tool such as CalTopo or SARTopo: sector polygons with POA, POD
 * so far and assignment, the last known point, detections and reports, and the found point. Built in
 * the browser from data the page already has; nothing is sent anywhere. Pure, so it is tested.
 */
import { toLatLon, sectorBox, pct } from './format.js';

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const pt = (lat, lon) => [r6(lon), r6(lat)];

export function missionGeoJSON(data, now = new Date()) {
  const { grid, sectorsPerSide: n } = data.map;
  const corner = (fx, fy) => {
    const p = toLatLon(grid, fx, fy);
    return pt(p.lat, p.lon);
  };
  const maxPoa = Math.max(...data.sectors.map((s) => s.poa), 1e-9);
  // A mission started from CalTopo or SARTopo segments exports each segment's own outline, so the
  // file goes back onto the same map with the chance and search so far on every segment.
  const segments = Object.fromEntries((data.map.segments ?? []).map((g) => [g.sector, g]));
  const sectors = data.sectors.map((s) => {
    const seg = segments[s.sector];
    const b = seg ? null : sectorBox(n, s.sector);
    const a = s.assignment;
    const status = !a ? 'not assigned' : a.status === 'searched' ? `last team searched at ${pct(a.pod)} POD` : a.status === 'recalled' ? 'recalled after the person was found' : data.found ? 'team still out when the person was found' : a.returned ? 'team back, result needed' : 'team out';
    return {
      type: 'Feature',
      geometry: seg ? seg.geometry : { type: 'Polygon', coordinates: [[corner(b.x, b.y), corner(b.x + b.w, b.y), corner(b.x + b.w, b.y + b.w), corner(b.x, b.y + b.w), corner(b.x, b.y)]] },
      properties: {
        title: seg ? s.sector : `Sector ${s.sector}`,
        ...(seg ? { class: 'Shape', areaKm2: Number(seg.areaKm2.toFixed(3)) } : {}),
        description: `Chance the person is here (POA) ${pct(s.poa)}. Searched so far ${pct(s.coverage)} POD. ${status}${a?.issueKey ? ` (${a.issueKey})` : ''}.`,
        sector: s.sector,
        poa: Number(s.poa.toFixed(4)),
        podSoFar: Number(s.coverage.toFixed(4)),
        assignment: a ? { issueKey: a.issueKey, status: a.status, pod: a.pod } : null,
        // simplestyle: redder for a higher chance, so the file reads like the page's map
        stroke: '#5e6c84',
        'stroke-width': 1,
        fill: '#de350b',
        'fill-opacity': Number((0.05 + 0.45 * (s.poa / maxPoa)).toFixed(2)),
      },
    };
  });
  const words = { pending: 'needs review', confirmed: 'confirmed', dismissed: 'dismissed', unsure: 'unsure' };
  const points = data.detections.map((d) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: pt(d.lat, d.lon) },
    properties: {
      title: `${d.id}${d.source === 'report' ? ` ${d.kind}` : ''}: ${words[d.decision] ?? d.decision}`,
      description: [d.source === 'report' ? `Field report: ${d.note}` : d.confidence == null ? 'Detection' : `Detection, ${pct(d.confidence)} confidence`, d.issueKey].filter(Boolean).join('. '),
      id: d.id,
      source: d.source,
      decision: d.decision,
      issueKey: d.issueKey,
      'marker-color': d.decision === 'confirmed' ? '#de350b' : d.decision === 'pending' ? '#ff991f' : '#5e6c84',
    },
  }));
  const lkp = { type: 'Feature', geometry: { type: 'Point', coordinates: pt(data.lkp.lat, data.lkp.lon) }, properties: { title: data.lkpNow ? 'Planning point' : 'Last known point', 'marker-color': '#172b4d' } };
  const lkpNow = data.lkpNow ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: pt(data.lkpNow.lat, data.lkpNow.lon) }, properties: { title: 'Last known point (recorded later)', 'marker-color': '#172b4d' } }] : [];
  // Found at a detection's spot if one was chosen, otherwise at the centre of the sector.
  let found = [];
  if (data.found) {
    const det = data.found.detectionId && data.detections.find((d) => d.id === data.found.detectionId);
    const seg = segments[data.found.sector];
    const b = det || seg ? null : sectorBox(n, data.found.sector);
    const at = det ? pt(det.lat, det.lon) : seg ? pt(seg.centre.lat, seg.centre.lon) : corner(b.x + b.w / 2, b.y + b.w / 2);
    found = [{ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: { title: `Person found${det ? ` at ${det.id}` : ` in sector ${data.found.sector}`}`, description: data.found.note ?? '', 'marker-color': '#00875a' } }];
  }
  return {
    type: 'FeatureCollection',
    name: `${data.name ?? 'Sightline mission'} (${now.toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
    features: [...sectors, lkp, ...lkpNow, ...points, ...found],
  };
}
