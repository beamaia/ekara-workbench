"""NotebookDocument: the in-memory notebook that the app and the agent edit.

Every mutation validates its input, bumps `revision` and marks the document dirty.
Saving is atomic and skipped when nothing changed. External edits are merged with a
three-way rule against the last saved version (see `merge_external`).
"""

from __future__ import annotations

import copy
import hashlib
import re
import threading
from pathlib import Path
from typing import Any

from ekara_core.errors import EkaraError, InvalidParams, not_found
from ekara_core.notebook.io import load_notebook, save_notebook
from ekara_core.notebook.model import Cell, FormatError, Notebook, new_cell_id
from ekara_core.notebook.percent import check_meta

KINDS = ("python", "markdown", "sql")
_CELL_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")  # the percent format's id rule


def cell_dict(cell: Cell) -> dict:
    return {"id": cell.id, "kind": cell.kind, "source": cell.source, "meta": dict(cell.meta)}


def _file_hash(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


class NotebookDocument:
    def __init__(self, abs_path: Path, rel: str) -> None:
        self.abs_path = abs_path
        self.rel = rel
        self.lock = threading.RLock()
        self.revision = 0
        self.dirty = False
        self.file_outputs: dict[str, list[dict]] = {}  # outputs stored in an .ipynb
        # .ipynb files are read-only (MLE-rc-01): Ekara never rewrites them.
        self.read_only = abs_path.suffix == ".ipynb"
        self.import_hint = Path(rel).with_suffix(".py").as_posix() if self.read_only else None
        self.notebook, self.base = self._read()
        self.saved_hash = _file_hash(abs_path)

    # ---- loading -------------------------------------------------------------------

    def _read(self) -> tuple[Notebook, Notebook]:
        if self.read_only:
            # One parse gives both the cells and their saved outputs, so ids match
            # even for cells the file stores without an id.
            import nbformat

            from ekara_core.notebook.ipynb import ipynb_to_notebook

            try:
                node = nbformat.reads(self.abs_path.read_text(encoding="utf-8"), as_version=4)
                nbformat.validate(node)
                nb, outputs = ipynb_to_notebook(node)
            except Exception as e:
                raise EkaraError("format_error", f"{self.rel}: {e}", path=self.rel) from e
            self.file_outputs = outputs
            nb.generated_ids.clear()
            return nb, copy.deepcopy(nb)
        try:
            nb = load_notebook(self.abs_path)
        except FormatError as e:
            raise EkaraError("format_error", str(e), path=self.rel) from e
        if nb.generated_ids:
            # Same rule as the runner: persist generated ids right away.
            nb.generated_ids.clear()
            save_notebook(nb, self.abs_path)
        return nb, copy.deepcopy(nb)

    def _check_writable(self) -> None:
        if self.read_only:
            raise EkaraError(
                "read_only",
                f"{self.rel} is read-only in Ekara: .ipynb files are never rewritten, so "
                f"their saved outputs and metadata stay intact. Import it as a .py with "
                f"notebook.import to edit it.",
                path=self.rel,
                import_hint=self.import_hint,
            )

    # ---- queries -------------------------------------------------------------------

    @property
    def cells(self) -> list[Cell]:
        return self.notebook.cells

    def cell(self, cell_id: str) -> Cell:
        try:
            return self.notebook.cell(cell_id)
        except KeyError:
            raise not_found("cell", cell_id) from None

    def snapshot(self) -> Notebook:
        with self.lock:
            return copy.deepcopy(self.notebook)

    def cell_dicts(self) -> list[dict]:
        with self.lock:
            return [cell_dict(c) for c in self.notebook.cells]

    # ---- mutations -----------------------------------------------------------------

    def _bump(self) -> int:
        self.revision += 1
        self.dirty = True
        return self.revision

    @staticmethod
    def _check_kind(kind: object) -> str:
        if kind not in KINDS:
            raise InvalidParams(f"kind must be one of {', '.join(KINDS)}")
        return kind  # type: ignore[return-value]

    @staticmethod
    def _check_source(source: object) -> str:
        if not isinstance(source, str):
            raise InvalidParams("source must be a string")
        return source.replace("\r\n", "\n").replace("\r", "\n")

    def insert_cell(
        self,
        after: str | None,
        kind: str,
        source: str,
        meta: dict[str, str] | None = None,
    ) -> Cell:
        self._check_writable()
        kind = self._check_kind(kind)
        source = self._check_source(source)
        meta = dict(meta or {})
        try:
            check_meta(meta, "new cell")
        except FormatError as e:
            raise InvalidParams(str(e)) from e
        with self.lock:
            ids = {c.id for c in self.notebook.cells}
            index = 0 if after is None else self.notebook.cells.index(self.cell(after)) + 1
            cell = Cell(id=new_cell_id(ids), kind=kind, source=source, meta=meta)  # type: ignore[arg-type]
            self.notebook.cells.insert(index, cell)
            self._bump()
            return cell

    def insert_many(
        self, after: str | None, cells: list[dict[str, Any]]
    ) -> list[Cell]:
        """Insert several cells in order after `after` (None: at the top), as one
        revision (one autosave, one undo step)."""
        self._check_writable()
        if not isinstance(cells, list) or not cells:
            raise InvalidParams("cells must be a non-empty list")
        if len(cells) > 500:
            raise InvalidParams("at most 500 cells at once")
        prepared = []
        for i, c in enumerate(cells):
            if not isinstance(c, dict):
                raise InvalidParams(f"cells[{i}] must be an object")
            kind = self._check_kind(c.get("kind"))
            source = self._check_source(c.get("source", ""))
            meta = c.get("meta") or {}
            if not isinstance(meta, dict):
                raise InvalidParams(f"cells[{i}].meta must be an object")
            try:
                check_meta(meta, f"cells[{i}]")
            except FormatError as e:
                raise InvalidParams(str(e)) from e
            prepared.append((kind, source, dict(meta)))
        with self.lock:
            ids = {c.id for c in self.notebook.cells}
            index = 0 if after is None else self.notebook.cells.index(self.cell(after)) + 1
            new_cells = []
            for kind, source, meta in prepared:
                cid = new_cell_id(ids)
                ids.add(cid)
                new_cells.append(Cell(id=cid, kind=kind, source=source, meta=meta))  # type: ignore[arg-type]
            self.notebook.cells[index:index] = new_cells
            self._bump()
            return new_cells

    def restore_cells(self, after: str | None, cells: list[dict[str, Any]]) -> list[Cell]:
        """Put deleted cells back with their own ids (the Undo of a delete), after
        `after` (None: at the top), as one revision. Kind, source and meta are taken as
        given, so an unchanged cell reads exactly as before: same id, same bytes in the
        file, and its last run (outputs, state) applies again. An id already in the
        notebook is a conflict and nothing is inserted."""
        self._check_writable()
        if not isinstance(cells, list) or not cells:
            raise InvalidParams("cells must be a non-empty list")
        if len(cells) > 500:
            raise InvalidParams("at most 500 cells at once")
        prepared: list[Cell] = []
        seen: set[str] = set()
        for i, c in enumerate(cells):
            if not isinstance(c, dict):
                raise InvalidParams(f"cells[{i}] must be an object")
            cid = c.get("id")
            if not isinstance(cid, str) or not _CELL_ID.fullmatch(cid):
                raise InvalidParams(f"cells[{i}].id must be the deleted cell's id")
            if cid in seen:
                raise InvalidParams(f"cells[{i}].id {cid!r} appears twice")
            seen.add(cid)
            kind = self._check_kind(c.get("kind"))
            source = self._check_source(c.get("source", ""))
            meta = {k: v for k, v in (c.get("meta") or {}).items() if k != "id"}
            if not all(isinstance(v, str) for v in meta.values()):
                raise InvalidParams(f"cells[{i}].meta values must be strings")
            try:
                check_meta({**meta, "id": cid}, f"cells[{i}]")
            except FormatError as e:
                raise InvalidParams(str(e)) from e
            prepared.append(Cell(id=cid, kind=kind, source=source, meta=meta))  # type: ignore[arg-type]
        with self.lock:
            taken = sorted(seen & {c.id for c in self.notebook.cells})
            if taken:
                raise EkaraError("conflict", f"cell id already in the notebook: {', '.join(taken)}")
            index = 0 if after is None else self.notebook.cells.index(self.cell(after)) + 1
            self.notebook.cells[index:index] = prepared
            self._bump()
            return prepared

    def move_block(self, cell_ids: list[str], after: str | None) -> int:
        """Move a contiguous block of cells after cell `after` (None: to the top), as
        one revision. `after` may not be inside the block."""
        self._check_writable()
        with self.lock:
            block = set(cell_ids)
            if after is not None:
                self.cell(after)
                if after in block:
                    raise InvalidParams("cannot move a section into itself")
            moving = [c for c in self.notebook.cells if c.id in block]
            rest = [c for c in self.notebook.cells if c.id not in block]
            index = 0 if after is None else [c.id for c in rest].index(after) + 1
            self.notebook.cells = rest[:index] + moving + rest[index:]
            return self._bump()

    def delete_block(self, cell_ids: list[str]) -> tuple[int, list[Cell]]:
        """Delete cells as one revision; returns the revision and the deleted cells."""
        self._check_writable()
        with self.lock:
            block = set(cell_ids)
            deleted = [c for c in self.notebook.cells if c.id in block]
            self.notebook.cells = [c for c in self.notebook.cells if c.id not in block]
            return self._bump(), deleted

    def update_cell(
        self,
        cell_id: str,
        source: str | None = None,
        kind: str | None = None,
        meta: dict[str, str | None] | None = None,
    ) -> int:
        """Change a cell. `meta` sets keys (a `None` value deletes the key), validated
        with the notebook format's rules; `id` cannot be set this way."""
        self._check_writable()
        new_meta = None
        with self.lock:
            cell = self.cell(cell_id)
            if meta is not None:
                if not isinstance(meta, dict):
                    raise InvalidParams("meta must be an object")
                new_meta = dict(cell.meta)
                for k, v in meta.items():
                    if k == "id":
                        raise InvalidParams("the cell id cannot be changed through meta")
                    if v is None:
                        new_meta.pop(k, None)
                    elif isinstance(v, str):
                        new_meta[k] = v
                    else:
                        raise InvalidParams(f"meta {k!r} must be a string or null")
                try:
                    check_meta(new_meta, f"cell {cell_id!r}")
                except FormatError as e:
                    raise InvalidParams(str(e)) from e
                if (kind or cell.kind) == "sql" and "as" in new_meta:
                    from ekara_core.sql import sql_result_name

                    try:
                        sql_result_name(Cell(cell.id, "sql", "", new_meta))
                    except FormatError as e:
                        raise InvalidParams(str(e)) from e
            if source is not None:
                cell.source = self._check_source(source)
            if kind is not None:
                cell.kind = self._check_kind(kind)  # type: ignore[assignment]
            if new_meta is not None:
                cell.meta = new_meta
            return self._bump()

    def set_meta(self, cell_id: str, key: str, value: str | None) -> int:
        self._check_writable()
        with self.lock:
            cell = self.cell(cell_id)
            new = dict(cell.meta)
            if value is None:
                new.pop(key, None)
            else:
                new[key] = value
            try:
                check_meta(new, f"cell {cell_id!r}")
            except FormatError as e:
                raise InvalidParams(str(e)) from e
            cell.meta = new
            return self._bump()

    def delete_cell(self, cell_id: str) -> int:
        self._check_writable()
        with self.lock:
            self.notebook.cells.remove(self.cell(cell_id))
            return self._bump()

    def move_cell(self, cell_id: str, index: int) -> int:
        self._check_writable()
        if not isinstance(index, int) or isinstance(index, bool):
            raise InvalidParams("index must be an integer")
        with self.lock:
            cell = self.cell(cell_id)
            cells = self.notebook.cells
            if not 0 <= index < len(cells):
                raise InvalidParams(f"index out of range 0..{len(cells) - 1}")
            cells.remove(cell)
            cells.insert(index, cell)
            return self._bump()

    # ---- saving --------------------------------------------------------------------

    def save(
        self, force: bool = False, outputs: dict[str, list[dict]] | None = None
    ) -> bool:
        """Write the notebook atomically if it changed. Returns True if written.
        A read-only `.ipynb` is never written."""
        with self.lock:
            if self.read_only:
                return False
            if not self.dirty and not force:
                return False
            merged = {**self.file_outputs, **(outputs or {})}
            try:
                save_notebook(self.notebook, self.abs_path, merged)
            except FormatError as e:
                raise EkaraError("format_error", str(e), path=self.rel) from e
            self.saved_hash = _file_hash(self.abs_path)
            self.base = copy.deepcopy(self.notebook)
            self.file_outputs = merged if self.abs_path.suffix == ".ipynb" else {}
            self.dirty = False
            return True

    def file_changed_externally(self) -> bool:
        h = _file_hash(self.abs_path)
        return h is not None and h != self.saved_hash

    def merge_external(self) -> list[str] | None:
        """Reload after an external edit. Returns the ids of cells changed on both
        sides (the external version wins for those), or None if the file is
        unchanged or unreadable.

        Rule per cell: an unsaved local edit is kept when the external file did not
        touch that cell; otherwise the external version is taken. Cells added locally
        and not yet saved are kept, after their previous neighbour.
        """
        with self.lock:
            if not self.file_changed_externally():
                return None
            if self.read_only:  # nothing local to keep: take the file as it is
                try:
                    self.notebook, self.base = self._read()
                except EkaraError:
                    return None
                self.saved_hash = _file_hash(self.abs_path)
                self.revision += 1
                return []
            try:
                remote = load_notebook(self.abs_path)
            except (FormatError, OSError):
                return None
            base = {c.id: c for c in self.base.cells}
            local = {c.id: c for c in self.notebook.cells}
            conflicts: list[str] = []
            merged: list[Cell] = []
            for rc in remote.cells:
                bc, lc = base.get(rc.id), local.get(rc.id)
                if bc is not None and lc is not None and _same(rc, bc) and not _same(lc, bc):
                    merged.append(copy.deepcopy(lc))
                    continue
                if bc is not None and lc is not None and not _same(lc, bc) and not _same(rc, bc):
                    conflicts.append(rc.id)
                merged.append(rc)
            remote_ids = {c.id for c in remote.cells}
            if self.dirty:
                order = [c.id for c in self.notebook.cells]
                for i, cid in enumerate(order):
                    if cid in base or cid in remote_ids:
                        continue
                    prev = next(
                        (order[j] for j in range(i - 1, -1, -1)
                         if order[j] in {c.id for c in merged}),
                        None,
                    )
                    pos = 0 if prev is None else [c.id for c in merged].index(prev) + 1
                    merged.insert(pos, copy.deepcopy(local[cid]))
            had_local = self.dirty and any(
                not (c.id in base and _same(c, base[c.id])) for c in self.notebook.cells
            )
            self.notebook = Notebook(cells=merged, preamble=remote.preamble)
            self.base = copy.deepcopy(remote)
            self.saved_hash = _file_hash(self.abs_path)
            self.revision += 1
            self.dirty = had_local and [cell_dict(c) for c in merged] != [
                cell_dict(c) for c in remote.cells
            ]
            return conflicts


def _same(a: Cell, b: Cell) -> bool:
    return a.kind == b.kind and a.source == b.source and a.meta == b.meta
