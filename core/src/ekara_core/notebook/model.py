"""In-memory notebook model."""

from __future__ import annotations

import secrets
from dataclasses import dataclass, field
from typing import Literal

CellKind = Literal["python", "markdown", "sql"]


class FormatError(ValueError):
    """Raised when a notebook file does not follow the format (message includes the line)."""


@dataclass
class Cell:
    id: str
    kind: CellKind
    source: str
    meta: dict[str, str] = field(default_factory=dict)


@dataclass
class Notebook:
    cells: list[Cell]
    preamble: str = ""
    # Ids the reader assigned because the file had none; the runner writes them back.
    generated_ids: set[str] = field(default_factory=set, compare=False, repr=False)

    def index(self, cell_id: str) -> int:
        for i, c in enumerate(self.cells):
            if c.id == cell_id:
                return i
        raise KeyError(cell_id)

    def cell(self, cell_id: str) -> Cell:
        return self.cells[self.index(cell_id)]


def new_cell_id(existing: set[str]) -> str:
    """Return `c` + 6 random hex characters that is not in `existing`."""
    while True:
        candidate = "c" + secrets.token_hex(3)
        if candidate not in existing:
            return candidate
