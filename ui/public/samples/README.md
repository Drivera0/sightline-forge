# Sample aerial photo

`heridal-test-BLI_0001.jpg` (4000x3000, 1,458,523 bytes, MD5 `0d672ee86d4297c8d55312fc9a6a9507`) is the photo
behind **Try it on a sample aerial photo** in Analyse a photo, so anyone can try the in-browser detector without
an aerial photo of their own. The app loads it from its own files; it is not part of any mission's search area.

- Source: HERIDAL test image `test_BLI_0001.jpg` (listed in `ImageSets/Main/test.txt`), from the VOC-format copy
  by Pyrrö (2021, Zenodo 5662351); original MD5 `1ee6cba4ca3bac082e013a65d5234fa3`, 4,645,298 bytes. Five people
  are labelled in it.
- Credit: HERIDAL dataset, Božić-Štulić, Marušić & Gotovac, "Deep Learning Approach in Aerial Imagery for
  Supporting Land Search and Rescue Missions", IJCV 127(9):1256-1278, 2019, doi:10.1007/s11263-019-01177-1.
- Licence: CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). No endorsement by the authors is implied.
- Changes: re-encoded as a progressive JPEG at quality 52 with Pillow, same size in pixels; EXIF (including the
  original GPS position) removed.

Detector check (onnxruntime-web, the app's tiling and decoding, threshold 0.29): 6 hits, all 5 labelled people
boxed at IoU 0.5 or more, the same as on the original file. Same 6 boxes in the browser (20 parts). A spot check,
not an accuracy figure.
