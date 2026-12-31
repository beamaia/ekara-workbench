"""File activity (FS-01 to FS-06, design doc 07).

A `watchfiles` watcher on the project root records every create, modify, move and
delete to `.ekara/events/files.jsonl` and publishes `file.changed`. Events are
credited to the cell run whose attribution window contains them (start of the run to
finish + 500 ms), otherwise to `external`. Deletions made through Ekara go to
`.ekara/trash/` and can be restored. Paths outside the project root are rejected.
"""

from __future__ import annotations

import base64
import collections
import contextlib
import difflib
import hashlib
import json
import logging
import mimetypes
import os
import re
import shutil
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ekara_core.errors import EkaraError, InvalidParams, not_found
from ekara_core.ids import ulid
from ekara_core.project.paths import resolve_in_root, to_rel
from ekara_core.project.runs import append_jsonl, read_jsonl

if TYPE_CHECKING:
    from ekara_core.project.service import ProjectService

log = logging.getLogger(__name__)

WINDOW_GRACE_S = 0.5
FINALIZE_DELAY_S = 0.9  # after a run ends: grace + watcher debounce
OWN_WRITE_S = 3.0
SHA_MAX_BYTES = 50 * 1024 * 1024
DIFF_MAX_BYTES = 1024 * 1024
DIFF_MAX_LINES = 400
PREVIEW_TEXT_BYTES = 256 * 1024
PREVIEW_IMAGE_BYTES = 5 * 1024 * 1024
SHADOW_ENTRIES = 2000

_IGNORED_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", ".ipynb_checkpoints",
                 ".mypy_cache", ".pytest_cache", ".ruff_cache"}
_ATOMIC_TMP = re.compile(r"^\..+\.[0-9a-f]{32}\.tmp$")
_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"}
_TABLE_SUFFIXES = {".csv", ".tsv", ".parquet"}
EXTERNAL = {"kind": "external"}
USER = {"kind": "user"}


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def _sha256(path: Path, size: int) -> str | None:
    if size > SHA_MAX_BYTES:
        return None
    h = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    except OSError:
        return None
    return h.hexdigest()


def _read_text(path: Path, size: int) -> str | None:
    if size > DIFF_MAX_BYTES:
        return None
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in data[:8192]:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


