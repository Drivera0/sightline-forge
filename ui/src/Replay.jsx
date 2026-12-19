/**
 * "Replay of this session": a scrubber under the map over the snapshots this tab kept (replay.js).
 * Dragging it shows the map as it was at that moment; the newest end is the live map. It says
 * plainly that it covers this session only.
 */
import React from 'react';

export default function Replay({ ring, index, onIndex }) {
  const items = ring?.items ?? [];
  if (items.length < 2) return null;
  const last = items.length - 1;
  const at = index ?? last;
  const live = index == null || index >= last;
  const snap = items[at];
  const time = new Date(snap.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <div className={`replay${live ? '' : ' past'}`}>
      <label className="replay-label" htmlFor="replay-range">
        Replay of this session
      </label>
      <input
        id="replay-range"
        type="range"
        min={0}
        max={last}
        step={1}
        value={at}
        onChange={(e) => {
          const v = Number(e.target.value);
          onIndex(v >= last ? null : v);
        }}
        aria-valuetext={live ? 'Live map' : `${at + 1} of ${items.length}, ${time}: ${snap.what}`}
      />
      <span className="replay-what" aria-live="polite">
        {live ? (
          'Live'
        ) : (
          <>
            <b className="mono">{time}</b> {snap.what}
          </>
        )}
      </span>
      {!live && (
        <button type="button" className="linkish" onClick={() => onIndex(null)}>
          Back to live
        </button>
      )}
    </div>
  );
}
