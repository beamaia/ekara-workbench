"""One executor thread per kernel, with a job queue (architecture doc, "Concurrency").

Every kernel call (start, execute, restart, shutdown) happens on the executor thread.
`interrupt()` is the only call that is safe from another thread. A person clicking
Run and the agent's `run_cells` tool share the same queue, so they never race.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ekara_core.graph import build_graph, defined_names, used_names
from ekara_core.kernel import ExecResult, KernelSession
from ekara_core.notebook.model import FormatError
from ekara_core.project.runs import summary
from ekara_core.runner import NotebookRunner, compute_cell_states
from ekara_core.sql import sql_to_python

if TYPE_CHECKING:
    from ekara_core.project.service import ProjectService

log = logging.getLogger(__name__)

USER = {"kind": "user"}


@dataclass
class Job:
    kind: str  # "cells" | "call" | "restart" | "start"
    job_id: str = field(default_factory=lambda: "j-" + uuid.uuid4().hex[:12])
    cell_ids: list[str] = field(default_factory=list)
    actor: dict = field(default_factory=lambda: dict(USER))
    turn_id: str | None = None
    fn: Callable[[KernelSession], Any] | None = None
    done: threading.Event = field(default_factory=threading.Event)
    cancelled: bool = False
    runs: list[dict] = field(default_factory=list)  # run metas, in order
    value: Any = None
    error: BaseException | None = None
    on_done: list[Callable[[Job], None]] = field(default_factory=list)

    def wait(self, timeout: float | None = None) -> bool:
        return self.done.wait(timeout)


class KernelExecutor:
    def __init__(self, service: ProjectService, rel: str) -> None:
        self.service = service
        self.rel = rel
        self.doc = service.document(rel)
        self.kernel = KernelSession(cwd=service.root, env=None)
        self.runner: NotebookRunner | None = None
        self.status = "starting"
        self.transient: dict[str, str] = {}  # cell id -> "queued" | "running"
        self.scratch_session = ""
        self._jobs: deque[Job] = deque()
        self._cond = threading.Condition()
        self._current: Job | None = None
        self._stop_current = False
        self._closed = False
        self._thread = threading.Thread(
            target=self._loop, name=f"ekara-kernel-{rel}", daemon=True
        )
        self._jobs.append(Job(kind="start"))
        self._thread.start()

    # ---- public API (any thread) -----------------------------------------------------

    def submit_cells(
        self,
        cell_ids: list[str] | None,
        actor: dict | None = None,
        turn_id: str | None = None,
        on_done: Callable[[Job], None] | None = None,
    ) -> Job:
        """Queue cells (None = every code cell, i.e. run all) in notebook order.
        `on_done(job)` is called once the job finished or was cancelled."""
        with self.doc.lock:
            cells = self.doc.cells
            if cell_ids is None:
                ids = [c.id for c in cells if c.kind != "markdown"]
            else:
                for cid in cell_ids:
                    self.doc.cell(cid)  # raises not_found
                wanted = set(cell_ids)
                ids = [c.id for c in cells if c.id in wanted and c.kind != "markdown"]
        job = Job(kind="cells", cell_ids=ids, actor=actor or dict(USER), turn_id=turn_id)
        if on_done is not None:
            job.on_done.append(on_done)
        with self._cond:
            for cid in ids:
                self.transient[cid] = "queued"
            self._jobs.append(job)
            self._cond.notify_all()
        for cid in ids:
            self._emit("cell.queued", {"path": self.rel, "id": cid})
        self.emit_states()
        return job

    def call(self, fn: Callable[[KernelSession], Any], timeout: float = 120.0) -> Any:
        """Run `fn(kernel)` on the executor thread and return its value."""
        job = Job(kind="call", fn=fn)
        with self._cond:
            if self._closed:
                raise RuntimeError("executor is closed")
            self._jobs.append(job)
            self._cond.notify_all()
        if not job.wait(timeout):
            raise TimeoutError("kernel call timed out")
        if job.error is not None:
            raise job.error
        return job.value

    def interrupt(self) -> None:
        """Stop the running cell and drop every queued cell job."""
        self._cancel_pending()
        with self._cond:
            busy = self._current is not None and self._current.kind == "cells"
            if busy:
                self._stop_current = True
        if busy:
            self.kernel.interrupt()
        self.emit_states()

    def restart(self, wait: float | None = 90.0) -> Job:
        self._cancel_pending()
        job = Job(kind="restart")
        with self._cond:
            if self._current is not None and self._current.kind == "cells":
                self._stop_current = True
                self.kernel.interrupt()
            self._jobs.appendleft(job)
            self._cond.notify_all()
        if wait:
            job.wait(wait)
        return job

    def shutdown(self, timeout: float = 15.0) -> None:
        self._cancel_pending()
        with self._cond:
            self._closed = True
            if self._current is not None and self._current.kind == "cells":
                self._stop_current = True
                self.kernel.interrupt()
            self._jobs.append(Job(kind="stop"))
            self._cond.notify_all()
        self._thread.join(timeout)
        if self._thread.is_alive():  # stuck cell: kill the kernel from here
            try:
                km = self.kernel._km
                if km is not None:
                    km.shutdown_kernel(now=True)
            except Exception:
                log.exception("forced kernel shutdown failed")

    def states(self) -> dict[str, str]:
        nb = self.doc.snapshot()
        log_ = self.service.runlog
        states: dict[str, str] = dict(
            compute_cell_states(nb, log_, self.kernel.session_id, self.rel)
        )
        with self._cond:
            for cid, st in self.transient.items():
                if cid in states:
                    states[cid] = st
        return states

    def emit_states(self) -> None:
        try:
            states = self.states()
        except Exception:
            log.exception("computing cell states failed")
            return
        self._emit("cell.states", {"path": self.rel, "states": states})

    # ---- internals -------------------------------------------------------------------

    def _emit(self, method: str, params: dict) -> None:
        self.service.bus.emit(method, params)

    def _set_status(self, status: str) -> None:
        self.status = status
        self._emit("kernel.status", {"path": self.rel, "status": status})

    def _cancel_pending(self) -> None:
        with self._cond:
            keep: deque[Job] = deque()
            dropped: list[Job] = []
            for job in self._jobs:
                if job.kind == "cells":
                    dropped.append(job)
                else:
                    keep.append(job)
            self._jobs = keep
            for job in dropped:
                job.cancelled = True
                for cid in job.cell_ids:
                    if self.transient.get(cid) == "queued":
                        self.transient.pop(cid, None)
        for job in dropped:
            self._finish(job)

    def _finish(self, job: Job) -> None:
        job.done.set()
        for cb in job.on_done:
            try:
                cb(job)
            except Exception:
                log.exception("job callback failed")

    def _loop(self) -> None:
        while True:
            with self._cond:
                while not self._jobs:
                    self._cond.wait()
                job = self._jobs.popleft()
                self._current = job
                self._stop_current = False
            self.kernel.clear_interrupt()
            if job.kind == "stop":
                self._shutdown_kernel()
                with self._cond:
                    self._current = None
                job.done.set()
                return
            try:
                if job.kind == "start":
                    self._start_kernel()
                elif job.kind == "restart":
                    self._restart_kernel()
                elif job.kind == "call":
                    self._ensure_alive()
                    assert job.fn is not None
                    job.value = job.fn(self.kernel)
                elif job.kind == "cells":
                    self._run_job(job)
            except BaseException as e:
                job.error = e
                log.exception("job %s failed", job.kind)
            finally:
                with self._cond:
                    self._current = None
                    for cid in job.cell_ids:
                        # Leftovers from a stopped or failed job.
                        if self.transient.get(cid) in ("queued", "running") and not any(
                            cid in j.cell_ids for j in self._jobs
                        ):
                            self.transient.pop(cid, None)
                self._finish(job)
                if job.kind in ("cells", "restart", "start"):
                    self.emit_states()

    # kernel lifecycle -----------------------------------------------------------------

    def _start_kernel(self) -> None:
        self._set_status("starting")
        self.scratch_session = uuid.uuid4().hex[:12]
        self.kernel.env = self.service.kernel_env(self.scratch_session)
        try:
            self.kernel.start()
        except Exception:
            self._set_status("dead")
            raise
        self.runner = NotebookRunner(self.doc.abs_path, self.kernel, self.service.root)
        self.runner.log = self.service.runlog
        self._load_extension()
        self._set_status("idle")

    def _restart_kernel(self) -> None:
        self._set_status("starting")
        self.kernel.shutdown()
        self._start_kernel()

    def _shutdown_kernel(self) -> None:
        try:
            self.kernel.shutdown()
        finally:
            self._set_status("dead")

    def _ensure_alive(self) -> None:
        if not self.kernel.is_alive():
            self._restart_kernel()

    def _load_extension(self) -> None:
        code = self.service.kernel_ext_loader()
        if not code:
            return
        r = self.kernel.execute(code, timeout=60, silent=True)
        if r.status != "ok":
            log.warning("kernel extension failed to load: %s", r.error)
        self.ext_loaded = r.status == "ok"

    # running cells --------------------------------------------------------------------

    def _run_job(self, job: Job) -> None:
        self._ensure_alive()
        assert self.runner is not None
        runner = self.runner
        nb = self.doc.snapshot()
        runner.notebook = nb
        cells = {c.id: c for c in nb.cells}
        ids = [cid for cid in job.cell_ids if cid in cells]
        graph_known: set[str] = set()
        for c in nb.cells:
            graph_known |= defined_names(c)
        build_graph(nb)  # validates the notebook parses into a graph
        current: dict[str, Any] = {}
        self._set_status("busy")

        def on_start(cell_id: str, run_id: str) -> None:
            cell = cells[cell_id]
            current.update(run_id=run_id, t0=time.time())
            if getattr(self, "ext_loaded", False):
                used = sorted(used_names(cell, graph_known))
                defined = sorted(defined_names(cell))
                self.kernel.execute(
                    f"__import__('ekara_kernel_ext').expect({used!r}, {defined!r})",
                    timeout=10,
                    silent=True,
                )
            # An interrupt from here on stops this cell, even before the kernel starts it.
            self.kernel.clear_interrupt()
            if self._stop_current:
                self.kernel.interrupt()
            with self._cond:
                self.transient[cell_id] = "running"
            self.service.run_started(run_id, job.actor, job.turn_id, self.rel, cell_id)
            self._emit("cell.started", {"path": self.rel, "id": cell_id, "run_id": run_id})
            self.emit_states()

            def on_output(output: dict) -> None:
                self._emit("cell.output", {"path": self.rel, "id": cell_id, "output": output})

            self.kernel.on_output = on_output

        def on_result(cell_id: str, result: ExecResult) -> None:
            self.kernel.on_output = None
            cell = cells[cell_id]
            rec = runner.last_record
            run_id = current["run_id"]
            try:
                code = sql_to_python(cell) if cell.kind == "sql" else cell.source
            except FormatError:
                code = cell.source
            meta = {
                "run_id": run_id,
                "cell_id": cell_id,
                "notebook": self.rel,
                "kind": "cell",
                "status": result.status,
                "started_at": rec.started_at if rec else "",
                "duration_s": round(result.duration_s, 4),
                "actor": job.actor,
                "error_name": result.error.ename if result.error else None,
                "session_id": self.kernel.session_id,
                "cell_kind": cell.kind,
                "source": cell.source,
            }
            if job.turn_id:
                meta["turn_id"] = job.turn_id
            self.service.runs.record(meta, code, result.outputs)
            job.runs.append(meta)
            with self._cond:
                self.transient.pop(cell_id, None)
            self.service.run_finished(run_id)
            self._emit(
                "cell.finished",
                {"path": self.rel, "id": cell_id, "run": summary(meta), "outputs": result.outputs},
            )
            self.emit_states()
            if result.status == "died":
                self._set_status("dead")

        def should_stop() -> bool:
            return self._stop_current

        try:
            runner.run_cells(
                ids,
                stop_on_error=True,
                on_result=on_result,
                on_start=on_start,
                actor=job.actor,
                should_stop=should_stop,
            )
        finally:
            self.kernel.on_output = None
            if self._stop_current:
                job.cancelled = True
            if self.status != "dead":
                self._set_status("idle")
