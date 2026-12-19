# Person detector model

`sightline-detector-v2-int8.onnx` (10.4 MB, MD5 `30eb8ad82e7b5bbc8d4b13a2be7b1549`) is the model behind
**Analyse a photo**. It runs in the browser with onnxruntime-web; photos are not uploaded.

- Derived from: the Sightline detector v2 weights, asset `sightline-detector-v2.onnx` in release
  `model-onnx-v2` of github.com/Drivera0/sightline (YOLO11s trained with Ultralytics on HERIDAL
  1024 px tiles).
- Change: int8 static QDQ quantisation by `scripts/quantize_detector.py` (the fp32 file is 38.2 MB).
- Licence: AGPL-3.0, like the weights it comes from and the rest of this repository (see `LICENSE`
  and `NOTICE` at the repository root).
- Training data: HERIDAL (Bozic-Stulic, Marusic & Gotovac, IJCV 2019), from the VOC-format copy by
  Pyrro (2021, Zenodo 5662351), CC BY 3.0.

See `PROVENANCE.md` for checksums of the source file.
