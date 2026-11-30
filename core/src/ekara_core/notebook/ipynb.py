"""Conversion between the in-memory notebook model and nbformat 4.5 `.ipynb`."""

from __future__ import annotations

import re
from collections.abc import Mapping

import nbformat

from ekara_core.notebook.model import Cell, Notebook, new_cell_id

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_RAW = "ipynb_kind"


def notebook_to_ipynb(
    nb: Notebook, outputs: Mapping[str, list[dict]] | None = None
) -> nbformat.NotebookNode:
    outputs = outputs or {}
    cells = []
    for c in nb.cells:
        meta = dict(c.meta)
        ekara: dict = {}
        if c.kind == "markdown":
            raw = meta.pop(_RAW, None) == "raw"
            new = nbformat.v4.new_raw_cell if raw else nbformat.v4.new_markdown_cell
            cell = new(c.source, id=c.id)
        else:
            if c.kind == "sql":
                ekara["kind"] = "sql"
            cell = nbformat.v4.new_code_cell(c.source, id=c.id)
            cell["outputs"] = [nbformat.from_dict(o) for o in outputs.get(c.id, [])]
        if meta:
            ekara["meta"] = meta
        if ekara:
            cell.metadata["ekara"] = ekara
        cells.append(cell)
    node = nbformat.v4.new_notebook(cells=cells)
    if nb.preamble:
        node.metadata["ekara"] = {"preamble": nb.preamble}
    return node


def ipynb_to_notebook(
    node: nbformat.NotebookNode,
) -> tuple[Notebook, dict[str, list[dict]]]:
    cells: list[Cell] = []
    outputs: dict[str, list[dict]] = {}
    used: set[str] = set()
    for raw_cell in node.cells:
        cid = raw_cell.get("id", "")
        if not _ID_RE.match(cid) or cid in used:
            cid = new_cell_id(used)
        used.add(cid)
        ekara = raw_cell.get("metadata", {}).get("ekara", {})
        meta = {str(k): str(v) for k, v in ekara.get("meta", {}).items()}
        source = raw_cell.source
        if raw_cell.cell_type == "code":
            kind = "sql" if ekara.get("kind") == "sql" else "python"
            if raw_cell.get("outputs"):
                outputs[cid] = [dict(o) for o in raw_cell.outputs]
        else:
            kind = "markdown"
            if raw_cell.cell_type == "raw":
                meta[_RAW] = "raw"
        cells.append(Cell(cid, kind, source, meta))
    preamble = node.get("metadata", {}).get("ekara", {}).get("preamble", "")
    return Notebook(cells, preamble), outputs
