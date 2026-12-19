"""Make the in-browser detector model: int8 (QDQ, static) from the Sightline fp32 ONNX export.

Usage (any Python with onnx, onnxruntime, numpy, pillow):
    python scripts/quantize_detector.py SRC.onnx CALIB_DIR OUT.onnx [N_CALIB]

SRC.onnx   sightline-detector-v2.onnx (release model-onnx-v2 of Drivera0/sightline), 1x3x1024x1024 in,
           1x5xN out (cx, cy, w, h, score in input pixels; one class).
CALIB_DIR  a folder of 1024 px JPEG tiles (the HERIDAL training tiles used to train the model).
OUT.onnx   written here. Convs are int8 per channel; the detection head's last convs and the DFL stay fp32.
"""
import glob
import os
import random
import sys

import numpy as np
from PIL import Image
from onnxruntime.quantization import (CalibrationDataReader, CalibrationMethod, QuantFormat, QuantType,
                                      quantize_static)
from onnxruntime.quantization.shape_inference import quant_pre_process

SIZE = 1024


def load(path):
    im = Image.open(path).convert("RGB")
    canvas = Image.new("RGB", (SIZE, SIZE), (114, 114, 114))
    im.thumbnail((SIZE, SIZE))
    canvas.paste(im, (0, 0))
    a = np.asarray(canvas, dtype=np.float32) / 255.0
    return a.transpose(2, 0, 1)[None]


class Reader(CalibrationDataReader):
    def __init__(self, files, name):
        self.it = iter([{name: load(f)} for f in files])

    def get_next(self):
        return next(self.it, None)


def main():
    src, calib_dir, out = sys.argv[1:4]
    n = int(sys.argv[4]) if len(sys.argv) > 4 else 64
    files = sorted(glob.glob(os.path.join(calib_dir, "*.jpg")))
    random.Random(7).shuffle(files)
    files = files[:n]
    pre = out + ".pre.onnx"
    quant_pre_process(src, pre, skip_symbolic_shape=True)
    import onnx
    m = onnx.load(pre)
    name = m.graph.input[0].name
    head_out = [nd.name for nd in m.graph.node if nd.op_type == "Conv" and nd.name.startswith("/model.23/")
                and (nd.name.endswith(".2/Conv") or "/dfl/" in nd.name)]
    quantize_static(pre, out, Reader(files, name), quant_format=QuantFormat.QDQ, op_types_to_quantize=["Conv"],
                    per_channel=True, activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8,
                    nodes_to_exclude=head_out, calibrate_method=CalibrationMethod.MinMax)
    os.remove(pre)
    print(f"calibrated on {len(files)} tiles; fp32 head convs kept: {len(head_out)}; wrote {out} "
          f"({os.path.getsize(out) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
