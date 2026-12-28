"""JSON-RPC 2.0 dispatch onto ProjectService `rpc_*` methods.

`rpc_notebook_run_all` serves `notebook.run_all`: the first underscore after the
area becomes the dot, the rest stay.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
from typing import Any

from ekara_core.errors import EkaraError, InvalidParams

log = logging.getLogger(__name__)

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
APP_ERROR = -32000


def method_table(service: Any) -> dict[str, Any]:
    table = {}
    for name in dir(service):
        if name.startswith("rpc_"):
            area, _, verb = name[4:].partition("_")
            table[f"{area}.{verb}"] = getattr(service, name)
    return table


def _error(id_: Any, code: int, message: str, data: dict | None = None) -> dict:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": id_, "error": err}


class Dispatcher:
    def __init__(self, service: Any) -> None:
        self.service = service
        self.methods = method_table(service)

    def call_sync(self, method: str, params: dict | None = None) -> Any:
        """Call a method directly (tests, CLI); raises EkaraError on failure."""
        fn = self.methods.get(method)
        if fn is None:
            raise EkaraError("method_not_found", f"unknown method {method}")
        return fn(**(params or {}))

    async def handle_text(self, text: str) -> str | None:
        try:
            msg = json.loads(text)
        except ValueError:
            return json.dumps(_error(None, PARSE_ERROR, "parse error"))
        if isinstance(msg, list):
            if not msg:
                return json.dumps(_error(None, INVALID_REQUEST, "empty batch"))
            replies = await asyncio.gather(*(self.handle(m) for m in msg))
            out = [r for r in replies if r is not None]
            return json.dumps(out, default=str) if out else None
        reply = await self.handle(msg)
        return None if reply is None else json.dumps(reply, default=str)

    async def handle(self, msg: Any) -> dict | None:
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(
            msg.get("method"), str
        ):
            return _error(msg.get("id") if isinstance(msg, dict) else None, INVALID_REQUEST, "invalid request")
        id_ = msg.get("id")
        is_notification = "id" not in msg
        method = msg["method"]
        params = msg.get("params", {})
        if params is None:
            params = {}
        fn = self.methods.get(method)
        if fn is None:
            return None if is_notification else _error(id_, METHOD_NOT_FOUND, f"method not found: {method}")
        if not isinstance(params, dict):
            return None if is_notification else _error(id_, INVALID_PARAMS, "params must be an object")
        try:
            inspect.signature(fn).bind(**params)
        except TypeError as e:
            return None if is_notification else _error(id_, INVALID_PARAMS, f"invalid params: {e}")
        try:
            result = await asyncio.to_thread(fn, **params)
        except InvalidParams as e:
            return None if is_notification else _error(
                id_, INVALID_PARAMS, e.message, {"kind": e.kind, **e.data}
            )
        except EkaraError as e:
            return None if is_notification else _error(
                id_, APP_ERROR, e.message, {"kind": e.kind, **e.data}
            )
        except Exception as e:
            log.exception("method %s failed", method)
            return None if is_notification else _error(
                id_, INTERNAL_ERROR, f"internal error: {type(e).__name__}: {e}"
            )
        if is_notification:
            return None
        return {"jsonrpc": "2.0", "id": id_, "result": result}
