"""Images for vision-capable models (CV-r1-06).

`cell_read_output` collects the images of an output (inline PNG/JPEG/GIF/WebP and
stored `image-ref` media), downscales each to at most 1568 px on the long side and
returns them as content blocks next to the text digest. Token cost is estimated as
width x height / 750, the rule Anthropic documents for images.
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
from pathlib import Path
from typing import Any

from ekara_core.kernel import IMAGE_REF_MIME

MAX_SIDE = 1568
MAX_IMAGES = 4
_INLINE = ("image/png", "image/jpeg", "image/gif", "image/webp")


def _downscale(data: bytes) -> tuple[bytes, str, int, int]:
    from PIL import Image

    with Image.open(io.BytesIO(data)) as im:
        im.load()
        w, h = im.size
        scale = min(1.0, MAX_SIDE / max(w, h))
        if scale < 1.0:
            im = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
        w, h = im.size
        buf = io.BytesIO()
        if im.mode in ("RGBA", "LA", "P"):
            im.save(buf, format="PNG", optimize=True)
            mime = "image/png"
        else:
            im.convert("RGB").save(buf, format="JPEG", quality=85)
            mime = "image/jpeg"
    return buf.getvalue(), mime, w, h


def _safe_downscale(data: bytes) -> tuple[bytes, str, int, int] | None:
    try:
        return _downscale(data)
    except Exception:  # noqa: BLE001 - an unreadable image is skipped, not fatal
        return None


def collect_images(outputs: list[dict[str, Any]], runs_dir: Path) -> tuple[list[dict], int]:
    """(image blocks, number of images left out) for a run's outputs."""
    raw: list[bytes] = []
    for out in outputs:
        data = out.get("data") or {}
        ref = data.get(IMAGE_REF_MIME)
        if isinstance(ref, dict) and ref.get("mime") != "image/svg+xml":
            parts = str(ref.get("url", "")).split("/")
            if len(parts) == 4 and parts[1] == "media":
                path = runs_dir / parts[2] / "media" / parts[3]
                if path.is_file():
                    raw.append(path.read_bytes())
            continue
        for mime in _INLINE:
            if isinstance(data.get(mime), str):
                try:
                    raw.append(base64.b64decode(data[mime]))
                except ValueError:
                    pass
                break
    blocks = []
    for data in raw[:MAX_IMAGES]:
        shrunk = _safe_downscale(data)
        if shrunk is None:
            continue
        small, mime, w, h = shrunk
        blocks.append({
            "type": "image",
            "source": {"type": "base64", "media_type": mime,
                       "data": base64.b64encode(small).decode()},
            "_meta": {"width": w, "height": h, "bytes": len(small),
                      "sha256": hashlib.sha256(small).hexdigest(),
                      "tokens": math.ceil(w * h / 750)},
        })
    return blocks, max(0, len(raw) - len(blocks))


def redact_images(payload: Any) -> Any:
    """Replace base64 image data in a logged request payload by a short placeholder
    (hash and size), so turn files stay small; the text stays exact."""
    if isinstance(payload, dict):
        if payload.get("type") == "base64" and isinstance(payload.get("data"), str) and len(payload["data"]) > 256:
            data = payload["data"]
            return {**payload, "data": f"<base64 image, {len(data) * 3 // 4} bytes, "
                                       f"sha256 {hashlib.sha256(base64.b64decode(data)).hexdigest()}>"}
        if isinstance(payload.get("url"), str) and payload["url"].startswith("data:image/"):
            url = payload["url"]
            return {**payload, "url": f"<data URL image, {len(url)} chars>"}
        return {k: redact_images(v) for k, v in payload.items()}
    if isinstance(payload, list):
        return [redact_images(v) for v in payload]
    return payload
