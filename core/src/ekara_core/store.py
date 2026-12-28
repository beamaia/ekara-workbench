"""Output cache keyed by input hash, plus an append-only run log."""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, fields
from pathlib import Path

from ekara_core._fsutil import atomic_write_text


def _check_name(value: str) -> None:
    if "/" in value or "\\" in value or value in (".", ".."):
        raise ValueError(f"unsafe path component: {value!r}")


class OutputStore:
    def __init__(self, root: Path):
        self.root = Path(root)

    def save(self, cell_id: str, input_hash: str, outputs: list[dict]) -> None:
        _check_name(cell_id)
        _check_name(input_hash)
        d = self.root / cell_id
        atomic_write_text(d / f"{input_hash}.json", json.dumps(outputs))
        atomic_write_text(d / "latest", input_hash)

    def load(self, cell_id: str, input_hash: str) -> list[dict] | None:
        _check_name(cell_id)
        _check_name(input_hash)
        try:
            return json.loads(
                (self.root / cell_id / f"{input_hash}.json").read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return None

    def latest(self, cell_id: str) -> tuple[str, list[dict]] | None:
        _check_name(cell_id)
        try:
            h = (self.root / cell_id / "latest").read_text(encoding="utf-8").strip()
            _check_name(h)
        except (OSError, ValueError):
            return None
        outputs = self.load(cell_id, h)
        return None if outputs is None else (h, outputs)


@dataclass
class RunRecord:
    run_id: str
    cell_id: str
    session_id: str
    author: str
    code_hash: str
    input_hash: str
    started_at: str
    duration_s: float
    status: str
    error_name: str | None = None
    v: int = 1  # record format version
    notebook: str = ""  # notebook path relative to the project dir, POSIX form
    # Who started the run: {"kind": "user"} or {"kind": "agent", "provider", "model"}.
    actor: dict | None = None


_RECORD_FIELDS = frozenset(f.name for f in fields(RunRecord))


class RunLog:
    def __init__(self, path: Path):
        self.path = Path(path)
        # Parsed records keyed by the file's (size, mtime_ns): the log is append-only,
        # so an unchanged stat means unchanged content.
        self._cache: tuple[tuple[int, int], list[RunRecord]] | None = None

    def append(self, rec: RunRecord) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(asdict(rec)) + "\n"
        with open(self.path, "a+b") as f:
            # A crash can leave a partial last line with no newline; start a
            # fresh line so the new record is not glued onto the fragment.
            if f.seek(0, os.SEEK_END) > 0:
                f.seek(-1, os.SEEK_END)
                if f.read(1) != b"\n":
                    line = "\n" + line
            f.write(line.encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())

    def records(self, cell_id: str | None = None) -> list[RunRecord]:
        """All readable records, oldest first. A line that is not JSON or lacks a
        required field is skipped; unknown keys (from newer writers) are ignored."""
        try:
            st = self.path.stat()
        except OSError:
            return []
        key = (st.st_size, st.st_mtime_ns)
        cached = self._cache
        if cached is not None and cached[0] == key:
            all_recs = cached[1]
        else:
            all_recs = self._parse()
            self._cache = (key, all_recs)
        if cell_id is None:
            return list(all_recs)
        return [r for r in all_recs if r.cell_id == cell_id]

    def _parse(self) -> list[RunRecord]:
        try:
            data = self.path.read_bytes()
        except OSError:
            return []
        out: list[RunRecord] = []
        for raw in data.split(b"\n"):
            # Decoded per line, so one bad byte costs at most its own line.
            line = raw.decode("utf-8", errors="replace")
            try:
                obj = json.loads(line)
                if not isinstance(obj, dict):
                    continue
                rec = RunRecord(**{k: v for k, v in obj.items() if k in _RECORD_FIELDS})
            except (ValueError, TypeError):
                continue
            out.append(rec)
        return out

    def last_for(
        self,
        cell_id: str,
        session_id: str | None = None,
        notebook: str | None = None,
    ) -> RunRecord | None:
        for rec in reversed(self.records(cell_id)):
            if session_id is not None and rec.session_id != session_id:
                continue
            if notebook is not None and rec.notebook != notebook:
                continue
            return rec
        return None
