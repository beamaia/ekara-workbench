"""Resolve client paths against the project root; nothing may escape it."""

from __future__ import annotations

import os
from pathlib import Path, PurePosixPath

from ekara_core.errors import EkaraError, InvalidParams


def resolve_in_root(root: Path, rel: str) -> Path:
    """Return the absolute path for `rel` (POSIX, relative to `root`).

    Symlinks are resolved, so a link pointing outside the root is rejected too.
    """
    if not isinstance(rel, str) or rel == "":
        raise InvalidParams("path must be a non-empty string")
    if "\x00" in rel:
        raise InvalidParams("path contains a NUL byte")
    pure = PurePosixPath(rel.replace("\\", "/"))
    if pure.is_absolute():
        candidate = Path(rel)
    else:
        candidate = root / Path(*pure.parts)
    resolved = Path(os.path.realpath(candidate))
    root_real = Path(os.path.realpath(root))
    if resolved != root_real and root_real not in resolved.parents:
        raise EkaraError(
            "path_outside_root", f"path escapes the project root: {rel}", path=rel
        )
    return resolved


def to_rel(root: Path, path: Path) -> str:
    """POSIX path of `path` relative to `root` (both resolved)."""
    root_real = Path(os.path.realpath(root))
    p = Path(os.path.realpath(path)) if path.exists() else path
    try:
        return p.relative_to(root_real).as_posix()
    except ValueError:
        try:
            return path.relative_to(root).as_posix()
        except ValueError:
            return path.as_posix()
