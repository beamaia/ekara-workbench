import pytest
from ekara_core.agent.keys import KeyStore
from ekara_core.agent.providers import (
    ModelRequest,
    ToolSpec,
    make_provider,
    split_model,
)
from ekara_core.agent.providers.anthropic_provider import AnthropicProvider
from ekara_core.agent.providers.openai_compat import OpenAICompatProvider
from ekara_core.errors import EkaraError

from .stubs import Scripted, anthropic_sse, openai_sse

TOOLS = [ToolSpec("notebook_read", "read", {"type": "object", "properties": {}, "required": []})]


def _req(messages=None):
    return ModelRequest(system="sys", messages=messages or [
        {"role": "user", "content": [{"type": "text", "text": "hello"}]}], tools=TOOLS)


def test_anthropic_request_shape_and_tool_use():
    stub = Scripted([anthropic_sse(
        [{"type": "thinking", "signature": "sig1"}, {"type": "text", "text": "Let me look."},
         {"type": "tool_use", "id": "toolu_1", "name": "notebook_read", "input": {}}],
        "tool_use",
        {"input_tokens": 120, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 10,
         "output_tokens": 42},
    )])
    p = AnthropicProvider("claude-opus-5-5", "sk-ant-secret", http_client=stub.client())
    texts = []
    resp = p.complete(_req(), texts.append, lambda: False)
    assert resp.stop_reason == "tool_use"
    assert texts == ["Let me look."]
    assert resp.tool_uses() == [{"type": "tool_use", "id": "toolu_1", "name": "notebook_read",
                                 "input": {}}]
    assert resp.tokens == {"input": 120, "cache_read": 50, "cache_write": 10, "output": 42,
                           "thinking": None}
    body = stub.json(0)
    assert body["model"] == "claude-opus-5-5" and body["stream"] is True
    assert body["thinking"] == {"type": "adaptive"}
    assert body["tool_choice"] == {"type": "auto"}
    assert body["output_config"] == {"effort": "medium"}
    assert body["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert body["tools"][0]["eager_input_streaming"] is True
    assert "temperature" not in body and "disabled" not in str(body["thinking"])
    headers = stub.requests[0].headers
    assert "sk-ant-secret" in (headers.get("x-api-key", "") + headers.get("authorization", ""))
    assert "sk-ant-secret" not in str(resp.request_payload)
    # thinking blocks are kept to be passed back unchanged
    assert resp.content[0]["type"] == "thinking" and resp.content[0]["_provider"] == "anthropic"


def test_anthropic_passes_thinking_back_and_tool_results():
    stub = Scripted([anthropic_sse([{"type": "text", "text": "ok"}], "end_turn",
                                   {"input_tokens": 1, "output_tokens": 1})])
    p = AnthropicProvider("claude-opus-5-5", "k", http_client=stub.client())
    msgs = [
        {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "", "signature": "s", "_provider": "anthropic"},
            {"type": "tool_use", "id": "t1", "name": "notebook_read", "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1",
                                      "content": "{}", "is_error": True}]},
    ]
    resp = p.complete(_req(msgs), lambda t: None, lambda: False)
    assert resp.stop_reason == "end_turn" and resp.text() == "ok"
    sent = stub.json(0)["messages"]
    assert sent[1]["content"][0] == {"type": "thinking", "thinking": "", "signature": "s"}
    assert sent[2]["content"][0]["is_error"] is True


def test_anthropic_refusal_drops_tool_calls():
    stub = Scripted([anthropic_sse(
        [{"type": "tool_use", "id": "toolu_1", "name": "notebook_read", "input": {}}],
        "refusal", {"input_tokens": 5, "output_tokens": 1},
        stop_details={"type": "refusal", "category": None, "explanation": "declined"},
    )])
    p = AnthropicProvider("claude-opus-5-5", "k", http_client=stub.client())
    resp = p.complete(_req(), lambda t: None, lambda: False)
    assert resp.stop_reason == "refusal"
    assert resp.tool_uses() == []


