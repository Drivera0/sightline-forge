/**
 * "From GPS track…": record a returned team's search from the track its GPS unit recorded (GPX, or
 * GeoJSON as CalTopo and SARTopo export it). The map is then credited cell by cell along the path the
 * team walked (src/lib/track.js), so ground the team never reached keeps its chance. The file is read
 * in the browser and checked with the same code the server uses before anything is sent.
 */
import React, { useState } from 'react';
import { call } from './api.js';
import { parseTrack, trackCredit, TRACK_LIMITS } from '../../src/lib/track.js';

const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

export default function TrackPod({ s, grid, free, busy, onRecord }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState(null); // { name, text }
  const [sweep, setSweep] = useState('25');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  if (!open)
    return (
      <button type="button" className="btn ghost" disabled={!free} onClick={() => setOpen(true)} title="Credit the map along the path the team actually walked, from its GPS track">
        From GPS track…
      </button>
    );

  let check = null;
  if (file) {
    try {
      const segs = parseTrack(file.text);
      const r = trackCredit(grid, segs, { sweepWidthM: Number(sweep) });
      if (!(r.onMapM > 0)) throw new Error("This track is not on the mission's map. Check that it is this team's track.");
      check = { lengthM: r.lengthM, offMapM: Math.max(0, r.lengthM - r.onMapM), gapsM: r.gapsM };
    } catch (e) {
      check = { error: e.message };
    }
  }

  const readFile = async (f) => {
    setError(null);
    setFile(null); // a refused file must not leave the last one ready to record
    if (!f) return;
    if (f.size > TRACK_LIMITS.maxChars) {
      setError(`The file is too large (${Math.round(f.size / 1000)} KB). Export one team's track.`);
      return;
    }
    setFile({ name: f.name, text: await f.text() });
  };
  const sample = async () => {
    setError(null);
    setLoading(true);
    try {
      const r = await call('sampleTrack', { sector: s.sector });
      setFile({ name: `Sample track for ${r.sector} (made up)`, text: r.gpx });
      setSweep(String(r.sweepWidthM));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="trackpod">
      <div className="trackpod-row">
        <label className="trackpod-file">
          <input type="file" accept=".gpx,.geojson,.json,application/gpx+xml,application/geo+json" disabled={!free} onChange={(e) => readFile(e.target.files?.[0])} />
          <span>Choose a GPX or GeoJSON track</span>
        </label>
        <button type="button" className="linkish" disabled={!free || loading} onClick={sample}>
          {loading ? 'Making a sample…' : 'or use a sample track'}
        </button>
        <label className="trackpod-sweep">
          Sweep width <input type="number" min={TRACK_LIMITS.minSweepM} max={TRACK_LIMITS.maxSweepM} value={sweep} onChange={(e) => setSweep(e.target.value)} aria-label="Sweep width in metres" /> m
        </label>
      </div>
      {file && (
        <div className="trackpod-out" aria-live="polite">
          <span className="muted">{file.name}</span>
          {check?.error ? (
            <span className="trackpod-error">{check.error}</span>
          ) : (
            check && (
              <>
                <span>
                  <b>{km(check.lengthM)}</b> walked
                  {check.offMapM > 50 ? `, ${km(check.offMapM)} of it off the map` : ''}
                  {check.gapsM > 0 ? `; ${km(check.gapsM)} of gaps in the recording not counted` : ''}
                </span>
                <button type="button" className={`btn primary`} disabled={!free || !!busy} onClick={() => onRecord({ text: file.text, sweepWidthM: Number(sweep) })}>
                  Record {s.sector} from this track
                </button>
              </>
            )
          )}
        </div>
      )}
      {error && <span className="trackpod-error">{error}</span>}
      <span className="hint">
        Credit goes cell by cell along the path walked (each cell: 1 − e<sup>−coverage</sup>), so ground the team did not reach keeps its chance. The file is read here and kept with the mission; it is not sent outside Atlassian.
      </span>
    </div>
  );
}
