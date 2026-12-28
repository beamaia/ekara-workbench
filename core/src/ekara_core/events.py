"""A small thread-safe event bus. The server forwards every event to its clients as a
JSON-RPC notification; tests subscribe directly."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from typing import Any

log = logging.getLogger(__name__)

Listener = Callable[[str, dict[str, Any]], None]


class EventBus:
    def __init__(self) -> None:
        self._listeners: list[Listener] = []
        self._lock = threading.Lock()

    def subscribe(self, fn: Listener) -> Callable[[], None]:
        with self._lock:
            self._listeners.append(fn)

        def unsubscribe() -> None:
            with self._lock:
                if fn in self._listeners:
                    self._listeners.remove(fn)

        return unsubscribe

    def emit(self, method: str, params: dict[str, Any]) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for fn in listeners:
            try:
                fn(method, params)
            except Exception:
                log.exception("event listener failed for %s", method)


class Recorder:
    """Collects events; handy in tests. `wait_for` blocks until a matching event."""

    def __init__(self, bus: EventBus) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []
        self._cond = threading.Condition()
        self.close = bus.subscribe(self._on)

    def _on(self, method: str, params: dict[str, Any]) -> None:
        with self._cond:
            self.events.append((method, params))
            self._cond.notify_all()

    def of(self, method: str) -> list[dict[str, Any]]:
        with self._cond:
            return [p for m, p in self.events if m == method]

    def wait_for(
        self,
        method: str,
        pred: Callable[[dict[str, Any]], bool] = lambda p: True,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        with self._cond:
            while True:
                for m, p in self.events:
                    if m == method and pred(p):
                        return p
                left = deadline - time.monotonic()
                if left <= 0:
                    raise TimeoutError(f"no {method} event within {timeout}s")
                self._cond.wait(left)
