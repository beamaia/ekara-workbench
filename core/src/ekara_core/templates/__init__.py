"""Bundled section templates (NB-14, design doc 15).

Each template is a percent-format notebook file in this folder. Its first cell is a
`##` heading, so inserting it creates a section. A first comment line
`# description: …`, before the first cell, describes it. Files are listed in name
order; the id is the name without its numeric prefix (`10-load-data.py` ->
`load-data`).
"""

from __future__ import annotations

import re
from functools import cache
from pathlib import Path
from typing import Any

from ekara_core.notebook.percent import parse_percent
from ekara_core.sections import heading

_DIR = Path(__file__).resolve().parent
_DESCRIPTION = re.compile(r"^#\s*description:\s*(.+)$", re.MULTILINE)


@cache
def list_templates() -> list[dict[str, Any]]:
    out = []
    for path in sorted(_DIR.glob("*.py")):
        if path.name.startswith("_"):
            continue
        nb = parse_percent(path.read_text(encoding="utf-8"))
        if not nb.cells:
            continue
        h = heading(nb.cells[0])
        m = _DESCRIPTION.search(nb.preamble)
        out.append({
            "id": re.sub(r"^\d+-", "", path.stem),
            "title": h[1] if h else path.stem,
            "description": m.group(1).strip() if m else "",
            "cells": [{"kind": c.kind, "source": c.source} for c in nb.cells],
        })
    return out
