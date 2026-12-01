from base64 import b64encode
from functools import lru_cache
from importlib import import_module
from io import BytesIO
from os import getenv
from pathlib import Path
from typing import Any

from PIL import Image

# Indices in the SegFormer ADE20K label map.
WALL = 0
FLOOR = 3
RUG = 28


@lru_cache(maxsize=1)
def _session(checkpoint: str) -> Any:
    ort = import_module("onnxruntime")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(checkpoint, options, providers=["CPUExecutionProvider"])


def room_labels(
    photo: Image.Image, depth_size: tuple[int, int], depth_checkpoint: str
) -> Any:
    configured = getenv("ROOM_LABEL_MODEL_FILE")
    if configured:
        path = Path(configured)
    else:
        directory = Path(depth_checkpoint).parent
        path = directory / "segformer-b5-ade.onnx"
        if not path.is_file():
            path = directory / "segformer-b0-ade.onnx"
        if not path.is_file():
            return None

    np = import_module("numpy")
    session = _session(str(path))
    model_input = session.get_inputs()[0]
    height, width = model_input.shape[-2:]
    # The B5 export has dynamic dimensions and was fine-tuned at 640 square.
    size = (
        (width, height)
        if isinstance(width, int) and isinstance(height, int)
        else (640, 640)
    )
    rgb = (
        np.asarray(photo.resize(size, Image.Resampling.BILINEAR), dtype=np.float32)
        / 255
    )
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    tensor = ((rgb - mean) / std).transpose(2, 0, 1)[None]
    logits = session.run(None, {model_input.name: tensor})[0][0]
    if logits.ndim != 3 or logits.shape[0] != 150:
        raise ValueError("Expected the 150 ADE20K class scores.")
    labels = Image.fromarray(logits.argmax(axis=0).astype(np.uint8))
    return np.asarray(labels.resize(depth_size, Image.Resampling.NEAREST))


def visible_wall_mask(labels: Any) -> str | None:
    wall = labels == WALL
    if not wall.any():
        return None
    mask = Image.fromarray(wall.astype("uint8"))
    mask.putpalette([0, 0, 0, 115, 153, 225])
    buffer = BytesIO()
    mask.save(buffer, "PNG", bits=1, transparency=0)
    return b64encode(buffer.getvalue()).decode("ascii")
