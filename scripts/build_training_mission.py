"""Build the bundled training mission for Sightline for Jira.

Reads a finished Sightline mission (survey.json + detections.json + frames/) and writes
src/data/training-mission.js: the mission grid, prior, sectors, drone sweep waves and the
detections with base64 photo crops. The app ships this file, so a training mission needs no
backend.

Usage:
    python3 scripts/build_training_mission.py /path/to/sightline/web/public/cache/demo [/path/to/heridal_test_split.zip]

With the HERIDAL test split (YOLO labels), each detection also gets "truePerson": whether it overlaps
a labelled person (IoU >= TRUTH_IOU, or its centre inside a labelled box). The app keeps that answer
on the server and shows it only after someone has decided, to score the review in training.

Only standard-library code plus Pillow. The input is read, never changed.
"""

from __future__ import annotations

import base64
import io
import json
import math
import sys
import zipfile
from pathlib import Path

from PIL import Image

# Mission grid: 1 km square centred on the last known point (LKP), 25 m cells, 4 x 4 sectors.
AREA_M = 1000.0
CELL_M = 25.0
SECTORS_PER_SIDE = 4
# Share of probability that the person is outside the mapped area at the start.
OUTSIDE_PRIOR = 0.10
# Scenario prior: probability falls off with distance from the LKP (scale in metres), raised near two
# scenario features: weight = exp(-d / PRIOR_SCALE_M) x (1 + bonus near the trail + bonus near the
# drainage), each bonus falling off as exp(-distance / width). This is an assumption made by the
# scenario author for the training story, not lost-person statistics.
PRIOR_SCALE_M = 250.0
# Scenario features, in metres east and south of the grid's north-west corner. The trail is traced from
# the bundled basemap (ui/src/assets/seymour-light.png: 1200 px for 1000 m); the basemap shows no
# streams, so the drainage line is drawn by the scenario author, from the pond east of the LKP down
# towards Flower Lake.
SCENARIO_FEATURES = [
    {
        "kind": "trail",
        "label": "Trail corridor (scenario: the route the subject set out on)",
        "bonus": 2.0,
        "widthM": 40.0,
        "points": [
            (300, 618), (333, 593), (367, 567), (385, 542), (417, 515), (433, 493), (427, 475), (429, 433),
            (435, 396), (450, 367), (457, 340), (483, 319), (523, 317), (530, 292), (550, 290), (583, 296),
            (617, 279), (642, 262), (667, 242), (688, 221), (696, 196), (708, 175), (717, 154), (738, 117),
            (744, 83), (748, 12),
        ],
    },
    {
        "kind": "drainage",
        "label": "Creek drainage (scenario: drawn by the scenario author)",
        "bonus": 1.0,
        "widthM": 50.0,
        "points": [(542, 438), (567, 492), (583, 550), (608, 617), (633, 683), (658, 750), (667, 833)],
    },
]
PRIOR_NOTE = (
    "Scenario assumption: the training mission's starting map falls off with distance from the last known "
    "point and is raised near a trail corridor and a creek drainage that the scenario author chose for this "
    "story. It is not drawn from lost-person statistics."
)
# Detector recall on the HERIDAL test set (Sightline metrics.json, strict VOC scoring).
DETECTOR_RECALL = 0.864
# Detections closer than this to a cell are "held for review": the sweep gives those cells no credit
# until a person confirms or dismisses the detection.
HOLD_RADIUS_M = 10.0
WAVES = 6
CROP_PX = 220
CROP_MARGIN = 2.2  # crop side = box side x margin, so the person is shown with context

M_PER_DEG_LAT = 111_320.0
# A detection counts as the labelled person when its box overlaps a label this much (VOC uses 0.5;
# person boxes are about 50 px, so a looser match plus a centre test is fairer to small boxes).
TRUTH_IOU = 0.3


def iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def load_truth(zip_path: Path | None, images: set[str]) -> dict[str, list[tuple[float, float, float, float]]]:
    """Labelled person boxes in source-image pixels, for the HERIDAL test images the mission uses."""
    if zip_path is None:
        return {}
    out = {}
    with zipfile.ZipFile(zip_path) as z:
        for name in sorted(images):
            stem = name.rsplit(".", 1)[0]
            with z.open(f"test/images/{name}") as fh:
                w, h = Image.open(io.BytesIO(fh.read())).size
            boxes = []
            for line in z.read(f"test/labels/{stem}.txt").decode().split("\n"):
                parts = line.split()
                if len(parts) == 5:
                    cx, cy, bw, bh = (float(p) for p in parts[1:])
                    boxes.append(((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h))
            out[name] = boxes
    return out


def m_per_deg_lon(lat: float) -> float:
    return M_PER_DEG_LAT * math.cos(math.radians(lat))


def to_local(lat: float, lon: float, origin_lat: float, origin_lon: float) -> tuple[float, float]:
    """(east_m, south_m) of a point from the grid's north-west corner."""
    return (lon - origin_lon) * m_per_deg_lon(origin_lat), (origin_lat - lat) * M_PER_DEG_LAT


def dist_to_polyline(x: float, y: float, pts) -> float:
    """Shortest distance in metres from (x, y) to a polyline of (east, south) points."""
    best = math.inf
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        dx, dy = bx - ax, by - ay
        t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
        best = min(best, math.hypot(x - ax - t * dx, y - ay - t * dy))
    return best


def to_latlon(e: float, s: float, origin_lat: float, origin_lon: float) -> list[float]:
    return [round(origin_lat - s / M_PER_DEG_LAT, 6), round(origin_lon + e / m_per_deg_lon(origin_lat), 6)]


def polygon_area(pts: list[tuple[float, float]]) -> float:
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        a += x1 * y2 - x2 * y1
    return abs(a) / 2


def clip(poly: list[tuple[float, float]], x0: float, y0: float, x1: float, y1: float) -> list[tuple[float, float]]:
    """Sutherland-Hodgman clip of a convex polygon to an axis-aligned box."""

    def clip_edge(pts, inside, intersect):
        out = []
        for i in range(len(pts)):
            cur, prev = pts[i], pts[i - 1]
            if inside(cur):
                if not inside(prev):
                    out.append(intersect(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(intersect(prev, cur))
        return out

    def ix(a, b, x):
        t = (x - a[0]) / (b[0] - a[0])
        return (x, a[1] + t * (b[1] - a[1]))

    def iy(a, b, y):
        t = (y - a[1]) / (b[1] - a[1])
        return (a[0] + t * (b[0] - a[0]), y)

    pts = poly
    for inside, inter in (
        (lambda p: p[0] >= x0, lambda a, b: ix(a, b, x0)),
        (lambda p: p[0] <= x1, lambda a, b: ix(a, b, x1)),
        (lambda p: p[1] >= y0, lambda a, b: iy(a, b, y0)),
        (lambda p: p[1] <= y1, lambda a, b: iy(a, b, y1)),
    ):
        if not pts:
            break
        pts = clip_edge(pts, inside, inter)
    return pts


def main(src: Path, out: Path, labels: Path | None = None) -> None:
    survey = json.loads((src / "survey.json").read_text())
    detections = json.loads((src / "detections.json").read_text())
    lkp = survey["area"]["lkp"]
    n = int(AREA_M / CELL_M)
    half_lat = (AREA_M / 2) / M_PER_DEG_LAT
    half_lon = (AREA_M / 2) / m_per_deg_lon(lkp["lat"])
    origin = {"lat": round(lkp["lat"] + half_lat, 6), "lon": round(lkp["lon"] - half_lon, 6)}

    # Prior: exp(-d / scale) around the LKP x (1 + the scenario features' bonuses), scaled so the cells
    # hold 1 - OUTSIDE_PRIOR.
    lkp_e, lkp_s = to_local(lkp["lat"], lkp["lon"], origin["lat"], origin["lon"])
    weights = []
    for r in range(n):
        for c in range(n):
            x, y = (c + 0.5) * CELL_M, (r + 0.5) * CELL_M
            d = math.hypot(x - lkp_e, y - lkp_s)
            bonus = sum(f["bonus"] * math.exp(-dist_to_polyline(x, y, f["points"]) / f["widthM"]) for f in SCENARIO_FEATURES)
            weights.append(math.exp(-d / PRIOR_SCALE_M) * (1 + bonus))
    total = sum(weights)
    prior = [round(w / total * (1 - OUTSIDE_PRIOR), 8) for w in weights]

    # Detections, in flight order.
    frames = survey["frames"]
    frame_index = {f["id"]: f for f in frames}
    truth = load_truth(labels, {f["source"]["image"] for f in frames})
    dets = []
    for frame_id in sorted(detections["frames"]):
        for d in detections["frames"][frame_id]:
            dets.append((frame_index[frame_id]["flight_index"], frame_id, d))
    dets.sort(key=lambda t: (t[0], t[2]["id"]))

    held: dict[str, set[int]] = {}
    out_dets = []
    for k, (flight_index, frame_id, d) in enumerate(dets, start=1):
        e, s = to_local(d["lat"], d["lon"], origin["lat"], origin["lon"])
        cells = set()
        for r in range(n):
            for c in range(n):
                dx = max(c * CELL_M - e, 0, e - (c + 1) * CELL_M)
                dy = max(r * CELL_M - s, 0, s - (r + 1) * CELL_M)
                if math.hypot(dx, dy) <= HOLD_RADIUS_M:
                    cells.add(r * n + c)
        held.setdefault(frame_id, set()).update(cells)
        row, col = int(s // CELL_M), int(e // CELL_M)
        sector = "ABCD"[row * SECTORS_PER_SIDE // n] + str(col * SECTORS_PER_SIDE // n + 1)

        img = Image.open(src / "frames" / f"{frame_id}.jpg").convert("RGB")
        x0, y0, x1, y1 = d["box_px"]
        side = max(x1 - x0, y1 - y0) * CROP_MARGIN
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        box = (
            int(max(0, cx - side / 2)),
            int(max(0, cy - side / 2)),
            int(min(img.width, cx + side / 2)),
            int(min(img.height, cy + side / 2)),
        )
        crop = img.crop(box).resize((CROP_PX, CROP_PX), Image.LANCZOS)
        true_person = None
        if truth:
            fsrc = frame_index[frame_id]["source"]
            gbox = (x0 + fsrc["x0"], y0 + fsrc["y0"], x1 + fsrc["x0"], y1 + fsrc["y0"])
            gcx, gcy = (gbox[0] + gbox[2]) / 2, (gbox[1] + gbox[3]) / 2
            true_person = any(
                iou(gbox, t) >= TRUTH_IOU or (t[0] <= gcx <= t[2] and t[1] <= gcy <= t[3]) for t in truth.get(fsrc["image"], [])
            )
        buf = io.BytesIO()
        crop.save(buf, "JPEG", quality=82)

        out_dets.append(
            {
                "id": f"D-{k:02d}",
                "sourceId": d["id"],
                "frame": frame_id,
                "flightIndex": flight_index,
                "confidence": d["conf"],
                "lat": d["lat"],
                "lon": d["lon"],
                "sector": sector,
                "cells": sorted(cells),
                "crop": base64.b64encode(buf.getvalue()).decode("ascii"),
                **({"truePerson": true_person} if true_person is not None else {}),
            }
        )

    # Drone sweep: each frame footprint gives the cells it covers POD = recall x covered share.
    # Cells held for review by a detection in that frame get nothing from that frame.
    wave_size = math.ceil(len(frames) / WAVES)
    waves = []
    for w in range(WAVES):
        miss = {}  # cell -> probability the wave missed a person there
        wave_frames = [f for f in frames if w * wave_size <= f["flight_index"] < (w + 1) * wave_size]
        for f in wave_frames:
            poly = [to_local(lat, lon, origin["lat"], origin["lon"]) for lon, lat in f["footprint"]]
            xs, ys = [p[0] for p in poly], [p[1] for p in poly]
            for r in range(max(0, int(min(ys) // CELL_M)), min(n, int(max(ys) // CELL_M) + 1)):
                for c in range(max(0, int(min(xs) // CELL_M)), min(n, int(max(xs) // CELL_M) + 1)):
                    idx = r * n + c
                    if idx in held.get(f["id"], ()):
                        continue
                    part = clip(poly, c * CELL_M, r * CELL_M, (c + 1) * CELL_M, (r + 1) * CELL_M)
                    share = polygon_area(part) / (CELL_M * CELL_M) if len(part) >= 3 else 0.0
                    if share > 0:
                        miss[idx] = miss.get(idx, 1.0) * (1 - DETECTOR_RECALL * min(1.0, share))
        waves.append(
            {
                "wave": w + 1,
                "frames": len(wave_frames),
                "cells": [[idx, round(1 - m, 4)] for idx, m in sorted(miss.items()) if 1 - m > 1e-4],
                "detections": [d["id"] for d in out_dets if w * wave_size <= d["flightIndex"] < (w + 1) * wave_size],
            }
        )

    mission = {
        "name": "Training mission: Mount Seymour",
        "simulatedPath": True,
        "source": "Real HERIDAL test photos placed on a simulated flight path over Mount Seymour, "
        "run through the Sightline detector (YOLO11s, OpenCV 5).",
        "attribution": "Imagery: HERIDAL dataset (Bozic-Stulic, Marusic & Gotovac, IJCV 2019), "
        "VOC-format copy by Pyrro (2021, Zenodo 5662351), CC BY 3.0. Cropped and resized.",
        "lkp": lkp,
        "grid": {"originNW": origin, "cellM": CELL_M, "rows": n, "cols": n},
        "sectorsPerSide": SECTORS_PER_SIDE,
        "params": {
            "detectorRecall": DETECTOR_RECALL,
            "holdRadiusM": HOLD_RADIUS_M,
            "reviewPod": 0.9,
            "podCap": 0.95,
            "outsidePrior": OUTSIDE_PRIOR,
            "priorScaleM": PRIOR_SCALE_M,
        },
        "priorNote": PRIOR_NOTE,
        "scenarioFeatures": [
            {
                "kind": f["kind"],
                "label": f["label"],
                "bonus": f["bonus"],
                "widthM": f["widthM"],
                "points": [to_latlon(e, s, origin["lat"], origin["lon"]) for e, s in f["points"]],
            }
            for f in SCENARIO_FEATURES
        ],
        "prior": prior,
        "waves": waves,
        "detections": out_dets,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        "// Generated by scripts/build_training_mission.py. Do not edit by hand.\n"
        "// " + mission["attribution"] + "\n"
        "export default " + json.dumps(mission, separators=(",", ":")) + ";\n"
    )
    size_kb = out.stat().st_size / 1024
    print(f"{len(out_dets)} detections, {len(waves)} waves, {n}x{n} grid, wrote {out} ({size_kb:.0f} KiB)")
    if truth:
        hits = sum(1 for d in out_dets if d.get("truePerson"))
        print(f"ground truth: {hits} of {len(out_dets)} detections are labelled people")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    main(
        Path(sys.argv[1]),
        Path(__file__).resolve().parent.parent / "src" / "data" / "training-mission.js",
        Path(sys.argv[2]) if len(sys.argv) == 3 else None,
    )
