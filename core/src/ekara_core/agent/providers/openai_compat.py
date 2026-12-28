"""OpenAI-compatible provider (`openai` package, configurable base_url): OpenAI,
OpenRouter, Ollama, DeepSeek and Gemini's OpenAI endpoint."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from ekara_core.agent.providers.base import ModelRequest, ModelResponse

_STOP = {"stop": "end_turn", "tool_calls": "tool_use", "function_call": "tool_use",
         "length": "max_tokens", "content_filter": "refusal"}


def wire_messages(system: str, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for m in messages:
        if m["role"] == "user":
            texts = []
            images = []
            for b in m["content"]:
                if b.get("type") == "tool_result":
                    content = b.get("content", "")
                    if isinstance(content, list):
                        images += [c for c in content if c.get("type") == "image"]
                        content = "".join(c.get("text", "") for c in content if c.get("type") == "text")
                    out.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": content})
                elif b.get("type") == "text":
                    texts.append(b["text"])
            if images:
                # Chat Completions has no images in tool messages: send them right after.
                parts: list[dict[str, Any]] = [
                    {"type": "text", "text": "Images from the tool results above:"}]
                for img in images:
                    src = img["source"]
                    parts.append({"type": "image_url", "image_url": {
                        "url": f"data:{src['media_type']};base64,{src['data']}"}})
                out.append({"role": "user", "content": parts})
            if texts:
                out.append({"role": "user", "content": "\n\n".join(texts)})
        else:
            text = "".join(b.get("text", "") for b in m["content"] if b.get("type") == "text")
            calls = [
                {"id": b["id"], "type": "function",
                 "function": {"name": b["name"], "arguments": json.dumps(b.get("input", {}))}}
                for b in m["content"] if b.get("type") == "tool_use"
            ]
            msg: dict[str, Any] = {"role": "assistant", "content": text or None}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
    return out


class OpenAICompatProvider:
    remote = True

    def __init__(
        self,
        provider: str,
        model: str,
        api_key: str,
        base_url: str,
        *,
        local: bool = False,
        http_client: Any = None,
        vision: bool | None = None,
    ) -> None:
        import openai

        # Most hosted OpenAI-compatible models read images; DeepSeek's and many local
        # ones do not. `providers.<name>.vision` in settings overrides the default.
        self.vision = vision if vision is not None else provider not in ("deepseek", "ollama")
        self.name = provider
        self.model = model
        self.base_url = base_url
        self.local = local
        self.remote = not local
        kwargs: dict[str, Any] = {"api_key": api_key, "base_url": base_url, "max_retries": 2}
        if http_client is not None:
            kwargs["http_client"] = http_client
        self.client = openai.OpenAI(**kwargs)

    def build_params(self, req: ModelRequest) -> dict[str, Any]:
        params: dict[str, Any] = {
            "model": self.model,
            "messages": wire_messages(req.system, req.messages),
            "stream": True,
            "stream_options": {"include_usage": True},
            "max_tokens": req.max_tokens,
        }
        if req.tools:
            params["tools"] = [
                {"type": "function",
                 "function": {"name": t.name, "description": t.description,
                              "parameters": t.input_schema}}
                for t in req.tools
            ]
            params["tool_choice"] = "auto"
        return params

    def complete(
        self,
        req: ModelRequest,
        on_text: Callable[[str], None],
        should_stop: Callable[[], bool],
    ) -> ModelResponse:
        params = self.build_params(req)
        payload = json.loads(json.dumps(params, default=str))
        text_parts: list[str] = []
        calls: dict[int, dict[str, Any]] = {}
        finish: str | None = None
        usage: Any = None
        stream = self.client.chat.completions.create(**params)
        try:
            for chunk in stream:
                if should_stop():
                    return ModelResponse([], "interrupted", {}, payload)
                if getattr(chunk, "usage", None):
                    usage = chunk.usage
                for choice in chunk.choices or []:
                    delta = choice.delta
                    if delta is not None and delta.content:
                        text_parts.append(delta.content)
                        on_text(delta.content)
                    for tc in (delta.tool_calls or []) if delta is not None else []:
                        entry = calls.setdefault(tc.index, {"id": None, "name": "", "args": ""})
                        if tc.id:
                            entry["id"] = tc.id
                        if tc.function is not None:
                            if tc.function.name:
                                entry["name"] += tc.function.name
                            if tc.function.arguments:
                                entry["args"] += tc.function.arguments
                    if choice.finish_reason:
                        finish = choice.finish_reason
        finally:
            close = getattr(stream, "close", None)
            if close is not None:
                close()
        content: list[dict[str, Any]] = []
        if text_parts:
            content.append({"type": "text", "text": "".join(text_parts)})
        stop = _STOP.get(finish or "stop", finish or "end_turn")
        if calls and stop in ("tool_use", "end_turn"):
            stop = "tool_use"
            for i in sorted(calls):
                c = calls[i]
                try:
                    args = json.loads(c["args"] or "{}")
                except ValueError:
                    args = {"__invalid_json__": c["args"]}
                content.append({"type": "tool_use", "id": c["id"] or f"call_{i}",
                                "name": c["name"], "input": args})
        tokens: dict[str, int | None] = dict.fromkeys(
            ("input", "cache_read", "cache_write", "output", "thinking")
        )
        reported = None
        raw: dict[str, Any] = {}
        if usage is not None:
            raw = usage.model_dump() if hasattr(usage, "model_dump") else dict(usage)
            prompt = raw.get("prompt_tokens")
            cached = (raw.get("prompt_tokens_details") or {}).get("cached_tokens")
            tokens["cache_read"] = cached
            tokens["input"] = prompt - (cached or 0) if prompt is not None else None
            tokens["output"] = raw.get("completion_tokens")
            tokens["thinking"] = (raw.get("completion_tokens_details") or {}).get("reasoning_tokens")
            if isinstance(raw.get("cost"), (int, float)):  # OpenRouter reports cost
                reported = float(raw["cost"])
        return ModelResponse(content, stop, tokens, payload, reported_usd=reported, raw_usage=raw)
