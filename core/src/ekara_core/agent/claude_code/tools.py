"""The Ekara MCP server for Claude Code (CC-07, doc 08b).

It runs in-process: the driver declares it to the CLI as an SDK MCP server
(`{"type": "sdk", "name": "ekara"}`) and answers the CLI's `mcp_message` control
requests here. Every tool reuses the built-in agent's code paths, so proposals, plans,
runs and citations are the same objects as with any other model.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ekara_core.errors import EkaraError

if TYPE_CHECKING:
    from ekara_core.agent.manager import AgentManager

SERVER = "ekara"
PROTOCOL_VERSION = "2025-06-18"
RESULT_LIMIT = 20000


def _schema(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required}


_NB = {"notebook": {"type": "string",
                    "description": "Notebook path relative to the project; default: the open one."}}
_CELL = {"type": "object", "properties": {
    "kind": {"type": "string", "enum": ["python", "sql", "markdown"]},
    "source": {"type": "string"}, "after": {"type": "string"}}, "required": ["kind", "source"]}

TOOLS: list[dict[str, Any]] = [
    {"name": "ekara_notebook_read",
     "description": "Read an Ekara notebook: each cell's id, kind, source, state, latest run id "
                    "and a short output summary, plus the DataFrames the outputs show.",
     "inputSchema": _schema(dict(_NB), [])},
    {"name": "ekara_cell_states",
     "description": "Each cell's state (ok, stale, error, never_run, running, queued) and the "
                    "notebook's sections.",
     "inputSchema": _schema(dict(_NB), [])},
    {"name": "ekara_read_output",
     "description": "The latest output of one cell as a digest (tables as schema, shape and "
                    "sample rows; charts as spec; errors as name, message and last frame), with "
                    "the run_id to cite.",
     "inputSchema": _schema({**_NB, "cell_id": {"type": "string"}}, [])},
    {"name": "ekara_propose_cells",
     "description": "Propose new notebook cells. Nothing is inserted or run until the user "
                    "accepts. Use this instead of editing notebook files.",
     "inputSchema": _schema({**_NB, "cells": {"type": "array", "items": _CELL, "minItems": 1,
                                             "maxItems": 20},
                             "rationale": {"type": "string"}}, ["cells", "rationale"])},
    {"name": "ekara_propose_plan",
     "description": "Propose a multi-step plan at once: several sections, each with a markdown "
                    "heading (\"## Load and check\"), a one-line purpose and its cells. The user "
                    "accepts all of it, some sections or single cells.",
     "inputSchema": _schema({**_NB, "title": {"type": "string"}, "sections": {
         "type": "array", "minItems": 1, "maxItems": 12, "items": _schema({
             "heading": {"type": "string"}, "purpose": {"type": "string"},
             "cells": {"type": "array", "items": _CELL, "maxItems": 20}},
             ["heading", "purpose", "cells"])}}, ["title", "sections"])},
    {"name": "ekara_run_cells",
     "description": "Run cells the user accepted from your proposals, in notebook order, and "
                    "wait. Returns each run's status, run_id and output digest.",
     "inputSchema": _schema({**_NB, "cell_ids": {"type": "array", "items": {"type": "string"},
                                                "minItems": 1}}, ["cell_ids"])},
    {"name": "ekara_cite",
     "description": "The citation marker for a run, to put right after a figure it computed: "
                    "⟦run:<run_id>⟧. Fails for an unknown run.",
     "inputSchema": _schema({"run_id": {"type": "string"}}, ["run_id"])},
    {"name": "ekara_data_slice",
     "description": "Rows of a cell's DataFrame: sort, filter and page the full frame in the "
                    "kernel (or the stored sample when the kernel restarted).",
     "inputSchema": _schema({**_NB, "cell_id": {"type": "string"}, "name": {"type": "string"},
                             "offset": {"type": "integer", "minimum": 0},
                             "limit": {"type": "integer", "minimum": 1, "maximum": 200},
                             "sort": {"type": "array", "items": {"type": "object"}},
                             "filter": {"type": "array", "items": {"type": "object"}}},
                            ["cell_id"])},
]
TOOL_NAMES = [t["name"] for t in TOOLS]
QUALIFIED = [f"mcp__{SERVER}__{n}" for n in TOOL_NAMES]


class EkaraMcp:
    """Answers the CLI's JSON-RPC messages for the `ekara` server during one turn."""

    def __init__(self, manager: AgentManager, turn: dict[str, Any], rt: Any,
                 on_summary: Callable[[str, dict, str], None]) -> None:
        self.manager = manager
        self.turn = turn
        self.rt = rt
        self.on_summary = on_summary

    def handle(self, msg: dict[str, Any]) -> dict[str, Any] | None:
        method, mid = msg.get("method"), msg.get("id")
        if mid is None:  # a notification
            return None
        if method == "initialize":
            return {"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": msg.get("params", {}).get("protocolVersion", PROTOCOL_VERSION),
                "capabilities": {"tools": {}}, "serverInfo": {"name": SERVER, "version": "0.8"}}}
        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
        if method == "tools/call":
            params = msg.get("params") or {}
            name, args = params.get("name"), params.get("arguments") or {}
            text, is_error = self.call(name, args)
            return {"jsonrpc": "2.0", "id": mid, "result": {
                "content": [{"type": "text", "text": text}], "isError": is_error}}
        if method == "ping":
            return {"jsonrpc": "2.0", "id": mid, "result": {}}
        return {"jsonrpc": "2.0", "id": mid,
                "error": {"code": -32601, "message": f"method not found: {method}"}}

    # ---- tools ------------------------------------------------------------------------------

    def _turn_for(self, args: dict[str, Any]) -> dict[str, Any]:
        nb = args.get("notebook")
        if nb is None or nb == self.turn["notebook"]:
            return self.turn
        if not isinstance(nb, str):
            raise EkaraError("bad_params", "notebook must be a path")
        rel = self.manager.service.document(nb).rel
        # Shallow copy: proposals and plans still land in this turn's lists.
        return {**self.turn, "notebook": rel}

    def call(self, name: Any, args: Any) -> tuple[str, bool]:
        from ekara_core.agent.manager import ToolError

        summary = ""
        try:
            if name not in TOOL_NAMES:
                raise ToolError(f"unknown tool {name!r}")
            if not isinstance(args, dict):
                raise ToolError("arguments must be an object")
            turn = self._turn_for(args)
            inner = {k: v for k, v in args.items() if k != "notebook"}
            result = getattr(self, "_" + name)(turn, inner)
            summary = result.pop("_summary", "") or ""
            for k in ("_images", "_images_info"):
                result.pop(k, None)
            text = json.dumps(result, default=str, ensure_ascii=False)
            is_error = False
        except (ToolError, KeyError, EkaraError) as e:
            summary = str(getattr(e, "message", e))
            text = json.dumps({"error": summary})
            is_error = True
        if len(text) > RESULT_LIMIT:
            text = text[:RESULT_LIMIT] + "… [truncated]"
        self.on_summary(str(name), args if isinstance(args, dict) else {}, summary)
        return text, is_error

    def _ekara_notebook_read(self, turn: dict, args: dict) -> dict[str, Any]:
        return self.manager._tool_notebook_read(turn, self.rt, args)

    def _ekara_cell_states(self, turn: dict, args: dict) -> dict[str, Any]:
        svc = self.manager.service
        doc = svc.document(turn["notebook"])
        states = svc.cell_states(doc.rel)
        sections = svc.sections_of(doc)
        return {"path": doc.rel, "states": states,
                "sections": [{"id": s["id"], "title": s["title"], "level": s["level"],
                              "cell_ids": s["cell_ids"], "states": s["states"]} for s in sections],
                "_summary": f"{len(states)} cells, {len(sections)} sections"}

    def _ekara_read_output(self, turn: dict, args: dict) -> dict[str, Any]:
        return self.manager._tool_cell_read_output(turn, self.rt, args)

    def _ekara_propose_cells(self, turn: dict, args: dict) -> dict[str, Any]:
        return self.manager._tool_propose_cells(turn, self.rt, args)

    def _ekara_propose_plan(self, turn: dict, args: dict) -> dict[str, Any]:
        return self.manager._tool_propose_plan(turn, self.rt, args)

    def _ekara_run_cells(self, turn: dict, args: dict) -> dict[str, Any]:
        return self.manager._tool_run_cells(turn, self.rt, args)

    def _ekara_cite(self, turn: dict, args: dict) -> dict[str, Any]:
        from ekara_core.agent.manager import ToolError

        run_id = args.get("run_id")
        if not isinstance(run_id, str):
            raise ToolError("run_id must be a string")
        got = self.manager.service.runs.get(run_id)
        if got is None:
            raise ToolError(f"unknown run {run_id}: cite only run ids that Ekara tools returned")
        meta = got[0]
        return {"marker": f"⟦run:{run_id}⟧", "run_id": run_id, "cell_id": meta.get("cell_id"),
                "status": meta.get("status"), "notebook": meta.get("notebook"),
                "note": "Put the marker right after the figure this run computed.",
                "_summary": f"cite run {run_id[:8]}"}

    def _ekara_data_slice(self, turn: dict, args: dict) -> dict[str, Any]:
        from ekara_core.agent.manager import ToolError

        cell_id = args.get("cell_id")
        if not isinstance(cell_id, str):
            raise ToolError("cell_id must be a string")
        limit = args.get("limit", 50)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 200:
            raise ToolError("limit must be an integer from 1 to 200")
        out = self.manager.service.rpc_data_slice(
            turn["notebook"], cell_id, offset=args.get("offset", 0), limit=limit,
            sort=args.get("sort"), filter=args.get("filter"), name=args.get("name"))
        out = dict(out)
        out["_summary"] = f"{len(out.get('rows', []))} row(s) of {cell_id}"
        return out
