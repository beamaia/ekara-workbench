"""The deterministic mock provider (`mock/ekara-mock`), for tests and demos.

It follows the agent loop's tool protocol exactly as `docs/v1/rpc.md` describes and
never makes a network call:
1. On a user message it calls `notebook_read`, then proposes `<name>.describe()` for
   the first named DataFrame output, or `print("hello from mock")`, and finishes with
   "I proposed one cell. Accept it to run."
2. On a continuation (accepted cells ran, or the user says "continue") it calls
   `cell_read_output` and answers with one figure from that output followed by
   `⟦run:<run_id>⟧`. When that message also says "twice", it cites the same run a
   second time, for a figure the output does not hold (987,654.32): one right and one
   wrong citation to one run, for the UI's per-citation verdicts (DA-r6 M1).
3. Every call reports usage of 100 input and 20 output tokens.
4. Plans (design doc 15): when the message asks for a "plan", an "outline" or "step by
   step", or names two or more of load / clean / explore / model / evaluate / report,
   it calls `notebook_read`, then `propose_plan` with three sections on `df` (or the
   first DataFrame the kernel holds; a small `df` only when it holds none): "Load and
   check" (`df.info()`), "Explore" (`df.describe()`) and "Summarise" (`len(df)`). On
   the plan's continuation it reads each section's run, answers with one cited figure
   per section, and names the sections that did not run.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any

from ekara_core.agent.providers.base import ModelRequest, ModelResponse
from ekara_core.ids import ulid

CONTINUE_MARK = "[ekara] Accepted cells ran"
PLAN_CONTINUE_MARK = "[ekara] Accepted plan ran"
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
        # Plain digits, never scientific notation (DA-r5): 1198386.5, 0.7071.
        return f"{n:.1f}" if abs(n) >= 1000 else f"{n:.4g}"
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
        calls: list[str] = []
        results: list[Any] = []
        for m in turn:
            for b in m.get("content", []):
                if b.get("type") == "tool_use":
                    calls.append(b["name"])
                elif b.get("type") == "tool_result":
                    content = b.get("content") or "null"
                    if isinstance(content, list):  # text plus image blocks
                        content = next((c["text"] for c in content if c.get("type") == "text"), "null")
                    try:
                        results.append(json.loads(content))
                    except ValueError:
                        results.append(None)
        last_tool = calls[-1] if calls else None
        last_result = results[-1] if results else None
        request = user_text.rsplit("## Message", 1)[-1].strip().lower()
        if PLAN_CONTINUE_MARK in user_text:
            return self._plan_continuation(user_text, calls, results)
        continuation = CONTINUE_MARK in user_text or request.startswith("continue")
        planning = not continuation and _wants_plan(request)
        if last_tool is None:
            if continuation:
                accepted = _ACCEPTED_LINE.findall(user_text)
                args = {"cell_id": accepted[-1][0]} if accepted else {}
                return self._tool("cell_read_output", args), "tool_use"
            return self._tool("notebook_read", {}), "tool_use"
        if last_tool == "notebook_read":
            frames = (last_result or {}).get("dataframes", []) if isinstance(last_result, dict) else []
            # Frames the kernel holds; one known only from an old output is not there to use.
            named = [f["name"] for f in frames if f.get("name") and f.get("in_kernel", True)]
            if planning:
                return self._tool("propose_plan", _mock_plan(named)), "tool_use"
            source = f"{named[0]}.describe()" if named else 'print("hello from mock")'
            return self._tool("propose_cells", {
                "cells": [{"kind": "python", "source": source}],
                "rationale": "Mock proposal: a quick look at the data.",
            }), "tool_use"
        if last_tool == "propose_cells":
            return [{"type": "text", "text": "I proposed one cell. Accept it to run."}], "end_turn"
        if last_tool == "propose_plan":
            return [{"type": "text", "text": "I proposed a plan with three sections. "
                                             "Accept all or part of it to run."}], "end_turn"
        if last_tool == "cell_read_output":
            res = last_result if isinstance(last_result, dict) else {}
            run_id = res.get("run_id")
            if not run_id:
                return [{"type": "text", "text": "There is no output to read yet."}], "end_turn"
            value = _figure(res)
            if value is None:
                text = f"The cell ran without a numeric result ⟦run:{run_id}⟧."
            else:
                text = f"The first value in the output is {_fmt(value)} ⟦run:{run_id}⟧."
                if "twice" in request:
                    text = text[:-1] + f", and it is not {WRONG_FIGURE} ⟦run:{run_id}⟧."
            return [{"type": "text", "text": text}], "end_turn"
        return [{"type": "text", "text": "Done."}], "end_turn"

    def _plan_continuation(
        self, user_text: str, calls: list[str], results: list[Any]
    ) -> tuple[list[dict], str]:
        """After an accepted plan ran: read each section's last run, then answer with one
        cited figure per section."""
        lines = _PLAN_LINE.findall(user_text)
        if "cell_read_output" not in calls:
            if not lines:
                skipped = " ".join(f"Not run: {t} ({c}), because {w}."
                                   for t, c, w in _NOT_RUN_LINE.findall(user_text))
                return [{"type": "text", "text": ("No section of the plan ran. " + skipped).strip()}], "end_turn"
            blocks: list[dict] = []
            for _title, cell_id, _run, _status, _partial in lines:
                blocks += self._tool("cell_read_output", {"cell_id": cell_id})
            return blocks, "tool_use"
        by_run = {r.get("run_id"): r for r in results if isinstance(r, dict) and r.get("run_id")}
        parts = []
        for title, _cell_id, run_id, status, partial in lines:
            res = by_run.get(run_id, {})
            value = _figure(res) if status == "ok" else None
            if value is None:
                parts.append(f"{title} finished ({status}) ⟦run:{run_id}⟧.")
            else:
                parts.append(f"{title}: {_fmt(value)} ⟦run:{run_id}⟧.")
            if partial:
                parts.append(f"In {title}, only {partial}.")
        for title, cells, why in _NOT_RUN_LINE.findall(user_text):
            parts.append(f"Not run: {title} ({cells}), because {why}.")
        return [{"type": "text", "text": " ".join(parts)}], "end_turn"


_PLAN_WORDS = ("plan", "outline", "step by step")
_STAGES = ("load", "clean", "explor", "model", "evaluat", "report")
_PLAN_LINE = re.compile(
    r"^- (.+?): (c[0-9a-f]{6}) → run ([0-9a-f]{8,64}) \((\w+)\)(?:; (\d+ of \d+ cells ran))?$",
    re.MULTILINE)
_NOT_RUN_LINE = re.compile(r"^- (.+?): not run \((\d+ cells?); (the run stopped .+)\)$", re.MULTILINE)


WRONG_FIGURE = "987,654.32"


def _wants_plan(request: str) -> bool:
    """A plan when the message asks for one, or names two or more stages."""
    if any(w in request for w in _PLAN_WORDS):
        return True
    words = re.findall(r"[a-z]+", request)
    stages = {s for s in _STAGES if any(w.startswith(s) for w in words)}
    return len(stages) >= 2


def _mock_plan(frames: list[str]) -> dict:
    name = "df" if "df" in frames else (frames[0] if frames else None)
    load = f"{name}.info()" if name else (
        'import pandas as pd\ndf = pd.DataFrame({"x": [1, 2, 3], "y": [2.0, 4.0, 6.0]})\ndf.info()')
    name = name or "df"
    return {
        "title": f"A first pass over {name}",
        "sections": [
            {"heading": "## Load and check", "purpose": f"Check the columns and types of {name}.",
             "cells": [{"kind": "python", "source": load}]},
            {"heading": "## Explore", "purpose": "Summary statistics per column.",
             "cells": [{"kind": "python", "source": f"{name}.describe()"}]},
            {"heading": "## Summarise", "purpose": "How many rows the analysis covers.",
             "cells": [{"kind": "python", "source": f"len({name})"}]},
        ],
    }


def _figure(res: dict) -> Any:
    digest = res.get("digest", {}) if isinstance(res, dict) else {}
    value = None
    table = digest.get("table") if isinstance(digest, dict) else None
    if table:
        skip = sum(1 for c in table.get("columns", []) if c.get("index"))
        value = _first_number([row[skip:] for row in table.get("rows", [])])
    if value is None:
        m = _NUMBER.search(json.dumps(digest.get("text", "")) if isinstance(digest, dict) else "")
        value = float(m.group()) if m else None
    return value
