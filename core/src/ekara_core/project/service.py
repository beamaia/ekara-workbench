"""ProjectService: everything the app can do with one project folder.

The server is a thin JSON-RPC layer over this class: each `rpc_*` method is one RPC
method (`notebook.open` -> `rpc_notebook_open`). Anything the UI can do, a Python test
can do by calling these methods.
"""

from __future__ import annotations

import contextlib
import logging
import os
import shutil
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
from ekara_core.store import OutputStore, RunLog

log = logging.getLogger(__name__)

_SKIP_DIRS = {".git", ".venv", "venv", "node_modules", ".ekara", "__pycache__", ".ipynb_checkpoints"}
AUTOSAVE_DELAY_S = 0.5
PROFILE_WAIT_S = 300.0  # how long a profile waits behind running cells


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
        self.outputs_store = OutputStore(self.state_dir / "outputs")
        self.runs = RunIndex(self.state_dir)
        self._lock = threading.RLock()
        self._docs: dict[str, NotebookDocument] = {}
        self._executors: dict[str, KernelExecutor] = {}
        self._autosave_timers: dict[str, threading.Timer] = {}
        self._profile_cache: dict[tuple, dict[str, Any]] = {}
        self._closed = False
        # Optional subsystems, attached below; each may be absent in a minimal setup.
        from ekara_core.agent.keys import KeyStore

        self.keys = KeyStore()
        self.settings = SettingsStore(self.state_dir, configured=self.keys.configured)
        # Kernels of earlier sessions are gone: tidy their empty scratch folders (MLE-r1-08).
        scratch = self.state_dir / "scratch"
        if scratch.is_dir():
            for session in scratch.iterdir():
                if session.is_dir():
                    self.cleanup_scratch(session.name)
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
        # ipykernel's own per-cell code files are not the user's: they go with the kernel.
        for child in root.glob("ipykernel_*"):
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child, ignore_errors=True)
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

    def invalidate_profiles(self, rel: str, cell_id: str) -> None:
        """A cell ran: forget its cached profiles (T4)."""
        with self._lock:
            for key in [k for k in self._profile_cache if k[0] == rel and k[1] == cell_id]:
                del self._profile_cache[key]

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
                    "sections": self.sections_of(doc),
                },
            )
            ex = self.existing_executor(doc.rel)
            if ex is not None:
                ex.emit_states()

    def document_changed(self, doc: NotebookDocument, reason: str) -> None:
        """A change not made by the client (e.g. accepted agent cells): publish it."""
        self.bus.emit("notebook.changed", {
            "path": doc.rel, "revision": doc.revision, "cells": doc.cell_dicts(),
            "reason": reason, "conflicts": [], "sections": self.sections_of(doc),
        })
        self._changed(doc)

    def sections_of(self, doc: NotebookDocument) -> list[dict[str, Any]]:
        from ekara_core.sections import derive_sections

        return derive_sections(doc.snapshot(), self.cell_states(doc.rel))

    def on_proposal(self, proposal: dict[str, Any]) -> None:
        """A proposal was created: start its cross-model review (TR-10)."""
        self.reviewer.start(proposal)

    def on_plan(self, plan: dict[str, Any]) -> None:
        """A plan is reviewed as one unit (design doc 15)."""
        self.reviewer.start(plan)

    def review_turn_files_soon(self, turn: dict[str, Any], delay: float = 1.5) -> None:
        """After a Claude Code turn: once the watcher caught up, send the files the turn
        changed to cross-model review (CC-06), with the author family `anthropic`."""
        if getattr(self, "reviewer", None) is None or self.files is None:
            return
        t = threading.Timer(delay, self._review_turn_files, args=(turn,))
        t.daemon = True
        t.start()

    def _review_turn_files(self, turn: dict[str, Any]) -> None:
        from ekara_core.project.files import _read_text

        if self._closed:
            return
        tid = turn["turn_id"]
        seen: set[str] = set()
        files = []
        for e in self.files.events():  # newest first: the latest state of each path
            path = str(e.get("path", ""))
            if (e.get("turn_id") != tid or e.get("op") not in ("create", "modify", "move")
                    or e.get("outside_project") or path.startswith(".ekara/") or path in seen):
                continue
            seen.add(path)
            diff = e.get("diff")
            if not diff:
                p = self.root / path
                try:
                    text = _read_text(p, p.stat().st_size) if p.is_file() else None
                except OSError:
                    text = None
                if text is None:
                    continue
                lines = text.splitlines()[:400]
                diff = f"--- /dev/null\n+++ b/{path}\n" + "".join(f"+{ln}\n" for ln in lines)
            files.append({"path": path, "op": e.get("op"), "diff": diff,
                          "tool_call_id": e.get("tool_call_id")})
            if len(files) >= 20:
                break
        if not files:
            return
        self.reviewer.start({"kind": "files", "proposal_id": f"files-{tid}", "turn_id": tid,
                             "thread_id": turn["thread_id"], "notebook": turn["notebook"],
                             "actor": turn["actor"], "files": files})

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
        if doc.read_only:
            return False  # an .ipynb is never written (MLE-rc-01)
        with doc.lock:
            if not doc.dirty and not force:
                return False
            self.preserve_external_version(doc.abs_path, doc.file_changed_externally())
            if self.files is not None:
                self.files.expect_own_write(doc.abs_path)
            return doc.save(force=force)

    def preserve_external_version(self, abs_path: Path, changed: bool) -> None:
        """Defence in depth: before Ekara overwrites a notebook whose contents on disk
        differ from what it last loaded or wrote, the version on disk goes to
        `.ekara/trash/` with a file event, so no external change is lost silently."""
        if not changed or self.files is None or not abs_path.is_file():
            return
        self.files.preserve(abs_path, "changed outside Ekara; overwritten by Ekara's save")

    def notebook_view(self, doc: NotebookDocument) -> dict[str, Any]:
        ex = self.executor(doc.rel)
        last = self.runs.last_by_cell(doc.rel)
        with doc.lock:
            cells = [cell_dict(c) for c in doc.cells]
            revision = doc.revision
        ids = {c["id"] for c in cells}
        outputs = self._cached_outputs(doc, ids - set(last))
        outputs.update({cid: o for cid, o in doc.file_outputs.items() if cid in ids})
        outputs.update(
            {cid: self.runs.outputs(m["run_id"]) for cid, m in last.items() if cid in ids}
        )
        return {
            "path": doc.rel,
            "revision": revision,
            "read_only": doc.read_only,
            "import_hint": doc.import_hint,
            "cells": cells,
            "states": (states := ex.states()),
            "warnings": ex.warnings(),
            "sections": ex.sections(states),
            "outputs": outputs,
            "last_runs": {cid: summary(m) for cid, m in last.items() if cid in ids},
            "kernel": ex.status,
        }

    def _cached_outputs(self, doc: NotebookDocument, ids: set[str]) -> dict[str, list[dict]]:
        """Outputs kept in the output store for cells that never ran here (imported
        from an .ipynb, or converted with `ekara convert`), shown only while the
        cell's code and inputs are unchanged."""
        if not ids:
            return {}
        from ekara_core.graph import build_graph, input_hashes

        nb = doc.snapshot()
        try:
            hashes = input_hashes(nb, build_graph(nb))
        except Exception:  # noqa: BLE001 - a view never fails on cached outputs
            return {}
        out = {}
        for cid in ids:
            if cid in hashes:
                saved = self.outputs_store.load(cid, hashes[cid])
                if saved:
                    out[cid] = saved
        return out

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

    def rpc_notebook_import(
        self, path: str, dst: str | None = None, overwrite: bool = False
    ) -> dict[str, Any]:
        """Import an .ipynb as a percent-format .py, keeping its outputs in the output
        store the way `ekara convert` does. Returns the new notebook's view."""
        import nbformat

        from ekara_core.graph import build_graph, input_hashes
        from ekara_core.notebook.io import load_notebook
        from ekara_core.notebook.ipynb import ipynb_to_notebook
        from ekara_core.notebook.model import FormatError

        if not isinstance(overwrite, bool):
            raise InvalidParams("overwrite must be a boolean")
        src_rel, src = self._rel(path)
        if src.suffix != ".ipynb":
            raise InvalidParams("path must be an .ipynb file")
        if not src.is_file():
            raise not_found("notebook", src_rel)
        dst_rel, dst_abs = self._rel(dst) if dst else self._rel(Path(src_rel).with_suffix(".py").as_posix())
        if dst_abs.suffix != ".py":
            raise InvalidParams("dst must end in .py")
        existed = dst_abs.exists()
        if existed and not overwrite:
            raise EkaraError("exists", f"file already exists: {dst_rel} (pass overwrite: true)",
                             path=dst_rel)
        if existed and not dst_abs.is_file():
            raise EkaraError("exists", f"not a file: {dst_rel}", path=dst_rel)
        try:
            node = nbformat.read(src, as_version=4)
            nb, outputs = ipynb_to_notebook(node)
        except Exception as e:
            raise EkaraError("format_error", f"{src_rel}: not a valid notebook: {e}", path=src_rel) from e
        self.forget_document(dst_rel)
        if existed:  # the replaced .py goes to trash first
            self.files.preserve(dst_abs, "replaced by notebook.import (overwrite)")
        dst_abs.parent.mkdir(parents=True, exist_ok=True)
        if self.files is not None:
            self.files.expect_own_write(dst_abs)
        try:
            save_notebook(nb, dst_abs)
        except FormatError as e:
            raise EkaraError("format_error", str(e), path=src_rel) from e
        if outputs:
            # Keyed by the input hashes of the file as written (as `ekara convert`).
            written = load_notebook(dst_abs)
            hashes = input_hashes(written, build_graph(written))
            for cell_id, cell_outputs in outputs.items():
                if cell_id in hashes:
                    self.outputs_store.save(cell_id, hashes[cell_id], cell_outputs)
        if self.files is not None:
            self.files.record_user_event("modify" if existed else "create", dst_abs,
                                         imported_from=src_rel)
        return self.notebook_view(self.document(dst_rel))

    def rpc_notebook_open(self, path: str) -> dict[str, Any]:
        return self.notebook_view(self.document(path))

    def rpc_notebook_save(self, path: str) -> dict[str, Any]:
        doc = self.document(path)
        doc._check_writable()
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
        self,
        path: str,
        id: str,
        source: str | None = None,
        kind: str | None = None,
        meta: dict[str, str | None] | None = None,
    ) -> dict[str, Any]:
        doc = self.document(path)
        rev = doc.update_cell(id, source=source, kind=kind, meta=meta)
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

    # ---- RPC: sections and templates (NB-13, NB-14) --------------------------------------

    def _section(self, doc: NotebookDocument, section_id: str) -> dict[str, Any]:
        from ekara_core.sections import find_section

        if not isinstance(section_id, str):
            raise InvalidParams("section_id must be a string")
        sec = find_section(doc.snapshot(), section_id)
        if sec is None:
            raise not_found("section", section_id)
        return sec

    def rpc_section_run(
        self, path: str, section_id: str, stop_on_error: bool = True
    ) -> dict[str, Any]:
        if not isinstance(stop_on_error, bool):
            raise InvalidParams("stop_on_error must be a boolean")
        doc = self.document(path)
        sec = self._section(doc, section_id)
        job = self.executor(doc.rel).submit_cells(sec["cell_ids"], actor=dict(USER),
                                                  stop_on_error=stop_on_error)
        return {"job_id": job.job_id}

    def rpc_section_move(self, path: str, section_id: str, after: str | None = None) -> dict[str, Any]:
        doc = self.document(path)
        sec = self._section(doc, section_id)
        rev = doc.move_block(sec["cell_ids"], after)
        self._changed(doc)
        return {"revision": rev}

    def rpc_section_delete(self, path: str, section_id: str) -> dict[str, Any]:
        doc = self.document(path)
        sec = self._section(doc, section_id)
        rev, deleted = doc.delete_block(sec["cell_ids"])
        self._changed(doc)
        return {"revision": rev, "deleted": [cell_dict(c) for c in deleted]}

    def rpc_cells_insert_many(
        self, path: str, cells: list[dict[str, Any]], after: str | None = None
    ) -> dict[str, Any]:
        doc = self.document(path)
        inserted = doc.insert_many(after, cells)
        self._changed(doc)
        return {"cells": [cell_dict(c) for c in inserted], "revision": doc.revision}

    def rpc_cells_restore(
        self, path: str, cells: list[dict[str, Any]], after: str | None = None
    ) -> dict[str, Any]:
        """Undo of `section.delete` and `cell.delete` (v0.7.1): the deleted cells come
        back with their ids, so their outputs and run states apply again."""
        doc = self.document(path)
        restored = doc.restore_cells(after, cells)
        self._changed(doc)
        return {"cells": [cell_dict(c) for c in restored], "revision": doc.revision}

    def rpc_templates_list(self) -> list[dict[str, Any]]:
        from ekara_core.templates import list_templates

        return list_templates()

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

    def _cell_table(
        self, doc: NotebookDocument, cell_id: str, name: str | None = None
    ) -> tuple[dict | None, dict | None, list[str]]:
        """(last run meta, its table output, candidate variable names) for a cell."""
        from ekara_core.graph import defined_names
        from ekara_core.kernel_ext import TABLE_MIME

        with doc.lock:
            cell = doc.cell(cell_id)
            names = sorted(defined_names(cell))
        last = self.runs.last_by_cell(doc.rel).get(cell_id)
        tables = []
        if last is not None:
            tables = [out["data"][TABLE_MIME] for out in self.runs.outputs(last["run_id"])
                      if TABLE_MIME in out.get("data", {})]
        table = None
        if name is not None:
            table = next((t for t in tables if t.get("name") == name), None)
        elif tables:
            table = next((t for t in reversed(tables) if t.get("name")), tables[-1])
        candidates = ([name] if name else []) + (
            [table["name"]] if table and table.get("name") and table.get("name") != name else []
        ) + [n for n in names if n != name]
        return last, table, candidates

    def _live_executor(
        self, rel: str, last: dict | None, wait: bool = False
    ) -> KernelExecutor | None:
        """The notebook's kernel if it still holds the variables of the cell's last run.
        Unless `wait`, a kernel busy running cells counts as unavailable, so a grid page
        never waits behind a long cell."""
        ex = self.existing_executor(rel)
        if ex is None or last is None or not ex.kernel.is_alive() or (ex.busy() and not wait):
            return None
        if last.get("session_id") and last["session_id"] != ex.kernel.session_id:
            return None
        return ex

    def kernel_frames(self, rel: str) -> tuple[list[dict[str, Any]] | None, str]:
        """The DataFrames bound to variables in the notebook's kernel (CV-r5 M3), and the
        kernel's condition: "ok", "not running" or "busy". Never starts a kernel and
        never waits behind running cells."""
        from ekara_core.kernel_ext import FRAMES_MIME

        ex = self.existing_executor(rel)
        if ex is None or not ex.kernel.is_alive():
            return None, "not running"
        if ex.busy():
            return None, "busy"
        if not getattr(ex, "ext_loaded", False):
            return None, "not running"
        code = "__import__('ekara_kernel_ext').frames()"
        try:
            r = ex.call(lambda k: k.execute(code, timeout=10, store_history=False), timeout=15)
        except (TimeoutError, RuntimeError):
            return None, "busy"
        for out in r.outputs:
            payload = out.get("data", {}).get(FRAMES_MIME)
            if isinstance(payload, dict) and isinstance(payload.get("frames"), list):
                return payload["frames"], "ok"
        return None, "busy"

    @staticmethod
    def _sample_frame(table: dict):
        """The stored table as a frame whose index is the original one: positions for a
        default index (the sample is the first rows), else the index columns."""
        import pandas as pd

        cols = [c["name"] for c in table["columns"]]
        index_cols = [c["name"] for c in table["columns"] if c.get("index")]
        frame = pd.DataFrame(table["rows"], columns=cols)
        if len(index_cols) == 1:
            frame.index = pd.Index(frame[index_cols[0]].tolist(), name=index_cols[0])
        elif index_cols:
            frame.index = pd.MultiIndex.from_frame(frame[index_cols])
        return frame, index_cols

    def profile_cell(
        self, path: str, cell_id: str, column: str | None = None, actor: dict | None = None,
        turn_id: str | None = None, record: bool = False,
    ) -> dict[str, Any]:
        """Profile the DataFrame a cell produced (DV-02), in the kernel when the variable
        is still there, otherwise from the stored output sample. Results are cached per
        (cell run, column). With `record`, the profile is also stored as a `profile`
        run, so the agent can cite it."""
        import json
        import uuid
        from datetime import UTC, datetime

        from ekara_core.kernel_ext import PROFILE_MIME
        from ekara_core.kernel_ext import ext as kext

        if column is not None and not isinstance(column, str):
            raise InvalidParams("column must be a string")
        if not isinstance(record, bool):
            raise InvalidParams("record must be a boolean")
        doc = self.document(path)
        last, table, candidates = self._cell_table(doc, cell_id)
        key = (doc.rel, cell_id, last["run_id"] if last else None, column)
        with self._lock:
            cached = self._profile_cache.get(key)
        result: dict[str, Any] | None = dict(cached) if cached else None
        expected = {table["name"]: table["shape"]} if table and table.get("name") else {}
        code = f"__import__('ekara_kernel_ext').profile({candidates!r}, {column!r}, {expected!r})"
        started = datetime.now(UTC).isoformat(timespec="microseconds")
        # T4: the live variable whenever it exists. A busy kernel is waited for (the
        # profile queues behind running cells) instead of answering from the sample.
        ex = self._live_executor(doc.rel, last, wait=True) if result is None else None
        r = None
        if ex is not None and candidates:
            try:
                r = ex.call(lambda k: k.execute(code, timeout=120, store_history=False),
                            timeout=PROFILE_WAIT_S)
            except TimeoutError:
                r = None
        for out in (r.outputs if r is not None else []):
            payload = out.get("data", {}).get(PROFILE_MIME)
            if isinstance(payload, dict) and "columns" in payload:
                result = {**payload, "source": "kernel"}
            elif out.get("output_type") == "error" and out.get("ename") == "KeyError":
                raise EkaraError("not_found", f"column not found: {column}")
        if result is None and table is not None:
            frame, index_cols = self._sample_frame(table)
            frame = frame.drop(columns=index_cols).reset_index(drop=True)
            try:
                result = kext.profile_frame(frame, column)
            except KeyError as e:
                raise EkaraError("not_found", f"column not found: {column}") from e
            complete = table["shape"][0] == len(frame)
            if not complete:
                # Quantiles of a sample would be guesses: leave them out.
                for col in result["columns"]:
                    for k in ("p25", "p50", "p75"):
                        col.pop(k, None)
            result.update(source="output" if complete else "output_sample",
                          sample_rows=len(frame), total_rows=table["shape"][0])
            if table.get("name"):
                result["name"] = table["name"]
            code = f"# profile of the stored output of cell {cell_id}"
        if result is None:
            if last is None:
                raise EkaraError("no_dataframe", f"cell {cell_id} has not run; run it first")
            raise EkaraError("no_dataframe", f"cell {cell_id} has no DataFrame to profile")
        cacheable = result.get("source") in ("kernel", "output")
        with self._lock:
            if cacheable:  # a sample is never cached: the full frame may come back
                self._profile_cache[key] = dict(result)
            while len(self._profile_cache) > 512:
                self._profile_cache.pop(next(iter(self._profile_cache)))
        if not record:
            return result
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
        self, path: str, cell_id: str, column: str | None = None, record: bool = False
    ) -> dict[str, Any]:
        return self.profile_cell(path, cell_id, column, record=record)

    def rpc_data_slice(
        self,
        path: str,
        cell_id: str,
        offset: int = 0,
        limit: int = 200,
        sort: list[dict] | None = None,
        filter: list[dict] | None = None,
        name: str | None = None,
    ) -> dict[str, Any]:
        """Sort, filter and page a cell's full DataFrame in the kernel (MLE-r1-01,
        DA-r1-04), or its stored sample when the variable is gone."""
        from ekara_core.kernel_ext import ext as kext

        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
            raise InvalidParams("offset must be a non-negative integer")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 5000:
            raise InvalidParams("limit must be an integer from 1 to 5000")
        sort = sort or []
        filter = filter or []
        if not isinstance(sort, list) or not all(
            isinstance(x, dict) and isinstance(x.get("col"), str) for x in sort
        ):
            raise InvalidParams("sort must be a list of {col, desc}")
        if not isinstance(filter, list) or not all(
            isinstance(x, dict) and isinstance(x.get("col"), str) and x.get("op") in kext.FILTER_OPS
            for x in filter
        ):
            raise InvalidParams(f"filter must be a list of {{col, op, value?}}; op is one of {kext.FILTER_OPS}")
        sort = [{"col": x["col"], "desc": bool(x.get("desc", False))} for x in sort]
        filter = [{"col": x["col"], "op": x["op"], "value": x.get("value")} for x in filter]
        doc = self.document(path)
        last, table, candidates = self._cell_table(doc, cell_id, name)
        reason = None
        ex = self._live_executor(doc.rel, last)
        target = name or (table.get("name") if table else None) or (candidates[0] if candidates else None)
        if ex is None:
            reason = "kernel busy" if (self.existing_executor(doc.rel) and
                                       self.existing_executor(doc.rel).busy()) else "kernel restarted"
        elif target:
            shape = table.get("shape") if table and table.get("name") == target else None
            code = (f"__import__('ekara_kernel_ext').slice({target!r}, {shape!r}, {offset!r}, "
                    f"{limit!r}, {sort!r}, {filter!r})")
            r = ex.call(lambda k: k.execute(code, timeout=120, store_history=False))
            for out in r.outputs:
                payload = out.get("data", {}).get(kext.SLICE_MIME)
                if not isinstance(payload, dict):
                    continue
                if payload.get("error"):
                    raise InvalidParams(payload["error"])
                if payload.get("stale"):
                    reason = "variable reassigned or gone"
                    break
                return {**payload, "source": "kernel"}
            reason = reason or "variable not available"
        if table is None:
            raise EkaraError("no_dataframe", f"cell {cell_id} has no DataFrame output")
        frame, index_cols = self._sample_frame(table)
        real = [c for c in index_cols if c != "index" and not c.startswith("level_")]
        index_name = " / ".join(real) if real else None
        try:
            result = kext.slice_frame(frame, offset, limit, sort, filter, index_cols, index_name)
        except (KeyError, ValueError, TypeError) as e:
            raise InvalidParams(str(e).strip("'\"")) from e
        result.update(source="output_sample", reason=reason, total_rows=table["shape"][0],
                      sample_rows=len(frame), name=table.get("name"))
        if table["shape"][0] == len(frame):
            result["complete"] = True  # the stored output holds every row
        return result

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

    def rpc_proposal_accept(
        self, proposal_id: str, run: bool | None = None, edits: list[dict] | None = None
    ) -> dict[str, Any]:
        return self.agent.accept(proposal_id, run, edits)

    def rpc_plan_accept(
        self,
        plan_id: str,
        section_keys: list[str] | None = None,
        cell_indexes: dict[str, list[int]] | None = None,
        edits: dict[str, list[dict]] | None = None,
        run: bool | None = None,
    ) -> dict[str, Any]:
        return self.agent.plan_accept(plan_id, section_keys, cell_indexes, edits, run)

    def rpc_plan_reject(self, plan_id: str) -> dict[str, Any]:
        return self.agent.plan_reject(plan_id)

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

    def rpc_usage_limits(self, provider: str | None = None) -> dict[str, Any]:
        return self.agent.limits(provider)

    # ---- RPC: providers and Claude Code (v0.8, docs 08 and 08b) ----------------------------------

    def rpc_providers_list(self, refresh: bool = False) -> list[dict[str, Any]]:
        """Every provider and whether it can be used now. For `claude-code` this is the
        installed CLI's version and the sign-in state it reports; nothing else is read."""
        from ekara_core.agent.claude_code import detect
        from ekara_core.project.settings import KNOWN_PROVIDERS

        if not isinstance(refresh, bool):
            raise InvalidParams("refresh must be a boolean")
        settings = self.settings.get()
        out = []
        for name in KNOWN_PROVIDERS:
            cfg = settings["providers"].get(name, {})
            entry: dict[str, Any] = {"id": name, "available": bool(cfg.get("configured")),
                                     "remote": name not in ("mock", "ollama")}
            if not entry["available"]:
                entry["reason"] = f"no API key is configured for {name} (agent.set_key)"
            out.append(entry)
        out.append(detect(refresh=refresh))
        return out

    def rpc_providers_test(self, provider: str, model: str | None = None) -> dict[str, Any]:
        """v0.8.1: one real 1-token call with the saved key, as a plain result (agent/connect.py)."""
        from ekara_core.agent.connect import test_connection

        return test_connection(self, provider, model, http_client=self.agent.http_client)

    def rpc_providers_ollama(self) -> dict[str, Any]:
        """v0.8.1: a local Ollama's version and installed models, or why there is none."""
        from ekara_core.agent.connect import detect_ollama

        return detect_ollama(self.settings.get(), http_client=self.agent.http_client)

    def rpc_agent_permission_respond(
        self, request_id: str, allow: bool, remember_for_session: bool = False
    ) -> dict[str, Any]:
        return self.agent.permission_respond(request_id, allow, remember_for_session)

    def rpc_review_get(self, review_id: str) -> dict[str, Any]:
        review = self.reviewer.get(review_id)
        if review is None:
            raise not_found("review", review_id)
        return review
