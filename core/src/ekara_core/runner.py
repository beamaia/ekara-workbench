"""Notebook runner: executes cells in a kernel and tracks which ones are stale."""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from ekara_core.graph import build_graph, code_hash, forward_uses, input_hashes
from ekara_core.kernel import ErrorInfo, ExecResult, KernelSession
from ekara_core.notebook.io import load_notebook, save_notebook
from ekara_core.notebook.model import Cell, FormatError, Notebook
from ekara_core.sql import sql_to_python
from ekara_core.store import OutputStore, RunLog, RunRecord

CellState = Literal["never_run", "ok", "error", "stale", "interrupted", "dead"]
OnResult = Callable[[str, ExecResult], None]
# Called with (cell_id, run_id) right before a cell starts executing.
OnStart = Callable[[str, str], None]


class NotebookRunner:
    def __init__(
        self, path: Path, kernel: KernelSession, project_dir: Path | None = None
    ):
        self.path = Path(path)
        self.kernel = kernel
        self.project_dir = Path(project_dir) if project_dir else self.path.parent
        state_dir = self.project_dir / ".ekara"
        self.store = OutputStore(state_dir / "outputs")
        self.log = RunLog(state_dir / "runlog.jsonl")
        # Run-log key: two notebooks in one project may share cell ids.
        try:
            rel = os.path.relpath(self.path.resolve(), self.project_dir.resolve())
        except ValueError:  # Windows: notebook on another drive
            rel = str(self.path.resolve())
        self.notebook_key = Path(rel).as_posix()
        self.assigned_ids = 0
        self.last_record: RunRecord | None = None  # record of the latest run_cell
        self.notebook: Notebook = self._load()

    def _load(self) -> Notebook:
        """Load the notebook. Ids assigned to id-less cells of a `.py` file are written
        back at once (atomically), so they stay the same on the next load; the count is
        kept in `assigned_ids`.

        Known limitation: `.ipynb` files are never written back, so a cell without a
        valid id there gets a new id on every load.
        """
        nb = load_notebook(self.path)
        self.assigned_ids = 0
        if self.path.suffix == ".py" and nb.generated_ids:
            save_notebook(nb, self.path)
            self.assigned_ids = len(nb.generated_ids)
            nb.generated_ids.clear()
        return nb

    def reload(self) -> None:
        self.notebook = self._load()

    def run_cell(
        self,
        cell_id: str,
        timeout: float | None = None,
        *,
        run_id: str | None = None,
        actor: dict | None = None,
    ) -> ExecResult:
        """Execute one cell, cache its outputs and append a run record (also kept in
        `last_record`). `run_id` defaults to a fresh uuid; `actor` is recorded as is."""
        cell = self.notebook.cell(cell_id)
        if cell.kind == "markdown":
            raise ValueError(f"cannot run markdown cell {cell_id!r}")
        nb = self.notebook
        hashes = input_hashes(nb, build_graph(nb))
        started_at = datetime.now(UTC).isoformat(timespec="microseconds")
        try:
            code = sql_to_python(cell) if cell.kind == "sql" else cell.source
        except FormatError as e:
            result = ExecResult(
                status="error",
                outputs=[
                    {
                        "output_type": "error",
                        "ename": "FormatError",
                        "evalue": str(e),
                        "traceback": [],
                    }
                ],
                duration_s=0.0,
                error=ErrorInfo("FormatError", str(e), []),
            )
        else:
            result = self.kernel.execute(code, timeout=timeout)
        self.store.save(cell_id, hashes[cell_id], result.outputs)
        self.last_record = RunRecord(
            run_id=run_id or uuid.uuid4().hex,
            cell_id=cell_id,
            session_id=self.kernel.session_id,
            author=cell.meta.get("author", "user"),
            code_hash=code_hash(cell),
            input_hash=hashes[cell_id],
            started_at=started_at,
            duration_s=result.duration_s,
            status=result.status,
            error_name=result.error.ename if result.error else None,
            notebook=self.notebook_key,
            actor=actor,
        )
        self.log.append(self.last_record)
        return result

    def _run_cells(
        self,
        cells: list[Cell],
        stop_on_error: bool = True,
        timeout: float | None = None,
        on_result: OnResult | None = None,
        on_start: OnStart | None = None,
        actor: dict | Callable[[str], dict] | None = None,
        should_stop: Callable[[], bool] | None = None,
    ) -> list[tuple[str, ExecResult]]:
        results: list[tuple[str, ExecResult]] = []
        for cell in cells:
            if cell.kind == "markdown":
                continue
            if should_stop is not None and should_stop():
                break
            run_id = uuid.uuid4().hex
            if on_start is not None:
                on_start(cell.id, run_id)
            cell_actor = actor(cell.id) if callable(actor) else actor
            result = self.run_cell(cell.id, timeout=timeout, run_id=run_id, actor=cell_actor)
            results.append((cell.id, result))
            if on_result is not None:
                on_result(cell.id, result)
            if stop_on_error and result.status != "ok":
                break
        return results

    def run_all(
        self,
        stop_on_error: bool = True,
        timeout: float | None = None,
        on_result: OnResult | None = None,
        **hooks,
    ) -> list[tuple[str, ExecResult]]:
        """Run every code cell in order. `on_result(cell_id, result)` is called right
        after each cell finishes; `on_start(cell_id, run_id)` right before it starts.
        `actor` is recorded on each run; `should_stop()` is checked before each cell."""
        return self._run_cells(
            list(self.notebook.cells), stop_on_error, timeout, on_result, **hooks
        )

    def run_cells(
        self,
        cell_ids: list[str],
        stop_on_error: bool = True,
        timeout: float | None = None,
        on_result: OnResult | None = None,
        **hooks,
    ) -> list[tuple[str, ExecResult]]:
        """Run the given cells in notebook order (same hooks as `run_all`)."""
        wanted = set(cell_ids)
        cells = [c for c in self.notebook.cells if c.id in wanted]
        return self._run_cells(cells, stop_on_error, timeout, on_result, **hooks)

    def run_above(
        self,
        cell_id: str,
        stop_on_error: bool = True,
        timeout: float | None = None,
        on_result: OnResult | None = None,
        **hooks,
    ) -> list[tuple[str, ExecResult]]:
        """Run the code cells before `cell_id`."""
        i = self.notebook.index(cell_id)
        return self._run_cells(
            self.notebook.cells[:i], stop_on_error, timeout, on_result, **hooks
        )

    def run_below(
        self,
        cell_id: str,
        stop_on_error: bool = True,
        timeout: float | None = None,
        on_result: OnResult | None = None,
        **hooks,
    ) -> list[tuple[str, ExecResult]]:
        """Run `cell_id` and every code cell after it."""
        i = self.notebook.index(cell_id)
        return self._run_cells(
            self.notebook.cells[i:], stop_on_error, timeout, on_result, **hooks
        )

    def cell_states(self) -> dict[str, CellState]:
        return compute_cell_states(
            self.notebook, self.log, self.kernel.session_id, self.notebook_key
        )

    def interrupt(self) -> None:
        self.kernel.interrupt()

    def restart(self) -> None:
        self.kernel.restart()


