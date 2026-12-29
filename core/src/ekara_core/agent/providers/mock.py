"""The deterministic mock provider (`mock/ekara-mock`), for tests and demos.

It follows the agent loop's tool protocol exactly as `docs/v1/rpc.md` describes and
never makes a network call:
1. On a user message it calls `notebook_read`, then proposes `<name>.describe()` for
   the first named DataFrame output, or `print("hello from mock")`, and finishes with
   "I proposed one cell. Accept it to run."
2. On a continuation (accepted cells ran, or the user says "continue") it calls
   `cell_read_output` and answers with one figure from that output followed by
   `⟦run:<run_id>⟧`.
3. Every call reports usage of 100 input and 20 output tokens.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any

from ekara_core.agent.providers.base import ModelRequest, ModelResponse
from ekara_core.ids import ulid

CONTINUE_MARK = "[ekara] Accepted cells ran"
_ACCEPTED_LINE = re.compile(r"^- (c[0-9a-f]{6})\b.*run ([0-9a-f]{8,64})", re.MULTILINE)
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")


def _texts(msg: dict[str, Any]) -> str:
    return "".join(b.get("text", "") for b in msg.get("content", []) if b.get("type") == "text")


def _first_number(value: Any) -> Any:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, list):
        for v in value:
            got = _first_number(v)
            if got is not None:
                return got
    if isinstance(value, dict):
        for v in value.values():
            got = _first_number(v)
            if got is not None:
                return got
    return None


def _fmt(n: Any) -> str:
    if isinstance(n, float) and n.is_integer():
        return str(int(n))
    if isinstance(n, float):
        return f"{n:.4g}"
    return str(n)


class MockProvider:
    name = "mock"
    remote = False
    local = True
    vision = False

    def __init__(self, model: str = "ekara-mock") -> None:
        self.model = model
        self._n = 0

    def _tool(self, name: str, input_: dict) -> list[dict]:
        # Unique across turns and restarts, like a real provider's ids (T9).
        return [{"type": "tool_use", "id": f"toolu_mock_{ulid()}", "name": name, "input": input_}]

    def complete(
        self,
        req: ModelRequest,
        on_text: Callable[[str], None],
        should_stop: Callable[[], bool],
    ) -> ModelResponse:
        payload = {
            "model": f"mock/{self.model}",
            "system": req.system,
            "messages": req.messages,
            "tools": [t.name for t in req.tools],
        }
        tokens = {"input": 100, "cache_read": 0, "cache_write": 0, "output": 20, "thinking": 0}
        content, stop = self._decide(req.messages)
        if stop == "end_turn":
            text = content[0]["text"]
            mid = len(text) // 2
            for chunk in (text[:mid], text[mid:]):
                if should_stop():
                    return ModelResponse([], "interrupted", tokens, payload)
                on_text(chunk)
        return ModelResponse(content, stop, tokens, payload)

    def _decide(self, messages: list[dict]) -> tuple[list[dict], str]:
        # The current turn starts at the last user message that carries text.
        start = max(i for i, m in enumerate(messages) if m["role"] == "user" and _texts(m))
        user_text = _texts(messages[start])
        turn = messages[start + 1:]
        last_tool = None
        last_result: Any = None
        for m in turn:
            for b in m.get("content", []):
                if b.get("type") == "tool_use":
                    last_tool = b["name"]
                elif b.get("type") == "tool_result":
                    content = b.get("content") or "null"
                    if isinstance(content, list):  # text plus image blocks
                        content = next((c["text"] for c in content if c.get("type") == "text"), "null")
                    try:
                        last_result = json.loads(content)
                    except ValueError:
                        last_result = None
        request = user_text.rsplit("## Message", 1)[-1].strip().lower()
        continuation = CONTINUE_MARK in user_text or request.startswith("continue")
        if last_tool is None:
            if continuation:
                accepted = _ACCEPTED_LINE.findall(user_text)
                args = {"cell_id": accepted[-1][0]} if accepted else {}
                return self._tool("cell_read_output", args), "tool_use"
            return self._tool("notebook_read", {}), "tool_use"
        if last_tool == "notebook_read":
            frames = (last_result or {}).get("dataframes", []) if isinstance(last_result, dict) else []
            named = [f for f in frames if f.get("name")]
            source = f"{named[0]['name']}.describe()" if named else 'print("hello from mock")'
            return self._tool("propose_cells", {
                "cells": [{"kind": "python", "source": source}],
                "rationale": "Mock proposal: a quick look at the data.",
            }), "tool_use"
        if last_tool == "propose_cells":
            return [{"type": "text", "text": "I proposed one cell. Accept it to run."}], "end_turn"
        if last_tool == "cell_read_output":
            res = last_result if isinstance(last_result, dict) else {}
            run_id = res.get("run_id")
            if not run_id:
                return [{"type": "text", "text": "There is no output to read yet."}], "end_turn"
            digest = res.get("digest", {})
            value = None
            table = digest.get("table") if isinstance(digest, dict) else None
            if table:
                skip = sum(1 for c in table.get("columns", []) if c.get("index"))
                value = _first_number([row[skip:] for row in table.get("rows", [])])
            if value is None:
                m = _NUMBER.search(json.dumps(digest.get("text", "")) if isinstance(digest, dict) else "")
                value = float(m.group()) if m else None
            if value is None:
                text = f"The cell ran without a numeric result ⟦run:{run_id}⟧."
            else:
                text = f"The first value in the output is {_fmt(value)} ⟦run:{run_id}⟧."
            return [{"type": "text", "text": text}], "end_turn"
        return [{"type": "text", "text": "Done."}], "end_turn"
