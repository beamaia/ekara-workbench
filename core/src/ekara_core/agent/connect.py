"""Connecting a model (contract v0.8.1, the "Connect a model" screen).

- `test_connection` makes one real, 1-token call to a provider with the saved key and
  says plainly whether it worked: `{ok, model, latency_ms, error?: {kind, message}}`.
  Error kinds: `auth` (key missing, wrong or not allowed), `network` (the provider could
  not be reached), `model` (the model id is unknown or not available to this key),
  `quota` (out of credit, or rate limited) and `other`. `message` is the provider's own
  text with any key-like string removed. The call is recorded in usage as
  `feature: "connection_test"`, so even its fraction of a cent is visible.
- `detect_ollama` asks a local Ollama for its version and installed models.

Keys come from the key store; they are never returned or logged.
"""

from __future__ import annotations

import re
import time
from typing import Any

from ekara_core.agent.providers import OPENAI_COMPATIBLE, is_local_url
from ekara_core.errors import EkaraError, InvalidParams

# A sensible first model per provider. The screen shows it in an editable field.
DEFAULT_MODELS = {
    "anthropic": "claude-opus-5-5",
    "openai": "gpt-5.1",
    "gemini": "gemini-4-neon",
    "openrouter": "google/gemini-4-neon",
    "deepseek": "deepseek-chat",
}
TESTABLE = ("mock", "anthropic", "openai", "gemini", "openrouter", "deepseek", "ollama", "claude-code")
TEST_TIMEOUT_S = 20.0
OLLAMA_DEFAULT = "http://localhost:11434"
OLLAMA_TIMEOUT_S = 2.0
PING = "Reply with OK."

_KEYLIKE = re.compile(r"(sk-[A-Za-z0-9_\-]{6,}|AIza[0-9A-Za-z_\-]{10,}|[A-Za-z0-9_\-]{32,})")


def _clean(message: str) -> str:
    """The provider's message, one line, without anything that looks like a key."""
    text = " ".join(str(message).split())
    text = _KEYLIKE.sub(lambda m: m.group(0)[:4] + "…", text)
    return text[:400]


def _body_text(err: Exception) -> str:
    body = getattr(err, "body", None)
    if isinstance(body, dict):
        inner = body.get("error", body)
        if isinstance(inner, dict) and isinstance(inner.get("message"), str):
            return inner["message"]
        if isinstance(inner, str):
            return inner
    return getattr(err, "message", None) or str(err)


def classify(err: Exception) -> dict[str, str]:
    """An SDK exception (anthropic or openai, which share their shapes) as `{kind, message}`."""
    name = type(err).__name__
    status = getattr(err, "status_code", None)
    text = _body_text(err)
    low = text.lower()
    body = getattr(err, "body", None)
    code = ""
    if isinstance(body, dict):
        inner = body.get("error", body)
        if isinstance(inner, dict):
            code = str(inner.get("code") or inner.get("type") or "").lower()
    if name in ("APIConnectionError", "APITimeoutError") or status is None and "connect" in low:
        kind = "network"
        text = text if text and text != "Connection error." else "could not connect"
    elif status in (401, 403) or "authentication" in code or "invalid_api_key" in code or "permission" in code:
        kind = "auth"
    elif status == 402 or "insufficient_quota" in code or "credit" in low or "quota" in low or "billing" in low or status == 429:
        kind = "quota"
    elif status == 404 or "model_not_found" in code or (status == 400 and "model" in low):
        kind = "model"
    else:
        kind = "other"
    return {"kind": kind, "message": _clean(text) or name}


def _ollama_root(base_url: str | None) -> str:
    """Ollama's own API root: the configured URL without a trailing `/v1`."""
    url = (base_url or OLLAMA_DEFAULT).rstrip("/")
    return url.removesuffix("/v1")


def detect_ollama(settings: dict, http_client: Any = None) -> dict[str, Any]:
    """`{running, base_url, version?, models: [{name, size, parameter_size?, family?, modified_at?}], reason?}`."""
    import httpx2

    cfg = settings.get("providers", {}).get("ollama", {})
    root = _ollama_root(cfg.get("base_url"))
    out: dict[str, Any] = {"running": False, "base_url": root, "models": []}
    if not is_local_url(root):
        # Only a local Ollama is "free and private"; a remote URL is reached by turns, not probed here.
        out["reason"] = f"{root} is not on this computer"
        return out
    client = http_client or httpx2.Client(timeout=OLLAMA_TIMEOUT_S)
    try:
        try:
            tags = client.get(f"{root}/api/tags", timeout=OLLAMA_TIMEOUT_S)
        except Exception as e:  # noqa: BLE001 - not running, refused, timed out
            out["reason"] = f"Ollama is not running at {root} ({type(e).__name__})"
            return out
        if tags.status_code != 200:
            out["reason"] = f"{root} answered {tags.status_code}; is it Ollama?"
            return out
        try:
            models = tags.json().get("models", [])
        except ValueError:
            out["reason"] = f"{root} did not answer like Ollama"
            return out
        out["running"] = True
        try:
            v = client.get(f"{root}/api/version", timeout=OLLAMA_TIMEOUT_S)
            if v.status_code == 200:
                out["version"] = v.json().get("version")
        except Exception:  # noqa: BLE001, S110 - the version is optional
            pass
        for m in models if isinstance(models, list) else []:
            if not isinstance(m, dict) or not isinstance(m.get("name"), str):
                continue
            details = m.get("details") if isinstance(m.get("details"), dict) else {}
            entry = {"name": m["name"], "size": m.get("size") if isinstance(m.get("size"), int) else None}
            for k in ("parameter_size", "family"):
                if isinstance(details.get(k), str):
                    entry[k] = details[k]
            if isinstance(m.get("modified_at"), str):
                entry["modified_at"] = m["modified_at"]
            out["models"].append(entry)
        if not out["models"]:
            out["reason"] = "Ollama is running but has no models yet (ollama pull <model>)"
        return out
    finally:
        if http_client is None:
            client.close()


