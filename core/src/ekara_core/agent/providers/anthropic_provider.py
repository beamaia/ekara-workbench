"""Anthropic provider, on the official `anthropic` Python SDK.

Notes for `claude-opus-5-5` (design doc 04):
- Adaptive thinking (`thinking: {type: "adaptive"}`); a disabled thinking config is a
  400 on this model, so it is never sent. Effort is the control (`output_config`).
- `tool_choice` is always `auto`: forced tool choice is a 400 on this model.
- Everything is streamed; the SDK builds the final message.
- `stop_reason` is always checked, including `"refusal"`.
- Usage maps directly from `response.usage`.
- Assistant content (thinking blocks included) is passed back unchanged.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from ekara_core.agent.providers.base import ModelRequest, ModelResponse

DEFAULT_EFFORT = "medium"
_PROVIDER_SPECIFIC = {"thinking", "redacted_thinking"}


def _wire_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for m in messages:
        content = []
        for b in m["content"]:
            if b.get("type") == "tool_result":
                block = {"type": "tool_result", "tool_use_id": b["tool_use_id"],
                         "content": b.get("content", "")}
                if b.get("is_error"):
                    block["is_error"] = True
                content.append(block)
            elif b.get("type") in _PROVIDER_SPECIFIC and b.get("_provider") != "anthropic":
                continue
            else:
                content.append({k: v for k, v in b.items() if not k.startswith("_")})
        out.append({"role": m["role"], "content": content})
    return out


def _block_dict(block: Any) -> dict[str, Any]:
    d = block.model_dump(exclude_none=True) if hasattr(block, "model_dump") else dict(block)
    if d.get("type") in _PROVIDER_SPECIFIC:
        d["_provider"] = "anthropic"
    return d


class AnthropicProvider:
    name = "anthropic"
    remote = True
    local = False
    vision = True

    def __init__(
        self,
        model: str,
        api_key: str,
        *,
        base_url: str | None = None,
        http_client: Any = None,
        effort: str = DEFAULT_EFFORT,
    ) -> None:
        import anthropic

        self.model = model
        self.effort = effort
        kwargs: dict[str, Any] = {"api_key": api_key, "max_retries": 2}
        if base_url:
            kwargs["base_url"] = base_url
        if http_client is not None:
            kwargs["http_client"] = http_client
        self.client = anthropic.Anthropic(**kwargs)

    def build_params(self, req: ModelRequest) -> dict[str, Any]:
        tools = [
            {
                "name": t.name,
                "description": t.description,
                "input_schema": t.input_schema,
                # Inputs stream as generated; the loop validates every input itself.
                "eager_input_streaming": True,
            }
            for t in req.tools
        ]
        params: dict[str, Any] = {
            "model": self.model,
            "max_tokens": req.max_tokens,
            # Frozen system prompt first, cached; volatile content goes in messages.
            "system": [{"type": "text", "text": req.system, "cache_control": {"type": "ephemeral"}}],
            "messages": _wire_messages(req.messages),
            "thinking": {"type": "adaptive"},
            "output_config": {"effort": self.effort},
        }
        if tools:
            params["tools"] = tools
            params["tool_choice"] = {"type": "auto"}
        return params

    def complete(
        self,
        req: ModelRequest,
        on_text: Callable[[str], None],
        should_stop: Callable[[], bool],
    ) -> ModelResponse:
        params = self.build_params(req)
        payload = json.loads(json.dumps(params, default=str))
        interrupted = False
        with self.client.messages.stream(**params) as stream:
            for event in stream:
                if should_stop():
                    interrupted = True
                    break
                if event.type == "text":
                    on_text(event.text)
            if interrupted:
                stream.close()
                return ModelResponse([], "interrupted", {}, payload)
            message = stream.get_final_message()
        usage = message.usage
        tokens = {
            "input": getattr(usage, "input_tokens", None),
            "cache_read": getattr(usage, "cache_read_input_tokens", None),
            "cache_write": getattr(usage, "cache_creation_input_tokens", None),
            "output": getattr(usage, "output_tokens", None),
            "thinking": None,  # included in output; not reported separately
        }
        stop_details = getattr(message, "stop_details", None)
        content = [_block_dict(b) for b in message.content]
        stop = message.stop_reason or "end_turn"
        if stop != "tool_use":
            # Tool calls run only on a tool_use stop: never from a refusal, a truncated
            # (max_tokens) response or an unknown stop reason.
            content = [b for b in content if b.get("type") != "tool_use"]
        return ModelResponse(
            content=content,
            stop_reason=stop,
            tokens=tokens,
            request_payload=payload,
            stop_details=stop_details.model_dump() if hasattr(stop_details, "model_dump") else stop_details,
            raw_usage=usage.model_dump() if hasattr(usage, "model_dump") else {},
        )
