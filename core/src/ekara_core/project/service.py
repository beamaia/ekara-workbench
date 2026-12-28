"""ProjectService: everything the app can do with one project folder.

The server is a thin JSON-RPC layer over this class: each `rpc_*` method is one RPC
method (`notebook.open` -> `rpc_notebook_open`). Anything the UI can do, a Python test
can do by calling these methods.
"""

from __future__ import annotations

import contextlib
import logging
import os
import threading
from pathlib import Path
from typing import Any

from ekara_core import __version__
from ekara_core.errors import EkaraError, InvalidParams, not_found
from ekara_core.events import EventBus
from ekara_core.notebook.io import save_notebook
from ekara_core.notebook.model import Cell, Notebook, new_cell_id
from ekara_core.project.document import NotebookDocument, cell_dict
from ekara_core.project.executor import USER, KernelExecutor
from ekara_core.project.paths import resolve_in_root, to_rel
from ekara_core.project.runs import RunIndex, summary
from ekara_core.project.settings import SettingsStore
from ekara_core.store import RunLog

log = logging.getLogger(__name__)

_SKIP_DIRS = {".git", ".venv", "venv", "node_modules", ".ekara", "__pycache__", ".ipynb_checkpoints"}
AUTOSAVE_DELAY_S = 0.5


def _is_notebook_file(path: Path) -> bool:
    if path.suffix == ".ipynb":
        return True
    if path.suffix != ".py":
        return False
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            head = f.read(65536)
    except OSError:
        return False
    return any(line.startswith("# %%") for line in head.splitlines())


