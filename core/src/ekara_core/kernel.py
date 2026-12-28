"""A Jupyter kernel session: execute code, collect outputs, interrupt, restart."""

from __future__ import annotations

import contextlib
import json
import os
import queue
import signal
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Self

from jupyter_client import KernelManager
from nbformat.v4 import output_from_msg

_POLL_S = 0.2
_INTERRUPT_GRACE_S = 5.0
_START_TIMEOUT_S = 60.0

Status = Literal["ok", "error", "interrupted", "died"]


@dataclass
class ErrorInfo:
    ename: str
    evalue: str
    traceback: list[str]


@dataclass
class ExecResult:
    status: Status
    outputs: list[dict]
    duration_s: float
    error: ErrorInfo | None = None


class _Collector:
    """Accumulates outputs for one execution, merging streams and capping size.

    Every output counts against `max_bytes`: stream text by its UTF-8 size, any other
    output by the size of its JSON. Once the budget is exhausted a single marker is
    appended and every later output is dropped. `clear_output` empties the collected
    outputs and resets the budget, right away or, with `wait=True`, just before the
    next output arrives.
    """

    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self.outputs: list[dict] = []
        self.error: ErrorInfo | None = None
        self._used = 0
        self._truncated = False
        self._clear_pending = False

    def add(self, msg: dict[str, Any]) -> None:
        msg_type = msg["header"]["msg_type"]
        if msg_type == "clear_output":
            if msg["content"].get("wait"):
                self._clear_pending = True
            else:
                self._clear()
            return
        # update_display_data is ignored: outputs are not tracked by display id here.
        if msg_type not in ("stream", "display_data", "execute_result", "error"):
            return
        try:
            output = output_from_msg(msg)
        except Exception:  # noqa: BLE001 - invalid display data from user code
            output = {
                "output_type": "stream",
                "name": "stderr",
                "text": f"[ekara] dropped an invalid {msg_type} output\n",
            }
            msg_type = "stream"
        if msg_type == "error":
            self.error = ErrorInfo(
                output["ename"], output["evalue"], list(output["traceback"])
            )
        if self._clear_pending:
            self._clear()
        if msg_type == "stream":
            self._add_stream(output["name"], output["text"])
        else:
            self._add_rich(output)

    def _clear(self) -> None:
        self.outputs = []
        self._used = 0
        self._truncated = False
        self._clear_pending = False

    def _truncate(self) -> None:
        self._truncated = True
        marker = f"[ekara] output truncated after {self.max_bytes} bytes\n"
        self.outputs.append({"output_type": "stream", "name": "stdout", "text": marker})

    def _add_rich(self, output: dict) -> None:
        if self._truncated:
            return
        size = len(json.dumps(output, default=str).encode())
        if size > self.max_bytes - self._used:
            self._truncate()
            return
        self._used += size
        self.outputs.append(output)

    def _add_stream(self, name: str, text: str) -> None:
        if self._truncated:
            return
        data = text.encode()
        room = self.max_bytes - self._used
        truncate = len(data) > room
        if truncate:
            text = data[: max(room, 0)].decode(errors="ignore")
        self._used += len(text.encode())
        if text:
            last = self.outputs[-1] if self.outputs else None
            if last and last["output_type"] == "stream" and last["name"] == name:
                last["text"] += text
            else:
                self.outputs.append(
                    {"output_type": "stream", "name": name, "text": text}
                )
        if truncate:
            self._truncate()


