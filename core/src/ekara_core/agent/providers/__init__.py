"""Model providers: `mock`, `anthropic` and `openai-compatible`."""

from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import urlparse

from ekara_core.agent.providers.base import (
    ModelRequest,
    ModelResponse,
    Provider,
    ToolSpec,
)
from ekara_core.errors import EkaraError

if TYPE_CHECKING:
    from ekara_core.agent.keys import KeyStore

__all__ = ["ModelRequest", "ModelResponse", "Provider", "ToolSpec", "make_provider", "split_model"]

# Default base URLs of the OpenAI-compatible providers.
OPENAI_COMPATIBLE = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "ollama": "http://localhost:11434/v1",
    "deepseek": "https://api.deepseek.com",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai/",
}
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}


def split_model(model: str) -> tuple[str, str]:
    """`"openrouter/anthropic/claude-x"` -> `("openrouter", "anthropic/claude-x")`."""
    if not isinstance(model, str) or "/" not in model:
        raise EkaraError("bad_model", f"model must look like '<provider>/<model>': {model!r}")
    provider, _, name = model.partition("/")
    if not provider or not name:
        raise EkaraError("bad_model", f"model must look like '<provider>/<model>': {model!r}")
    return provider, name


def is_local_url(url: str | None) -> bool:
    host = urlparse(url or "").hostname or ""
    return host in _LOCAL_HOSTS or host.startswith("127.")


def make_provider(
    model: str,
    settings: dict,
    keys: KeyStore,
    *,
    http_client=None,
) -> Provider:
    """Build the provider for `model` under the current settings.

    With `local_only` on, remote providers are not built at all (AG-04): a remote call
    is impossible, not just forbidden.
    """
    provider, name = split_model(model)
    cfg = settings.get("providers", {}).get(provider, {})
    base_url = cfg.get("base_url")
    local_only = bool(settings.get("local_only"))
    if provider == "claude-code":
        raise EkaraError("unsupported", "Claude Code (your install) runs whole agent turns; "
                                        "it cannot be used as a reviewer or a plain model")
    if provider == "mock":
        from ekara_core.agent.providers.mock import MockProvider

        return MockProvider(name)
    if provider == "anthropic":
        if local_only and not is_local_url(base_url):
            raise EkaraError("local_only", "local-only mode is on: the Anthropic API is remote")
        key = keys.get("anthropic")
        if not key:
            raise EkaraError("no_key", "no Anthropic API key is configured (agent.set_key)")
        from ekara_core.agent.providers.anthropic_provider import AnthropicProvider

        return AnthropicProvider(name, key, base_url=base_url, http_client=http_client)
    url = base_url or OPENAI_COMPATIBLE.get(provider)
    if url is None:
        raise EkaraError("bad_model", f"unknown provider {provider!r}: set providers.{provider}.base_url")
    local = is_local_url(url)
    if local_only and not local:
        raise EkaraError("local_only", f"local-only mode is on: {provider} at {url} is remote")
    key = keys.get(provider)
    if not key and not local:
        raise EkaraError("no_key", f"no API key is configured for {provider} (agent.set_key)")
    from ekara_core.agent.providers.openai_compat import OpenAICompatProvider

    vision = cfg.get("vision")
    return OpenAICompatProvider(provider, name, key or "not-needed", url, local=local,
                                http_client=http_client,
                                vision=vision if isinstance(vision, bool) else None)
