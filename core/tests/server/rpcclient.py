"""A small synchronous JSON-RPC client over Starlette's TestClient websocket."""

from __future__ import annotations

import itertools
import threading
import time
from typing import Any

from ekara_core.server.app import create_app
from starlette.testclient import TestClient

TOKEN = "test-token"


class RpcError(Exception):
    def __init__(self, error: dict) -> None:
        super().__init__(error.get("message"))
        self.error = error
        self.code = error.get("code")
        self.kind = (error.get("data") or {}).get("kind")


class RpcClient:
    def __init__(self, ws) -> None:
        self.ws = ws
        self.ids = itertools.count(1)
        self.notifications: list[dict] = []
        self._responses: dict[int, dict] = {}
        self._lock = threading.Lock()

    def _pump_one(self, timeout: float) -> None:
        # TestClient's receive blocks; it is fed by the app's sender task.
        msg = self.ws.receive_json()
        if "id" in msg and ("result" in msg or "error" in msg):
            self._responses[msg["id"]] = msg
        else:
            self.notifications.append(msg)

    def request(self, method: str, params: dict | None = None) -> dict:
        i = next(self.ids)
        msg: dict[str, Any] = {"jsonrpc": "2.0", "id": i, "method": method}
        if params is not None:
            msg["params"] = params
        self.ws.send_json(msg)
        while i not in self._responses:
            self._pump_one(30)
        return self._responses.pop(i)

    def call(self, method: str, params: dict | None = None) -> Any:
        reply = self.request(method, params)
        if "error" in reply:
            raise RpcError(reply["error"])
        return reply["result"]

    def wait_for(self, method: str, pred=lambda p: True, timeout: float = 60.0) -> dict:
        deadline = time.monotonic() + timeout
        seen = 0
        while True:
            for n in self.notifications[seen:]:
                if n["method"] == method and pred(n["params"]):
                    return n["params"]
            seen = len(self.notifications)
            if time.monotonic() > deadline:
                raise TimeoutError(f"no {method}")
            self._pump_one(timeout)

    def events(self, method: str) -> list[dict]:
        return [n["params"] for n in self.notifications if n["method"] == method]


class Connected:
    """Context manager: app + TestClient + websocket for a service."""

    def __init__(self, service) -> None:
        self.service = service

    def __enter__(self) -> RpcClient:
        self.client = TestClient(create_app(self.service, TOKEN))
        self.client.__enter__()
        self.ws_cm = self.client.websocket_connect(f"/rpc?token={TOKEN}")
        ws = self.ws_cm.__enter__()
        return RpcClient(ws)

    def __exit__(self, *exc) -> None:
        self.ws_cm.__exit__(*exc)
        self.client.__exit__(*exc)
