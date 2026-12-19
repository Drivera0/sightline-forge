/**
 * Analyse a photo: choose an aerial photo, run the person detector in this browser, see the boxes
 * and the list of hits, then add the chosen hits to the mission as detections for people to review.
 *
 * The photo is never uploaded. When hits are added, onAdd gets only the hit list and the photo's
 * metadata (file name, size, the chosen position); see hitsToDetectionsCsv for exactly what is sent.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { detectPeople, MODEL_NAME } from './detector.js';
import { readExifGps } from './exif.js';
import { hitsToDetectionsCsv, MAX_ADD, DEFAULT_THRESHOLD } from './geometry.js';
import { sectorCentre } from '../../../src/lib/scenario.js';
import { sectorLabels } from '../../../src/lib/searchmap.js';
import Popover from '../Popover.jsx';
import './detect.css';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (s) => `${Math.round(s * 100)}%`;
const secs = (ms) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);
const MAX_FILE = 40_000_000;

/**
 * A full-frame aerial photo bundled with the app (ui/public/samples), so anyone can try the detector
 * without a photo of their own. HERIDAL test image BLI_0001 (5 labelled people), recompressed, no
 * EXIF. Served from the app's own files; see ui/public/samples/README.md.
 */
export const SAMPLE_FILE = 'samples/heridal-test-BLI_0001.jpg';
export const SAMPLE_NAME = 'HERIDAL sample photo BLI_0001, not from this mission';

/** Crop thumbnails (data URIs made here, in the browser) around each hit, for review. */
async function makeCrops(file, hits, size = 112) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const out = {};
  for (const h of hits.slice(0, MAX_ADD)) {
    const side = Math.max(48, Math.max(h.w, h.h) * 3);
    const cx = h.x + h.w / 2;
    const cy = h.y + h.h / 2;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(bmp, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
    const k = size / side;
    ctx.strokeStyle = '#ff8b3d';
    ctx.lineWidth = 2;
    ctx.strokeRect((h.x - (cx - side / 2)) * k, (h.y - (cy - side / 2)) * k, h.w * k, h.h * k);
    out[h.n] = c.toDataURL('image/jpeg', 0.85);
  }
  bmp.close?.();
  return out;
}

/**
 * @param {{
 *   onAdd?: (hits: Array<{n,x,y,w,h,score,label}>, meta: object) => Promise<{ created?: any[], skipped?: any[] } | void>,
 *   disabled?: boolean,
 *   lkp?: { lat: number, lon: number },
 *   map?: { grid: object, sectorsPerSide: number },
 * }} props
 *   onAdd runs when the person adds hits; it should create the detections (see the notes in
 *   .documents/notes/detector.md) and may return the importDetections result. lkp and map, when
 *   given, offer the last known point and sector centres as the photo's position.
 */