def test_connection(service: Any, provider: str, model: str | None = None,
                    http_client: Any = None) -> dict[str, Any]:
    if not isinstance(provider, str) or provider not in TESTABLE:
        raise InvalidParams(f"provider must be one of {', '.join(TESTABLE)}")
    if model is not None and (not isinstance(model, str) or not model.strip()):
        raise InvalidParams("model must be a non-empty string")
    settings = service.settings.get()
    raw = service.settings.raw()
    if provider == "mock":
        return {"ok": True, "model": "ekara-mock", "latency_ms": 0}
    if provider == "claude-code":
        # No turn is run: that would spend the user's plan. Detection is the test.
        from ekara_core.agent.claude_code import SIGN_IN_REASON, detect

        cc = detect(refresh=True)
        if cc["available"]:
            return {"ok": True, "model": model or "default", "latency_ms": 0, "version": cc.get("version")}
        kind = "auth" if cc.get("reason") == SIGN_IN_REASON else "other"
        return {"ok": False, "model": model or "default", "latency_ms": 0,
                "error": {"kind": kind, "message": cc.get("reason", "not available")}}
    cfg = raw.get("providers", {}).get(provider, {})
    base_url = cfg.get("base_url") or None
    if provider == "ollama":
        url = (base_url or OPENAI_COMPATIBLE["ollama"]).rstrip("/")
        base_url = url if url.endswith("/v1") else url + "/v1"
    if model is None:
        model = DEFAULT_MODELS.get(provider)
        if model is None:
            raise InvalidParams(f"model is required for {provider}")
    model = model.strip()
    if model.startswith(provider + "/"):
        model = model[len(provider) + 1:]
    url = base_url or OPENAI_COMPATIBLE.get(provider)
    local = provider != "anthropic" and is_local_url(url)
    if settings.get("local_only") and not (local or (provider == "anthropic" and is_local_url(base_url))):
        raise EkaraError("local_only", f"local-only mode is on: {provider} is remote")
    key = service.keys.get(provider)
    if not key and provider != "ollama":
        return {"ok": False, "model": model, "latency_ms": 0,
                "error": {"kind": "auth", "message": f"no API key is saved for {provider}"}}
    t0 = time.monotonic()
    try:
        tokens, reported = _ping(provider, model, key or "not-needed", base_url, http_client)
    except EkaraError:
        raise
    except Exception as e:  # noqa: BLE001 - every failure becomes a plain result
        return {"ok": False, "model": model, "latency_ms": round((time.monotonic() - t0) * 1000),
                "error": classify(e)}
    latency = round((time.monotonic() - t0) * 1000)
    service.usage.record(feature="connection_test", provider=provider, model=model, tokens=tokens,
                         actor={"kind": "user", "via": "connection test"},
                         reported_usd=reported, local=local)
    return {"ok": True, "model": model, "latency_ms": latency}


def _ping(provider: str, model: str, key: str, base_url: str | None,
          http_client: Any) -> tuple[dict[str, int | None], float | None]:
    """One request for a single output token. Returns (tokens, provider-reported USD)."""
    kwargs: dict[str, Any] = {"api_key": key, "max_retries": 0, "timeout": TEST_TIMEOUT_S}
    if http_client is not None:
        kwargs["http_client"] = http_client
    if provider == "anthropic":
        import anthropic

        if base_url:
            kwargs["base_url"] = base_url
        msg = anthropic.Anthropic(**kwargs).messages.create(
            model=model, max_tokens=1, messages=[{"role": "user", "content": PING}])
        u = msg.usage
        return ({"input": getattr(u, "input_tokens", None), "output": getattr(u, "output_tokens", None),
                 "cache_read": getattr(u, "cache_read_input_tokens", None),
                 "cache_write": getattr(u, "cache_creation_input_tokens", None), "thinking": None}, None)
    import openai

    kwargs["base_url"] = base_url or OPENAI_COMPATIBLE[provider]
    client = openai.OpenAI(**kwargs)
    messages = [{"role": "user", "content": PING}]
    try:
        r = client.chat.completions.create(model=model, messages=messages, max_tokens=1)
    except openai.BadRequestError as e:
        # Newer OpenAI models take max_completion_tokens instead; try once that way.
        if "max_tokens" not in _body_text(e) and "max_completion_tokens" not in _body_text(e):
            raise
        r = client.chat.completions.create(model=model, messages=messages, max_completion_tokens=1)
    u = getattr(r, "usage", None)
    cost = getattr(u, "cost", None) if u is not None else None  # OpenRouter reports one
    return ({"input": getattr(u, "prompt_tokens", None), "output": getattr(u, "completion_tokens", None),
             "cache_read": None, "cache_write": None, "thinking": None},
            float(cost) if isinstance(cost, (int, float)) and not isinstance(cost, bool) else None)