class FileActivity:
    def __init__(self, service: ProjectService, start: bool = True) -> None:
        self.service = service
        self.root = service.root
        self.log_path = service.state_dir / "events" / "files.jsonl"
        self.trash_dir = service.state_dir / "trash"
        self.scratch_dir = service.state_dir / "scratch"
        self._lock = threading.Lock()
        self._windows: dict[str, dict[str, Any]] = {}
        self._own: dict[str, float] = {}  # abs path -> expiry (monotonic)
        self._shadow: collections.OrderedDict[str, tuple[str, str]] = collections.OrderedDict()
        self._sha: dict[str, str] = {}  # rel -> last known sha (for move detection)
        # Files already there when the watcher started: rel -> (size, mtime_ns). A watcher can
        # report a file written just before it started, seconds later (macOS FSEvents, slow
        # runners); that is not a change made while Ekara was watching.
        self._at_start: dict[str, tuple[int, int]] = {}
        self._watch_t0_ns = 0
        self._known: set[str] = set()  # rels the watcher has seen exist
        self._events: list[dict[str, Any]] = _dedupe(read_jsonl(self.log_path))
        self._stop = threading.Event()
        self.ready = threading.Event()
        self._thread: threading.Thread | None = None
        if start:
            self._thread = threading.Thread(target=self._watch, name="ekara-files", daemon=True)
            self._thread.start()

    def close(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(5)

    # ---- attribution windows -----------------------------------------------------------

    def open_window(self, run_id: str, actor: dict, turn_id: str | None = None) -> None:
        with self._lock:
            self._windows[run_id] = {
                "run_id": run_id, "actor": actor, "turn_id": turn_id,
                "start": time.time(), "end": None,
            }

    def close_window(self, run_id: str) -> None:
        with self._lock:
            w = self._windows.get(run_id)
            if w is not None:
                w["end"] = time.time()
                # Watcher events land within the grace period plus its debounce.
                t = threading.Timer(FINALIZE_DELAY_S, self._finalize_run, args=(run_id,))
                t.daemon = True
                t.start()
            # Forget windows that closed long ago.
            cutoff = time.time() - 600
            for rid in [r for r, w in self._windows.items() if w["end"] and w["end"] < cutoff]:
                del self._windows[rid]

    def open_tool_window(self, tool_call_id: str, actor: dict, turn_id: str | None,
                         path: str | None = None) -> None:
        """A Claude Code tool call is about to run (doc 08 CC-03): files it writes are
        credited to its turn and tool call. `path` is the one file a Write or Edit call
        targets: that window claims only that file. Opening an open window again changes
        nothing."""
        key = f"tool:{tool_call_id}"
        with self._lock:
            w = self._windows.get(key)
            if w is not None and w["end"] is None:
                return
            # File mtimes come from the kernel's coarse clock and can read a few ms before
            # time.time(): `slack` lets a write that lands just after the start count.
            self._windows[key] = {"run_id": None, "tool_call_id": tool_call_id, "actor": actor,
                                  "turn_id": turn_id, "start": time.time(), "end": None,
                                  "slack": 0.05, "path": path}

    def close_tool_window(self, tool_call_id: str) -> None:
        with self._lock:
            w = self._windows.get(f"tool:{tool_call_id}")
            if w is not None and w["end"] is None:
                w["end"] = time.time()
            cutoff = time.time() - 600
            for key in [k for k, w in self._windows.items() if w["end"] and w["end"] < cutoff]:
                del self._windows[key]

    def record_outside_event(self, op: str, abs_path: Path, actor: dict, turn_id: str | None,
                             tool_call_id: str | None) -> dict[str, Any]:
        """A file outside the project that a tool call wrote with the user's approval: the
        watcher does not see it, so it is recorded here, marked `outside_project`."""
        size = abs_path.stat().st_size if abs_path.is_file() else None
        return self._record({"op": op, "path": str(abs_path), "abs_path": str(abs_path),
                             "size": size, "actor": actor, "turn_id": turn_id,
                             "tool_call_id": tool_call_id, "outside_project": True})

    def _attribute(self, t: float, abs_path: str | None = None
                   ) -> tuple[dict, str | None, str | None, list[str], str | None]:
        """Credit time `t` (a file's mtime) to the run that was executing then.

        Runs are serialized per kernel, so normally one window contains `t`. Only when
        none does is the grace period after a run's end used (writes flushed late),
        and then the run that ended most recently before `t` wins (MLE-r1-02).
        """
        with self._lock:
            windows = list(self._windows.values())
        # A window that names its file claims only that file, and claims it first.
        windows = [w for w in windows if not w.get("path") or w["path"] == abs_path]
        near = [w for w in windows if w["start"] - w.get("slack", 0.0) <= t
                and (w["end"] is None or t <= w["end"])]
        named = [w for w in near if w.get("path")]
        inside = named or [w for w in near if w["start"] <= t] or near
        if inside:
            inside.sort(key=lambda w: w["start"])
            w = inside[-1]
            runs = [h["run_id"] for h in inside if h.get("run_id")]
            overlap = runs if len(runs) > 1 else []
            return w["actor"], w["run_id"], w["turn_id"], overlap, w.get("tool_call_id")
        grace = [w for w in windows
                 if w["end"] is not None and w["end"] < t <= w["end"] + WINDOW_GRACE_S]
        if grace:
            w = max(grace, key=lambda w: w["end"])
            return w["actor"], w["run_id"], w["turn_id"], [], w.get("tool_call_id")
        return dict(EXTERNAL), None, None, [], None

    # ---- own writes ----------------------------------------------------------------------

    def expect_own_write(self, abs_path: Path) -> None:
        """Ekara itself is about to write this path (a notebook save): don't log it."""
        with self._lock:
            self._own[str(abs_path)] = time.monotonic() + OWN_WRITE_S

    def _is_own(self, abs_path: str) -> bool:
        with self._lock:
            exp = self._own.get(abs_path)
            if exp is None:
                return False
            if exp < time.monotonic():
                del self._own[abs_path]
                return False
            return True

    # ---- the event log ---------------------------------------------------------------------

    def _merge_repeat(self, event: dict[str, Any]) -> dict[str, Any] | None:
        """All watcher events for one path within one run become one event (T5): the
        first one, with `count` (raw events), `first_op`, and the latest size, sha256
        and diff. A file created and then written stays a `create`; one that ends up
        deleted becomes a `delete`. The updated event is appended with the same id;
        readers keep the last line per id."""
        run_id = event.get("run_id")
        if not run_id or event.get("op") not in ("create", "modify", "delete"):
            return None
        with self._lock:
            for i in range(len(self._events) - 1, max(-1, len(self._events) - 2000), -1):
                prev = self._events[i]
                if prev.get("run_id") != run_id or prev.get("path") != event["path"]:
                    continue
                if prev.get("op") not in ("create", "modify", "delete"):
                    return None
                first_op = prev.get("first_op", prev.get("op"))
                op = event["op"]
                if op != "delete" and first_op == "create":
                    op = "create"
                merged = {**prev, "op": op, "first_op": first_op,
                          "count": int(prev.get("count", 1)) + 1, "ts": _now_iso(),
                          "first_ts": prev.get("first_ts", prev.get("ts"))}
                for k in ("size", "sha256", "diff", "abs_path"):
                    if k in event:
                        merged[k] = event[k]
                if op == "delete":
                    merged.pop("size", None)
                    merged.pop("sha256", None)
                self._events[i] = merged
                append_jsonl(self.log_path, merged)
                return merged
        return None

    def _finalize_run(self, run_id: str) -> None:
        """After a run's window closed: re-read size and sha256 of each path it wrote
        and re-send its event with `final: true` (T5)."""
        with self._lock:
            idx = [i for i, e in enumerate(self._events) if e.get("run_id") == run_id]
        for i in idx:
            with self._lock:
                ev = self._events[i]
            p = Path(ev.get("abs_path", ""))
            updated = dict(ev)
            if ev.get("op") != "delete" and p.is_file():
                try:
                    size = p.stat().st_size
                except OSError:
                    continue
                updated["size"] = size
                sha = _sha256(p, size)
                if sha:
                    updated["sha256"] = sha
            if updated != ev:
                with self._lock:
                    self._events[i] = updated
                    append_jsonl(self.log_path, updated)
            self.service.bus.emit("file.changed", {"event": updated, "final": True})

    def _record(self, event: dict[str, Any]) -> dict[str, Any]:
        event = {k: v for k, v in event.items() if v is not None and v != []}
        merged = self._merge_repeat(event)
        if merged is not None:
            self.service.bus.emit("file.changed", {"event": merged})
            return merged
        event = {"v": 1, "file_event_id": ulid(), "ts": _now_iso(), **event}
        event = {k: v for k, v in event.items() if v is not None and v != []}
        event.setdefault("first_op", event.get("op"))
        with self._lock:
            append_jsonl(self.log_path, event)
            self._events.append(event)
        self.service.bus.emit("file.changed", {"event": event})
        return event

    def _event_fields(self, abs_path: Path) -> dict[str, Any]:
        return {"path": to_rel(self.root, abs_path), "abs_path": str(abs_path)}

    def record_user_event(self, op: str, abs_path: Path, **extra: Any) -> dict[str, Any]:
        size = abs_path.stat().st_size if abs_path.is_file() else None
        return self._record({"op": op, **self._event_fields(abs_path), "size": size,
                             "actor": dict(USER), **extra})

    def record_agent_event(self, op: str, abs_path: Path, actor: dict, turn_id: str | None,
                           **extra: Any) -> dict[str, Any]:
        size = abs_path.stat().st_size if abs_path.is_file() else None
        return self._record({"op": op, **self._event_fields(abs_path), "size": size,
                             "actor": actor, "turn_id": turn_id, **extra})

    def events(self, limit: int | None = None, collapse: bool = False) -> list[dict[str, Any]]:
        with self._lock:
            evs = list(self._events)
        evs.sort(key=lambda e: str(e.get("ts", "")))
        evs.reverse()
        if collapse:
            by_path: dict[str, dict[str, Any]] = {}
            for e in evs:  # newest first
                p = e.get("path", "")
                n = int(e.get("count", 1))
                first = e.get("first_ts", e.get("ts"))
                first_op = e.get("first_op", e.get("op"))
                if p not in by_path:
                    by_path[p] = {**e, "count": n, "first_ts": first, "first_op": first_op}
                else:
                    agg = by_path[p]
                    agg["count"] += n
                    if str(first) <= str(agg["first_ts"]):
                        agg["first_ts"] = first
                        agg["first_op"] = first_op
            evs = list(by_path.values())[:limit] if limit is not None else list(by_path.values())
            # The size now, not the size at the event (CV-r5, MLE-r5): Ekara's own
            # notebook saves are not logged as events, so a new notebook stayed "16 B".
            for e in evs:
                if e.get("op") == "delete" or not e.get("path"):
                    continue
                try:
                    e["current_size"] = (self.root / e["path"]).stat().st_size
                except OSError:
                    pass
            return evs
        return evs[:limit] if limit is not None else evs

    def event(self, file_event_id: str) -> dict[str, Any] | None:
        with self._lock:
            for e in reversed(self._events):
                if e.get("file_event_id") == file_event_id:
                    return e
        return None

    # ---- watcher ---------------------------------------------------------------------------

    def _ignored(self, abs_path: str) -> bool:
        try:
            rel = Path(abs_path).relative_to(self.root)
        except ValueError:
            return True
        parts = rel.parts
        if not parts:
            return True
        if parts[0] == ".ekara":
            if len(parts) < 3 or parts[1] != "scratch":
                return True
            # ipykernel's own per-cell code files in TMPDIR are noise (UI ask 7).
            return len(parts) > 3 and parts[3].startswith("ipykernel_")
        if any(p in _IGNORED_DIRS for p in parts):
            return True
        name = parts[-1]
        return bool(_ATOMIC_TMP.match(name)) or name.startswith(".keys.")

    def _watch(self) -> None:
        try:
            from watchfiles._rust_notify import RustNotify
        except ImportError:  # pragma: no cover
            log.warning("watchfiles not available; file activity is off")
            self.ready.set()
            return
        self._watch_t0_ns = time.time_ns()
        try:
            notify = RustNotify([str(self.root)], False, False, 300, True, True)
        except Exception:
            log.exception("could not start the file watcher")
            self.ready.set()
            return
        with notify as watcher:
            # After the watch starts, so nothing written from here on is missed.
            self._snapshot_existing()
            self.ready.set()
            while not self._stop.is_set():
                raw = watcher.watch(100, 50, 1000, self._stop)
                if raw in ("timeout", "signal"):
                    continue
                if raw == "stop":
                    return
                try:
                    self._handle(raw)
                except Exception:
                    log.exception("handling file changes failed")

    def _snapshot_existing(self) -> None:
        for dirpath, dirnames, filenames in os.walk(self.root):
            top = os.path.samefile(dirpath, self.root)
            dirnames[:] = [d for d in dirnames if (top and d == ".ekara")
                           or not self._ignored(os.path.join(dirpath, d, "x"))]
            for name in filenames:
                path = os.path.join(dirpath, name)
                if self._ignored(path):
                    continue
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                self._at_start[to_rel(self.root, Path(path))] = (st.st_size, st.st_mtime_ns)

    def _from_before_start(self, rel: str, st: os.stat_result) -> bool:
        """The event is for a file as it was before the watcher started (a late report)."""
        seen = self._at_start.get(rel)
        return (seen is not None and seen == (st.st_size, st.st_mtime_ns)
                and st.st_mtime_ns < self._watch_t0_ns)

    def _handle(self, raw: set[tuple[int, str]]) -> None:
        # Latest change per path wins (1 added, 2 modified, 3 deleted).
        changes: dict[str, int] = {}
        for change, path in sorted(raw, key=lambda c: c[1]):
            if self._ignored(path):
                continue
            prev = changes.get(path)
            if prev == 1 and change == 2:
                continue  # created then written: still a create
            changes[path] = change
        if not changes:
            return
        added = [p for p, c in changes.items() if c != 3 and os.path.isfile(p)]
        deleted = [p for p, c in changes.items() if c == 3 and not os.path.exists(p)]
        now = time.time()
        moved_from: dict[str, str] = {}
        for d in deleted:
            sha = self._sha.get(to_rel(self.root, Path(d)))
            if not sha:
                continue
            for a in added:
                if a not in moved_from and changes[a] == 1 and self._file_sha(a) == sha:
                    moved_from[a] = d
                    break
        for path, change in changes.items():
            if path in moved_from.values():
                continue
            if self._is_own(path) and not self.service.doc_changed_externally(path):
                # Ekara's own notebook save: keep the shadow current, log nothing.
                self._remember(Path(path))
                continue
            if change == 3:
                if os.path.exists(path):
                    continue
                rel = to_rel(self.root, Path(path))
                if rel not in self._known and rel not in self._at_start:
                    # Made and removed between two looks (tempfile's probe file in the kernel's
                    # TMPDIR, an editor's backup): there was never a file to report gone.
                    continue
                self._known.discard(rel)
                actor, run_id, turn_id, overlap, tcid = self._attribute(now, path)
                self._at_start.pop(rel, None)
                self._sha.pop(rel, None)
                self._shadow.pop(rel, None)
                self._record({"op": "delete", "path": rel, "abs_path": path, "actor": actor,
                              "run_id": run_id, "turn_id": turn_id, "overlap": overlap,
                              "tool_call_id": tcid})
                continue
            p = Path(path)
            if not p.is_file():
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            rel = to_rel(self.root, p)
            if self._from_before_start(rel, st):
                continue
            actor, run_id, turn_id, overlap, tcid = self._attribute(min(st.st_mtime, now),
                                                                    os.path.realpath(path))
            if path in moved_from:
                src_rel = to_rel(self.root, Path(moved_from[path]))
                self._sha.pop(src_rel, None)
                self._shadow.pop(src_rel, None)
                self._remember(p)
                self._record({"op": "move", "path": rel, "abs_path": path, "src": src_rel,
                              "size": st.st_size, "actor": actor, "run_id": run_id,
                              "turn_id": turn_id, "overlap": overlap, "tool_call_id": tcid})
                continue
            # FSEvents keeps a file's "created" flag on later writes: a file Ekara already knew
            # (seen, or there at start) is modified, not created.
            op = "create" if change == 1 and rel not in self._sha and rel not in self._at_start else "modify"
            old = self._shadow.get(rel)
            sha = self._remember(p, st.st_size)
            if op == "modify" and old is not None and sha == old[0]:
                continue  # touched, content unchanged
            diff = None
            if op == "modify" and old is not None:
                new_text = self._shadow.get(rel, (None, None))[1]
                if new_text is not None:
                    diff = self._diff(rel, old[1], new_text)
            self._record({"op": op, "path": rel, "abs_path": path, "size": st.st_size,
                          "sha256": sha, "actor": actor, "run_id": run_id, "turn_id": turn_id,
                          "overlap": overlap, "diff": diff, "tool_call_id": tcid})
            self.service.on_file_changed(p, actor)

    def _file_sha(self, path: str) -> str | None:
        try:
            return _sha256(Path(path), os.path.getsize(path))
        except OSError:
            return None

    def _remember(self, p: Path, size: int | None = None) -> str | None:
        try:
            size = p.stat().st_size if size is None else size
        except OSError:
            return None
        rel = to_rel(self.root, p)
        self._known.add(rel)
        sha = _sha256(p, size)
        if sha:
            self._sha[rel] = sha
        text = _read_text(p, size)
        if text is not None and sha:
            self._shadow[rel] = (sha, text)
            self._shadow.move_to_end(rel)
            while len(self._shadow) > SHADOW_ENTRIES:
                self._shadow.popitem(last=False)
        else:
            self._shadow.pop(rel, None)
        return sha

    @staticmethod
    def _diff(rel: str, old: str, new: str) -> str:
        lines = list(difflib.unified_diff(
            old.splitlines(keepends=True), new.splitlines(keepends=True),
            fromfile=f"a/{rel}", tofile=f"b/{rel}",
        ))
        if len(lines) > DIFF_MAX_LINES:
            lines = lines[:DIFF_MAX_LINES] + [f"... diff truncated ({len(lines)} lines)\n"]
        return "".join(lines)

    # ---- operations (RPC) -----------------------------------------------------------------

    def _check_movable(self, abs_path: Path, rel: str) -> None:
        parts = Path(rel).parts
        if parts and parts[0] == ".ekara" and (len(parts) < 3 or parts[1] != "scratch"):
            raise EkaraError("forbidden", f"Ekara's own state cannot be changed here: {rel}")
        if abs_path == self.root:
            raise EkaraError("forbidden", "the project root cannot be moved or deleted")

    def move(self, src: str, dst: str) -> dict[str, Any]:
        src_abs = resolve_in_root(self.root, src)
        dst_abs = resolve_in_root(self.root, dst)
        src_rel, dst_rel = to_rel(self.root, src_abs), to_rel(self.root, dst_abs)
        self._check_movable(src_abs, src_rel)
        self._check_movable(dst_abs, dst_rel)
        if not src_abs.exists():
            raise not_found("file", src_rel)
        if dst_abs.exists():
            raise EkaraError("exists", f"destination exists: {dst_rel}", path=dst_rel)
        self.service.forget_document(src_rel)
        dst_abs.parent.mkdir(parents=True, exist_ok=True)
        self.expect_own_write(src_abs)
        self.expect_own_write(dst_abs)
        shutil.move(str(src_abs), str(dst_abs))
        self._at_start.pop(src_rel, None)
        if dst_abs.is_file():
            self._sha.pop(src_rel, None)
            self._shadow.pop(src_rel, None)
            self._remember(dst_abs)
        return self.record_user_event("move", dst_abs, src=src_rel)

    def delete(self, path: str) -> dict[str, Any]:
        abs_path = resolve_in_root(self.root, path)
        rel = to_rel(self.root, abs_path)
        self._check_movable(abs_path, rel)
        if not abs_path.exists() and not abs_path.is_symlink():
            raise not_found("file", rel)
        self.service.forget_document(rel)
        event_id = ulid()
        dest_dir = self.trash_dir / event_id
        dest_dir.mkdir(parents=True)
        dest = dest_dir / abs_path.name
        size = abs_path.stat().st_size if abs_path.is_file() else None
        self.expect_own_write(abs_path)
        shutil.move(str(abs_path), str(dest))
        trash_rel = to_rel(self.root, dest)
        (dest_dir / "meta.json").write_text(json.dumps(
            {"original_path": rel, "deleted_at": _now_iso(), "file_event_id": event_id}
        ))
        self._at_start.pop(rel, None)
        self._sha.pop(rel, None)
        self._shadow.pop(rel, None)
        event = {"v": 1, "file_event_id": event_id, "ts": _now_iso(), "op": "delete",
                 "path": rel, "abs_path": str(abs_path), "size": size, "actor": dict(USER),
                 "trash_path": trash_rel}
        event = {k: v for k, v in event.items() if v is not None}
        with self._lock:
            append_jsonl(self.log_path, event)
            self._events.append(event)
        self.service.bus.emit("file.changed", {"event": event})
        return event

    def preserve(self, abs_path: Path, reason: str) -> dict[str, Any]:
        """Copy a file's current contents to `.ekara/trash/` before Ekara overwrites
        it, and log a file event with `trash_path`, so it can be restored."""
        rel = to_rel(self.root, abs_path)
        event_id = ulid()
        dest_dir = self.trash_dir / event_id
        dest_dir.mkdir(parents=True)
        dest = dest_dir / abs_path.name
        shutil.copy2(abs_path, dest)
        (dest_dir / "meta.json").write_text(json.dumps(
            {"original_path": rel, "kept_at": _now_iso(), "file_event_id": event_id,
             "reason": reason}))
        event = {"v": 1, "file_event_id": event_id, "ts": _now_iso(), "op": "modify",
                 "first_op": "modify", "path": rel, "abs_path": str(abs_path),
                 "size": dest.stat().st_size, "actor": dict(USER),
                 "trash_path": to_rel(self.root, dest), "reason": reason}
        with self._lock:
            append_jsonl(self.log_path, event)
            self._events.append(event)
        self.service.bus.emit("file.changed", {"event": event})
        return event

    def restore(self, file_event_id: str) -> dict[str, Any]:
        ev = self.event(file_event_id)
        if ev is None:
            raise not_found("file event", file_event_id)
        if not ev.get("trash_path"):
            raise EkaraError("not_restorable", "only files Ekara put in its trash can be restored")
        src = self.root / ev["trash_path"]
        if not src.exists() and not src.is_symlink():
            raise EkaraError("not_restorable", "the trashed file is gone (already restored?)")
        dst = resolve_in_root(self.root, ev["path"])
        if dst.exists():
            raise EkaraError("exists", f"a file already exists at {ev['path']}", path=ev["path"])
        dst.parent.mkdir(parents=True, exist_ok=True)
        self.expect_own_write(dst)
        shutil.move(str(src), str(dst))
        with contextlib.suppress(OSError):
            (src.parent / "meta.json").unlink()
            src.parent.rmdir()
        if dst.is_file():
            self._remember(dst)
        return self.record_user_event("restore", dst, restored_from=file_event_id)

    def preview(self, path: str) -> dict[str, Any]:
        abs_path = resolve_in_root(self.root, path)
        if not abs_path.is_file():
            raise not_found("file", to_rel(self.root, abs_path))
        size = abs_path.stat().st_size
        suffix = abs_path.suffix.lower()
        out: dict[str, Any] = {"size": size, "path": to_rel(self.root, abs_path),
                               "abs_path": str(abs_path)}
        if suffix in _IMAGE_SUFFIXES and size <= PREVIEW_IMAGE_BYTES:
            mime = mimetypes.guess_type(abs_path.name)[0] or "application/octet-stream"
            data = base64.b64encode(abs_path.read_bytes()).decode()
            return {**out, "kind": "image", "data_url": f"data:{mime};base64,{data}"}
        if suffix in _TABLE_SUFFIXES:
            table = _table_preview(abs_path)
            if table is not None:
                return {**out, "kind": "table", "table": table}
        with open(abs_path, "rb") as f:
            head = f.read(PREVIEW_TEXT_BYTES + 1)
        if b"\x00" not in head[:8192]:
            try:
                text = head[:PREVIEW_TEXT_BYTES].decode("utf-8")
            except UnicodeDecodeError as e:
                if e.start < PREVIEW_TEXT_BYTES - 4:
                    return {**out, "kind": "binary"}
                text = head[: e.start].decode("utf-8")
            return {**out, "kind": "text", "text": text, "truncated": len(head) > PREVIEW_TEXT_BYTES}
        return {**out, "kind": "binary"}

    def scratch(self) -> list[dict[str, Any]]:
        out = []
        if not self.scratch_dir.is_dir():
            return out
        for session in sorted(self.scratch_dir.iterdir()):
            if not session.is_dir():
                continue
            for dirpath, _dirs, files in os.walk(session):
                for name in sorted(files):
                    p = Path(dirpath) / name
                    try:
                        st = p.stat()
                    except OSError:
                        continue
                    out.append({"session": session.name, "path": to_rel(self.root, p),
                                "abs_path": str(p), "size": st.st_size,
                                "mtime": datetime.fromtimestamp(st.st_mtime, UTC).isoformat()})
        return out


def _dedupe(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep the last line per file_event_id, at the position of its first line."""
    index: dict[str, int] = {}
    out: list[dict[str, Any]] = []
    for e in events:
        fid = e.get("file_event_id")
        if fid in index:
            out[index[fid]] = e
        else:
            if fid:
                index[fid] = len(out)
            out.append(e)
    return out


def _count_rows(path: Path) -> int | None:
    try:
        import duckdb

        lit = "'" + str(path).replace("'", "''") + "'"
        fn = "read_parquet" if path.suffix.lower() == ".parquet" else "read_csv_auto"
        return int(duckdb.sql(f"SELECT count(*) FROM {fn}({lit})").fetchall()[0][0])
    except Exception:  # noqa: BLE001 - shape is a bonus
        return None


def _table_preview(path: Path, limit: int = 100) -> dict[str, Any] | None:
    try:
        import pandas as pd

        if path.suffix.lower() == ".parquet":
            df = pd.read_parquet(path)
        else:
            sep = "\t" if path.suffix.lower() == ".tsv" else ","
            df = pd.read_csv(path, sep=sep, nrows=limit + 1)
    except Exception:  # noqa: BLE001 - not a readable table: fall back to text
        return None
    head = df.head(limit)
    rows = json.loads(head.to_json(orient="values", date_format="iso", default_handler=str))
    total = len(df) if len(df) <= limit else _count_rows(path)
    return {
        "columns": [{"name": str(c), "dtype": str(t)} for c, t in head.dtypes.items()],
        "rows": rows,
        "truncated": len(df) > limit,
        "shape": [total, int(df.shape[1])],
    }


def check_limit(limit: Any) -> int | None:
    if limit is None:
        return None
    if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
        raise InvalidParams("limit must be a non-negative integer")
    return limit
