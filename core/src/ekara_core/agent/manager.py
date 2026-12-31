"""The agent loop, tools, proposals, threads and turn records (doc 04, doc 05).

A manual tool loop: the proposal and approval steps need full control. Each turn runs
on its own thread; its tool calls that execute code go through the notebook's normal
execution queue, so a person and the agent never race on a kernel.

Every turn is saved to `.ekara/turns/<turn_id>.json` with the exact context blocks and
request payloads (TR-05), its tool calls, proposals, usage and verified citations.
"""

from __future__ import annotations

import json
import logging
import math
import threading
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from ekara_core._fsutil import atomic_write_text
from ekara_core.agent.citations import verify
from ekara_core.agent.claude_code import PROVIDER as CC_PROVIDER
from ekara_core.agent.digest import digest_outputs, short_digest
from ekara_core.agent.images import collect_images, redact_images
from ekara_core.agent.providers import (
    ModelRequest,
    ToolSpec,
    make_provider,
    split_model,
)
from ekara_core.agent.providers.mock import CONTINUE_MARK, PLAN_CONTINUE_MARK
from ekara_core.errors import EkaraError, InvalidParams, not_found
from ekara_core.ids import turn_id as new_turn_id
from ekara_core.ids import ulid
from ekara_core.kernel_ext import TABLE_MIME
from ekara_core.project.document import KINDS, cell_dict

if TYPE_CHECKING:
    from ekara_core.project.service import ProjectService

log = logging.getLogger(__name__)

MAX_STEPS = 16
RUN_WAIT_S = 900
TOOL_RESULT_LIMIT = 20000

SYSTEM_PROMPT = """You are the agent inside Ekara, a local notebook app for data analysis and \
machine learning. You work in the user's notebook through tools.

Rules:
- Read before you act: use notebook_read and cell_read_output to see code, state and outputs.
- You never edit or run code directly. To add code, call propose_cells. The user reviews \
the proposal; only accepted cells exist and only accepted cells can be run with run_cells.
- For multi-step work (an analysis with several stages, "train and evaluate a model", \
or any request for a plan or outline), call propose_plan once with the whole outline: \
one section per stage, each with a "## " heading, a one-line purpose and its cells. \
The user can accept all of it, some sections or single cells. Use propose_cells for \
one-off cells.
- Every figure you state that was computed must come from a run output and carry a \
citation marker right after it, in the form ⟦run:<run_id>⟧ using the run id the tools \
returned. Never state a computed number you did not see in an output. If you have no \
output yet, propose the cells that would compute it.
- Do not silently change data: no hidden filters, dropped rows, changed parameters or \
skipped steps. Say what each proposed cell does in the rationale.
- Temporary files belong in the directory in the EKARA_SCRATCH environment variable \
(tempfile already points there). Never write outside the project folder.
- Be brief. Plain prose; short lists are fine."""


def _schema(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


TOOLS = [
    ToolSpec(
        "notebook_read",
        "Read the current notebook: every cell's id, kind, source, state (ok, stale, error, "
        "never_run), latest run id and a short output summary, plus the DataFrame variables "
        "that outputs show.",
        _schema({}, []),
    ),
    ToolSpec(
        "cell_read_output",
        "Read the latest output of one cell as a digest: tables as schema, shape and 20 "
        "sample rows; charts as spec and data; errors as name, message and last frame. "
        "Returns the run_id to cite. cell_id defaults to the latest cell you proposed that "
        "the user accepted and that has run.",
        _schema({"cell_id": {"type": "string", "description": "Cell id, e.g. c1a2b3c"}}, []),
    ),
    ToolSpec(
        "propose_cells",
        "Propose new cells for the user to review. Nothing is inserted or run until the user "
        "accepts. Each cell has kind (python, sql or markdown), source, and optionally "
        "'after' (the id of the cell to insert after; default: the end of the notebook).",
        _schema(
            {
                "cells": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 20,
                    "items": _schema(
                        {
                            "kind": {"type": "string", "enum": list(KINDS)},
                            "source": {"type": "string"},
                            "after": {"type": "string"},
                        },
                        ["kind", "source"],
                    ),
                },
                "rationale": {"type": "string", "description": "What the cells do and why."},
            },
            ["cells", "rationale"],
        ),
    ),
    ToolSpec(
        "propose_plan",
        "Propose a multi-step plan at once: several notebook sections, each with a "
        "markdown heading (\"## Load and check\"), a one-line purpose and its cells. "
        "Nothing is inserted or run until the user accepts all of it, some sections, or "
        "single cells. Use it for multi-step work; use propose_cells for one-off cells.",
        _schema(
            {
                "title": {"type": "string", "description": "A short title for the plan."},
                "sections": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 12,
                    "items": _schema(
                        {
                            "heading": {"type": "string",
                                        "description": "A markdown heading, e.g. \"## Explore\"."},
                            "purpose": {"type": "string"},
                            "cells": {
                                "type": "array",
                                "maxItems": 20,
                                "items": _schema(
                                    {"kind": {"type": "string", "enum": list(KINDS)},
                                     "source": {"type": "string"}},
                                    ["kind", "source"],
                                ),
                            },
                        },
                        ["heading", "purpose", "cells"],
                    ),
                },
            },
            ["title", "sections"],
        ),
    ),
    ToolSpec(
        "run_cells",
        "Run cells that the user accepted from your proposals, in notebook order, and wait "
        "for them. Returns each run's status, run_id and output digest. Other cells cannot "
        "be run by the agent.",
        _schema({"cell_ids": {"type": "array", "items": {"type": "string"}, "minItems": 1}},
                ["cell_ids"]),
    ),
    ToolSpec(
        "data_profile",
        "Profile the DataFrame a cell produced: per column dtype, nulls, distinct count, "
        "min, max, mean, std and top values. Returns a run_id you can cite.",
        _schema({"cell_id": {"type": "string"}, "column": {"type": "string"}}, ["cell_id"]),
    ),
]


class ToolError(Exception):
    """A tool call failed; the message goes back to the model as an error result."""


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


def _tokens(text: str) -> int:
    return math.ceil(len(text) / 4)


class _Runtime:
    def __init__(self) -> None:
        self.vision = False
        self.stop = threading.Event()
        self.thread: threading.Thread | None = None
        self.waiting_job = None
        self.on_interrupt = None  # the Claude Code driver's interrupt


