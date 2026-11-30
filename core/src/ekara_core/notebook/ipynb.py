"""Conversion between the in-memory notebook model and nbformat 4.5 `.ipynb`.

Cell metadata other than `ekara`, and markdown `attachments`, are carried through
`Cell.meta["ipynb"]` as one compact JSON string. `execution_count` and notebook-level
metadata are NOT preserved: export always writes a Python 3 kernelspec and
language_info.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping

import nbformat

from ekara_core.notebook.model import Cell, FormatError, Notebook, new_cell_id
from ekara_core.notebook.percent import check_meta, check_preamble

_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
_RAW = "ipynb_kind"
_PASS = "ipynb"


def _dumps(value: object) -> str:
    return json.dumps(value, separators=(",", ":"), sort_keys=True)


def _decode_passthrough(raw: str | None, cell_id: str) -> dict:
    if raw is None:
        return {}
    try:
        data = json.loads(raw)
    except ValueError as err:
        raise FormatError(f"cell {cell_id}: invalid ipynb metadata: {err}") from err
    if not isinstance(data, dict):
        raise FormatError(f"cell {cell_id}: invalid ipynb metadata: expected an object")
    return data


def notebook_to_ipynb(
    nb: Notebook, outputs: Mapping[str, list[dict]] | None = None
) -> nbformat.NotebookNode:
    outputs = outputs or {}
    cells = []
    for c in nb.cells:
        meta = dict(c.meta)
        ekara: dict = {}
        passthrough = _decode_passthrough(meta.pop(_PASS, None), c.id)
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
        cell.metadata.update(passthrough.get("metadata", {}))
        if c.kind == "markdown" and passthrough.get("attachments"):
            cell["attachments"] = passthrough["attachments"]
        if ekara:
            cell.metadata["ekara"] = ekara
        cells.append(cell)
    node = nbformat.v4.new_notebook(cells=cells)
    node.metadata["kernelspec"] = {
        "name": "python3",
        "display_name": "Python 3",
        "language": "python",
    }
    node.metadata["language_info"] = {"name": "python"}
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
        if not isinstance(cid, str) or not _ID_RE.fullmatch(cid) or cid in used:
            cid = new_cell_id(used)
        used.add(cid)
        ekara = raw_cell.get("metadata", {}).get("ekara", {})
        meta = {
            str(k): v if isinstance(v, str) else json.dumps(v)
            for k, v in ekara.get("meta", {}).items()
        }
        extra: dict = {}
        other = {k: v for k, v in raw_cell.get("metadata", {}).items() if k != "ekara"}
        if other:
            extra["metadata"] = other
        if raw_cell.get("attachments"):
            extra["attachments"] = raw_cell["attachments"]
        if extra:
            meta[_PASS] = _dumps(extra)
        source = raw_cell.source
        if raw_cell.cell_type == "code":
            kind = "sql" if ekara.get("kind") == "sql" else "python"
            if raw_cell.get("outputs"):
                outputs[cid] = [dict(o) for o in raw_cell.outputs]
        else:
            kind = "markdown"
            if raw_cell.cell_type == "raw":
                meta[_RAW] = "raw"
        check_meta(meta, f"cell {cid}")
        cells.append(Cell(cid, kind, source, meta))
    preamble = node.get("metadata", {}).get("ekara", {}).get("preamble", "")
    check_preamble(preamble)
    return Notebook(cells, preamble), outputs
