"""The provider interface. Messages use one normalized shape (Anthropic-style content
blocks: text, tool_use, tool_result); each provider converts to its own wire format."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass
class ModelRequest:
    system: str
    messages: list[dict[str, Any]]
    tools: list[ToolSpec]
    max_tokens: int = 16000


@dataclass
class ModelResponse:
    content: list[dict[str, Any]]  # text / tool_use blocks (+ provider-specific ones)
    stop_reason: str  # end_turn | tool_use | max_tokens | refusal | interrupted | ...
    tokens: dict[str, int | None]  # input, cache_read, cache_write, output, thinking
    request_payload: dict[str, Any]
    reported_usd: float | None = None
    stop_details: dict[str, Any] | None = None
    raw_usage: dict[str, Any] = field(default_factory=dict)

    def text(self) -> str:
        return "".join(b.get("text", "") for b in self.content if b.get("type") == "text")

    def tool_uses(self) -> list[dict[str, Any]]:
        return [b for b in self.content if b.get("type") == "tool_use"]


class Provider(Protocol):
    name: str  # provider name, e.g. "anthropic"
    model: str  # model id, e.g. "claude-opus-5-5"
    remote: bool
    local: bool  # cost source "local" when unpriced

    def complete(
        self,
        req: ModelRequest,
        on_text: Callable[[str], None],
        should_stop: Callable[[], bool],
    ) -> ModelResponse: ...
