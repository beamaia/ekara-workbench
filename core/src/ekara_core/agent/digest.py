"""Output digests (CX-02): what the agent sees of an output, and nothing more.

- A table becomes its name, shape, schema and 20 sample rows.
- A chart becomes its mark, encoding and up to 50 data rows.
- An error becomes ename, evalue and the last traceback frame.
- Text is kept up to 2,000 characters (head and tail).
- Row-count strips and profiles are passed through.
"""

from __future__ import annotations

import re
from typing import Any

from ekara_core.kernel import IMAGE_REF_MIME
from ekara_core.kernel_ext import PROFILE_MIME, ROWCOUNT_MIME, TABLE_MIME, VEGA_MIME

TEXT_LIMIT = 2000
SAMPLE_ROWS = 20
CHART_ROWS = 50
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def _clip(text: str, limit: int = TEXT_LIMIT) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return text[:half] + f"\n… [{len(text) - limit} characters omitted] …\n" + text[-half:]


def digest_outputs(outputs: list[dict[str, Any]]) -> dict[str, Any]:
    text_parts: list[str] = []
    digest: dict[str, Any] = {}
    for out in outputs:
        kind = out.get("output_type")
        if kind == "stream":
            text_parts.append(out.get("text", ""))
        elif kind == "error":
            tb = [_ANSI.sub("", line) for line in out.get("traceback", [])]
            digest["error"] = {
                "ename": out.get("ename"),
                "evalue": out.get("evalue"),
                "last_frame": tb[-2] if len(tb) >= 2 else (tb[-1] if tb else ""),
            }
        else:
            data = out.get("data", {})
            if TABLE_MIME in data:
                t = data[TABLE_MIME]
                digest["table"] = {
                    "name": t.get("name"),
                    "shape": t.get("shape"),
                    "columns": t.get("columns"),
                    "rows": t.get("rows", [])[:SAMPLE_ROWS],
                    "sample_rows": min(len(t.get("rows", [])), SAMPLE_ROWS),
                }
            elif VEGA_MIME in data:
                spec = data[VEGA_MIME]
                values = spec.get("data", {}).get("values", [])
                digest["chart"] = {
                    "mark": spec.get("mark"),
                    "encoding": spec.get("encoding"),
                    "rows": len(values),
                    "values": values[:CHART_ROWS],
                }
            elif ROWCOUNT_MIME in data:
                digest["rowcount"] = data[ROWCOUNT_MIME]
            elif PROFILE_MIME in data:
                prof = dict(data[PROFILE_MIME])
                prof["columns"] = [
                    {k: v for k, v in c.items() if k != "histogram"} for c in prof.get("columns", [])
                ]
                digest["profile"] = prof
            elif IMAGE_REF_MIME in data or any(k.startswith("image/") for k in data):
                ref = data.get(IMAGE_REF_MIME) or {}
                digest.setdefault("images", 0)
                digest["images"] += 1
                digest.setdefault("image_sizes", []).append(
                    [ref.get("width"), ref.get("height")] if ref else None)
            elif "text/plain" in data:
                text_parts.append(str(data["text/plain"]) + "\n")
    if text_parts:
        digest["text"] = _clip("".join(text_parts))
    return digest


def short_digest(outputs: list[dict[str, Any]], limit: int = 600) -> str:
    """A one-paragraph summary for notebook_read."""
    d = digest_outputs(outputs)
    parts = []
    if "table" in d:
        t = d["table"]
        parts.append(f"table {t.get('name') or ''} shape={t.get('shape')}")
    if "chart" in d:
        parts.append(f"chart ({d['chart']['rows']} rows)")
    if "rowcount" in d:
        rc = d["rowcount"]
        parts.append("rows " + ", ".join(f"{i['name']} {i['rows']}" for i in rc["inputs"])
                     + " -> " + ", ".join(f"{o['name']} {o['rows']}" for o in rc["outputs"]))
    if "error" in d:
        parts.append(f"error {d['error']['ename']}: {d['error']['evalue']}")
    if "text" in d:
        parts.append("text: " + d["text"][:limit])
    return "; ".join(parts)[:limit]
