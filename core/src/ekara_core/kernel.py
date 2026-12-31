"""A Jupyter kernel session: execute code, collect outputs, interrupt, restart."""

from __future__ import annotations

import base64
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
from jupyter_client.kernelspec import NATIVE_KERNEL_NAME, KernelSpecManager
from nbformat.v4 import output_from_msg

_POLL_S = 0.2
_INTERRUPT_GRACE_S = 5.0
_START_TIMEOUT_S = 60.0

Status = Literal["ok", "error", "interrupted", "died"]

KERNEL_DIED_MESSAGE = (
    "The kernel stopped (exit or crash). All variables are lost; "
    "the next run starts a fresh kernel. Output that was not flushed before the "
    "crash may be missing."
)
INTERRUPTED_MESSAGE = "Interrupted by the user. Variables keep the values they had when it stopped."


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
    truncated: bool = False  # the output budget dropped something (see the marker)


IMAGE_REF_MIME = "application/vnd.ekara.image-ref+json"
MEDIA_THRESHOLD = 64 * 1024  # encoded image data kept inline at most (T2)
IMAGE_MAX_COUNT = 500  # images kept per run
IMAGE_MAX_BYTES = 200 * 1024 * 1024  # image bytes kept per run
_IMAGE_MIMES = ("image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml")

# media_sink(mime, data, metadata) -> image-ref payload (url, mime, width, height, bytes)
MediaSink = Callable[[str, bytes, dict], dict]


def _image_size(output: dict) -> int:
    """Approximate decoded bytes of the largest image in an output (0: no image)."""
    data = output.get("data") or {}
    sizes = [len(v) * 3 // 4 if m != "image/svg+xml" else len(v)
             for m, v in data.items() if m in _IMAGE_MIMES and isinstance(v, str)]
    return max(sizes, default=0)


