"""The Claude Code driver (docs 08 and 08b): Ekara drives the user's own installed
`claude` CLI, signed in with their own account or plan.

Ekara never reads, stores, proxies or refreshes Claude credentials and never offers a
Claude sign-in of its own. Detection runs `claude --version` and `claude auth status`
and reports what the CLI says; nothing else about sign-in is handled here.

The CLI is found, in order: the `EKARA_CLAUDE_CLI` environment variable (when set, it
is the only candidate), `claude` on PATH, then the usual install locations. It is never
taken from project settings, so opening a project cannot point Ekara at another program.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

PROVIDER = "claude-code"
LABEL = "Claude Code (your install)"
MIN_VERSION = "2.0.0"
MODELS = ["default", "opus", "sonnet"]
SIGN_IN_REASON = "Run `claude` once in a terminal and sign in"
DISCLOSURE = ("Uses your installed Claude Code and its sign-in. Ekara never sees your "
              "credentials. Your Claude Code account terms and usage limits apply.")
DETECT_TTL_S = 60.0

_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_cache_lock = threading.Lock()


def _version_tuple(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", v)[:3])


def candidates() -> list[str]:
    env = os.environ.get("EKARA_CLAUDE_CLI")
    if env is not None and env.strip():
        return [env.strip()]
    found = []
    on_path = shutil.which("claude")
    if on_path:
        found.append(on_path)
    home = Path.home()
    for p in (home / ".claude" / "local" / "claude", home / ".local" / "bin" / "claude",
              Path("/opt/homebrew/bin/claude"), Path("/usr/local/bin/claude"),
              home / ".npm-global" / "bin" / "claude"):
        if str(p) not in found:
            found.append(str(p))
    return found


def find_cli() -> str | None:
    for c in candidates():
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


def cli_env() -> dict[str, str]:
    """The environment for running the CLI: the user's own, minus Ekara's internals."""
    env = dict(os.environ)
    for k in list(env):
        if k.startswith("EKARA_") and k not in ("EKARA_PROJECT", "EKARA_SCRATCH"):
            env.pop(k)
    return env


def _run(args: list[str], timeout: float = 15.0) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                              env=cli_env(), stdin=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None


def detect(refresh: bool = False) -> dict[str, Any]:
    """`{id, label, available, version, min_version, cli_path, reason?, models, disclosure}`."""
    path = find_cli()
    key = path or ""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and not refresh and now - hit[0] < DETECT_TTL_S:
            return dict(hit[1])
    out: dict[str, Any] = {"id": PROVIDER, "label": LABEL, "available": False, "version": None,
                           "min_version": MIN_VERSION, "cli_path": path, "models": list(MODELS),
                           "disclosure": DISCLOSURE, "remote": True}
    if path is None:
        out["reason"] = ("Claude Code is not installed: install it, then run `claude` once in a "
                         "terminal and sign in")
    else:
        r = _run([path, "--version"])
        m = re.search(r"\d+\.\d+\.\d+", (r.stdout if r else "") or "")
        if r is None or r.returncode != 0 or not m:
            out["reason"] = "`claude --version` did not work: reinstall Claude Code"
        else:
            out["version"] = m.group()
            if _version_tuple(m.group()) < _version_tuple(MIN_VERSION):
                out["reason"] = (f"Claude Code {m.group()} is too old: Ekara needs {MIN_VERSION} "
                                 "or newer (run `claude update`)")
            else:
                auth = _run([path, "auth", "status", "--json"])
                logged_in = None
                if auth is not None and auth.stdout.strip().startswith("{"):
                    try:
                        # Only the yes/no answer is read; nothing else is kept.
                        logged_in = json.loads(auth.stdout).get("loggedIn")
                    except ValueError:
                        logged_in = None
                if logged_in is False:
                    out["reason"] = SIGN_IN_REASON
                else:
                    out["available"] = True
                    if logged_in is None:
                        out["auth"] = "unknown"  # an older CLI without `auth status`
    with _cache_lock:
        _cache[key] = (now, dict(out))
    return out


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()
