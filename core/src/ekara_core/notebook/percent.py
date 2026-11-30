"""Percent-format (`# %%`) reader and writer. See docs/spec/notebook-format.md."""

from __future__ import annotations

import re
import shlex

from .model import Cell, CellKind, FormatError, Notebook, new_cell_id

_HEADER = re.compile(r"#\s*%%")
_ESCAPED_ON_WRITE = re.compile(r"^#(\s*)(\\*)%%")
_ESCAPED_ON_READ = re.compile(r"^#(\s*)\\(\\*)%%")
_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_KEY = re.compile(r"([A-Za-z_][A-Za-z0-9_-]*)=")
_WORD = re.compile(r"""(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+""")
_KINDS: dict[str, CellKind] = {"markdown": "markdown", "md": "markdown", "sql": "sql"}


def _tokenize(rest: str, lineno: int) -> tuple[dict[str, str], list[str]]:
    """Tolerant header tokenizer: `key=value` pairs and free title words, never an error."""
    meta: dict[str, str] = {}
    words: list[str] = []
    pos, n = 0, len(rest)
    while pos < n:
        if rest[pos].isspace():
            pos += 1
            continue
        km = _KEY.match(rest, pos)
        if km:
            vstart = km.end()
            value = None
            if vstart < n and rest[vstart] in "'\"":
                wm = _WORD.match(rest, vstart)
                if wm and (wm.end() == n or rest[wm.end()].isspace()):
                    try:
                        value = shlex.split(wm.group(0))[0]
                        pos = wm.end()
                    except (ValueError, IndexError):
                        value = None
            if value is None:
                end = vstart
                while end < n and not rest[end].isspace():
                    end += 1
                value = rest[vstart:end]
                pos = end
            meta[km.group(1)] = value
        else:
            end = pos
            while end < n and not rest[end].isspace():
                end += 1
            words.append(rest[pos:end])
            pos = end
    return meta, words


def _parse_header(line: str, lineno: int) -> tuple[CellKind, str | None, dict[str, str]]:
    rest = line[_HEADER.match(line).end() :].strip()
    kind: CellKind = "python"
    if rest.startswith("["):
        end = rest.find("]")
        if end == -1:
            raise FormatError(f"line {lineno}: unclosed '[' in cell header")
        name = rest[1:end].strip()
        if name not in _KINDS:
            raise FormatError(f"line {lineno}: unknown cell kind [{name}]")
        kind = _KINDS[name]
        rest = rest[end + 1 :]
    meta, words = _tokenize(rest, lineno)
    if words:
        meta["title"] = " ".join(words)
    cell_id = meta.pop("id", None)
    if cell_id is not None and not _ID.fullmatch(cell_id):
        raise FormatError(f"line {lineno}: invalid cell id {cell_id!r}")
    return kind, cell_id, meta


def _strip_trailing_blank(lines: list[str]) -> list[str]:
    while lines and lines[-1].strip() == "":
        lines.pop()
    return lines


def _uncomment(line: str) -> str:
    if line.startswith("# "):
        return line[2:]
    if line.startswith("#"):
        return line[1:]
    return line


def _escape(line: str) -> str:
    """Add one backslash before `%%` so a body line is never read as a header."""
    return _ESCAPED_ON_WRITE.sub(r"#\1\2\\%%", line, count=1)


def _unescape(line: str) -> str:
    return _ESCAPED_ON_READ.sub(r"#\1\2%%", line, count=1)


def parse_percent(text: str) -> Notebook:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    header_idx = [i for i, ln in enumerate(lines) if _HEADER.match(ln)]
    first = header_idx[0] if header_idx else len(lines)
    preamble = "\n".join(lines[:first]).rstrip("\n")

    parsed: list[tuple[CellKind, str | None, dict[str, str], list[str]]] = []
    seen: set[str] = set()
    for n, start in enumerate(header_idx):
        end = header_idx[n + 1] if n + 1 < len(header_idx) else len(lines)
        kind, cell_id, meta = _parse_header(lines[start], start + 1)
        if cell_id is not None:
            if cell_id in seen:
                raise FormatError(f"line {start + 1}: duplicate cell id {cell_id!r}")
            seen.add(cell_id)
        body = [_unescape(b) for b in lines[start + 1 : end]]
        if kind != "python":
            body = [_uncomment(b) for b in body]
        parsed.append((kind, cell_id, meta, _strip_trailing_blank(body)))

    cells: list[Cell] = []
    used = set(seen)
    for kind, cell_id, meta, body in parsed:
        if cell_id is None:
            cell_id = new_cell_id(used)
            used.add(cell_id)
        cells.append(Cell(id=cell_id, kind=kind, source="\n".join(body), meta=meta))
    return Notebook(cells=cells, preamble=preamble)


def _header_line(cell: Cell) -> str:
    parts = ["# %%"]
    if cell.kind != "python":
        parts.append(f"[{cell.kind}]")
    parts.append(f"id={cell.id}")
    for key, value in cell.meta.items():
        if key == "id":
            continue
        if value == "" or any(ch.isspace() for ch in value) or value[0] in "'\"":
            value = shlex.quote(value)
        parts.append(f"{key}={value}")
    return " ".join(parts)


def serialize_percent(nb: Notebook) -> str:
    chunks: list[str] = []
    for cell in nb.cells:
        out = _header_line(cell) + "\n"
        if cell.source:
            body = cell.source.split("\n")
            if cell.kind != "python":
                body = ["#" if b == "" else "# " + b for b in body]
            out += "\n".join(_escape(b) for b in body) + "\n"
        chunks.append(out)
    prefix = nb.preamble + "\n\n" if nb.preamble else ""
    return prefix + "\n".join(chunks)