def compute_cell_states(
    nb: Notebook, log: RunLog, session_id: str, notebook_key: str
) -> dict[str, CellState]:
    """State of every code cell of `nb` from the run log of one kernel session."""
    graph = build_graph(nb)
    hashes = input_hashes(nb, graph)
    forward = forward_uses(nb)
    sid = session_id
    code_ids = {c.id for c in nb.cells if c.kind != "markdown"}
    states: dict[str, CellState] = {}
    for cell in nb.cells:
        if cell.id not in code_ids:
            continue
        rec = log.last_for(cell.id, sid, notebook_key)
        if rec is None:
            states[cell.id] = "never_run"
            continue
        if rec.status != "ok":
            states[cell.id] = {"interrupted": "interrupted", "died": "dead"}.get(rec.status, "error")
            continue
        stale = rec.input_hash != hashes[cell.id]
        # A name defined further down: stale once its defining cell ran after this one.
        for _name, def_id, _j in forward.get(cell.id, ()):
            def_rec = log.last_for(def_id, sid, notebook_key)
            if def_rec is not None and def_rec.started_at > rec.started_at:
                stale = True
        if not stale:
            for up in graph.upstream_direct[cell.id] & code_ids:
                up_rec = log.last_for(up, sid, notebook_key)
                if (
                    states[up] != "ok"
                    or up_rec is None
                    or up_rec.started_at > rec.started_at
                ):
                    stale = True
                    break
        states[cell.id] = "stale" if stale else "ok"
    return states
