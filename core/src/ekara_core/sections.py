"""Notebook sections (NB-13, design doc 15): derived from headings, never stored.

A section starts at a markdown cell whose first non-blank line is an ATX heading
(`#` to `###`) and runs until the next heading cell of the same or a higher level, or
the end of the notebook. Cells before the first heading form the implicit "preamble"
section (no header; level 0). Sections nest: a `##` inside a `#` is a child.
"""

from __future__ import annotations

import re
from typing import Any

from ekara_core.notebook.model import Cell, Notebook

PREAMBLE = "preamble"
_HEADING = re.compile(r"^(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$")
_STATE_KEYS = ("ok", "stale", "error", "never_run", "running")
# CellState -> the summary bucket it counts in
_BUCKET = {"ok": "ok", "stale": "stale", "error": "error", "interrupted": "error",
           "dead": "error", "never_run": "never_run", "running": "running",
           "queued": "running"}


def heading(cell: Cell) -> tuple[int, str] | None:
    """(level, title) when the cell is a heading cell, else None."""
    if cell.kind != "markdown":
        return None
    for line in cell.source.splitlines():
        if line.strip():
            m = _HEADING.match(line.strip())
            if not m:
                return None
            return len(m.group(1)), m.group(2).strip()
    return None


def derive_sections(nb: Notebook, states: dict[str, str] | None = None) -> list[dict[str, Any]]:
    """The notebook's sections as a flat list in document order; nesting is given by
    `children`. `states` (cell id -> CellState) fills each section's state counts."""
    states = states or {}
    sections: list[dict[str, Any]] = []
    stack: list[dict[str, Any]] = []
    preamble: dict[str, Any] | None = None

    def new(sid: str, title: str, level: int) -> dict[str, Any]:
        return {"id": sid, "title": title, "level": level, "cell_ids": [],
                "own_cell_ids": [], "children": [],
                "states": dict.fromkeys(_STATE_KEYS, 0)}

    for cell in nb.cells:
        h = heading(cell)
        if h is not None:
            level, title = h
            while stack and stack[-1]["level"] >= level:
                stack.pop()
            sec = new(cell.id, title, level)
            if stack:
                stack[-1]["children"].append(sec["id"])
            sections.append(sec)
            stack.append(sec)
        owners = stack
        if not stack:
            if preamble is None:
                preamble = new(PREAMBLE, "", 0)
                sections.insert(0, preamble)
            owners = [preamble]
        owners[-1]["own_cell_ids"].append(cell.id)
        bucket = _BUCKET.get(states.get(cell.id, "")) if cell.kind != "markdown" else None
        for sec in owners:
            sec["cell_ids"].append(cell.id)
            if bucket:
                sec["states"][bucket] += 1
    return sections


def find_section(nb: Notebook, section_id: str) -> dict[str, Any] | None:
    for sec in derive_sections(nb):
        if sec["id"] == section_id:
            return sec
    return None
