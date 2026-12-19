/**
 * Local harness for the in-browser detector (not part of the Forge app build). Build and serve with
 *   npx vite build --config src/detect/harness/vite.config.mjs   (from ui/)
 * then open the output folder over http. window.__detect(url) runs the detector on an image URL and
 * returns the result, for scripted checks.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "../../styles.css";
import AnalysePhoto from "../AnalysePhoto.jsx";
import { detectPeople } from "../detector.js";

window.__detect = async (url, opts) => {
  const blob = await (await fetch(url)).blob();
  return detectPeople(blob, opts);
};

const lkp = { lat: 49.3712, lon: -122.9481 };
const map = { grid: { originNW: { lat: 49.3757, lon: -122.955 }, cellM: 25, rows: 40, cols: 40 }, sectorsPerSide: 4 };

createRoot(document.getElementById("root")).render(
  <div style={{ padding: 16, maxWidth: 960 }}>
    <AnalysePhoto
      lkp={lkp}
      map={map}
      onAdd={async (hits, meta) => {
        console.log("[harness] onAdd", JSON.stringify({ hits, meta }));
        window.__lastAdd = { hits, meta };
        return { created: hits.map((h) => ({ id: `I-${h.n}` })), skipped: [] };
      }}
    />
  </div>,
);
