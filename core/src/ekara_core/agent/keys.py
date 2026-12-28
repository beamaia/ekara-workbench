"""API keys, stored outside the project (AG-02).

The OS keychain is used through `keyring` when a working backend exists. Otherwise
keys go to `<config>/keys.toml` with mode 0600, where `<config>` is
`$EKARA_CONFIG_DIR` or `~/.config/ekara`. Keys are never logged, never written into
the project and never returned over RPC.
"""

from __future__ import annotations

import contextlib
import json
import os
import threading
import tomllib
from pathlib import Path

from ekara_core.errors import InvalidParams

SERVICE = "ekara"
# Environment variables read as a fallback, so a developer's existing key works.
ENV_VARS = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
    "gemini": "GEMINI_API_KEY",
}


def config_dir() -> Path:
    env = os.environ.get("EKARA_CONFIG_DIR")
    return Path(env) if env else Path.home() / ".config" / "ekara"


def _usable_keyring():
    if os.environ.get("EKARA_NO_KEYRING"):
        return None
    try:
        import keyring
        from keyring.backends import fail
    except ImportError:
        return None
    try:
        backend = keyring.get_keyring()
    except Exception:  # noqa: BLE001
        return None
    name = type(backend).__module__ + "." + type(backend).__name__
    if isinstance(backend, fail.Keyring) or "null" in name.lower() or getattr(backend, "priority", 0) <= 0:
        return None
    return keyring


class KeyStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        return config_dir() / "keys.toml"

    def _read_file(self) -> dict[str, str]:
        try:
            data = tomllib.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            return {}
        return {k: v for k, v in data.items() if isinstance(v, str)}

    def _write_file(self, data: dict[str, str]) -> None:
        d = self.path.parent
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass
        text = "".join(f"{json.dumps(k)} = {json.dumps(v)}\n" for k, v in sorted(data.items()))
        tmp = self.path.with_name(f".keys.{os.getpid()}.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.path)

    def backend(self) -> str:
        return "keyring" if _usable_keyring() else "file"

    def set(self, provider: str, key: str) -> None:
        if not isinstance(provider, str) or not provider.isidentifier():
            raise InvalidParams("provider must be a simple name")
        if not isinstance(key, str) or not key.strip():
            raise InvalidParams("key must be a non-empty string")
        key = key.strip()
        kr = _usable_keyring()
        with self._lock:
            if kr is not None:
                try:
                    kr.set_password(SERVICE, provider, key)
                except Exception:  # noqa: BLE001 - fall back to the file
                    kr = None
                else:
                    return
            data = self._read_file()
            data[provider] = key
            self._write_file(data)

    def delete(self, provider: str) -> None:
        kr = _usable_keyring()
        with self._lock:
            if kr is not None:
                with contextlib.suppress(Exception):
                    kr.delete_password(SERVICE, provider)
            data = self._read_file()
            if data.pop(provider, None) is not None:
                self._write_file(data)

    def get(self, provider: str) -> str | None:
        kr = _usable_keyring()
        if kr is not None:
            try:
                v = kr.get_password(SERVICE, provider)
            except Exception:  # noqa: BLE001
                v = None
            if v:
                return v
        v = self._read_file().get(provider)
        if v:
            return v
        env = ENV_VARS.get(provider)
        return os.environ.get(env) if env else None

    def configured(self, provider: str) -> bool:
        return bool(self.get(provider))
