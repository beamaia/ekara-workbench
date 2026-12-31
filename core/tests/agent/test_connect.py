"""`providers.test` and `providers.ollama` (contract v0.8.1) against stubbed HTTP: no network, no real keys."""

import json

import httpx2
import pytest

from ekara_core.agent import connect
from ekara_core.errors import EkaraError, InvalidParams
from ekara_core.project.service import ProjectService

KEY = "sk-ant-test-0123456789abcdef"


@pytest.fixture
def svc(tmp_path):
    s = ProjectService(tmp_path, start_watcher=False)
    yield s
    s.close()


def transport(handler, seen=None):
    def wrapped(request: httpx2.Request) -> httpx2.Response:
        if seen is not None:
            seen.append(request)
        return handler(request)
    return httpx2.Client(transport=httpx2.MockTransport(wrapped))


def anthropic_ok(request):
    return httpx2.Response(200, json={
        "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
        "content": [{"type": "text", "text": "OK"}], "stop_reason": "max_tokens", "stop_sequence": None,
        "usage": {"input_tokens": 11, "output_tokens": 1}})


def openai_ok(request):
    return httpx2.Response(200, json={
        "id": "c1", "object": "chat.completion", "created": 1, "model": "gpt-5.1",
        "choices": [{"index": 0, "finish_reason": "length", "message": {"role": "assistant", "content": "O"}}],
        "usage": {"prompt_tokens": 9, "completion_tokens": 1, "total_tokens": 10}})


def anthropic_err(status, etype, message):
    return lambda r: httpx2.Response(status, json={"type": "error", "error": {"type": etype, "message": message}})


def openai_err(status, code, message):
    return lambda r: httpx2.Response(status, json={"error": {"message": message, "type": "invalid_request_error", "code": code}})


def test_anthropic_ok_is_one_token_and_recorded(svc):
    seen = []
    svc.keys.set("anthropic", KEY)
    svc.agent.http_client = transport(anthropic_ok, seen)
    out = svc.rpc_providers_test("anthropic")
    assert out["ok"] is True and out["model"] == "claude-opus-5-5" and out["latency_ms"] >= 0
    body = json.loads(seen[0].content)
    assert body["max_tokens"] == 1 and body["model"] == "claude-opus-5-5" and "thinking" not in body
    assert KEY in (seen[0].headers.get("x-api-key", "") + seen[0].headers.get("authorization", ""))
    assert str(seen[0].url).startswith("https://api.anthropic.com/")
    rec = svc.usage.records()[-1]
    assert rec["feature"] == "connection_test" and rec["tokens"]["input"] == 11
    assert rec["cost"]["source"] == "computed" and rec["cost"]["usd"] > 0
    assert KEY not in json.dumps(out) and KEY not in json.dumps(rec)


