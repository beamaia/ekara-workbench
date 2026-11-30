"""Load and save notebooks as percent-format `.py` or `.ipynb`, chosen by suffix."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import nbformat

from ekara_core._fsutil import atomic_write_text
from ekara_core.notebook.ipynb import ipynb_to_notebook, notebook_to_ipynb
from ekara_core.notebook.model import FormatError, Notebook
from ekara_core.notebook.percent import parse_percent, serialize_percent


def _suffix(path: Path) -> str:
    if path.suffix not in (".py", ".ipynb"):
        raise FormatError(f"unsupported notebook file type {path.suffix!r}: {path}")
    return path.suffix


def load_notebook(path: Path) -> Notebook:
    suffix = _suffix(path)
    text = path.read_text(encoding="utf-8")
    if suffix == ".py":
        return parse_percent(text)
    try:
        node = nbformat.reads(text, as_version=4)
        nbformat.validate(node)
    except Exception as err:  # nbformat raises assorted errors on malformed input
        raise FormatError(f"{path}: {err}") from err
    return ipynb_to_notebook(node)[0]


def save_notebook(
    nb: Notebook, path: Path, outputs: Mapping[str, list[dict]] | None = None
) -> None:
    """Write `nb` atomically. `outputs` (cell id -> outputs) are written into an
    `.ipynb`; a `.py` file has no outputs, so they are ignored there."""
    if _suffix(path) == ".py":
        text = serialize_percent(nb)
    else:
        text = nbformat.writes(notebook_to_ipynb(nb, outputs))
    atomic_write_text(path, text)