class AgentManager:
    def __init__(self, service: ProjectService) -> None:
        self.service = service
        self.turns_dir = service.state_dir / "turns"
        self.proposals_dir = service.state_dir / "proposals"
        self._lock = threading.RLock()
        self._active: dict[str, _Runtime] = {}
        self._turns: dict[str, dict[str, Any]] = {}
        self._proposals: dict[str, dict[str, Any]] = {}
        self.http_client = None  # tests inject a stub transport here
        self._closed = False
        # Claude Code (doc 08b): pending permission asks, per-thread "remember for this
        # session" answers, and the plan limit windows the CLI last reported.
        self._permission_asks: dict[str, dict[str, Any]] = {}
        self._cc_rules: dict[str, set[tuple[str, ...]]] = {}
        self._limits: dict[str, dict[str, Any]] = {}
        self._load()

    # ---- persistence --------------------------------------------------------------------

    def _load(self) -> None:
        for d, store in ((self.turns_dir, self._turns), (self.proposals_dir, self._proposals)):
            if not d.is_dir():
                continue
            for p in sorted(d.glob("*.json")):
                try:
                    rec = json.loads(p.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                key = rec.get("turn_id") if d == self.turns_dir else rec.get("proposal_id")
                if key:
                    if rec.get("status") == "running":
                        rec["status"] = "interrupted"  # the server stopped mid-turn
                    store[key] = rec

    def _save_turn(self, turn: dict[str, Any]) -> None:
        atomic_write_text(self.turns_dir / f"{turn['turn_id']}.json",
                          json.dumps(turn, default=str, ensure_ascii=False))

    def _save_proposal(self, p: dict[str, Any]) -> None:
        atomic_write_text(self.proposals_dir / f"{p['proposal_id']}.json",
                          json.dumps(p, default=str, ensure_ascii=False))

    def close(self) -> None:
        with self._lock:
            self._closed = True
            runtimes = list(self._active.values())
        for rt in runtimes:
            rt.stop.set()
        for rt in runtimes:
            if rt.thread is not None:
                rt.thread.join(10)

    # ---- helpers --------------------------------------------------------------------------

    def _settings(self) -> dict[str, Any]:
        return self.service.settings.raw()

    @staticmethod
    def _actor(model: str) -> dict[str, Any]:
        provider, name = split_model(model)
        return {"kind": "agent", "provider": provider, "model": name}

    def _emit(self, method: str, params: dict[str, Any]) -> None:
        self.service.bus.emit(method, params)

    def _thread_turns(self, thread_id: str) -> list[dict[str, Any]]:
        with self._lock:
            turns = [t for t in self._turns.values() if t.get("thread_id") == thread_id]
        return sorted(turns, key=lambda t: t["turn_id"])

    def _accepted_cells(self, notebook: str, thread_id: str | None = None) -> list[str]:
        with self._lock:
            props = [p for p in self._proposals.values()
                     if p.get("notebook") == notebook
                     and p.get("status") in ("accepted", "partially_accepted")
                     and (thread_id is None or p.get("thread_id") == thread_id)]
        props.sort(key=lambda p: p.get("accepted_at", ""))
        ids: list[str] = []
        for p in props:
            for cid in p.get("accepted_cell_ids", []):
                if cid not in ids:
                    ids.append(cid)
        return ids

    # ---- RPC entry points ----------------------------------------------------------------

    def set_key(self, provider: str, key: str) -> dict[str, Any]:
        self.service.keys.set(provider, key)
        return {"configured": True}

    def send(
        self,
        path: str,
        message: str,
        pins: list[str] | None = None,
        thread_id: str | None = None,
        *,
        kind: str = "user",
        continuation_of: str | None = None,
    ) -> dict[str, Any]:
        if not isinstance(message, str) or not message.strip():
            raise InvalidParams("message must be a non-empty string")
        if pins is not None and (not isinstance(pins, list) or not all(isinstance(p, str) for p in pins)):
            raise InvalidParams("pins must be a list of strings")
        doc = self.service.document(path)
        settings = self._settings()
        model = settings.get("model") or "mock/ekara-mock"
        # Build the provider now so local-only and missing keys fail the call itself.
        if split_model(model)[0] == CC_PROVIDER:
            from ekara_core.agent.claude_code.driver import make_driver

            provider = make_driver(split_model(model)[1], settings)
        else:
            provider = make_provider(model, settings, self.service.keys,
                                     http_client=self.http_client)
        budget = settings.get("budget", {})
        per_day = budget.get("per_day_usd")
        if per_day is not None and self.service.usage.today_usd() >= per_day:
            raise EkaraError("budget", f"today's spend reached the daily budget of ${per_day:.2f}")
        with self._lock:
            if self._closed:
                raise EkaraError("closed", "project is closing")
            if thread_id is not None:
                if not any(t.get("thread_id") == thread_id for t in self._turns.values()):
                    raise not_found("thread", thread_id)
                busy = [tid for tid, rt in self._active.items()
                        if self._turns.get(tid, {}).get("thread_id") == thread_id]
                if busy:
                    raise EkaraError("busy", "a turn is already running in this thread", turn_id=busy[0])
            tid = new_turn_id()
            thread_id = thread_id or "th-" + ulid()
            turn: dict[str, Any] = {
                "v": 1,
                "turn_id": tid,
                "thread_id": thread_id,
                "notebook": doc.rel,
                "kind": kind,
                "continuation_of": continuation_of,
                "message": message,
                "pins": list(pins or []),
                "model": model,
                "actor": self._actor(model),
                "user_actor": {"kind": "user"},
                "status": "running",
                "started_at": _now(),
                "finished_at": None,
                "answer": "",
                "citations": [],
                "uncited": [],
                "tool_calls": [],
                "proposals": [],
                "plans": [],
                "context": [],
                "requests": [],
                "messages": [],
                "usage": [],
            }
            if getattr(provider, "driver", None) == CC_PROVIDER:
                turn["driver"] = CC_PROVIDER
            # Pins are resolved up front so a bad pin fails the call.
            blocks, user_content = self._build_context(turn)
            turn["context"] = blocks
            self._turns[tid] = turn
            rt = _Runtime()
            rt.vision = bool(getattr(provider, "vision", False))
            self._active[tid] = rt
            self._save_turn(turn)
            rt.thread = threading.Thread(
                target=self._run_turn, args=(turn, rt, provider, user_content),
                name=f"ekara-turn-{tid}", daemon=True,
            )
        self._emit("agent.turn_started", {
            "turn_id": tid, "thread_id": thread_id, "path": doc.rel, "kind": kind,
            "message": message, "continuation_of": continuation_of,
        })
        rt.thread.start()
        return {"turn_id": tid, "thread_id": thread_id}

    def estimate(self, path: str, message: str, pins: list[str] | None = None,
                 thread_id: str | None = None) -> dict[str, Any]:
        """Pre-send estimate (CX-03): tokens of the first request and its input cost.
        Tokens are estimated at 4 characters per token; the label says so."""
        if not isinstance(message, str):
            raise InvalidParams("message must be a string")
        doc = self.service.document(path)
        model = self._settings().get("model") or "mock/ekara-mock"
        draft = {"turn_id": "t-estimate", "thread_id": thread_id or "th-none",
                 "notebook": doc.rel, "message": message, "pins": list(pins or [])}
        blocks, _ = self._build_context(draft)
        tokens = sum(b["tokens"] for b in blocks)
        provider, name = split_model(model)
        row, date = self.service.usage.price(provider, name)
        usd = None if row is None else round(tokens * float(row.get("input", 0.0)) / 1e6, 8)
        return {"model": model, "tokens": tokens, "usd": usd, "source": "estimate",
                "price_table": date if row is not None else None,
                "blocks": [{"label": b["label"], "kind": b["kind"], "tokens": b["tokens"]}
                           for b in blocks]}

    def interrupt(self, turn_id: str) -> dict[str, Any]:
        with self._lock:
            if turn_id not in self._turns:
                raise not_found("turn", turn_id)
            rt = self._active.get(turn_id)
        if rt is not None:
            rt.stop.set()
            if rt.on_interrupt is not None:
                rt.on_interrupt()
            job = rt.waiting_job
            if job is not None:
                ex = self.service.existing_executor(self._turns[turn_id]["notebook"])
                if ex is not None:
                    ex.interrupt()
        return {}

    def wait(self, turn_id: str, timeout: float = 60.0) -> dict[str, Any]:
        """Block until a turn finished (tests, CLI)."""
        with self._lock:
            rt = self._active.get(turn_id)
        if rt is not None and rt.thread is not None:
            rt.thread.join(timeout)
        return self._turns[turn_id]

    def threads(self, path: str) -> list[dict[str, Any]]:
        rel = self.service.document(path).rel if path else None
        with self._lock:
            turns = [t for t in self._turns.values() if rel is None or t.get("notebook") == rel]
        by_thread: dict[str, list[dict[str, Any]]] = {}
        for t in sorted(turns, key=lambda t: t["turn_id"]):
            by_thread.setdefault(t["thread_id"], []).append(t)
        out = []
        for th, ts in by_thread.items():
            first_user = next((t for t in ts if t.get("kind") == "user"), ts[0])
            title = first_user["message"].strip().splitlines()[0][:80]
            out.append({"thread_id": th, "title": title,
                        "turns": [self.turn_summary(t) for t in ts]})
        out.sort(key=lambda x: x["turns"][-1]["turn_id"], reverse=True)
        return out

    def turn_summary(self, t: dict[str, Any]) -> dict[str, Any]:
        usd = [u.get("cost", {}).get("usd") for u in t.get("usage", [])]
        return {
            "turn_id": t["turn_id"],
            "kind": t.get("kind", "user"),
            "message": t.get("message", ""),
            "status": t.get("status"),
            "answer": t.get("answer", ""),
            "model": t.get("model"),
            "started_at": t.get("started_at"),
            "finished_at": t.get("finished_at"),
            "citations": t.get("citations", []),
            "uncited": t.get("uncited", []),
            "proposals": [self._proposals.get(p, {"proposal_id": p}) for p in t.get("proposals", [])],
            "plans": [self._proposals.get(p, {"plan_id": p}) for p in t.get("plans", [])],
            "tool_calls": [{k: v for k, v in c.items() if k != "result"} for c in t.get("tool_calls", [])],
            "usage": t.get("usage", []),
            "usd": None if any(u is None for u in usd) else round(sum(usd), 8),
            "error": t.get("error"),
            **({"driver": t["driver"], "session_id": t.get("cc_session_id"),
                "file_review": t.get("file_review")} if t.get("driver") else {}),
        }

    def turn_get(self, turn_id: str) -> dict[str, Any]:
        with self._lock:
            t = self._turns.get(turn_id)
        if t is None:
            raise not_found("turn", turn_id)
        return {
            "turn": self.turn_summary(t) | {"thread_id": t["thread_id"], "notebook": t["notebook"],
                                            "pins": t.get("pins", []), "actor": t.get("actor"),
                                            "messages": t.get("messages", []),
                                            "tool_calls_full": t.get("tool_calls", [])},
            "context": t.get("context", []),
            "request_payload": t["requests"][-1] if t.get("requests") else None,
            "note": ("Block token counts are estimates (about 4 characters per token; images "
                     "width x height / 750). The provider's reported input tokens in `usage` "
                     "are authoritative; the mock provider reports a fixed 100 per call."),
            "requests": t.get("requests", []),
            "usage": t.get("usage", []),
        }

    # ---- context assembly (CX-01..03) -------------------------------------------------------

    def _resolve_pin(self, notebook: str, pin: str) -> tuple[str, str]:
        p = pin.lstrip("@").strip()
        doc = self.service.document(notebook)
        if p.startswith("run:"):
            got = self.service.runs.get(p[4:])
            if got is None:
                raise InvalidParams(f"unknown run in pin {pin!r}")
            meta, code, outputs = got
            return (f"@run:{p[4:]}", json.dumps({"run": meta, "code": code,
                                                  "digest": digest_outputs(outputs)}, default=str))
        cell_id, _, part = p.partition(".")
        with doc.lock:
            try:
                cell = doc.cell(cell_id)
            except EkaraError:
                raise InvalidParams(f"unknown cell in pin {pin!r}") from None
            source = cell.source
        if part == "output":
            last = self.service.runs.last_by_cell(doc.rel).get(cell_id)
            if last is None:
                return (f"@{cell_id}.output", "(this cell has not run)")
            return (f"@{cell_id}.output", json.dumps(
                {"run_id": last["run_id"], "status": last["status"],
                 "digest": digest_outputs(self.service.runs.outputs(last["run_id"]))}, default=str))
        if part:
            raise InvalidParams(f"unknown pin {pin!r}")
        return (f"@{cell_id}", f"cell {cell_id} ({cell.kind}):\n{source}")

    def _accepted_block(self, notebook: str, thread_id: str) -> str:
        ids = self._accepted_cells(notebook, thread_id)
        if not ids:
            return ""
        last = self.service.runs.last_by_cell(notebook)
        doc = self.service.document(notebook)
        with doc.lock:
            existing = {c.id: c.kind for c in doc.cells}
        lines = []
        for cid in ids:
            if cid not in existing:
                lines.append(f"- {cid}: deleted by the user")
            elif cid in last:
                lines.append(f"- {cid} ({existing[cid]}): run {last[cid]['run_id']} ({last[cid]['status']})")
            else:
                lines.append(f"- {cid} ({existing[cid]}): not run yet")
        return "\n".join(lines)

    def _build_context(self, turn: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
        blocks: list[dict[str, Any]] = []

        def add(label: str, kind: str, text: str) -> None:
            blocks.append({"label": label, "kind": kind, "tokens": _tokens(text), "text": text})

        add("System prompt", "system", SYSTEM_PROMPT)
        add("Tools", "tools", json.dumps([t.__dict__ for t in TOOLS], indent=1))
        memory = self.service.state_dir / "memory.md"
        if memory.is_file():
            add("Project memory", "memory", memory.read_text(encoding="utf-8")[:20000])
        for prev in self._thread_turns(turn["thread_id"]):
            if prev["turn_id"] == turn["turn_id"]:
                continue
            add(f"Earlier turn {prev['turn_id']}: user", "conversation", prev["message"])
            if prev.get("answer"):
                add(f"Earlier turn {prev['turn_id']}: agent", "conversation", prev["answer"])
        sections = []
        pinned = [self._resolve_pin(turn["notebook"], p) for p in turn["pins"]]
        for label, text in pinned:
            add(f"Pinned {label}", "pin", text)
        if pinned:
            sections.append("## Pinned\n" + "\n\n".join(f"{lbl}\n{txt}" for lbl, txt in pinned))
        accepted = self._accepted_block(turn["notebook"], turn["thread_id"])
        if accepted:
            add("Accepted cells", "state", accepted)
            sections.append("## Accepted cells\n" + accepted)
        add("Message", "message", turn["message"])
        sections.append("## Message\n" + turn["message"])
        return blocks, "\n\n".join(sections)

    def _history(self, turn: dict[str, Any]) -> list[dict[str, Any]]:
        msgs: list[dict[str, Any]] = []
        for prev in self._thread_turns(turn["thread_id"]):
            if prev["turn_id"] == turn["turn_id"] or prev.get("status") == "running":
                continue
            msgs.append({"role": "user", "content": [{"type": "text", "text": prev["message"]}]})
            msgs.append({"role": "assistant",
                         "content": [{"type": "text", "text": prev.get("answer") or "(no answer)"}]})
        return msgs

    # ---- the loop -------------------------------------------------------------------------

    def _run_turn(self, turn: dict[str, Any], rt: _Runtime, provider: Any, user_content: str) -> None:
        if getattr(provider, "driver", None) == CC_PROVIDER:
            self._run_cc_turn(turn, rt, provider, user_content)
            return
        tid = turn["turn_id"]
        new_msgs: list[dict[str, Any]] = [{"role": "user", "content": [{"type": "text", "text": user_content}]}]
        status, error = "ok", None
        answer = ""
        per_turn = self._settings().get("budget", {}).get("per_turn_usd")
        try:
            for _step in range(MAX_STEPS):
                if rt.stop.is_set():
                    status = "interrupted"
                    break
                req = ModelRequest(system=SYSTEM_PROMPT, messages=self._history(turn) + new_msgs, tools=TOOLS)
                started = time.monotonic()
                resp = provider.complete(
                    req,
                    on_text=lambda text: self._emit("agent.delta", {"turn_id": tid, "text": text}),
                    should_stop=rt.stop.is_set,
                )
                turn["requests"].append(redact_images(resp.request_payload))
                if resp.tokens:
                    rec = self.service.usage.record(
                        feature="chat", provider=provider.name, model=provider.model,
                        tokens=resp.tokens, actor=turn["actor"], turn_id=tid,
                        notebook=turn["notebook"], reported_usd=resp.reported_usd,
                        local=provider.local, raw=resp.raw_usage or None,
                        duration_s=time.monotonic() - started,
                    )
                    turn["usage"].append(rec)
                if resp.stop_reason == "interrupted":
                    status = "interrupted"
                    break
                new_msgs.append({"role": "assistant", "content": resp.content})
                answer = resp.text() or answer
                if resp.stop_reason == "refusal":
                    status = "refused"
                    turn["stop_details"] = resp.stop_details
                    break
                tool_uses = resp.tool_uses()
                if resp.stop_reason == "tool_use" and tool_uses:
                    results = [self._run_tool(turn, rt, tu) for tu in tool_uses]
                    new_msgs.append({"role": "user", "content": results})
                    spent = sum((u.get("cost", {}).get("usd") or 0.0) for u in turn["usage"])
                    if per_turn is not None and spent >= per_turn:
                        status, error = "error", f"per-turn budget of ${per_turn:.2f} reached"
                        break
                    continue
                if resp.stop_reason == "max_tokens":
                    status, error = "error", "the response hit max_tokens and was cut off"
                elif resp.stop_reason not in ("end_turn", "tool_use", "stop_sequence", "pause_turn"):
                    status, error = "error", f"unexpected stop reason {resp.stop_reason!r}"
                break
            else:
                status, error = "error", f"the turn used more than {MAX_STEPS} model calls"
        except EkaraError as e:
            status, error = "error", e.message
        except Exception as e:  # noqa: BLE001 - provider and network errors end the turn
            log.warning("turn %s failed: %s", tid, type(e).__name__)
            status, error = "error", f"{type(e).__name__}: {e}"
        self._finish_turn(turn, status, error, answer, new_msgs)

    def _run_cc_turn(self, turn: dict[str, Any], rt: _Runtime, provider: Any, user_content: str) -> None:
        from ekara_core.agent.claude_code.driver import ClaudeCodeTurn

        try:
            status, error, answer = ClaudeCodeTurn(self, turn, rt, provider, user_content).run()
        except Exception as e:  # noqa: BLE001 - a driver failure ends the turn, not the server
            log.warning("claude code turn %s failed: %s", turn["turn_id"], type(e).__name__)
            status, error, answer = "error", f"{type(e).__name__}: {e}", ""
        self._finish_turn(turn, status, error, answer, [])
        self.service.review_turn_files_soon(turn)

    # ---- Claude Code: sessions, permissions, limits (doc 08b) -------------------------------

    def cc_session_of(self, thread_id: str, exclude: str | None = None) -> str | None:
        """The Claude Code session of a thread: follow-up turns resume it."""
        for t in reversed(self._thread_turns(thread_id)):
            if t["turn_id"] != exclude and t.get("cc_session_id"):
                return t["cc_session_id"]
        return None

    def cc_rule_allows(self, thread_id: str, key: tuple[str, ...]) -> bool:
        with self._lock:
            return bool(key) and key in self._cc_rules.get(thread_id, set())

    def ask_permission(self, turn: dict[str, Any], rt: _Runtime, tool: str, decision: Any,
                       args: dict[str, Any], tool_call_id: str | None,
                       cancel: threading.Event) -> tuple[bool, str]:
        """Ask the user about one tool call and wait (`agent.permission_request`).
        Returns (allow, by) with `by` one of user, interrupt, timeout."""
        from ekara_core.agent.claude_code.driver import PERMISSION_WAIT_S, _short_input

        rid = "pr-" + ulid()
        entry: dict[str, Any] = {"request_id": rid, "turn_id": turn["turn_id"],
                                 "thread_id": turn["thread_id"], "tool": tool,
                                 "event": threading.Event(), "allow": False, "remember": False,
                                 "key": decision.remember_key, "answered": False}
        with self._lock:
            self._permission_asks[rid] = entry
        req = {"turn_id": turn["turn_id"], "thread_id": turn["thread_id"], "request_id": rid,
               "tool": tool, "summary": decision.summary or tool, "reason": decision.reason,
               "input": _short_input(args), "tool_call_id": tool_call_id,
               "can_remember": bool(decision.remember_key)}
        if decision.path:
            req["path"] = decision.path
        turn.setdefault("permission_requests", []).append(
            {k: v for k, v in req.items() if k != "input"})
        self._emit("agent.permission_request", req)
        deadline = time.monotonic() + PERMISSION_WAIT_S
        by = "user"
        while not entry["event"].wait(0.2):
            if rt.stop.is_set() or cancel.is_set():
                by = "interrupt"
                break
            if time.monotonic() > deadline:
                by = "timeout"
                break
        with self._lock:
            self._permission_asks.pop(rid, None)
            entry["answered"] = True
            allow = bool(entry["allow"]) and by == "user"
            remember = allow and bool(entry["remember"]) and bool(entry["key"])
            if remember:
                self._cc_rules.setdefault(turn["thread_id"], set()).add(tuple(entry["key"]))
        for r in turn.get("permission_requests", []):
            if r["request_id"] == rid:
                r.update(allow=allow, by=by, remember_for_session=remember)
        self._emit("agent.permission_resolved", {
            "request_id": rid, "turn_id": turn["turn_id"], "allow": allow,
            "remember_for_session": remember, "by": by})
        return allow, by

    def permission_respond(self, request_id: str, allow: bool,
                           remember_for_session: bool = False) -> dict[str, Any]:
        if not isinstance(allow, bool) or not isinstance(remember_for_session, bool):
            raise InvalidParams("allow and remember_for_session must be booleans")
        with self._lock:
            entry = self._permission_asks.get(request_id)
            if entry is None:
                raise not_found("permission request", request_id)
            if entry["event"].is_set():
                raise EkaraError("conflict", "this permission request was already answered")
            entry.update(allow=allow, remember=remember_for_session)
            entry["event"].set()
        return {}

    def set_limits(self, provider: str, info: dict[str, Any]) -> None:
        """A plan limit window as the CLI reported it (`rate_limit_event`). Never estimated."""
        name = str(info.get("rateLimitType") or "unknown")
        util = info.get("utilization")
        resets = info.get("resetsAt")
        window: dict[str, Any] = {
            "name": name, "status": info.get("status"),
            "used_pct": round(float(util) * 100, 1)
            if isinstance(util, (int, float)) and not isinstance(util, bool) else None,
            "resets_at": datetime.fromtimestamp(resets, UTC).isoformat()
            if isinstance(resets, (int, float)) and not isinstance(resets, bool) else None,
        }
        with self._lock:
            cur = self._limits.setdefault(provider, {"provider": provider, "reported": True,
                                                     "windows": []})
            cur["windows"] = [w for w in cur["windows"] if w["name"] != name] + [window]
            if info.get("overageStatus") is not None:
                cur["overage"] = {"status": info.get("overageStatus"),
                                  "disabled_reason": info.get("overageDisabledReason")}
            cur["updated_at"] = _now()
            out = json.loads(json.dumps(cur))
        self._emit("usage.limits", out)

    def limits(self, provider: str | None = None) -> dict[str, Any]:
        provider = provider or CC_PROVIDER
        if not isinstance(provider, str):
            raise InvalidParams("provider must be a string")
        with self._lock:
            cur = self._limits.get(provider)
            if cur is not None:
                return json.loads(json.dumps(cur))
        return {"provider": provider, "reported": False, "windows": [],
                "note": "not reported"}

    def _finish_turn(self, turn: dict[str, Any], status: str, error: str | None, answer: str,
                     new_msgs: list[dict[str, Any]]) -> None:
        tid = turn["turn_id"]

        def get_run(run_id: str):
            got = self.service.runs.get(run_id)
            return None if got is None else (got[0], got[2])

        citations, uncited = verify(answer, turn["message"], get_run)
        turn.update(status=status, error=error, answer=answer, citations=citations,
                    uncited=uncited, messages=new_msgs, finished_at=_now())
        with self._lock:
            self._save_turn(turn)
            self._active.pop(tid, None)
        payload = {"turn_id": tid, "thread_id": turn["thread_id"], "answer": answer,
                   "citations": citations, "uncited": uncited, "usage": turn["usage"],
                   "status": status}
        if error:
            payload["error"] = error
        self._emit("agent.turn_finished", payload)

    # ---- tools ------------------------------------------------------------------------------

    def _run_tool(self, turn: dict[str, Any], rt: _Runtime, tu: dict[str, Any]) -> dict[str, Any]:
        tid, name, args = turn["turn_id"], tu.get("name"), tu.get("input")
        call = {"tool_call_id": tu.get("id"), "name": name, "input": args, "status": "running",
                "started_at": _now()}
        turn["tool_calls"].append(call)
        self._emit("agent.tool_call", {"turn_id": tid, "tool_call_id": call["tool_call_id"],
                                       "name": name, "input": args, "status": "running"})
        fn = getattr(self, f"_tool_{name}", None)
        is_error = False
        images: list[dict] = []
        images_info = None
        try:
            if fn is None or name not in {t.name for t in TOOLS}:
                raise ToolError(f"unknown tool {name!r}")
            if not isinstance(args, dict) or "__invalid_json__" in args:
                raise ToolError("tool input must be a JSON object")
            result = fn(turn, rt, args)
            summary = result.pop("_summary", None) if isinstance(result, dict) else None
            images = result.pop("_images", []) if isinstance(result, dict) else []
            images_info = result.pop("_images_info", None) if isinstance(result, dict) else None
            text = json.dumps(result, default=str, ensure_ascii=False)
        except (ToolError, KeyError, EkaraError) as e:
            is_error = True
            summary = str(getattr(e, "message", e))
            text = json.dumps({"error": summary})
        if len(text) > TOOL_RESULT_LIMIT:
            text = text[:TOOL_RESULT_LIMIT] + "… [truncated]"
        call.update(status="error" if is_error else "done", result_summary=summary or "",
                    result=text, finished_at=_now())
        done = {"turn_id": tid, "tool_call_id": call["tool_call_id"], "name": name,
                "input": args, "status": call["status"], "result_summary": call["result_summary"]}
        if images_info:  # CV-r2-06: the UI says when the model could not see the images
            call["images"] = images_info
            done["images"] = images_info
        self._emit("agent.tool_call", done)
        # DA-r1-11: what the model saw from each tool, in the context inspector.
        turn["context"].append({"label": f"Tool result: {name}", "kind": "tool_result",
                                "tokens": _tokens(text), "text": text[:4000]})
        content: Any = text
        if images:
            content = [{"type": "text", "text": text}]
            for i, img in enumerate(images, start=1):
                meta = img.pop("_meta")
                content.append(img)
                turn["context"].append({
                    "label": f"Image {i} from {args.get('cell_id') or 'output'}",
                    "kind": "image", "tokens": meta["tokens"],
                    "text": f"<image {meta['width']}x{meta['height']}, {meta['bytes']:,} bytes, "
                            f"sha256 {meta['sha256'][:16]}>"})
        block = {"type": "tool_result", "tool_use_id": tu.get("id"), "content": content}
        if is_error:
            block["is_error"] = True
        return block

    def _tool_notebook_read(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        rel = turn["notebook"]
        doc = self.service.document(rel)
        states = self.service.cell_states(rel)
        last = self.service.runs.last_by_cell(rel)
        cells, frames = [], []
        with doc.lock:
            snapshot = [cell_dict(c) for c in doc.cells]
        for c in snapshot:
            entry: dict[str, Any] = {"id": c["id"], "kind": c["kind"], "source": c["source"][:4000]}
            if c["kind"] != "markdown":
                entry["state"] = states.get(c["id"], "never_run")
            run = last.get(c["id"])
            if run is not None:
                outputs = self.service.runs.outputs(run["run_id"])
                entry["last_run"] = {"run_id": run["run_id"], "status": run["status"]}
                entry["output"] = short_digest(outputs)
                for out in outputs:
                    t = out.get("data", {}).get(TABLE_MIME)
                    if t and t.get("name"):
                        frames.append({"name": t["name"], "cell_id": c["id"], "shape": t.get("shape"),
                                       "columns": [col["name"] for col in t.get("columns", [])]})
            cells.append(entry)
        # The kernel's own frames, displayed or not (CV-r5 M3, MLE-r5-04): a frame loaded
        # with `df = pd.read_csv(...)` and shown as `df.head()` has no named output.
        live, kernel = self.service.kernel_frames(rel)
        frames = _merge_frames(frames, live, snapshot)
        n = len(frames)
        out: dict[str, Any] = {"path": rel, "cells": cells, "dataframes": frames,
                               "_summary": f"{len(cells)} cell{'' if len(cells) == 1 else 's'}, {n} DataFrame{'' if n == 1 else 's'}"}
        if kernel != "ok":
            out["kernel"] = kernel
            out["note"] = ("The kernel is " + kernel + ", so the frames listed come from saved "
                           "outputs and may not exist in the kernel now.")
        return out

    def _tool_cell_read_output(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        rel = turn["notebook"]
        last = self.service.runs.last_by_cell(rel)
        cell_id = args.get("cell_id")
        if cell_id is None:
            ran = [c for c in self._accepted_cells(rel, turn["thread_id"]) if c in last]
            if not ran:
                raise ToolError("no accepted cell has run yet; pass cell_id")
            cell_id = ran[-1]
        if not isinstance(cell_id, str):
            raise ToolError("cell_id must be a string")
        doc = self.service.document(rel)
        with doc.lock:
            source = doc.cell(cell_id).source
        run = last.get(cell_id)
        if run is None:
            raise ToolError(f"cell {cell_id} has not run")
        outputs = self.service.runs.outputs(run["run_id"])
        out = {"cell_id": cell_id, "run_id": run["run_id"], "status": run["status"],
               "source": source, "digest": digest_outputs(outputs),
               "_summary": f"{cell_id} run {run['run_id'][:8]} ({run['status']})"}
        if rt.vision:
            images, left_out = collect_images(outputs, self.service.runs.dir)
            if images:
                out["_images"] = images
                out["images_attached"] = len(images)
                out["_images_info"] = {"count": len(images) + left_out, "seen": True}
                out["_summary"] += f", {len(images)} image(s)"
            if left_out:
                out["images_not_attached"] = left_out
        elif out["digest"].get("images"):
            n = out["digest"]["images"]
            out["images_note"] = "this model cannot see images; only their count is shown"
            out["_summary"] += f", {n} image(s) not visible to this model"
            out["_images_info"] = {"count": n, "seen": False,
                                   "note": "This model can't see images; it got their size and type only."}
        return out

    def _tool_propose_cells(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        cells = args.get("cells")
        rationale = args.get("rationale", "")
        if not isinstance(cells, list) or not 1 <= len(cells) <= 20:
            raise ToolError("cells must be a list of 1 to 20 cells")
        if not isinstance(rationale, str):
            raise ToolError("rationale must be a string")
        doc = self.service.document(turn["notebook"])
        if doc.read_only:
            raise ToolError(f"{doc.rel} is a read-only .ipynb: ask the user to import it as "
                            f"{doc.import_hint} (notebook.import) before proposing cells")
        clean = []
        for c in cells:
            if not isinstance(c, dict) or c.get("kind") not in KINDS or not isinstance(c.get("source"), str):
                raise ToolError("each cell needs kind (python, sql or markdown) and source")
            entry = {"kind": c["kind"], "source": c["source"]}
            after = c.get("after")
            if after is not None:
                if not isinstance(after, str):
                    raise ToolError("after must be a cell id")
                doc.cell(after)  # raises not_found
                entry["after"] = after
            clean.append(entry)
        pid = "p-" + ulid()
        proposal = {
            "v": 1, "proposal_id": pid, "turn_id": turn["turn_id"], "thread_id": turn["thread_id"],
            "notebook": turn["notebook"], "cells": clean, "rationale": rationale,
            "status": "pending", "actor": turn["actor"], "created_at": _now(),
        }
        with self._lock:
            self._proposals[pid] = proposal
            self._save_proposal(proposal)
        turn["proposals"].append(pid)
        self._emit("agent.proposal", {"turn_id": turn["turn_id"], "proposal_id": pid,
                                      "cells": clean, "rationale": rationale,
                                      "path": turn["notebook"]})
        self.service.on_proposal(proposal)
        return {"proposal_id": pid, "status": "pending_user_review",
                "note": "The cells do not exist until the user accepts them.",
                "_summary": f"proposed {len(clean)} cell(s)"}

    def _tool_propose_plan(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        title, sections = args.get("title"), args.get("sections")
        if not isinstance(title, str) or not title.strip():
            raise ToolError("title must be a non-empty string")
        if not isinstance(sections, list) or not 1 <= len(sections) <= 12:
            raise ToolError("sections must be a list of 1 to 12 sections")
        doc = self.service.document(turn["notebook"])
        if doc.read_only:
            raise ToolError(f"{doc.rel} is a read-only .ipynb: ask the user to import it as "
                            f"{doc.import_hint} (notebook.import) before proposing a plan")
        clean = []
        for i, sec in enumerate(sections, start=1):
            if not isinstance(sec, dict):
                raise ToolError("each section must be an object")
            head, purpose, cells = sec.get("heading"), sec.get("purpose", ""), sec.get("cells", [])
            if not isinstance(head, str) or not head.strip():
                raise ToolError("each section needs a heading")
            if not isinstance(purpose, str):
                raise ToolError("purpose must be a string")
            if not isinstance(cells, list) or len(cells) > 20:
                raise ToolError("a section has at most 20 cells")
            head = head.strip().splitlines()[0]
            if not head.startswith("#"):
                head = "## " + head
            out_cells = []
            for c in cells:
                if not isinstance(c, dict) or c.get("kind") not in KINDS or not isinstance(c.get("source"), str):
                    raise ToolError("each cell needs kind (python, sql or markdown) and source")
                out_cells.append({"kind": c["kind"], "source": c["source"]})
            clean.append({"section_key": f"s{i}", "heading": head, "purpose": purpose.strip(),
                          "cells": out_cells})
        _plan_names(clean)
        with doc.lock:
            after = doc.cells[-1].id if doc.cells else None
        pid = "plan-" + ulid()
        plan = {
            "v": 1, "kind": "plan", "plan_id": pid, "proposal_id": pid,
            "turn_id": turn["turn_id"], "thread_id": turn["thread_id"],
            "notebook": turn["notebook"], "title": title.strip(), "sections": clean,
            "after": after, "status": "pending", "accepted_section_keys": [],
            "actor": turn["actor"], "created_at": _now(),
        }
        with self._lock:
            self._proposals[pid] = plan
            self._save_proposal(plan)
        turn.setdefault("plans", []).append(pid)
        self._emit("agent.plan", {"turn_id": turn["turn_id"], "plan_id": pid,
                                  "path": turn["notebook"], "title": plan["title"],
                                  "sections": clean, "after": after})
        self.service.on_plan(plan)
        n = len(clean)
        return {"plan_id": pid, "status": "pending_user_review", "sections": n,
                "note": "Nothing exists until the user accepts all or part of the plan.",
                "_summary": f"proposed a plan with {n} section(s)"}

    def _tool_run_cells(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        ids = args.get("cell_ids")
        if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
            raise ToolError("cell_ids must be a non-empty list of cell ids")
        rel = turn["notebook"]
        accepted = set(self._accepted_cells(rel))
        refused = [i for i in ids if i not in accepted]
        if refused:
            raise ToolError(f"not accepted by the user, so not run: {', '.join(refused)}")
        ex = self.service.executor(rel)
        job = ex.submit_cells(ids, actor=turn["actor"], turn_id=turn["turn_id"])
        rt.waiting_job = job
        try:
            deadline = time.monotonic() + RUN_WAIT_S
            while not job.wait(0.2):
                if rt.stop.is_set():
                    ex.interrupt()
                    job.wait(30)
                    break
                if time.monotonic() > deadline:
                    raise ToolError("cells did not finish in time")
        finally:
            rt.waiting_job = None
        runs = [{"cell_id": m["cell_id"], "run_id": m["run_id"], "status": m["status"],
                 "digest": digest_outputs(self.service.runs.outputs(m["run_id"]))} for m in job.runs]
        not_run = [i for i in ids if i not in {r["cell_id"] for r in runs}]
        out: dict[str, Any] = {"runs": runs}
        if not_run:
            out["not_run"] = not_run
        out["_summary"] = ", ".join(f"{r['cell_id']} {r['status']}" for r in runs) or "nothing ran"
        return out

    def _tool_data_profile(self, turn: dict, rt: _Runtime, args: dict) -> dict[str, Any]:
        cell_id = args.get("cell_id")
        column = args.get("column")
        if not isinstance(cell_id, str):
            raise ToolError("cell_id must be a string")
        prof = self.service.profile_cell(turn["notebook"], cell_id, column,
                                         actor=turn["actor"], turn_id=turn["turn_id"], record=True)
        prof["columns"] = [{k: v for k, v in c.items() if k != "histogram"} for c in prof["columns"]]
        prof["_summary"] = f"profiled {len(prof['columns'])} column(s), run {prof['run_id'][:8]}"
        return prof

    # ---- proposals ---------------------------------------------------------------------------

    def proposal(self, proposal_id: str) -> dict[str, Any]:
        with self._lock:
            p = self._proposals.get(proposal_id)
        if p is None:
            raise not_found("proposal", proposal_id)
        return p

    def attach_review(self, proposal_id: str, review: dict[str, Any]) -> None:
        if proposal_id.startswith("files-"):  # a Claude Code turn's file edits (CC-06)
            tid = proposal_id[len("files-"):]
            with self._lock:
                t = self._turns.get(tid)
                if t is not None:
                    t["file_review"] = review
                    self._save_turn(t)
            return
        with self._lock:
            p = self._proposals.get(proposal_id)
            if p is None:
                return
            p["review"] = review
            self._save_proposal(p)

    def accept(
        self, proposal_id: str, run: bool | None = None, edits: list[dict] | None = None
    ) -> dict[str, Any]:
        if run is not None and not isinstance(run, bool):
            raise InvalidParams("run must be a boolean")
        with self._lock:
            p = self.proposal(proposal_id)
            if p.get("kind") == "plan":
                raise EkaraError("conflict", "this is a plan: use plan.accept")
            user_sources: dict[int, str] = {}
            for e in edits or []:
                if not isinstance(e, dict) or not isinstance(e.get("index"), int) or not isinstance(
                    e.get("source"), str
                ) or not 0 <= e["index"] < len(p["cells"]):
                    raise InvalidParams("edits must be a list of {index, source} for the proposed cells")
                user_sources[e["index"]] = e["source"]
            if p["status"] != "pending":
                raise EkaraError("conflict", f"proposal is already {p['status']}")
            p["status"] = "accepting"
        try:
            doc = self.service.document(p["notebook"])
            actor = p["actor"]
            agent_model = f"{actor['provider']}/{actor['model']}"
            meta = {"actor": f"agent:{agent_model}"}
            edited_meta = {"actor": "user (edited agent proposal)", "agent": agent_model}
            inserted = []
            cell_actors: dict[str, dict] = {}
            with doc.lock:
                prev = None
                for i, c in enumerate(p["cells"]):
                    if i == 0:
                        after = c.get("after")
                        if after is None or after not in {x.id for x in doc.cells}:
                            after = doc.cells[-1].id if doc.cells else None
                    else:
                        after = prev
                    edited = i in user_sources and user_sources[i] != c["source"]
                    source = user_sources[i] if edited else c["source"]
                    cell = doc.insert_cell(after, c["kind"], source, edited_meta if edited else meta)
                    if edited:
                        cell_actors[cell.id] = {"kind": "user", "via": "edited agent proposal",
                                                "provider": actor["provider"], "model": actor["model"]}
                    prev = cell.id
                    inserted.append(cell)
                revision = doc.revision
        except BaseException:
            with self._lock:
                p["status"] = "pending"
            raise
        ids = [c.id for c in inserted]
        with self._lock:
            p.update(status="accepted", accepted_cell_ids=ids, accepted_at=_now())
            if user_sources:
                p["edits"] = [{"index": i, "cell_id": ids[i], "agent_source": p["cells"][i]["source"],
                               "user_source": src} for i, src in sorted(user_sources.items())
                              if src != p["cells"][i]["source"]]
            self._save_proposal(p)
        self.service.document_changed(doc, reason="agent")
        self._emit("proposal.updated", {"proposal_id": proposal_id, "status": "accepted",
                                        "cell_ids": ids})
        if run is None:
            run = bool(self._settings().get("auto_run_accepted"))
        out: dict[str, Any] = {"cells": [cell_dict(c) for c in inserted], "revision": revision}
        code_ids = [c.id for c in inserted if c.kind != "markdown"]
        if run and code_ids:
            ex = self.service.executor(doc.rel)
            job = ex.submit_cells(code_ids, actor=actor, turn_id=p["turn_id"],
                                  on_done=lambda j: self._continue_soon(p, j),
                                  cell_actors=cell_actors)
            out["job_id"] = job.job_id
        return out

    def plan(self, plan_id: str) -> dict[str, Any]:
        with self._lock:
            p = self._proposals.get(plan_id)
        if p is None or p.get("kind") != "plan":
            raise not_found("plan", plan_id)
        return p

    def plan_accept(
        self,
        plan_id: str,
        section_keys: list[str] | None = None,
        cell_indexes: dict[str, list[int]] | None = None,
        edits: dict[str, list[dict]] | None = None,
        run: bool | None = None,
    ) -> dict[str, Any]:
        """Accept all or part of a plan (AG-09). The accepted sections, each its heading
        cell then its chosen cells, are inserted with one insert_many; with `run`, they
        run section by section, stopping at the first error, and the agent continues."""
        if run is not None and not isinstance(run, bool):
            raise InvalidParams("run must be a boolean")
        with self._lock:
            p = self.plan(plan_id)
            by_key = {s["section_key"]: s for s in p["sections"]}
            keys = list(by_key) if section_keys is None else section_keys
            if not isinstance(keys, list) or not keys or not all(k in by_key for k in keys):
                raise InvalidParams(f"section_keys must be a non-empty list of {list(by_key)}")
            keys = [k for k in by_key if k in set(keys)]  # plan order
            if cell_indexes is not None and not isinstance(cell_indexes, dict):
                raise InvalidParams("cell_indexes must map section keys to index lists")
            if edits is not None and not isinstance(edits, dict):
                raise InvalidParams("edits must map section keys to [{index, source}]")
            chosen: dict[str, list[int]] = {}
            user_sources: dict[str, dict[int, str]] = {}
            for k in keys:
                n = len(by_key[k]["cells"])
                idx = (cell_indexes or {}).get(k)
                if idx is None:
                    idx = list(range(n))
                if not isinstance(idx, list) or not all(
                    isinstance(i, int) and not isinstance(i, bool) and 0 <= i < n for i in idx
                ):
                    raise InvalidParams(f"cell_indexes[{k!r}] must be indexes 0..{n - 1}")
                chosen[k] = sorted(set(idx))
                srcs: dict[int, str] = {}
                for e in (edits or {}).get(k, []):
                    if not isinstance(e, dict) or not isinstance(e.get("index"), int) or not \
                            isinstance(e.get("source"), str) or not 0 <= e["index"] < n:
                        raise InvalidParams(f"edits[{k!r}] must be [{{index, source}}] for its cells")
                    srcs[e["index"]] = e["source"]
                user_sources[k] = srcs
            for k in (edits or {}):
                if k not in by_key:
                    raise InvalidParams(f"unknown section key in edits: {k!r}")
            if p["status"] != "pending":
                raise EkaraError("conflict", f"plan is already {p['status']}")
            p["status"] = "accepting"
        try:
            doc = self.service.document(p["notebook"])
            actor = p["actor"]
            agent_model = f"{actor['provider']}/{actor['model']}"
            meta = {"actor": f"agent:{agent_model}"}
            edited_meta = {"actor": "user (edited agent proposal)", "agent": agent_model}
            specs: list[dict[str, Any]] = []
            owners: list[tuple[str, int | None, bool]] = []  # (section key, cell index, edited)
            for k in keys:
                sec = by_key[k]
                specs.append({"kind": "markdown", "source": sec["heading"], "meta": meta})
                owners.append((k, None, False))
                for i in chosen[k]:
                    c = sec["cells"][i]
                    src = user_sources[k].get(i, c["source"])
                    edited = src != c["source"]
                    specs.append({"kind": c["kind"], "source": src,
                                  "meta": edited_meta if edited else meta})
                    owners.append((k, i, edited))
            with doc.lock:
                ids_now = {c.id for c in doc.cells}
                after = p.get("after") if p.get("after") in ids_now else (
                    doc.cells[-1].id if doc.cells else None)
                inserted = doc.insert_many(after, specs)
                revision = doc.revision
        except BaseException:
            with self._lock:
                p["status"] = "pending"
            raise
        cell_actors: dict[str, dict] = {}
        section_cells: dict[str, list[str]] = {k: [] for k in keys}
        plan_edits = []
        for cell, (k, i, edited) in zip(inserted, owners, strict=True):
            section_cells[k].append(cell.id)
            if edited:
                cell_actors[cell.id] = {"kind": "user", "via": "edited agent proposal",
                                        "provider": actor["provider"], "model": actor["model"]}
                plan_edits.append({"section_key": k, "index": i, "cell_id": cell.id,
                                   "agent_source": by_key[k]["cells"][i]["source"],
                                   "user_source": cell.source})
        status = "accepted" if len(keys) == len(by_key) else "partially_accepted"
        with self._lock:
            p.update(status=status, accepted_section_keys=keys,
                     accepted_cell_ids=[c.id for c in inserted],
                     accepted_section_cells=section_cells, accepted_at=_now())
            if plan_edits:
                p["edits"] = plan_edits
            self._save_proposal(p)
        self.service.document_changed(doc, reason="agent")
        self._emit("proposal.updated", {"plan_id": plan_id, "proposal_id": plan_id,
                                        "status": status, "accepted_section_keys": keys,
                                        "accepted_section_cells": section_cells,
                                        "cell_ids": [c.id for c in inserted]})
        if run is None:
            run = bool(self._settings().get("auto_run_accepted"))
        out: dict[str, Any] = {"cells": [cell_dict(c) for c in inserted], "revision": revision}
        code_ids = [c.id for c in inserted if c.kind != "markdown"]
        if run and code_ids:
            ex = self.service.executor(doc.rel)
            job = ex.submit_cells(code_ids, actor=actor, turn_id=p["turn_id"],
                                  on_done=lambda j: self._continue_soon(p, j),
                                  cell_actors=cell_actors, stop_on_error=True)
            out["job_id"] = job.job_id
        return out

    def plan_reject(self, plan_id: str) -> dict[str, Any]:
        with self._lock:
            p = self.plan(plan_id)
            if p["status"] != "pending":
                raise EkaraError("conflict", f"plan is already {p['status']}")
            p.update(status="rejected", rejected_at=_now())
            self._save_proposal(p)
        self._emit("proposal.updated", {"plan_id": plan_id, "proposal_id": plan_id,
                                        "status": "rejected", "accepted_section_keys": []})
        return {}

    def reject(self, proposal_id: str) -> dict[str, Any]:
        with self._lock:
            p = self.proposal(proposal_id)
            if p.get("kind") == "plan":
                raise EkaraError("conflict", "this is a plan: use plan.reject")
            if p["status"] != "pending":
                raise EkaraError("conflict", f"proposal is already {p['status']}")
            p.update(status="rejected", rejected_at=_now())
            self._save_proposal(p)
        self._emit("proposal.updated", {"proposal_id": proposal_id, "status": "rejected"})
        return {}

    def _plan_continuation(self, p: dict[str, Any], job: Any) -> str:
        """One line per accepted section: its last run, or why it did not run, with how
        many of its code cells ran (CV-r5, MLE-r5, DA-r5: a stopped run names what it
        skipped)."""
        by_cell = {m["cell_id"]: m for m in job.runs}
        titles = {s["section_key"]: s["heading"].lstrip("#").strip() for s in p["sections"]}
        try:
            doc = self.service.document(p["notebook"])
            with doc.lock:
                kinds = {c.id: c.kind for c in doc.cells}
        except EkaraError:
            kinds = {}
        sec_cells = p.get("accepted_section_cells", {})
        code = {k: [c for c in sec_cells.get(k, []) if kinds.get(c, "python") != "markdown"]
                for k in p.get("accepted_section_keys", [])}
        stopper = next((k for k in code for c in code[k]
                        if c in by_cell and by_cell[c]["status"] != "ok"), None)
        lines = [f"{PLAN_CONTINUE_MARK}: {p['title']}"]
        for k in p.get("accepted_section_keys", []):
            ids = code[k]
            runs = [by_cell[c] for c in ids if c in by_cell]
            n = len(ids)
            cells = f"{n} cell{'' if n == 1 else 's'}"
            if runs:
                m = runs[-1]
                line = f"- {titles[k]}: {m['cell_id']} → run {m['run_id']} ({m['status']})"
                if len(runs) < n:
                    line += f"; {len(runs)} of {n} cells ran"
                lines.append(line)
            elif not ids:
                lines.append(f"- {titles[k]}: not run (no code cells)")
            elif stopper is not None:
                lines.append(f"- {titles[k]}: not run ({cells}; the run stopped at the error in "
                             f"{titles[stopper]})")
            else:
                lines.append(f"- {titles[k]}: not run ({cells}; the run stopped before it)")
        lines.append("Continue: summarise each section in one sentence, citing its run, and "
                     "say which sections or cells did not run.")
        return "\n".join(lines)

    def _continue_soon(self, p: dict[str, Any], job: Any) -> None:
        # Called on the kernel's executor thread: never block it.
        threading.Thread(target=self._continue_after, args=(p, job),
                         name="ekara-continue", daemon=True).start()

    def _continue_after(self, p: dict[str, Any], job: Any) -> None:
        """After accepted cells ran: continue the agent's turn in the same thread."""
        if job.cancelled or not job.runs or self._closed:
            return
        # Let the proposing turn finish first (a real model may still be talking).
        with self._lock:
            busy = [rt for tid, rt in self._active.items()
                    if self._turns.get(tid, {}).get("thread_id") == p["thread_id"]]
        for rt in busy:
            if rt.thread is not None and rt.thread is not threading.current_thread():
                rt.thread.join(120)
        if p.get("kind") == "plan":
            message = self._plan_continuation(p, job)
        else:
            ran = "; ".join(f"{m['cell_id']} → run {m['run_id']} ({m['status']})" for m in job.runs)
            message = f"{CONTINUE_MARK}: {ran}. Continue: read the output and answer, citing runs."
        try:
            self.send(p["notebook"], message, thread_id=p["thread_id"], kind="continuation",
                      continuation_of=p["turn_id"])
        except EkaraError as e:
            log.warning("could not continue after %s: %s", p["proposal_id"], e.message)


def _merge_frames(
    from_outputs: list[dict[str, Any]], live: list[dict[str, Any]] | None, cells: list[dict]
) -> list[dict[str, Any]]:
    """Frames for notebook_read: the kernel's (with `in_kernel: true`) first, then named
    outputs the kernel no longer holds (`in_kernel: false`). Without a kernel answer the
    output-derived list is returned as it is. `cell_id` is the cell that defines it."""
    if live is None:
        return from_outputs
    from ekara_core.graph import defined_names
    from ekara_core.notebook.model import Cell

    definer: dict[str, str] = {}
    for c in cells:
        if c["kind"] == "markdown":
            continue
        try:
            names = defined_names(Cell(c["id"], c["kind"], c["source"], {}))
        except Exception:  # noqa: BLE001, S112 - a cell that does not parse defines nothing
            continue
        for name in names:
            definer[name] = c["id"]
    shown = {f["name"]: f for f in from_outputs}
    out = []
    for f in live:
        entry = {"name": f["name"], "shape": f.get("shape"), "columns": f.get("columns", []),
                 "in_kernel": True}
        cid = shown.get(f["name"], {}).get("cell_id") or definer.get(f["name"])
        if cid:
            entry["cell_id"] = cid
        out.append(entry)
    names = {f["name"] for f in live}
    out += [{**f, "in_kernel": False} for f in from_outputs if f["name"] not in names]
    return out


def _plan_names(sections: list[dict[str, Any]]) -> None:
    """Add `defines` and `uses` to each plan section (MLE-r5 minor 5): the names its
    cells bind, and the names it reads that another section of the plan binds. The UI
    warns when a kept section uses a name only a left-out section defines."""
    from ekara_core.graph import defined_names, used_names
    from ekara_core.notebook.model import Cell

    def cell(c: dict, i: int) -> Cell:
        return Cell(f"p{i:06d}", c["kind"], c["source"], {})

    per = []
    for sec in sections:
        defs: set[str] = set()
        for i, c in enumerate(sec["cells"]):
            try:
                defs |= defined_names(cell(c, i))
            except Exception:  # noqa: BLE001, S110 - unparsable code defines nothing
                pass
        per.append(defs)
    known = set().union(*per) if per else set()
    for sec, defs in zip(sections, per, strict=True):
        seen: set[str] = set()
        uses: set[str] = set()
        for i, c in enumerate(sec["cells"]):
            try:
                uses |= used_names(cell(c, i), known) - seen
                seen |= defined_names(cell(c, i))
            except Exception:  # noqa: BLE001, S112 - unparsable code reads nothing
                continue
        sec["defines"] = sorted(defs)
        sec["uses"] = sorted(uses)