class KernelSession:
    def __init__(
        self,
        kernel_name: str = "python3",
        cwd: Path | None = None,
        max_output_bytes: int = 1_000_000,
        env: dict[str, str] | None = None,
    ) -> None:
        self.kernel_name = kernel_name
        self.cwd = cwd
        self.max_output_bytes = max_output_bytes
        # Extra environment variables for the kernel process, on top of os.environ.
        self.env = env
        # Called with each output as it arrives, from the thread running `execute`.
        self.on_output: Callable[[dict], None] | None = None
        self._int_lock = threading.Lock()
        self._interrupt_requested = False
        self._exec_state: str | None = None  # None | "sent" | "busy"
        self.session_id = ""
        self._km: KernelManager | None = None
        self._kc: Any = None

    def __enter__(self) -> Self:
        self.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.shutdown()

    def start(self) -> None:
        if self._km is not None:
            self.shutdown()
        km = KernelManager(kernel_name=self.kernel_name)
        kwargs: dict[str, Any] = {"cwd": str(self.cwd) if self.cwd else None}
        if self.env:
            kwargs["env"] = {**os.environ, **self.env}
        km.start_kernel(**kwargs)
        kc = km.client()
        kc.start_channels()
        try:
            kc.wait_for_ready(timeout=_START_TIMEOUT_S)
        except BaseException:
            kc.stop_channels()
            km.shutdown_kernel(now=True)
            raise
        self._km, self._kc = km, kc
        self.session_id = uuid.uuid4().hex

    def is_alive(self) -> bool:
        return self._km is not None and self._km.is_alive()

    def interrupt(self) -> None:
        """Interrupt the running cell. Safe to call from any thread.

        An idle kernel ignores SIGINT, so a request that arrives before the kernel
        reports busy is remembered: the signal goes out once it does, and an
        `execute` that has not been sent yet returns "interrupted" without running.
        The request is consumed by the next non-silent execution.
        """
        with self._int_lock:
            self._interrupt_requested = True
            busy = self._exec_state == "busy"
        if busy:
            self._signal()

    def clear_interrupt(self) -> None:
        with self._int_lock:
            self._interrupt_requested = False

    def _signal(self) -> None:
        """Send the interrupt now. On POSIX this signals the kernel process directly:
        KernelManager's own helpers run through jupyter_core's run_sync, which leaks an
        event loop each time it is called from a foreign thread."""
        km = self._km
        if km is None:
            return
        proc = getattr(km.provisioner, "process", None)
        if os.name == "posix" and proc is not None:
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
        elif km.is_alive():
            km.interrupt_kernel()

    def restart(self) -> None:
        # A full stop/start works the same whether or not the kernel is dead.
        self.shutdown()
        self.start()

    def shutdown(self) -> None:
        km, kc = self._km, self._kc
        self._km = self._kc = None
        if kc is not None:
            kc.stop_channels()
        if km is not None:
            km.shutdown_kernel(now=True)

    def execute(
        self,
        code: str,
        timeout: float | None = None,
        *,
        silent: bool = False,
        store_history: bool = True,
    ) -> ExecResult:
        """Run `code`. `silent=True` runs it without results or history (used for
        Ekara's own setup code); `store_history=False` keeps it out of `In`/`Out`."""
        started = time.monotonic()
        km, kc = self._km, self._kc
        if km is None or not km.is_alive():
            return ExecResult("died", [], 0.0)
        if not silent:
            with self._int_lock:
                if self._interrupt_requested:
                    self._interrupt_requested = False
                    return ExecResult("interrupted", [], 0.0)
                self._exec_state = "sent"
        try:
            return self._execute(kc, km, code, timeout, started, silent, store_history)
        finally:
            if not silent:
                with self._int_lock:
                    self._exec_state = None
                    self._interrupt_requested = False

    def _execute(
        self, kc: Any, km: Any, code: str, timeout: float | None, started: float,
        silent: bool, store_history: bool,
    ) -> ExecResult:
        collector = _Collector(self.max_output_bytes)
        msg_id = kc.execute(code, silent=silent, store_history=store_history and not silent)
        deadline = None if timeout is None else started + timeout
        interrupted = False
        status: Status = "ok"
        grace_end: float | None = None

        last_check = 0.0
        while True:
            try:
                msg = kc.get_iopub_msg(timeout=_POLL_S)
            except queue.Empty:
                msg = None
            if msg is not None and msg["parent_header"].get("msg_id") == msg_id:
                if msg["header"]["msg_type"] == "status":
                    state = msg["content"]["execution_state"]
                    if state == "idle":
                        break
                    if state == "busy" and not silent:
                        with self._int_lock:
                            self._exec_state = "busy"
                            pending = self._interrupt_requested
                        if pending:
                            time.sleep(0.05)  # let ipykernel install its SIGINT handler
                            self._signal()
                else:
                    collector.add(msg)
                    self._notify_output(msg)
            # Checked after every message, so continuous output cannot starve them.
            now = time.monotonic()
            if grace_end is not None and now >= grace_end:
                break
            if deadline is not None and not interrupted and now >= deadline:
                interrupted = True
                grace_end = now + _INTERRUPT_GRACE_S
                self._signal()
            if now - last_check >= _POLL_S:
                last_check = now
                if not km.is_alive():
                    status = "died"
                    break

        self._drain_shell(kc, msg_id, status)
        error = collector.error
        if status != "died":
            if interrupted or (error and error.ename == "KeyboardInterrupt"):
                status = "interrupted"
            elif error:
                status = "error"
        return ExecResult(status, collector.outputs, time.monotonic() - started, error)

    def _notify_output(self, msg: dict[str, Any]) -> None:
        hook = self.on_output
        if hook is None or msg["header"]["msg_type"] not in (
            "stream", "display_data", "execute_result", "error"
        ):
            return
        # A listener must not break execution.
        with contextlib.suppress(Exception):
            hook(output_from_msg(msg))

    @staticmethod
    def _drain_shell(kc: Any, msg_id: str, status: Status) -> None:
        if status == "died":
            return
        try:
            while (
                kc.get_shell_msg(timeout=1).get("parent_header", {}).get("msg_id")
                != msg_id
            ):
                pass
        except queue.Empty:
            pass