class _Collector:
    """Accumulates outputs for one execution, merging streams and capping size.

    Every output counts against `max_bytes`: stream text by its UTF-8 size, any other
    output by the size of its JSON. Once the budget is exhausted a single marker is
    appended and every later output is dropped, but counted: `finish()` rewrites the
    marker to say how much was dropped, so nothing disappears silently. Error outputs
    are always kept (after the marker). `clear_output` empties the collected outputs
    and resets the budget, right away or, with `wait=True`, just before the next
    output arrives.

    Images have their own budget (T2): they never count against `max_bytes`, so text
    and errors are never dropped because of images. With a `media_sink`, an image
    larger than MEDIA_THRESHOLD is handed to the sink and replaced by an
    `application/vnd.ekara.image-ref+json` reference. Up to IMAGE_MAX_COUNT images or
    IMAGE_MAX_BYTES per run are kept; beyond that one marker counts what was dropped.
    """

    def __init__(self, max_bytes: int, media_sink: MediaSink | None = None) -> None:
        self.max_bytes = max_bytes
        self.media_sink = media_sink
        self.outputs: list[dict] = []
        self.error: ErrorInfo | None = None
        self.dropped_outputs = 0
        self.dropped_bytes = 0
        self._used = 0
        self._truncated = False
        self._clear_pending = False
        self._marker: dict | None = None
        self.images_kept = 0
        self.image_bytes = 0
        self.images_dropped = 0
        self.images_dropped_bytes = 0
        self._image_marker: dict | None = None

    @property
    def truncated(self) -> bool:
        return self._truncated or self.images_dropped > 0

    def add(self, msg: dict[str, Any]) -> list[dict]:
        """Collect one iopub message; return the outputs to stream to listeners."""
        msg_type = msg["header"]["msg_type"]
        if msg_type == "clear_output":
            if msg["content"].get("wait"):
                self._clear_pending = True
            else:
                self._clear()
            return []
        # update_display_data is ignored: outputs are not tracked by display id here.
        if msg_type not in ("stream", "display_data", "execute_result", "error"):
            return []
        try:
            output = output_from_msg(msg)
        except Exception:  # noqa: BLE001 - invalid display data from user code
            output = {
                "output_type": "stream",
                "name": "stderr",
                "text": f"[ekara] dropped an invalid {msg_type} output\n",
            }
            msg_type = "stream"
        if self._clear_pending:
            self._clear()
        if msg_type == "error":
            self.error = ErrorInfo(
                output["ename"], output["evalue"], list(output["traceback"])
            )
            self.outputs.append(output)
            return [output]
        if msg_type == "stream":
            return self._add_stream(output["name"], output["text"])
        if _image_size(output):
            return self._add_image(output)
        return self._add_rich(output)

    def _add_image(self, output: dict) -> list[dict]:
        size = _image_size(output)
        if self.images_kept >= IMAGE_MAX_COUNT or self.image_bytes + size > IMAGE_MAX_BYTES:
            self.images_dropped += 1
            self.images_dropped_bytes += size
            if self._image_marker is None:
                self._image_marker = {"output_type": "stream", "name": "stdout",
                                      "text": self._image_marker_text()}
                self.outputs.append(self._image_marker)
                return [self._image_marker]
            return []
        self.images_kept += 1
        self.image_bytes += size
        output = self._externalize(output)
        self.outputs.append(output)
        return [output]

    def _image_marker_text(self) -> str:
        return (
            f"[ekara] {self.images_dropped} more image(s) "
            f"({self.images_dropped_bytes / 1e6:.1f} MB) were not kept: the limit is "
            f"{IMAGE_MAX_COUNT} images or {IMAGE_MAX_BYTES // (1024 * 1024)} MB per run\n"
        )

    def finish(self) -> None:
        if self._image_marker is not None:
            self._image_marker["text"] = self._image_marker_text()
        if self._marker is not None and (self.dropped_outputs or self.dropped_bytes):
            more = f" in {self.dropped_outputs} more output(s)" if self.dropped_outputs else ""
            self._marker["text"] = (
                f"[ekara] output truncated after {self.max_bytes} bytes: "
                f"{self.dropped_bytes:,} more bytes{more} were not kept\n"
            )

    def _externalize(self, output: dict) -> dict:
        data = output.get("data") or {}
        if self.media_sink is None:
            return output
        big = []
        for mime in _IMAGE_MIMES:
            value = data.get(mime)
            if isinstance(value, str) and len(value) > MEDIA_THRESHOLD:
                big.append(mime)
        if not big:
            return output
        mime = big[0]
        value = data[mime]
        try:
            raw = value.encode() if mime == "image/svg+xml" else base64.b64decode(value)
            meta = output.get("metadata", {}).get(mime, {})
            ref = self.media_sink(mime, raw, meta if isinstance(meta, dict) else {})
        except Exception:  # noqa: BLE001 - keep the output inline if storing fails
            return output
        kept = {IMAGE_REF_MIME: ref}
        size_mb = ref.get("bytes", len(raw)) / 1e6
        kept["text/plain"] = (
            f"<image {ref.get('width')}x{ref.get('height')}, {size_mb:.1f} MB, "
            f"stored at {ref.get('url')}>"
        )
        out = {k: v for k, v in output.items() if k not in ("data", "metadata")}
        out["data"] = kept
        out["metadata"] = {}
        return out

    def _clear(self) -> None:
        self.outputs = []
        self._used = 0
        self._truncated = False
        self._clear_pending = False
        self._marker = None
        self.dropped_outputs = 0
        self.dropped_bytes = 0
        self.images_kept = 0
        self.image_bytes = 0
        self.images_dropped = 0
        self.images_dropped_bytes = 0
        self._image_marker = None

    def _truncate(self) -> dict:
        self._truncated = True
        marker = f"[ekara] output truncated after {self.max_bytes} bytes\n"
        self._marker = {"output_type": "stream", "name": "stdout", "text": marker}
        self.outputs.append(self._marker)
        return self._marker

    def _drop(self, size: int) -> None:
        self.dropped_outputs += 1
        self.dropped_bytes += size

    def _add_rich(self, output: dict) -> list[dict]:
        size = len(json.dumps(output, default=str).encode())
        if self._truncated:
            self._drop(size)
            return []
        if size > self.max_bytes - self._used:
            marker = self._truncate()
            self._drop(size)
            return [marker]
        self._used += size
        self.outputs.append(output)
        return [output]

    def _add_stream(self, name: str, text: str) -> list[dict]:
        data = text.encode()
        if self._truncated:
            self._drop(len(data))
            return []
        room = self.max_bytes - self._used
        truncate = len(data) > room
        streamed: list[dict] = []
        if truncate:
            kept = data[: max(room, 0)].decode(errors="ignore")
            self.dropped_bytes += len(data) - len(kept.encode())
            text = kept
        self._used += len(text.encode())
        if text:
            last = self.outputs[-1] if self.outputs else None
            mergeable = last is not None and last is not self._marker and last is not self._image_marker
            if mergeable and last["output_type"] == "stream" and last["name"] == name:
                last["text"] += text
            else:
                self.outputs.append(
                    {"output_type": "stream", "name": name, "text": text}
                )
            streamed.append({"output_type": "stream", "name": name, "text": text})
        if truncate:
            streamed.append(self._truncate())
        return streamed