class ProjectService:
    def __init__(self, root: Path, *, start_watcher: bool = True) -> None:
        self.root = Path(os.path.realpath(root))
        if not self.root.is_dir():
            raise EkaraError("not_found", f"project folder not found: {root}")
        self.state_dir = self.root / ".ekara"
        self.state_dir.mkdir(exist_ok=True)
        gitignore = self.state_dir / ".gitignore"
        if not gitignore.exists():
            gitignore.write_text("*\n", encoding="utf-8")
        # Import lazily-loaded modules now, on one thread: concurrent first imports
        # from worker threads can trip importlib's deadlock detection.
        from ekara_core.graph import _to_python

        _to_python("x = 1")
        try:
            import ekara_core.kernel_ext  # noqa: F401
        except ImportError:
            pass
        self.bus = EventBus()
        self.runlog = RunLog(self.state_dir / "runlog.jsonl")
        self.runs = RunIndex(self.state_dir)
        self._lock = threading.RLock()
        self._docs: dict[str, NotebookDocument] = {}
        self._executors: dict[str, KernelExecutor] = {}
        self._autosave_timers: dict[str, threading.Timer] = {}
        self._closed = False
        # Optional subsystems, attached below; each may be absent in a minimal setup.
        from ekara_core.agent.keys import KeyStore

        self.keys = KeyStore()
        self.settings = SettingsStore(self.state_dir, configured=self.keys.configured)
        self._init_subsystems(start_watcher)

    def _init_subsystems(self, start_watcher: bool) -> None:
        """Attach the subsystems: file activity, usage ledger, agent."""
        from ekara_core.agent.manager import AgentManager
        from ekara_core.project.files import FileActivity
        from ekara_core.usage.ledger import UsageLedger

        self.files = FileActivity(self, start=start_watcher)
        self.usage = UsageLedger(self)
        self.agent = AgentManager(self)
        from ekara_core.agent.review import Reviewer

        self.reviewer = Reviewer(self)

    # ---- lifecycle -------------------------------------------------------------------

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            timers = list(self._autosave_timers.values())
            executors = list(self._executors.values())
            docs = list(self._docs.values())
        for t in timers:
            t.cancel()
        for doc in docs:
            try:
                doc.save()
            except Exception:
                log.exception("final save failed for %s", doc.rel)
        if self.agent is not None:
            self.agent.close()
            self.reviewer.join(10)
        if self.files is not None:
            self.files.close()
        for ex in executors:
            ex.shutdown()

    # ---- hooks used by the executor ----------------------------------------------------

    def cleanup_scratch(self, scratch_session: str) -> None:
        """Remove a finished kernel's scratch folder if it is empty (only empty
        folders: files are never deleted silently, FS-06)."""
        if not scratch_session:
            return
        root = self.state_dir / "scratch" / scratch_session
        if not root.is_dir():
            return
        for dirpath, _dirs, _files in sorted(os.walk(root), key=lambda x: -len(x[0])):
            with contextlib.suppress(OSError):
                os.rmdir(dirpath)

    def kernel_env(self, scratch_session: str) -> dict[str, str]:
        scratch = self.state_dir / "scratch" / scratch_session
        scratch.mkdir(parents=True, exist_ok=True)
        s = str(scratch)
        return {"TMPDIR": s, "TEMP": s, "TMP": s, "EKARA_SCRATCH": s, "EKARA_PROJECT": str(self.root)}

    def kernel_ext_loader(self) -> str | None:
        try:
            from ekara_core.kernel_ext import loader_code
        except ImportError:
            return None
        return loader_code()

    def run_started(
        self, run_id: str, actor: dict, turn_id: str | None, notebook: str, cell_id: str
    ) -> None:
        if self.files is not None:
            self.files.open_window(run_id, actor, turn_id)

    def run_finished(self, run_id: str) -> None:
        if self.files is not None:
            self.files.close_window(run_id)

    def doc_changed_externally(self, abs_path: str) -> bool:
        with self._lock:
            docs = [d for d in self._docs.values() if str(d.abs_path) == abs_path]
        return any(d.file_changed_externally() for d in docs)

    def on_file_changed(self, abs_path: Path, actor: dict) -> None:
        """A watched file was created or modified by someone other than Ekara."""
        with self._lock:
            docs = [d for d in self._docs.values() if d.abs_path == abs_path]
        for doc in docs:
            conflicts = doc.merge_external()
            if conflicts is None:
                continue
            self.bus.emit(
                "notebook.changed",
                {
                    "path": doc.rel,
                    "revision": doc.revision,
                    "cells": doc.cell_dicts(),
                    "reason": "external",
                    "conflicts": conflicts,
                },
            )
            ex = self.existing_executor(doc.rel)
            if ex is not None:
                ex.emit_states()

    def document_changed(self, doc: NotebookDocument, reason: str) -> None:
        """A change not made by the client (e.g. accepted agent cells): publish it."""
        self.bus.emit("notebook.changed", {
            "path": doc.rel, "revision": doc.revision, "cells": doc.cell_dicts(),
            "reason": reason, "conflicts": [],
        })
        self._changed(doc)

    def on_proposal(self, proposal: dict[str, Any]) -> None:
        """A proposal was created: start its cross-model review (TR-10)."""
        self.reviewer.start(proposal)

    def forget_document(self, rel: str) -> None:
        """The notebook file is being moved or deleted: stop its kernel, drop it."""
        with self._lock:
            doc = self._docs.pop(rel, None)
            ex = self._executors.pop(rel, None)
            t = self._autosave_timers.pop(rel, None)
        if t is not None:
            t.cancel()
        if doc is not None and doc.dirty:
            with contextlib.suppress(Exception):
                self.save_document(doc)
        if ex is not None:
            ex.shutdown()

    # ---- documents and executors -----------------------------------------------------

    def _rel(self, path: str) -> tuple[str, Path]:
        abs_path = resolve_in_root(self.root, path)
        return to_rel(self.root, abs_path), abs_path

    def document(self, path: str) -> NotebookDocument:
        rel, abs_path = self._rel(path)
        with self._lock:
            doc = self._docs.get(rel)
            if doc is None:
                if abs_path.suffix not in (".py", ".ipynb"):
                    raise InvalidParams("a notebook path must end in .py or .ipynb")
                if not abs_path.is_file():
                    raise not_found("notebook", rel)
                doc = NotebookDocument(abs_path, rel)
                self._docs[rel] = doc
            return doc

    def open_documents(self) -> list[NotebookDocument]:
        with self._lock:
            return list(self._docs.values())

    def executor(self, path: str) -> KernelExecutor:
        doc = self.document(path)
        with self._lock:
            if self._closed:
                raise EkaraError("closed", "project is closing")
            ex = self._executors.get(doc.rel)
            if ex is None:
                ex = KernelExecutor(self, doc.rel)
                self._executors[doc.rel] = ex
            return ex

    def cell_states(self, path: str) -> dict[str, str]:
        """Cell states without starting a kernel when none is running."""
        doc = self.document(path)
        ex = self.existing_executor(doc.rel)
        if ex is not None:
            return ex.states()
        from ekara_core.runner import compute_cell_states

        return dict(compute_cell_states(doc.snapshot(), self.runlog, "", doc.rel))

    def existing_executor(self, rel: str) -> KernelExecutor | None:
        with self._lock:
            return self._executors.get(rel)

    def _changed(self, doc: NotebookDocument) -> None:
        """After a mutation: schedule an autosave and publish new states."""
        with self._lock:
            old = self._autosave_timers.pop(doc.rel, None)
            if old is not None:
                old.cancel()
            if not self._closed:
                t = threading.Timer(AUTOSAVE_DELAY_S, self._autosave, args=(doc,))
                t.daemon = True
                self._autosave_timers[doc.rel] = t
                t.start()
        ex = self.existing_executor(doc.rel)
        if ex is not None:
            ex.emit_states()

    def _autosave(self, doc: NotebookDocument) -> None:
        with self._lock:
            self._autosave_timers.pop(doc.rel, None)
        try:
            self.save_document(doc)
        except Exception:
            log.exception("autosave failed for %s", doc.rel)

    def save_document(self, doc: NotebookDocument, force: bool = False) -> bool:
        if self.files is not None:
            self.files.expect_own_write(doc.abs_path)
        outputs = None
        if doc.abs_path.suffix == ".ipynb":
            last = self.runs.last_by_cell(doc.rel)
            outputs = {cid: self.runs.outputs(m["run_id"]) for cid, m in last.items()}
        return doc.save(force=force, outputs=outputs)

    def notebook_view(self, doc: NotebookDocument) -> dict[str, Any]:
        ex = self.executor(doc.rel)
        last = self.runs.last_by_cell(doc.rel)
        with doc.lock:
            cells = [cell_dict(c) for c in doc.cells]
            revision = doc.revision
        ids = {c["id"] for c in cells}
        outputs = {cid: o for cid, o in doc.file_outputs.items() if cid in ids}
        outputs.update(
            {cid: self.runs.outputs(m["run_id"]) for cid, m in last.items() if cid in ids}
        )
        return {
            "path": doc.rel,
            "revision": revision,
            "cells": cells,
            "states": ex.states(),
            "warnings": ex.warnings(),
            "outputs": outputs,
            "last_runs": {cid: summary(m) for cid, m in last.items() if cid in ids},
            "kernel": ex.status,
        }

    # ---- RPC: server and project -------------------------------------------------------

    def rpc_server_hello(self) -> dict[str, Any]:
        return {
            "version": __version__,
            "project": {"root": str(self.root), "name": self.root.name},
            "notebooks": self.rpc_project_notebooks(),
            "settings": self.settings.get(),
        }

    def rpc_project_notebooks(self) -> list[str]:
        found: list[str] = []
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = sorted(
                d for d in dirnames if d not in _SKIP_DIRS and not d.startswith(".")
            )
            for name in sorted(filenames):
                p = Path(dirpath) / name
                if _is_notebook_file(p):
                    found.append(p.relative_to(self.root).as_posix())
            if len(found) > 2000:
                break
        return found

    # ---- RPC: notebooks and cells --------------------------------------------------------

    def rpc_notebook_create(self, path: str) -> dict[str, Any]:
        rel, abs_path = self._rel(path)
        if abs_path.suffix not in (".py", ".ipynb"):
            raise InvalidParams("a notebook path must end in .py or .ipynb")
        if abs_path.exists():
            raise EkaraError("exists", f"file already exists: {rel}", path=rel)
        nb = Notebook(cells=[Cell(id=new_cell_id(set()), kind="python", source="")])
        abs_path.parent.mkdir(parents=True, exist_ok=True)
        if self.files is not None:
            self.files.expect_own_write(abs_path)
        save_notebook(nb, abs_path)
        if self.files is not None:
            self.files.record_user_event("create", abs_path)
        return self.notebook_view(self.document(rel))

    def rpc_notebook_open(self, path: str) -> dict[str, Any]:
        return self.notebook_view(self.document(path))

    def rpc_notebook_save(self, path: str) -> dict[str, Any]:
        doc = self.document(path)
        self.save_document(doc)
        return {"revision": doc.revision}

    def rpc_cell_insert(
        self,
        path: str,
        kind: str,
        source: str = "",
        after: str | None = None,
    ) -> dict[str, Any]:
        doc = self.document(path)
        cell = doc.insert_cell(after, kind, source)
        self._changed(doc)
        return {"cell": cell_dict(cell), "revision": doc.revision}

    def rpc_cell_update(
        self, path: str, id: str, source: str | None = None, kind: str | None = None
    ) -> dict[str, Any]:
        doc = self.document(path)
        rev = doc.update_cell(id, source=source, kind=kind)
        self._changed(doc)
        return {"revision": rev}

    def rpc_cell_delete(self, path: str, id: str) -> dict[str, Any]:
        doc = self.document(path)
        rev = doc.delete_cell(id)
        self._changed(doc)
        return {"revision": rev}

    def rpc_cell_move(self, path: str, id: str, index: int) -> dict[str, Any]:
        doc = self.document(path)
        rev = doc.move_cell(id, index)
        self._changed(doc)
        return {"revision": rev}

    # ---- RPC: execution ------------------------------------------------------------------

    def rpc_cell_run(self, path: str, ids: list[str]) -> dict[str, Any]:
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            raise InvalidParams("ids must be a list of cell ids")
        job = self.executor(path).submit_cells(ids, actor=dict(USER))
        return {"job_id": job.job_id}

    def rpc_notebook_run_all(self, path: str) -> dict[str, Any]:
        job = self.executor(path).submit_cells(None, actor=dict(USER))
        return {"job_id": job.job_id}

    def rpc_kernel_interrupt(self, path: str) -> dict[str, Any]:
        self.executor(path).interrupt()
        return {}

    def rpc_kernel_restart(self, path: str) -> dict[str, Any]:
        job = self.executor(path).restart(wait=90)
        if job.error is not None:
            raise EkaraError("kernel", f"restart failed: {job.error}")
        return {}

    def rpc_runs_list(
        self, path: str | None = None, cell_id: str | None = None, limit: int | None = None
    ) -> list[dict[str, Any]]:
        rel = self._rel(path)[0] if path else None
        if limit is not None and (not isinstance(limit, int) or limit < 0):
            raise InvalidParams("limit must be a non-negative integer")
        return [summary(m) for m in self.runs.list(rel, cell_id, limit)]

    def rpc_run_get(self, run_id: str) -> dict[str, Any]:
        got = self.runs.get(run_id)
        if got is None:
            raise not_found("run", run_id)
        meta, code, outputs = got
        run = summary(meta)
        run["notebook"] = meta.get("notebook", "")
        return {"run": run, "code": code, "outputs": outputs, "source": meta.get("source", code)}

    # ---- RPC: settings ---------------------------------------------------------------------

    def rpc_settings_get(self) -> dict[str, Any]:
        return self.settings.get()

    def rpc_settings_update(self, **patch: Any) -> dict[str, Any]:
        return self.settings.update(patch)

    # ---- RPC: files ----------------------------------------------------------------------

    def rpc_files_list(self, limit: int | None = 500, collapse: bool = False) -> list[dict[str, Any]]:
        from ekara_core.project.files import check_limit

        if not isinstance(collapse, bool):
            raise InvalidParams("collapse must be a boolean")
        return self.files.events(check_limit(limit), collapse=collapse)

    def rpc_files_preview(self, path: str) -> dict[str, Any]:
        return self.files.preview(path)

    def rpc_files_move(self, src: str, dst: str) -> dict[str, Any]:
        return {"event": self.files.move(src, dst)}

    def rpc_files_delete(self, path: str) -> dict[str, Any]:
        return {"event": self.files.delete(path)}

    def rpc_files_restore(self, file_event_id: str) -> dict[str, Any]:
        return {"event": self.files.restore(file_event_id)}

    def rpc_files_scratch(self) -> list[dict[str, Any]]:
        return self.files.scratch()

    # ---- RPC: data -------------------------------------------------------------------------

    def profile_cell(
        self, path: str, cell_id: str, column: str | None = None, actor: dict | None = None,
        turn_id: str | None = None,
    ) -> dict[str, Any]:
        """Profile the DataFrame a cell produced (DV-02), in the kernel when the variable
        exists, otherwise from the stored output sample. Stored as a `profile` run, so
        the agent can cite it."""
        import json
        import uuid
        from datetime import UTC, datetime

        from ekara_core.graph import defined_names
        from ekara_core.kernel_ext import PROFILE_MIME, TABLE_MIME
        from ekara_core.kernel_ext import ext as kext

        if column is not None and not isinstance(column, str):
            raise InvalidParams("column must be a string")
        doc = self.document(path)
        with doc.lock:
            cell = doc.cell(cell_id)
            names = sorted(defined_names(cell))
        last = self.runs.last_by_cell(doc.rel).get(cell_id)
        table = None
        if last is not None:
            for out in self.runs.outputs(last["run_id"]):
                data = out.get("data", {})
                if TABLE_MIME in data:
                    table = data[TABLE_MIME]
        candidates = ([table["name"]] if table and table.get("name") else []) + names
        result: dict[str, Any] | None = None
        code = f"__import__('ekara_kernel_ext').profile({candidates!r}, {column!r})"
        started = datetime.now(UTC).isoformat(timespec="microseconds")
        if candidates:
            ex = self.executor(doc.rel)
            r = ex.call(lambda k: k.execute(code, timeout=120, store_history=False))
            for out in r.outputs:
                payload = out.get("data", {}).get(PROFILE_MIME)
                if isinstance(payload, dict) and "columns" in payload:
                    result = {**payload, "source": "kernel"}
                elif out.get("output_type") == "error" and out.get("ename") == "KeyError":
                    raise EkaraError("not_found", f"column not found: {column}")
        if result is None and table is not None:
            import pandas as pd

            cols = [c["name"] for c in table["columns"] if not c.get("index")]
            n_index = sum(1 for c in table["columns"] if c.get("index"))
            frame = pd.DataFrame([row[n_index:] for row in table["rows"]], columns=cols)
            try:
                result = kext.profile_frame(frame, column)
            except KeyError as e:
                raise EkaraError("not_found", f"column not found: {column}") from e
            result.update(source="output_sample", sample_rows=len(frame),
                          total_rows=table["shape"][0])
            if table.get("name"):
                result["name"] = table["name"]
            code = f"# profile of the stored output sample of cell {cell_id}"
        if result is None:
            raise EkaraError("no_dataframe", f"cell {cell_id} has no DataFrame to profile; run it first")
        run_id = uuid.uuid4().hex
        output = {"output_type": "display_data", "metadata": {},
                  "data": {PROFILE_MIME: result, "text/plain": json.dumps(result)[:2000]}}
        meta = {"run_id": run_id, "cell_id": cell_id, "notebook": doc.rel, "kind": "profile",
                "status": "ok", "started_at": started, "duration_s": 0.0,
                "actor": actor or {"kind": "user"}}
        if turn_id:
            meta["turn_id"] = turn_id
        self.runs.record(meta, code, [output])
        return {**result, "run_id": run_id}

    def rpc_data_profile(
        self, path: str, cell_id: str, column: str | None = None
    ) -> dict[str, Any]:
        return self.profile_cell(path, cell_id, column)

    # ---- RPC: agent ------------------------------------------------------------------------

    def rpc_agent_set_key(self, provider: str, key: str) -> dict[str, Any]:
        return self.agent.set_key(provider, key)

    def rpc_agent_send(
        self, path: str, message: str, pins: list[str] | None = None, thread_id: str | None = None
    ) -> dict[str, Any]:
        return self.agent.send(path, message, pins, thread_id)

    def rpc_agent_estimate(
        self, path: str, message: str, pins: list[str] | None = None, thread_id: str | None = None
    ) -> dict[str, Any]:
        return self.agent.estimate(path, message, pins, thread_id)

    def rpc_agent_interrupt(self, turn_id: str) -> dict[str, Any]:
        return self.agent.interrupt(turn_id)

    def rpc_agent_threads(self, path: str) -> list[dict[str, Any]]:
        return self.agent.threads(path)

    def rpc_proposal_accept(self, proposal_id: str, run: bool | None = None) -> dict[str, Any]:
        return self.agent.accept(proposal_id, run)

    def rpc_proposal_reject(self, proposal_id: str) -> dict[str, Any]:
        return self.agent.reject(proposal_id)

    def rpc_turn_get(self, turn_id: str) -> dict[str, Any]:
        return self.agent.turn_get(turn_id)

    # ---- RPC: usage ------------------------------------------------------------------------

    def rpc_usage_summary(self, days: float | None = None) -> dict[str, Any]:
        return self.usage.summary(days)

    def rpc_usage_export_csv(self) -> dict[str, Any]:
        path = self.usage.export_csv()
        if self.files is not None:  # DA-r1-12: every file Ekara writes is visible
            self.files.record_user_event("create", self.root / path)
        return {"path": path}

    def rpc_review_get(self, review_id: str) -> dict[str, Any]:
        review = self.reviewer.get(review_id)
        if review is None:
            raise not_found("review", review_id)
        return review