export default function AnalysePhoto({ onAdd, disabled = false, lkp, map }) {
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState(null);
  const [gps, setGps] = useState(null);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [crops, setCrops] = useState({});
  const [picked, setPicked] = useState(() => new Set());
  const [focusN, setFocusN] = useState(null);
  const [where, setWhere] = useState('');
  const [typed, setTyped] = useState({ lat: '', lon: '' });
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(null);
  const [sample, setSample] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const abort = useRef(null);
  const inputId = useId();

  useEffect(() => () => url && URL.revokeObjectURL(url), [url]);
  useEffect(() => () => abort.current?.abort(), []);

  // Grid squares (A1 .. D4), or the segments of a mission started from CalTopo or SARTopo.
  const sectors = useMemo(() => (map?.segments?.length ? map.segments.map((g) => g.sector) : map?.grid && map?.sectorsPerSide ? sectorLabels(map.sectorsPerSide) : []), [map]);

  const position = useMemo(() => {
    if (where === 'gps' && gps) return { ...gps, source: 'GPS in the photo file' };
    if (where === 'lkp' && lkp) return { lat: lkp.lat, lon: lkp.lon, source: 'the last known point, chosen by hand' };
    if (where.startsWith('sector:') && map?.grid) {
      const s = where.slice(7);
      const seg = map.segments?.find((g) => g.sector === s);
      return { ...(seg ? seg.centre : sectorCentre(map.grid, map.sectorsPerSide, s)), source: `centre of sector ${s}, chosen by hand` };
    }
    if (where === 'typed') {
      const lat = Number(typed.lat);
      const lon = Number(typed.lon);
      if (typed.lat.trim() && typed.lon.trim() && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, source: 'typed by hand' };
    }
    return null;
  }, [where, gps, lkp, map, typed]);

  const run = async (f) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setResult(null);
    setCrops({});
    setAdded(null);
    setFocusN(null);
    setProgress({ message: 'Starting…' });
    try {
      const r = await detectPeople(f, { signal: ctl.signal, onProgress: (p) => !ctl.signal.aborted && setProgress(p) });
      if (ctl.signal.aborted) return;
      setResult(r);
      setPicked(new Set(r.hits.slice(0, MAX_ADD).map((h) => h.n)));
      if (r.hits.length) makeCrops(f, r.hits).then((c) => !ctl.signal.aborted && setCrops(c)).catch(() => {});
    } catch (e) {
      if (e?.name !== 'AbortError') setError(e?.message || String(e));
    } finally {
      if (abort.current === ctl) {
        setProgress(null);
        abort.current = null;
      }
    }
  };

  const choose = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) return setError('Choose a photo (JPEG or PNG).');
    if (f.size > MAX_FILE) return setError('That photo is over 40 MB. Choose a smaller one.');
    setSample(false);
    setFile(f);
    setUrl((old) => (old && URL.revokeObjectURL(old), URL.createObjectURL(f)));
    let g = null;
    try {
      g = readExifGps(await f.slice(0, 262144).arrayBuffer());
    } catch {
      g = null;
    }
    setGps(g);
    setWhere(g ? 'gps' : '');
    run(f);
  };

  /** Load the bundled sample photo and run the same detection path on it. It has no GPS. */
  const trySample = async () => {
    setError(null);
    setLoadingSample(true);
    try {
      const res = await fetch(new URL(SAMPLE_FILE, document.baseURI).href);
      if (!res.ok) throw new Error(`The sample photo did not load (HTTP ${res.status}).`);
      const f = new File([await res.blob()], `${SAMPLE_NAME}.jpg`, { type: 'image/jpeg' });
      setSample(true);
      setFile(f);
      setUrl((old) => (old && URL.revokeObjectURL(old), URL.createObjectURL(f)));
      setGps(null);
      setWhere(lkp ? 'lkp' : '');
      run(f);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setLoadingSample(false);
    }
  };

  const stop = () => {
    abort.current?.abort();
    abort.current = null;
    setProgress(null);
    setError('Stopped. Choose the photo again to run it.');
  };

  const chosen = result ? result.hits.filter((h) => picked.has(h.n)) : [];
  const toggle = (n) => setPicked((s) => {
    const t = new Set(s);
    t.has(n) ? t.delete(n) : t.add(n);
    return t;
  });

  const add = async () => {
    if (!onAdd || !position || !chosen.length) return;
    const meta = {
      name: sample ? SAMPLE_NAME : file?.name ?? 'photo',
      sample,
      type: file?.type ?? '',
      width: result.width,
      height: result.height,
      lat: position.lat,
      lon: position.lon,
      positionSource: position.source,
      tiles: result.tiles,
      scale: result.scale,
      threshold: result.threshold,
      model: result.model,
      timing: result.timing,
    };
    meta.csv = hitsToDetectionsCsv(chosen, { ...meta, source: position.source });
    setAdding(true);
    setAdded(null);
    try {
      const r = await onAdd(chosen.slice(0, MAX_ADD), meta);
      const made = r?.created?.length;
      const skipped = r?.skipped ?? [];
      setAdded({
        ok: true,
        message:
          made === undefined
            ? `Sent ${plural(Math.min(chosen.length, MAX_ADD), 'hit')} to the mission for review.`
            : `Added ${plural(made, 'detection')} for review.${skipped.length ? ` Not added: ${skipped.slice(0, 3).map((s) => s.reason).join('; ')}${skipped.length > 3 ? '; …' : ''}.` : ''}`,
      });
    } catch (e) {
      setAdded({ ok: false, message: e?.message || String(e) });
    } finally {
      setAdding(false);
    }
  };

  const busy = !!progress;
  const pctDone = progress?.total ? Math.round((100 * progress.done) / progress.total) : null;

  return (
    <section className="detect" aria-labelledby="detect-title">
      <div className="detect-head">
        <h3 id="detect-title" className="detect-title">Analyse a photo</h3>
        <p className="detect-privacy">Runs in your browser; the photo is not uploaded.</p>
      </div>
      <div className="hint detect-hint">
        Marks possible people for you to check.{' '}
        <Popover label="How it works" buttonClass="linklike how-link" ariaLabel="How the photo detector works">
          <p className="hint">
            Choose an aerial photo, or try the sample. A person detector runs on this page and marks possible people. Its output needs a person to review: it
            misses people and marks things that are not people.
          </p>
        </Popover>
      </div>

      <div className="detect-row">
        {/* A real file input with a visible label: keyboard, screen readers and test tools all reach it. */}
        <input id={inputId} className="detect-file" type="file" accept="image/*" onChange={choose} disabled={disabled || busy} />
        <label htmlFor={inputId} className={`btn primary detect-file-label${disabled || busy ? ' is-disabled' : ''}`}>
          {file ? 'Analyse another photo' : 'Analyse a photo'}
        </label>
        <button type="button" className="btn" onClick={trySample} disabled={disabled || busy || loadingSample}>
          {loadingSample ? 'Loading the sample…' : 'Try it on a sample aerial photo'}
        </button>
        {busy && (
          <button type="button" className="btn ghost" onClick={stop}>
            Stop
          </button>
        )}
      </div>

      {busy && (
        <div className="detect-progress" role="status" aria-live="polite">
          <span>{progress.message}</span>
          <progress max={100} value={pctDone ?? undefined} aria-label="Detector progress" />
        </div>
      )}
      {error && (
        <p className="detect-error" role="alert">
          {error}
        </p>
      )}

      {url && (
        <figure className="detect-figure">
          <div className="detect-stage">
            <img src={url} alt={sample ? 'Sample aerial photo from the HERIDAL test set' : file ? `Photo being analysed: ${file.name}` : 'Photo being analysed'} className="detect-img" />
            {result && (
              <svg className="detect-boxes" viewBox={`0 0 ${result.width} ${result.height}`} preserveAspectRatio="none" aria-hidden="true">
                {result.hits.map((h) => {
                  const pad = Math.max(h.w, h.h) * 0.6 + result.width / 200; // a ring larger than the box, so small boxes stay visible
                  return (
                    <g key={h.n} className={`detect-box${picked.has(h.n) ? '' : ' off'}${focusN === h.n ? ' focus' : ''}`}>
                      <rect x={h.x - pad} y={h.y - pad} width={h.w + 2 * pad} height={h.h + 2 * pad} className="ring" vectorEffect="non-scaling-stroke" />
                      <rect x={h.x} y={h.y} width={h.w} height={h.h} className="box" vectorEffect="non-scaling-stroke" />
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
          {sample && (
            <p className="detect-sample-note">
              <b>Sample photo from the HERIDAL test set; not part of this mission&apos;s search area.</b>{' '}
              <small>
                Photo: HERIDAL dataset, Božić-Štulić, Marušić &amp; Gotovac (IJCV 2019),{' '}
                <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">
                  CC BY 3.0
                </a>
                , recompressed.
              </small>
            </p>
          )}
          {result && (
            <figcaption className="hint">
              Detector output, needs a person to review. {plural(result.hits.length, 'possible person', 'possible people')} at a score of {pct(result.threshold)} or more.{' '}
              {plural(result.tiles, 'part')} checked in {secs(result.timing.inferMs)} ({result.timing.msPerTile} ms each)
              {result.scale < 1 ? `, at ${pct(result.scale)} of full size to keep the run short` : ''}. Model: {MODEL_NAME}.
            </figcaption>
          )}
        </figure>
      )}

      {result && result.hits.length > 0 && (
        <>
          <fieldset className="detect-hits">
            <legend>Hits to add ({chosen.length} of {result.hits.length} chosen{result.hits.length > MAX_ADD ? `; at most ${MAX_ADD} at a time` : ''})</legend>
            <ul>
              {result.hits.map((h) => (
                <li key={h.n} className={focusN === h.n ? 'focus' : ''} onMouseEnter={() => setFocusN(h.n)} onMouseLeave={() => setFocusN(null)}>
                  <label>
                    <input
                      type="checkbox"
                      checked={picked.has(h.n)}
                      onChange={() => toggle(h.n)}
                      onFocus={() => setFocusN(h.n)}
                      onBlur={() => setFocusN(null)}
                      disabled={!picked.has(h.n) && picked.size >= MAX_ADD}
                    />
                    {crops[h.n] ? <img src={crops[h.n]} alt={`Close-up of hit ${h.n}`} className="detect-crop" /> : <span className="detect-crop placeholder" aria-hidden="true" />}
                    <span className="detect-hit-text">
                      <b>Hit {h.n}</b>
                      <span>score {pct(h.score)}</span>
                      <span className="detect-hit-box">
                        box at {h.x}, {h.y} ({h.w}×{h.h} px)
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>

          {onAdd && (
            <fieldset className="detect-where">
              <legend>Where was the photo taken?</legend>
              <p className="hint">Every hit gets this one position. It is the photo's position, not each person's.</p>
              {gps && (
                <label>
                  <input type="radio" name="detect-where" checked={where === 'gps'} onChange={() => setWhere('gps')} /> GPS in the photo file ({gps.lat.toFixed(5)}, {gps.lon.toFixed(5)})
                </label>
              )}
              {!gps && <p className="hint">{sample ? 'The sample photo has no GPS position. Pick a place on this mission to try the full loop.' : 'This photo has no GPS position in its file.'}</p>}
              {lkp && (
                <label>
                  <input type="radio" name="detect-where" checked={where === 'lkp'} onChange={() => setWhere('lkp')} /> The last known point
                </label>
              )}
              {sectors.length > 0 && (
                <label>
                  <input type="radio" name="detect-where" checked={where.startsWith('sector:')} onChange={() => setWhere(`sector:${sectors[0]}`)} /> The centre of sector{' '}
                  <select
                    value={where.startsWith('sector:') ? where.slice(7) : sectors[0]}
                    onChange={(e) => setWhere(`sector:${e.target.value}`)}
                    aria-label="Sector"
                  >
                    {sectors.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <input type="radio" name="detect-where" checked={where === 'typed'} onChange={() => setWhere('typed')} /> Type it:
              </label>
              {where === 'typed' && (
                <div className="detect-typed">
                  <label>
                    Latitude <input inputMode="decimal" value={typed.lat} onChange={(e) => setTyped({ ...typed, lat: e.target.value })} placeholder="49.3712" />
                  </label>
                  <label>
                    Longitude <input inputMode="decimal" value={typed.lon} onChange={(e) => setTyped({ ...typed, lon: e.target.value })} placeholder="-122.9481" />
                  </label>
                </div>
              )}
            </fieldset>
          )}

          {onAdd && (
            <div className="detect-row">
              <button type="button" className="btn primary" onClick={add} disabled={disabled || adding || added?.ok || !position || !chosen.length}>
                {adding ? 'Adding…' : added?.ok ? 'Added to the mission' : `Add ${plural(Math.min(chosen.length, MAX_ADD), 'hit')} to the mission`}
              </button>
              <span className="hint">
                {!position
                  ? 'Choose where the photo was taken first.'
                  : 'Sends only the hit list: position, score, box in pixels and the file name. Each becomes a detection to review.'}
              </span>
            </div>
          )}
          {onAdd && sample && (
            <p className="detect-sample-warn" role="note">
              These hits come from a sample photo, not from this mission. If you add them, each one is placed at the position chosen above and marked as from the
              sample photo, so you can try Review; dismiss them there when you are done.
            </p>
          )}
          {added && (
            <p className={added.ok ? 'hint' : 'detect-error'} role="status">
              {added.message}
            </p>
          )}
        </>
      )}
      {result && result.hits.length === 0 && (
        <p className="hint" role="status">
          No possible people at a score of {pct(result.threshold ?? DEFAULT_THRESHOLD)} or more. That does not mean nobody is in the photo: the detector misses people, so
          look at the photo too.
        </p>
      )}
    </section>
  );
}