def test_openai_compatible_stream_tool_calls_and_cost():
    base = {"id": "c1", "object": "chat.completion.chunk", "created": 1, "model": "m"}
    stub = Scripted([openai_sse([
        {**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": "Hi "},
                              "finish_reason": None}]},
        {**base, "choices": [{"index": 0, "delta": {"tool_calls": [{
            "index": 0, "id": "call_1", "type": "function",
            "function": {"name": "notebook_read", "arguments": ""}}]}, "finish_reason": None}]},
        {**base, "choices": [{"index": 0, "delta": {"tool_calls": [{
            "index": 0, "function": {"arguments": "{}"}}]}, "finish_reason": None}]},
        {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]},
        {**base, "choices": [], "usage": {
            "prompt_tokens": 50, "completion_tokens": 10, "total_tokens": 60,
            "prompt_tokens_details": {"cached_tokens": 20},
            "completion_tokens_details": {"reasoning_tokens": 4}, "cost": 0.0012}},
    ])])
    p = OpenAICompatProvider("openrouter", "anthropic/claude-x", "sk-or", "https://openrouter.ai/api/v1",
                             http_client=stub.client())
    texts = []
    msgs = [
        {"role": "user", "content": [{"type": "text", "text": "hi"}]},
        {"role": "assistant", "content": [{"type": "thinking", "thinking": "", "_provider": "anthropic"},
                                          {"type": "tool_use", "id": "t0", "name": "notebook_read",
                                           "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t0", "content": "{}"}]},
    ]
    resp = p.complete(_req(msgs), texts.append, lambda: False)
    assert texts == ["Hi "]
    assert resp.stop_reason == "tool_use"
    assert resp.tool_uses()[0] == {"type": "tool_use", "id": "call_1", "name": "notebook_read",
                                   "input": {}}
    assert resp.tokens == {"input": 30, "cache_read": 20, "cache_write": None, "output": 10,
                           "thinking": 4}
    assert resp.reported_usd == 0.0012
    body = stub.json(0)
    assert body["tool_choice"] == "auto" and body["stream"] is True
    assert body["messages"][0] == {"role": "system", "content": "sys"}
    assert body["messages"][2]["tool_calls"][0]["function"]["name"] == "notebook_read"
    assert body["messages"][3] == {"role": "tool", "tool_call_id": "t0", "content": "{}"}
    assert str(stub.requests[0].url).startswith("https://openrouter.ai/api/v1/chat/completions")
    assert stub.requests[0].headers["authorization"] == "Bearer sk-or"


def test_make_provider_rules():
    keys = KeyStore()
    assert split_model("openrouter/anthropic/claude-x") == ("openrouter", "anthropic/claude-x")
    with pytest.raises(EkaraError):
        split_model("nomodel")
    assert make_provider("mock/ekara-mock", {"local_only": True}, keys).local
    with pytest.raises(EkaraError) as e:
        make_provider("openai/gpt-x", {}, keys)
    assert e.value.kind == "no_key"
    keys.set("openai", "sk-o")
    assert make_provider("openai/gpt-x", {}, keys).remote
    with pytest.raises(EkaraError) as e:
        make_provider("openai/gpt-x", {"local_only": True}, keys)
    assert e.value.kind == "local_only"
    ollama = make_provider("ollama/qwen3-coder:14b", {"local_only": True}, keys)
    assert ollama.local and not ollama.remote and ollama.base_url.startswith("http://localhost")
    custom = make_provider("lab/m", {"providers": {"lab": {"base_url": "http://127.0.0.1:9000/v1"}}}, keys)
    assert custom.local
    with pytest.raises(EkaraError) as e:
        make_provider("unknown/m", {}, keys)
    assert e.value.kind == "bad_model"
    with pytest.raises(EkaraError) as e:
        make_provider("anthropic/claude-opus-5-5", {"local_only": True}, keys)
    assert e.value.kind == "local_only"
