"""Percent-format (`# %%`) reader and writer. See docs/spec/notebook-format.md."""

from __future__ import annotations

import re
import shlex

from .model import Cell, CellKind, FormatError, Notebook, new_cell_id

_HEADER = re.compile(r"#\s*%%")
_ESCAPED_ON_WRITE = re.compile(r"^#(\s*)(\\*)%%")
_ESCAPED_ON_READ = re.compile(r"^#(\s*)\\(\\*)%%")
_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_META_KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_-]*")
_KEY = re.compile(rf"({_META_KEY.pattern})=")
_LINE_BREAK = re.compile(r"\r\n|\r|\n")
_QUOTED = re.compile(r"""(?:'[^']*'|"(?:\\.|[^"\\])*")+""")
_KIND_TOKEN = re.compile(r"\[([^\]\s]*)\]")
_KINDS: dict[str, CellKind] = {"markdown": "markdown", "md": "markdown", "sql": "sql"}


def _word_end(text: str, pos: int) -> int:
    while pos < len(text) and not text[pos].isspace():
        pos += 1
    return pos


def _balanced_end(text: str, start: int) -> int | None:
    """Index just past the bracket that closes `text[start]`, or None if it never closes.

    Brackets inside JSON double-quoted strings do not count.
    """
    depth, in_str, i = 0, False, start
    while i < len(text):
        ch = text[i]
        if in_str:
            if ch == "\\":
                i += 1
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return None


def _read_value(rest: str, vstart: int) -> tuple[str, int]:
    """Read the value of a `key=value` token starting at `vstart`; return (value, end)."""
    if rest[vstart : vstart + 1] in ("[", "{"):
        end = _balanced_end(rest, vstart)
        if end is not None:
            return rest[vstart:end], end
    elif rest[vstart : vstart + 1] in ("'", '"'):
        m = _QUOTED.match(rest, vstart)
        if m and _word_end(rest, m.end()) == m.end():
            try:
                return shlex.split(m.group(0))[0], m.end()
            except (ValueError, IndexError):
                pass
        # Not one whole quoted string (e.g. `"a"b`): keep it raw, spaces inside quotes included.
        end = _word_end(rest, m.end() if m else vstart)
        return rest[vstart:end], end
    end = _word_end(rest, vstart)
    return rest[vstart:end], end


def _tokenize(
    rest: str, kind: CellKind | None
) -> tuple[CellKind | None, dict[str, str], list[str]]:
    """Tolerant header tokenizer: `key=value` pairs, one `[kind]` token and free title
    words. Never an error."""
    meta: dict[str, str] = {}
    words: list[str] = []
    pos, n = 0, len(rest)
    while pos < n:
        if rest[pos].isspace():
            pos += 1
            continue
        km = _KEY.match(rest, pos)
        if km:
            meta[km.group(1)], pos = _read_value(rest, km.end())
            continue
        end = _word_end(rest, pos)
        word = rest[pos:end]
        token = _KIND_TOKEN.fullmatch(word)
        if kind is None and token and token.group(1) in _KINDS:
            kind = _KINDS[token.group(1)]
        else:
            words.append(word)
        pos = end
    return kind, meta, words


def _parse_header(line: str, lineno: int) -> tuple[CellKind, str | None, dict[str, str]]:
    rest = line[_HEADER.match(line).end() :].strip()
    kind: CellKind | None = None
    if rest.startswith("["):
        end = rest.find("]")
        if end == -1:
            raise FormatError(f"line {lineno}: unclosed '[' in cell header")
        name = rest[1:end].strip()
        if name not in _KINDS:
            raise FormatError(f"line {lineno}: unknown cell kind [{name}]")
        kind = _KINDS[name]
        rest = rest[end + 1 :]
    kind, meta, words = _tokenize(rest, kind)
    if words:
        meta["title"] = " ".join(words)
    cell_id = meta.pop("id", None)
    if cell_id is not None and not _ID.fullmatch(cell_id):
        raise FormatError(f"line {lineno}: invalid cell id {cell_id!r}")
    return kind or "python", cell_id, meta


def _normalize_newlines(text: str) -> str:
    return _LINE_BREAK.sub("\n", text)


def check_meta(meta: dict[str, str], where: str) -> None:
    """Raise FormatError unless every key and value can be written into a header line."""
    for key, value in meta.items():
        if not isinstance(key, str) or not _META_KEY.fullmatch(key):
            raise FormatError(f"{where}: invalid meta key {key!r}")
        if not isinstance(value, str):
            raise FormatError(f"{where}: meta {key!r} is not a string")
        if any(ord(ch) < 32 and ch != "\t" for ch in value):
            raise FormatError(f"{where}: meta {key!r} contains a control character")


def check_preamble(preamble: str) -> None:
    """Raise FormatError if a preamble line would be read back as a cell header."""
    if not isinstance(preamble, str):
        raise FormatError("preamble is not a string")
    for lineno, line in enumerate(_LINE_BREAK.split(preamble), start=1):
        if _HEADER.match(line):
            raise FormatError(f"preamble line {lineno}: looks like a cell header")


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
    lines = _normalize_newlines(text).split("\n")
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
    generated: set[str] = set()
    for kind, cell_id, meta, body in parsed:
        if cell_id is None:
            cell_id = new_cell_id(used)
            used.add(cell_id)
            generated.add(cell_id)
        cells.append(Cell(id=cell_id, kind=kind, source="\n".join(body), meta=meta))
    return Notebook(cells=cells, preamble=preamble, generated_ids=generated)


def _format_value(value: str) -> str:
    """Write a meta value so that `_read_value` reads it back unchanged."""
    if value[:1] in ("[", "{"):
        # JSON-like values are written raw if they read back as exactly one balanced value.
        return value if _balanced_end(value, 0) == len(value) else shlex.quote(value)
    if value == "" or any(ch.isspace() for ch in value) or value[0] in "'\"":
        return shlex.quote(value)
    return value


def _header_line(cell: Cell) -> str:
    if not _ID.fullmatch(cell.id):
        raise FormatError(f"invalid cell id {cell.id!r}")
    check_meta(cell.meta, f"cell {cell.id!r}")
    parts = ["# %%"]
    if cell.kind != "python":
        parts.append(f"[{cell.kind}]")
    parts.append(f"id={cell.id}")
    for key, value in cell.meta.items():
        if key == "id":
            continue
        parts.append(f"{key}={_format_value(value)}")
    return " ".join(parts)


def serialize_percent(nb: Notebook) -> str:
    """Write `nb` in percent format. Raises FormatError for anything that would not read
    back as the same cells (bad ids or meta, a header-like preamble line)."""
    check_preamble(nb.preamble)
    chunks: list[str] = []
    for cell in nb.cells:
        out = _header_line(cell) + "\n"
        if cell.source:
            body = _normalize_newlines(cell.source).split("\n")
            if cell.kind != "python":
                body = ["#" if b == "" else "# " + b for b in body]
            out += "\n".join(_escape(b) for b in body) + "\n"
        chunks.append(out)
    prefix = _normalize_newlines(nb.preamble) + "\n\n" if nb.preamble else ""
    return prefix + "\n".join(chunks)
