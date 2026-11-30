"""Output cache keyed by input hash, plus an append-only run log."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path


def _check_name(value: str) -> None:
    if "/" in value or "\\" in value or value in (".", ".."):
        raise ValueError(f"unsafe path component: {value!r}")


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", dir=path.parent, delete=False
    ) as f:
        tmp = f.name
        try:
            f.write(text)
        except BaseException:
            f.close()
            os.unlink(tmp)
            raise
    os.replace(tmp, path)


class OutputStore:
    def __init__(self, root: Path):
        self.root = Path(root)

    def save(self, cell_id: str, input_hash: str, outputs: list[dict]) -> None:
        _check_name(cell_id)
        _check_name(input_hash)
        d = self.root / cell_id
        _atomic_write(d / f"{input_hash}.json", json.dumps(outputs))
        _atomic_write(d / "latest", input_hash)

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


class RunLog:
    def __init__(self, path: Path):
        self.path = Path(path)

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
        try:
            lines = self.path.read_text(encoding="utf-8").splitlines()
        except OSError:
            return []
        out: list[RunRecord] = []
        for line in lines:
            try:
                rec = RunRecord(**json.loads(line))
            except (ValueError, TypeError):
                continue
            if cell_id is None or rec.cell_id == cell_id:
                out.append(rec)
        return out

    def last_for(
        self, cell_id: str, session_id: str | None = None
    ) -> RunRecord | None:
        for rec in reversed(self.records(cell_id)):
            if session_id is None or rec.session_id == session_id:
                return rec
        return None
