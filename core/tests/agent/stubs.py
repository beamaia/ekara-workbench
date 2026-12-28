"""Stub HTTP transports that speak the Anthropic and OpenAI streaming formats."""

from __future__ import annotations

import json

import httpx2 as httpx


def anthropic_sse(blocks: list[dict], stop_reason: str, usage: dict, stop_details=None) -> str:
    out = []

    def ev(name: str, data: dict) -> None:
        out.append(f"event: {name}\ndata: {json.dumps(data)}\n\n")

    ev("message_start", {"type": "message_start", "message": {
        "id": "msg_stub", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
        "content": [], "stop_reason": None, "stop_sequence": None,
        "usage": {"input_tokens": usage.get("input_tokens", 0), "output_tokens": 1,
                  "cache_read_input_tokens": usage.get("cache_read_input_tokens", 0),
                  "cache_creation_input_tokens": usage.get("cache_creation_input_tokens", 0)}}})
    for i, b in enumerate(blocks):
        if b["type"] == "text":
            ev("content_block_start", {"type": "content_block_start", "index": i,
                                       "content_block": {"type": "text", "text": ""}})
            ev("content_block_delta", {"type": "content_block_delta", "index": i,
                                       "delta": {"type": "text_delta", "text": b["text"]}})
        elif b["type"] == "thinking":
            ev("content_block_start", {"type": "content_block_start", "index": i,
                                       "content_block": {"type": "thinking", "thinking": "", "signature": ""}})
            ev("content_block_delta", {"type": "content_block_delta", "index": i,
                                       "delta": {"type": "signature_delta", "signature": b["signature"]}})
        elif b["type"] == "tool_use":
            ev("content_block_start", {"type": "content_block_start", "index": i, "content_block": {
                "type": "tool_use", "id": b["id"], "name": b["name"], "input": {}}})
            ev("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {
                "type": "input_json_delta", "partial_json": json.dumps(b["input"])}})
        ev("content_block_stop", {"type": "content_block_stop", "index": i})
    delta = {"stop_reason": stop_reason, "stop_sequence": None}
    if stop_details is not None:
        delta["stop_details"] = stop_details
    ev("message_delta", {"type": "message_delta", "delta": delta,
                         "usage": {"output_tokens": usage.get("output_tokens", 0)}})
    ev("message_stop", {"type": "message_stop"})
    return "".join(out)


def openai_sse(chunks: list[dict]) -> str:
    return "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"


class Scripted:
    """An httpx transport replying with scripted SSE bodies, recording requests."""

    def __init__(self, bodies: list[str]) -> None:
        self.bodies = list(bodies)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        body = self.bodies.pop(0)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=body)

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))

    def json(self, i: int) -> dict:
        return json.loads(self.requests[i].content)
