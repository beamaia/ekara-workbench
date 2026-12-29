"""The agent loop against stubbed real providers (no network, no real keys)."""

import pytest
from ekara_core.project.service import ProjectService

from .stubs import Scripted, anthropic_sse, openai_sse

NB = "# %% id=c000001\nx = 1\n"


@pytest.fixture
def svc(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    s = ProjectService(tmp_path, start_watcher=False)
    yield s
    s.close()


def test_anthropic_turn_with_tool_call_and_cost(svc):
    stub = Scripted([
        anthropic_sse([{"type": "tool_use", "id": "toolu_1", "name": "notebook_read", "input": {}}],
                      "tool_use", {"input_tokens": 1000, "cache_read_input_tokens": 2000,
                                   "cache_creation_input_tokens": 100, "output_tokens": 50}),
        anthropic_sse([{"type": "text", "text": "The notebook has 1 cell."}], "end_turn",
                      {"input_tokens": 1200, "output_tokens": 30}),
    ])
    svc.keys.set("anthropic", "sk-ant-test")
    svc.settings.update({"model": "anthropic/claude-opus-5-5"})
    svc.agent.http_client = stub.client()
    sent = svc.agent.send("nb.py", "How many cells are there?")
    turn = svc.agent.wait(sent["turn_id"], 30)
    assert turn["status"] == "ok", turn.get("error")
    assert turn["answer"] == "The notebook has 1 cell."
    assert turn["uncited"] == []  # "1 cell" counts an app object, not a figure
    assert turn["tool_calls"][0]["name"] == "notebook_read" and turn["tool_calls"][0]["status"] == "done"
    # The second request carries the tool result back.
    second = stub.json(1)["messages"]
    assert second[-1]["content"][0]["type"] == "tool_result"
    assert second[-1]["content"][0]["tool_use_id"] == "toolu_1"
    usage = turn["usage"]
    assert usage[0]["provider"] == "anthropic" and usage[0]["model"] == "claude-opus-5-5"
    assert usage[0]["tokens"] == {"input": 1000, "cache_read": 2000, "cache_write": 100,
                                  "output": 50, "thinking": None}
    # $4 in, $0.40 cache read, $5 cache write, $20 out per MTok
    expected = (1000 * 4 + 2000 * 0.4 + 100 * 5 + 50 * 20) / 1e6
    assert usage[0]["cost"]["source"] == "computed"
    assert usage[0]["cost"]["usd"] == pytest.approx(expected)
    assert usage[0]["context"] == {"used": 3100, "window": 1000000}  # T10, UI ask 5
    assert turn["requests"][0]["thinking"] == {"type": "adaptive"}
    assert "sk-ant-test" not in str(turn)


def test_anthropic_refusal_ends_turn(svc):
    stub = Scripted([anthropic_sse(
        [{"type": "text", "text": ""}], "refusal", {"input_tokens": 10, "output_tokens": 1},
        stop_details={"type": "refusal", "category": "cyber", "explanation": "declined"})])
    svc.keys.set("anthropic", "sk-ant-test")
    svc.settings.update({"model": "anthropic/claude-opus-5-5"})
    svc.agent.http_client = stub.client()
    turn = svc.agent.wait(svc.agent.send("nb.py", "x")["turn_id"], 30)
    assert turn["status"] == "refused"
    assert turn["stop_details"]["category"] == "cyber"


def test_provider_error_ends_turn_cleanly(svc):
    import httpx2

    def boom(request):
        return httpx2.Response(401, json={"type": "error", "error": {
            "type": "authentication_error", "message": "invalid x-api-key"}})

    svc.keys.set("anthropic", "sk-ant-bad")
    svc.settings.update({"model": "anthropic/claude-opus-5-5"})
    svc.agent.http_client = httpx2.Client(transport=httpx2.MockTransport(boom))
    turn = svc.agent.wait(svc.agent.send("nb.py", "x")["turn_id"], 30)
    assert turn["status"] == "error" and "AuthenticationError" in turn["error"]
    assert "sk-ant-bad" not in turn["error"]


def test_openrouter_reported_cost_and_ollama_local(svc):
    base = {"id": "c", "object": "chat.completion.chunk", "created": 1, "model": "m"}
    body = openai_sse([
        {**base, "choices": [{"index": 0, "delta": {"content": "Hello."}, "finish_reason": "stop"}]},
        {**base, "choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 2,
                                          "total_tokens": 12, "cost": 0.5}},
    ])
    svc.keys.set("openrouter", "sk-or")
    svc.settings.update({"model": "openrouter/deepseek/deepseek-v4"})
    svc.agent.http_client = Scripted([body]).client()
    turn = svc.agent.wait(svc.agent.send("nb.py", "hi")["turn_id"], 30)
    assert turn["status"] == "ok" and turn["answer"] == "Hello."
    assert turn["usage"][0]["cost"] == {"usd": 0.5, "source": "reported"}

    svc.settings.update({"model": "ollama/qwen3-coder:14b", "local_only": True})
    svc.agent.http_client = Scripted([body.replace(', "cost": 0.5', "")]).client()
    turn = svc.agent.wait(svc.agent.send("nb.py", "hi")["turn_id"], 30)
    assert turn["status"] == "ok"
    assert turn["usage"][0]["cost"] == {"usd": 0.0, "source": "local"}

    svc.settings.update({"model": "openai/gpt-unknown", "local_only": False})
    svc.keys.set("openai", "sk-o")
    svc.agent.http_client = Scripted([body.replace(', "cost": 0.5', "")]).client()
    turn = svc.agent.wait(svc.agent.send("nb.py", "hi")["turn_id"], 30)
    assert turn["usage"][0]["cost"] == {"usd": None, "source": "unpriced"}
    assert turn["usage"][0]["context"] == {"used": 10, "window": None}
    s = svc.usage.summary()
    assert s["sources"] == {"reported": 1, "local": 1, "unpriced": 1}
    assert s["total_usd"] == 0.5