class _OwnPythonSpecs(KernelSpecManager):
    """The `python3` kernel is always the interpreter Ekara runs in.

    jupyter_client looks for a `python3` kernelspec in the user's Jupyter directory before the
    environment's own, and the one ipykernel installs runs plain `python` from PATH. Either can
    start a different interpreter, without the project's packages (CI's "No module named
    'matplotlib'") or Ekara's kernel extension. Other kernel names resolve as usual.
    """

    def get_kernel_spec(self, kernel_name: str) -> Any:
        if kernel_name.lower() == NATIVE_KERNEL_NAME:
            from ipykernel.kernelspec import RESOURCES, get_kernel_dict

            return self.kernel_spec_class(resource_dir=RESOURCES, **get_kernel_dict())
        return super().get_kernel_spec(kernel_name)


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
        # Stores large images and returns their reference (see _Collector).
        self.media_sink: MediaSink | None = None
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
        km = KernelManager(kernel_name=self.kernel_name, kernel_spec_manager=_OwnPythonSpecs())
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
        collector = _Collector(self.max_output_bytes, None if silent else self.media_sink)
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
                    self._notify(collector.add(msg))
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
                    # Keep what the kernel printed before it died.
                    self._drain_iopub(kc, msg_id, collector)
                    break

        self._drain_shell(kc, msg_id, status)
        error = collector.error
        if status != "died":
            if interrupted or (error and error.ename == "KeyboardInterrupt"):
                status = "interrupted"
            elif error:
                status = "error"
        if not silent and status in ("died", "interrupted"):
            error = self._final_error(collector, status, timed_out=interrupted)
        collector.finish()
        return ExecResult(status, collector.outputs, time.monotonic() - started, error,
                          truncated=collector.truncated)

    def _final_error(self, collector: _Collector, status: str, timed_out: bool) -> ErrorInfo:
        """A died or interrupted run always ends with a legible error output."""
        if status == "died":
            ename, evalue = "KernelDied", KERNEL_DIED_MESSAGE
        elif timed_out:
            ename, evalue = "Interrupted", "Stopped after the time limit."
        else:
            ename, evalue = "Interrupted", INTERRUPTED_MESSAGE
        traceback: list[str] = []
        for out in reversed(collector.outputs):
            if out.get("output_type") == "error" and out.get("ename") == "KeyboardInterrupt":
                traceback = list(out.get("traceback", []))
                collector.outputs.remove(out)
                break
        final = {"output_type": "error", "ename": ename, "evalue": evalue, "traceback": traceback}
        collector.outputs.append(final)
        self._notify([final])
        info = ErrorInfo(ename, evalue, traceback)
        collector.error = info
        return info

    def _drain_iopub(self, kc: Any, msg_id: str, collector: _Collector) -> None:
        """After the kernel died: keep reading iopub for up to 1 s (T6), so output
        flushed just before `os._exit` or a crash still arrives."""
        end = time.monotonic() + 1.0
        while time.monotonic() < end:
            try:
                msg = kc.get_iopub_msg(timeout=0.1)
            except queue.Empty:
                continue
            except Exception:  # noqa: BLE001 - the channel may be closing
                return
            if msg["parent_header"].get("msg_id") == msg_id and msg["header"]["msg_type"] != "status":
                self._notify(collector.add(msg))

    def _notify(self, outputs: list[dict]) -> None:
        hook = self.on_output
        if hook is None:
            return
        for out in outputs:
            # A listener must not break execution.
            with contextlib.suppress(Exception):
                hook(out)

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