@pytest.mark.parametrize("handler,kind", [
    (anthropic_err(401, "authentication_error", "invalid x-api-key"), "auth"),
    (anthropic_err(403, "permission_error", "Your API key does not have permission to use this model"), "auth"),
    (anthropic_err(404, "not_found_error", "model: claude-nope"), "model"),
    (anthropic_err(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."), "quota"),
    (anthropic_err(429, "rate_limit_error", "Number of request tokens has exceeded your rate limit"), "quota"),
    (anthropic_err(500, "api_error", "Internal server error"), "other"),
])
def test_anthropic_error_kinds(svc, handler, kind):
    svc.keys.set("anthropic", KEY)
    svc.agent.http_client = transport(handler)
    out = svc.rpc_providers_test("anthropic", "claude-nope")
    assert out["ok"] is False and out["error"]["kind"] == kind, out
    assert out["error"]["message"] and out["model"] == "claude-nope"
    assert svc.usage.records() == []  # a failed test costs nothing and records nothing


def test_network_error(svc):
    def refuse(request):
        raise httpx2.ConnectError("connection refused", request=request)
    svc.keys.set("openrouter", "sk-or-v1-abcdefabcdefabcdef")
    svc.agent.http_client = transport(refuse)
    out = svc.rpc_providers_test("openrouter")
    assert out == {"ok": False, "model": "google/gemini-4-neon", "latency_ms": out["latency_ms"],
                   "error": {"kind": "network", "message": "could not connect"}}


@pytest.mark.parametrize("handler,kind", [
    (openai_err(401, "invalid_api_key", "Incorrect API key provided: sk-proj-abcdefghijklmnop."), "auth"),
    (openai_err(404, "model_not_found", "The model `gpt-nope` does not exist or you do not have access to it."), "model"),
    (openai_err(429, "insufficient_quota", "You exceeded your current quota, please check your plan and billing details."), "quota"),
    (lambda r: httpx2.Response(402, json={"error": {"message": "Insufficient credits", "code": 402}}), "quota"),
])
def test_openai_compatible_error_kinds(svc, handler, kind):
    svc.keys.set("openai", "sk-proj-abcdefghijklmnop")
    svc.agent.http_client = transport(handler)
    out = svc.rpc_providers_test("openai", "openai/gpt-nope")
    assert out["ok"] is False and out["error"]["kind"] == kind, out
    assert out["model"] == "gpt-nope"
    assert "abcdefghijklmnop" not in out["error"]["message"]  # key-like text is cut


def test_openai_retries_with_max_completion_tokens(svc):
    seen = []

    def handler(request):
        if "max_tokens" in json.loads(request.content):
            return openai_err(400, "unsupported_parameter", "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.")(request)
        return openai_ok(request)
    svc.keys.set("openai", "sk-proj-abcdefghijklmnop")
    svc.agent.http_client = transport(handler, seen)
    out = svc.rpc_providers_test("openai")
    assert out["ok"] is True and len(seen) == 2
    assert json.loads(seen[1].content)["max_completion_tokens"] == 1


def test_gemini_and_deepseek_use_their_endpoints_and_base_url_overrides(svc):
    seen = []
    svc.keys.set("gemini", "AIzaSyTestTestTestTest")
    svc.keys.set("deepseek", "sk-ds-abcdefabcdefab")
    svc.settings.update({"providers": {"deepseek": {"base_url": "https://gateway.example/ds"}}})
    svc.agent.http_client = transport(openai_ok, seen)
    assert svc.rpc_providers_test("gemini")["ok"] is True
    assert svc.rpc_providers_test("deepseek", "deepseek-reasoner")["ok"] is True
    assert str(seen[0].url).startswith("https://generativelanguage.googleapis.com/v1beta/openai/")
    assert str(seen[1].url) == "https://gateway.example/ds/chat/completions"


def test_no_key_bad_params_local_only_and_mock(svc):
    out = svc.rpc_providers_test("anthropic")
    assert out["ok"] is False and out["error"]["kind"] == "auth" and "no API key" in out["error"]["message"]
    with pytest.raises(InvalidParams):
        svc.rpc_providers_test("nope")
    with pytest.raises(InvalidParams):
        svc.rpc_providers_test("anthropic", "  ")
    with pytest.raises(InvalidParams):
        svc.rpc_providers_test("ollama")  # Ollama has no default model
    assert svc.rpc_providers_test("mock")["ok"] is True
    svc.keys.set("anthropic", KEY)
    svc.settings.update({"local_only": True})
    with pytest.raises(EkaraError) as e:
        svc.rpc_providers_test("anthropic")
    assert e.value.kind == "local_only"


def test_claude_code_is_tested_by_detection_only(svc):
    out = svc.rpc_providers_test("claude-code")  # conftest points EKARA_CLAUDE_CLI at nothing
    assert out["ok"] is False and out["error"]["kind"] == "other"
    assert "not installed" in out["error"]["message"]


def ollama_handler(models, version="0.9.1"):
    def handler(request):
        if request.url.path == "/api/tags":
            return httpx2.Response(200, json={"models": models})
        if request.url.path == "/api/version":
            return httpx2.Response(200, json={"version": version})
        if request.url.path == "/v1/chat/completions":
            return openai_ok(request)
        return httpx2.Response(404)
    return handler


def test_ollama_detected_with_models_and_tested_locally(svc):
    seen = []
    models = [{"name": "qwen3-coder:14b", "size": 9_000_000_000, "modified_at": "2026-12-01T00:00:00Z",
               "details": {"family": "qwen3", "parameter_size": "14.8B"}}, {"name": "llama3.2:3b", "size": 2_000_000_000}]
    svc.agent.http_client = transport(ollama_handler(models), seen)
    out = svc.rpc_providers_ollama()
    assert out["running"] is True and out["base_url"] == "http://localhost:11434" and out["version"] == "0.9.1"
    assert out["models"][0] == {"name": "qwen3-coder:14b", "size": 9_000_000_000, "parameter_size": "14.8B",
                                "family": "qwen3", "modified_at": "2026-12-01T00:00:00Z"}
    assert out["models"][1]["name"] == "llama3.2:3b" and "reason" not in out
    res = svc.rpc_providers_test("ollama", "ollama/qwen3-coder:14b")  # no key needed
    assert res["ok"] is True and res["model"] == "qwen3-coder:14b"
    assert str(seen[-1].url) == "http://localhost:11434/v1/chat/completions"
    assert svc.usage.records()[-1]["cost"] == {"usd": 0.0, "source": "local"}


def test_ollama_absent_empty_and_configured_url(svc):
    def refuse(request):
        raise httpx2.ConnectError("refused", request=request)
    svc.agent.http_client = transport(refuse)
    out = svc.rpc_providers_ollama()
    assert out["running"] is False and out["models"] == [] and "not running" in out["reason"]
    svc.agent.http_client = transport(ollama_handler([]))
    out = svc.rpc_providers_ollama()
    assert out["running"] is True and "no models yet" in out["reason"]
    seen = []
    svc.settings.update({"providers": {"ollama": {"base_url": "http://127.0.0.1:11500/v1"}}})
    svc.agent.http_client = transport(ollama_handler([]), seen)
    assert svc.rpc_providers_ollama()["base_url"] == "http://127.0.0.1:11500"
    assert str(seen[0].url) == "http://127.0.0.1:11500/api/tags"
    svc.settings.update({"providers": {"ollama": {"base_url": "https://ollama.example.com"}}})
    out = svc.rpc_providers_ollama()
    assert out["running"] is False and "not on this computer" in out["reason"]


def test_classify_wording():
    assert connect._clean("bad key sk-ant-api03-abcdefghijklmnop here") == "bad key sk-a… here"
