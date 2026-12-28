"""Per-run storage (TR-02): `.ekara/runs/<run_id>/{code.py, outputs.json, meta.json}`
plus an append-only index, `.ekara/runs/index.jsonl`, for listing.

A citation names a run id, so it keeps resolving after the cell is edited.
"""

from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path
from typing import Any

from ekara_core._fsutil import atomic_write_text

_RUN_ID = re.compile(r"[0-9a-f]{8,64}")
SUMMARY_KEYS = ("run_id", "cell_id", "status", "started_at", "duration_s", "actor", "error_name")


def summary(meta: dict[str, Any]) -> dict[str, Any]:
    """The RunSummary shape of the RPC contract."""
    out = {k: meta.get(k) for k in SUMMARY_KEYS}
    if out.get("error_name") is None:
        out.pop("error_name")
    if meta.get("truncated"):
        out["truncated"] = True
    if meta.get("kind", "cell") != "cell":
        out["kind"] = meta["kind"]
    if meta.get("notebook"):
        out["notebook"] = meta["notebook"]
    return out


def append_jsonl(path: Path, record: dict[str, Any]) -> None:
    """Append one JSON line, starting a fresh line if a crash left a fragment."""
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, default=str) + "\n"
    with open(path, "a+b") as f:
        if f.seek(0, os.SEEK_END) > 0:
            f.seek(-1, os.SEEK_END)
            if f.read(1) != b"\n":
                line = "\n" + line
        f.write(line.encode("utf-8"))
        f.flush()
        os.fsync(f.fileno())


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    """Every readable JSON object line, oldest first; bad lines are skipped."""
    try:
        data = path.read_bytes()
    except OSError:
        return []
    out: list[dict[str, Any]] = []
    for raw in data.split(b"\n"):
        if not raw.strip():
            continue
        try:
            obj = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            continue
        if isinstance(obj, dict):
            out.append(obj)
    return out


class RunIndex:
    def __init__(self, state_dir: Path) -> None:
        self.dir = state_dir / "runs"
        self.index_path = self.dir / "index.jsonl"
        self._lock = threading.Lock()
        self._records: list[dict[str, Any]] = read_jsonl(self.index_path)
        self._by_id = {r.get("run_id"): r for r in self._records}

    def record(
        self,
        meta: dict[str, Any],
        code: str,
        outputs: list[dict],
    ) -> dict[str, Any]:
        """Store one run. `meta` must hold at least run_id, cell_id, notebook, status,
        started_at, duration_s and actor."""
        run_id = meta["run_id"]
        if not _RUN_ID.fullmatch(run_id):
            raise ValueError(f"bad run id {run_id!r}")
        meta = {"v": 1, "kind": "cell", **meta}
        d = self.dir / run_id
        atomic_write_text(d / "code.py", code)
        atomic_write_text(d / "outputs.json", json.dumps(outputs, default=str))
        atomic_write_text(d / "meta.json", json.dumps(meta, default=str))
        with self._lock:
            append_jsonl(self.index_path, meta)
            self._records.append(meta)
            self._by_id[run_id] = meta
        return meta

    def get(self, run_id: str) -> tuple[dict[str, Any], str, list[dict]] | None:
        if not isinstance(run_id, str) or not _RUN_ID.fullmatch(run_id):
            return None
        d = self.dir / run_id
        try:
            meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
            code = (d / "code.py").read_text(encoding="utf-8")
            outputs = json.loads((d / "outputs.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return meta, code, outputs

    def outputs(self, run_id: str) -> list[dict]:
        got = self.get(run_id)
        return got[2] if got else []

    def list(
        self,
        notebook: str | None = None,
        cell_id: str | None = None,
        limit: int | None = None,
        kind: str | None = None,
    ) -> list[dict[str, Any]]:
        with self._lock:
            recs = list(self._records)
        out = []
        for r in reversed(recs):
            if notebook is not None and r.get("notebook") != notebook:
                continue
            if cell_id is not None and r.get("cell_id") != cell_id:
                continue
            if kind is not None and r.get("kind", "cell") != kind:
                continue
            out.append(r)
            if limit is not None and len(out) >= limit:
                break
        return out

    def last_by_cell(self, notebook: str) -> dict[str, dict[str, Any]]:
        """Latest cell run (not profile runs) per cell id of one notebook."""
        with self._lock:
            recs = list(self._records)
        out: dict[str, dict[str, Any]] = {}
        for r in recs:
            if r.get("notebook") == notebook and r.get("kind", "cell") == "cell":
                out[r["cell_id"]] = r
        return out

    def meta(self, run_id: str) -> dict[str, Any] | None:
        with self._lock:
            return self._by_id.get(run_id)
