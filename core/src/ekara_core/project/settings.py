"""Project settings, persisted to `.ekara/settings.toml`. Keys are never stored here."""

from __future__ import annotations

import copy
import json
import threading
import tomllib
from pathlib import Path
from typing import Any

from ekara_core._fsutil import atomic_write_text
from ekara_core.errors import InvalidParams

# Providers the app knows; any other `<name>/<model>` needs a base_url in settings.
KNOWN_PROVIDERS = ("mock", "anthropic", "openai", "openrouter", "ollama", "deepseek", "gemini")

DEFAULTS: dict[str, Any] = {
    "model": "mock/ekara-mock",
    "review_model": "",
    "local_only": False,
    "theme": "system",
    "auto_run_accepted": False,
    "budget": {},
    "providers": {},
    # v0.8 (doc 08b): Claude Code's permission mode and Bash commands that need approval.
    # The CLI's path is never a project setting (see agent/claude_code).
    "claude_code": {"permission_mode": "default", "bash_approval": []},
}
CC_PERMISSION_MODES = ("default", "plan")

_THEMES = ("system", "light", "dark")


def _toml_value(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, str):
        return json.dumps(v)  # a JSON string is a valid TOML basic string
    if isinstance(v, list) and all(isinstance(x, str) for x in v):
        return "[" + ", ".join(json.dumps(x) for x in v) + "]"
    raise TypeError(f"cannot write {type(v).__name__} to settings.toml")


def dumps_toml(data: dict[str, Any]) -> str:
    """Write a dict of scalars and (nested) tables as TOML. Enough for settings."""
    lines: list[str] = []
    tables: list[tuple[str, dict]] = []
    for k, v in data.items():
        if isinstance(v, dict):
            tables.append((k, v))
        elif v is not None:
            lines.append(f"{k} = {_toml_value(v)}")

    def table(prefix: str, d: dict) -> None:
        scalars = {k: v for k, v in d.items() if not isinstance(v, dict) and v is not None}
        subs = {k: v for k, v in d.items() if isinstance(v, dict)}
        if scalars or not subs:
            lines.append("")
            lines.append(f"[{prefix}]")
            for k, v in scalars.items():
                lines.append(f"{k} = {_toml_value(v)}")
        for k, v in subs.items():
            table(f"{prefix}.{json.dumps(k)}", v)

    for k, v in tables:
        table(k, v)
    return "\n".join(lines).strip() + "\n"


class SettingsStore:
    def __init__(self, state_dir: Path, configured: Any = None) -> None:
        self.path = state_dir / "settings.toml"
        self._lock = threading.Lock()
        # Callable(provider) -> bool telling whether a key is configured.
        self._configured = configured or (lambda name: False)
        self._data = self._load()

    def _load(self) -> dict[str, Any]:
        data = copy.deepcopy(DEFAULTS)
        try:
            raw = tomllib.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            raw = {}
        for k, v in raw.items():
            if k in data:
                data[k] = v
        cc = data.get("claude_code")
        data["claude_code"] = {**DEFAULTS["claude_code"], **(cc if isinstance(cc, dict) else {})}
        return data

    def raw(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self._data)

    def get(self) -> dict[str, Any]:
        """The Settings shape of the RPC contract."""
        data = self.raw()
        providers: dict[str, dict[str, Any]] = {}
        names = list(KNOWN_PROVIDERS) + [
            n for n in data.get("providers", {}) if n not in KNOWN_PROVIDERS
        ]
        for name in names:
            entry: dict[str, Any] = {
                "configured": name in ("mock", "ollama") or bool(self._configured(name))
            }
            cfg = data.get("providers", {}).get(name, {})
            if cfg.get("base_url"):
                entry["base_url"] = cfg["base_url"]
            if isinstance(cfg.get("vision"), bool):
                entry["vision"] = cfg["vision"]
            providers[name] = entry
        out = {k: v for k, v in data.items() if k != "providers"}
        if not out.get("review_model"):
            out.pop("review_model", None)
        out["providers"] = providers
        return out

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data = copy.deepcopy(self._data)
            for k, v in patch.items():
                if k == "model" or k == "review_model":
                    if not isinstance(v, str) or (k == "model" and "/" not in v):
                        raise InvalidParams(f"{k} must look like '<provider>/<model>'")
                    data[k] = v
                elif k in ("local_only", "auto_run_accepted"):
                    if not isinstance(v, bool):
                        raise InvalidParams(f"{k} must be a boolean")
                    data[k] = v
                elif k == "theme":
                    if v not in _THEMES:
                        raise InvalidParams(f"theme must be one of {_THEMES}")
                    data[k] = v
                elif k == "budget":
                    if not isinstance(v, dict):
                        raise InvalidParams("budget must be an object")
                    budget = dict(data.get("budget", {}))
                    for bk, bv in v.items():
                        if bk not in ("per_turn_usd", "per_day_usd"):
                            raise InvalidParams(f"unknown budget field {bk!r}")
                        if bv is None:
                            budget.pop(bk, None)
                        elif isinstance(bv, (int, float)) and not isinstance(bv, bool) and bv >= 0:
                            budget[bk] = float(bv)
                        else:
                            raise InvalidParams(f"{bk} must be a non-negative number")
                    data["budget"] = budget
                elif k == "providers":
                    if not isinstance(v, dict):
                        raise InvalidParams("providers must be an object")
                    providers = copy.deepcopy(data.get("providers", {}))
                    for name, cfg in v.items():
                        if not isinstance(name, str) or not name.isidentifier():
                            raise InvalidParams(f"bad provider name {name!r}")
                        if not isinstance(cfg, dict):
                            raise InvalidParams("provider settings must be an object")
                        entry = providers.setdefault(name, {})
                        if "base_url" in cfg:
                            url = cfg["base_url"]
                            if url in (None, ""):
                                entry.pop("base_url", None)
                            elif isinstance(url, str) and url.startswith(("http://", "https://")):
                                entry["base_url"] = url
                            else:
                                raise InvalidParams("base_url must be an http(s) URL")
                        if "vision" in cfg:
                            if cfg["vision"] is None:
                                entry.pop("vision", None)
                            elif isinstance(cfg["vision"], bool):
                                entry["vision"] = cfg["vision"]
                            else:
                                raise InvalidParams("vision must be a boolean")
                        # `configured` is derived from the key store; ignore it here.
                        if not entry:
                            providers.pop(name)
                    data["providers"] = providers
                elif k == "claude_code":
                    if not isinstance(v, dict):
                        raise InvalidParams("claude_code must be an object")
                    cc = dict(data.get("claude_code") or {})
                    for ck, cv in v.items():
                        if ck == "permission_mode":
                            if cv not in CC_PERMISSION_MODES:
                                raise InvalidParams(
                                    f"claude_code.permission_mode must be one of {CC_PERMISSION_MODES}")
                            cc[ck] = cv
                        elif ck == "bash_approval":
                            if not isinstance(cv, list) or not all(
                                isinstance(x, str) and x.strip() and len(x) <= 500 for x in cv
                            ) or len(cv) > 100:
                                raise InvalidParams("claude_code.bash_approval must be a list of "
                                                    "up to 100 command patterns")
                            cc[ck] = [x.strip() for x in cv]
                        else:
                            raise InvalidParams(f"unknown claude_code setting {ck!r}")
                    data["claude_code"] = cc
                else:
                    raise InvalidParams(f"unknown setting {k!r}")
            atomic_write_text(self.path, dumps_toml(data))
            self._data = data
        return self.get()
