/**
 * GeoJSON in: paste or choose a file exported from CalTopo, SARTopo or a GIS tool. Points with a
 * confidence become detections (through importDetections); every other point becomes a clue report
 * (through reportSighting, the path behind "Report a sighting or clue"). Tracks and areas are skipped.
 */
import React, { useMemo, useState } from 'react';
import { call } from './api.js';
import { Btn } from './panels.jsx';
import { parseGeoJsonPoints, toDetectionsCsv, clueReport, pointNote, MAX_POINTS } from '../../src/lib/geojson-in.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summarise(skipped, label) {
  if (!skipped.length) return '';
  const shown = skipped.slice(0, 4).map((s) => `${label(s)} ${s.reason}`).join('; ');
  return `${shown}${skipped.length > 4 ? '; …' : ''}`;
}

/**
 * @param {{ disabled?: boolean, onDone?: (r: { detections: number, clues: number, failed: string[], message: string }) => void }} props
 *   onDone runs after an import that created anything, so the page can refresh and show a toast.
 */
export default function GeoJsonImport({ disabled = false, onDone }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return parseGeoJsonPoints(text);
    } catch (e) {
      return { error: e.message };
    }
  }, [text]);

  const detections = parsed?.points?.filter((p) => p.kind === 'detection') ?? [];
  const clues = parsed?.points?.filter((p) => p.kind === 'clue') ?? [];

  const readFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2_000_000) {
      setResult({ error: 'That file is over 2 MB. Export only the markers you want to bring in.' });
      return;
    }
    setResult(null);
    setText(await file.text());
  };

  const doImport = async () => {
    setBusy(true);
    const failed = [];
    let madeDetections = 0;
    let madeClues = 0;
    try {
      if (detections.length) {
        try {
          const r = await call('importDetections', { text: toDetectionsCsv(detections) });
          madeDetections = r.created.length;
          // CSV line 1 is the header, so line n is detection n - 2 in the list.
          for (const s of r.skipped) failed.push(`${pointNote(detections[s.line - 2] ?? {}) || `detection ${s.line - 1}`}: ${s.reason}`);
        } catch (e) {
          failed.push(`detections: ${e.message}`);
        }
      }
      for (const p of clues) {
        try {
          await call('reportSighting', clueReport(p));
          madeClues += 1;
        } catch (e) {
          failed.push(`${pointNote(p) || 'clue'}: ${e.message}`);
        }
      }
    } finally {
      setBusy(false);
    }
    const message = `Imported ${plural(madeDetections, 'detection')} and ${plural(madeClues, 'clue report')} from GeoJSON for review.`;
    const r = { detections: madeDetections, clues: madeClues, failed, message };
    setResult(r);
    if (!failed.length) setText('');
    if (madeDetections + madeClues > 0) onDone?.(r);
  };

  return (
    <div className="geojson-import">
      <h3 className="geojson-import-title">Or import GeoJSON from a map tool</h3>
      <p className="hint">
        Paste a GeoJSON export from CalTopo, SARTopo or a GIS tool, or choose the file. Markers with a <code>confidence</code> become detections to review;
        other markers become clue reports. Tracks and areas stay in the map tool. Up to {MAX_POINTS} points at a time.
      </p>
      <div className="geojson-import-row">
        <label className="btn ghost geojson-import-file">
          Choose file
          <input type="file" accept=".geojson,.json,application/geo+json,application/json" onChange={readFile} disabled={busy} />
        </label>
        {text && (
          <Btn kind="ghost" onClick={() => (setText(''), setResult(null))} disabled={busy}>
            Empty the box
          </Btn>
        )}
      </div>
      <textarea
        className="import-box geojson-import-box"
        value={text}
        onChange={(e) => (setText(e.target.value), setResult(null))}
        placeholder={'{ "type": "FeatureCollection", "features": [ { "type": "Feature", "geometry": { "type": "Point", "coordinates": [lon, lat] }, "properties": { "title": "Glove on trail" } } ] }'}
        aria-label="GeoJSON to import"
        spellCheck={false}
      />
      {parsed && (
        <p className={`hint${parsed.error ? ' geojson-import-error' : ''}`} role="status">
          {parsed.error
            ? parsed.error
            : `${plural(clues.length, 'clue')}, ${plural(detections.length, 'detection')}, ${parsed.skipped.length} skipped${
                parsed.skipped.length ? ` (${summarise(parsed.skipped, (s) => `feature ${s.index}`)})` : ''
              }.`}
        </p>
      )}
      {result && (
        <p className={`hint${result.error || result.failed?.length ? ' geojson-import-error' : ''}`} role="status">
          {result.error ?? `${result.message}${result.failed.length ? ` Not imported: ${result.failed.slice(0, 4).join('; ')}${result.failed.length > 4 ? '; …' : ''}.` : ''}`}
        </p>
      )}
      <div className="geojson-import-row">
        <Btn kind="primary" busy={busy} disabled={disabled || !parsed || !!parsed.error || !parsed.points.length} onClick={doImport}>
          Import {parsed?.points?.length ? plural(parsed.points.length, 'point') : 'GeoJSON'}
        </Btn>
      </div>
    </div>
  );
}
