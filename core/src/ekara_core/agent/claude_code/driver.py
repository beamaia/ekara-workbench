"""One Claude Code turn: the user's `claude` CLI as a subprocess (doc 08b, fallback path).

The CLI runs with `--input-format stream-json --output-format stream-json`, the same
wire protocol the Claude Agent SDK speaks to it:
- stdout carries the CLI's messages (`system`, `assistant`, `user`, `stream_event`,
  `rate_limit_event`, `result`) and control requests (`can_use_tool`, `hook_callback`,
  `mcp_message`);
- stdin carries the user message, Ekara's answers to control requests, and Ekara's own
  control requests (`initialize`, `interrupt`).

Each turn starts one process with `--resume <session_id>` when the thread already has
a Claude Code session. TMPDIR, TEMP and TMP point at `.ekara/scratch/cc-<thread>/`.
"""

from __future__ import annotations

import collections
import contextlib
import itertools
import json
import logging
import os
import queue
import re
import subprocess
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ekara_core.agent.claude_code import (
    LABEL,
    PROVIDER,
    SIGN_IN_REASON,
    cli_env,
    detect,
    policy,
)
from ekara_core.agent.claude_code.tools import QUALIFIED, SERVER, TOOLS, EkaraMcp
from ekara_core.errors import EkaraError

if TYPE_CHECKING:
    from ekara_core.agent.manager import AgentManager

log = logging.getLogger(__name__)

INIT_TIMEOUT_S = 60.0
INTERRUPT_GRACE_S = 15.0
PERMISSION_WAIT_S = 600.0
GUARD_ID = "ekara_guard"
PERMISSION_MODES = ("default", "plan")
INPUT_SHOW_LIMIT = 4000

INSTRUCTIONS = """# Ekara instructions for Claude Code

You are running inside Ekara, a local notebook app for data analysis and machine learning.
The project folder is your working directory.

- Notebooks (`.py` files with `# %%` cell headers, and `.ipynb` files) are Ekara notebooks.
  Do not edit them with Write, Edit, MultiEdit or NotebookEdit: those calls are denied.
  Propose changes instead: `ekara_propose_cells` for one or a few cells,
  `ekara_propose_plan` for multi-step work (one "## " section per stage). The user reviews
  and accepts all or part of it.
- Read notebook state with `ekara_notebook_read`, `ekara_cell_states`, `ekara_read_output`
  and `ekara_data_slice`. Run cells the user accepted with `ekara_run_cells`.
- Every computed figure you state must come from an Ekara run output, followed right away
  by its citation marker ⟦run:<run_id>⟧ (`ekara_cite` returns it). Never state a computed
  number you did not see in an output.
- Temporary files go in $TMPDIR, which is the project's `.ekara/scratch/` folder. Do not
  write outside the project folder unless the user asks.
"""


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


@dataclass
class ClaudeCodeProvider:
    """Stands in for a model provider in the agent loop: Claude Code runs whole turns."""

    model: str
    cli_path: str
    version: str | None
    name: str = PROVIDER
    remote: bool = True
    local: bool = False
    vision: bool = False
    driver: str = PROVIDER


def make_driver(model: str, settings: dict[str, Any]) -> ClaudeCodeProvider:
    if settings.get("local_only"):
        raise EkaraError("local_only", "local-only mode is on: Claude Code calls a remote model")
    info = detect()
    if not info["available"]:
        raise EkaraError("unavailable", f"{LABEL} is not available: {info.get('reason')}")
    return ClaudeCodeProvider(model=model or "default", cli_path=info["cli_path"],
                              version=info.get("version"))


def instructions_file(state_dir: Path) -> Path:
    """`.ekara/claude/EKARA.md`, written once; the user may edit it."""
    p = state_dir / "claude" / "EKARA.md"
    if not p.is_file():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(INSTRUCTIONS, encoding="utf-8")
    return p


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content
                         if isinstance(b, dict) and b.get("type") == "text")
    return ""


def _short_input(args: Any) -> Any:
    if not isinstance(args, dict):
        return args
    out = {}
    for k, v in args.items():
        if isinstance(v, str) and len(v) > INPUT_SHOW_LIMIT:
            v = v[:INPUT_SHOW_LIMIT] + f"… [{len(v) - INPUT_SHOW_LIMIT} more characters]"
        out[k] = v
    return out


class _Process:
    """The CLI process: a reader thread for stdout, a writer lock for stdin."""

    def __init__(self, cmd: list[str], cwd: Path, env: dict[str, str]) -> None:
        self.p = subprocess.Popen(cmd, cwd=str(cwd), env=env, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, encoding="utf-8", errors="replace", bufsize=1)
        self.messages: queue.Queue[dict[str, Any]] = queue.Queue()
        self.stderr_tail: collections.deque[str] = collections.deque(maxlen=40)
        self._wlock = threading.Lock()
        self._pending: dict[str, tuple[threading.Event, list[Any]]] = {}
        self._ids = itertools.count(1)
        self.on_control_request = None  # set by the turn
        self.on_cancel = None
        threading.Thread(target=self._read, name="ekara-cc-out", daemon=True).start()
        self._err_thread = threading.Thread(target=self._drain_err, name="ekara-cc-err", daemon=True)
        self._err_thread.start()

    def send(self, obj: dict[str, Any]) -> bool:
        line = json.dumps(obj, ensure_ascii=False) + "\n"
        with self._wlock:
            try:
                assert self.p.stdin is not None
                self.p.stdin.write(line)
                self.p.stdin.flush()
                return True
            except (OSError, ValueError):
                return False

    def request(self, subtype: str, timeout: float, **payload: Any) -> dict[str, Any]:
        rid = f"ekara_{next(self._ids)}_{os.urandom(3).hex()}"
        ev, box = threading.Event(), []
        self._pending[rid] = (ev, box)
        if not self.send({"type": "control_request", "request_id": rid,
                          "request": {"subtype": subtype, **payload}}):
            self._pending.pop(rid, None)
            raise EkaraError("claude_code", "Claude Code stopped before Ekara could talk to it")
        if not ev.wait(timeout):
            self._pending.pop(rid, None)
            raise EkaraError("claude_code", f"Claude Code did not answer {subtype} in time")
        resp = box[0]
        if resp.get("subtype") == "error":
            raise EkaraError("claude_code", f"Claude Code refused {subtype}: {resp.get('error')}")
        return resp.get("response") or {}

    def _read(self) -> None:
        assert self.p.stdout is not None
        for line in self.p.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                self.stderr_tail.append(line[:500])
                continue
            if not isinstance(msg, dict):
                continue
            t = msg.get("type")
            if t == "control_response":
                resp = msg.get("response") or {}
                waiter = self._pending.pop(str(resp.get("request_id")), None)
                if waiter is not None:
                    waiter[1].append(resp)
                    waiter[0].set()
            elif t == "control_request":
                if self.on_control_request is not None:
                    threading.Thread(target=self.on_control_request, args=(msg,),
                                     name="ekara-cc-ctl", daemon=True).start()
            elif t == "control_cancel_request":
                if self.on_cancel is not None:
                    self.on_cancel(str(msg.get("request_id")))
            else:
                self.messages.put(msg)
        self.messages.put({"type": "_eof"})

    def _drain_err(self) -> None:
        assert self.p.stderr is not None
        for line in self.p.stderr:
            if line.strip():
                self.stderr_tail.append(line.rstrip()[:500])

    def close(self, timeout: float = 5.0) -> int | None:
        with self._wlock, contextlib.suppress(OSError, ValueError):
            if self.p.stdin is not None:
                self.p.stdin.close()
        try:
            return self.p.wait(timeout)
        except subprocess.TimeoutExpired:
            self.p.terminate()
            try:
                return self.p.wait(5)
            except subprocess.TimeoutExpired:
                self.p.kill()
                return self.p.wait(5)

    def last_error_line(self) -> str:
        for line in reversed(self.stderr_tail):
            if line.strip():
                return line.strip()
        return ""


class ClaudeCodeTurn:
    def __init__(self, manager: AgentManager, turn: dict[str, Any], rt: Any,
                 provider: ClaudeCodeProvider, user_content: str) -> None:
        self.m = manager
        self.svc = manager.service
        self.turn = turn
        self.rt = rt
        self.provider = provider
        self.user_content = user_content
        self.tid = turn["turn_id"]
        self.calls: dict[str, dict[str, Any]] = {}
        self.permissions: dict[str, dict[str, Any]] = {}
        self.summaries: dict[str, collections.deque[str]] = collections.defaultdict(collections.deque)
        self.cancelled: dict[str, threading.Event] = {}
        self.partial_text = False
        self.texts: list[str] = []
        self.last_call_usage: dict[str, Any] | None = None
        self.proc: _Process | None = None
        self.interrupt_sent = False
        self.mcp = EkaraMcp(manager, turn, rt, self._remember_summary)
        cfg = self.m._settings().get("claude_code") or {}
        mode = cfg.get("permission_mode", "default")
        self.mode = mode if mode in PERMISSION_MODES else "default"
        rules = cfg.get("bash_approval") or []
        self.approval_rules = [r for r in rules if isinstance(r, str)]

    # ---- helpers ------------------------------------------------------------------------------

    def _emit(self, method: str, params: dict[str, Any]) -> None:
        self.m._emit(method, params)

    def _remember_summary(self, name: str, args: dict, summary: str) -> None:
        self.summaries[name].append(summary)

    def _open_notebooks(self) -> set[str]:
        with self.svc._lock:
            return {str(d.abs_path) for d in self.svc._docs.values()}

    def _scratch(self) -> Path:
        s = self.svc.state_dir / "scratch" / f"cc-{self.turn['thread_id']}"
        s.mkdir(parents=True, exist_ok=True)
        return s

    def _command(self, instructions: str, resume: str | None) -> list[str]:
        mcp = json.dumps({"mcpServers": {SERVER: {"type": "sdk", "name": SERVER}}})
        cmd = [self.provider.cli_path, "--output-format", "stream-json", "--verbose",
               "--input-format", "stream-json", "--include-partial-messages",
               "--permission-prompt-tool=stdio", f"--permission-mode={self.mode}",
               f"--append-system-prompt={instructions}", "--mcp-config", mcp,
               "--allowedTools=" + ",".join(["Read", "Grep", "Glob", "LS", *QUALIFIED])]
        if self.provider.model and self.provider.model != "default":
            cmd.append(f"--model={self.provider.model}")
        if resume:
            cmd.append(f"--resume={resume}")
        return cmd

    # ---- the turn -----------------------------------------------------------------------------

    def run(self) -> tuple[str, str | None, str]:
        """Run the turn; returns (status, error, answer)."""
        turn = self.turn
        resume = self.m.cc_session_of(turn["thread_id"], exclude=self.tid)
        ins_path = instructions_file(self.svc.state_dir)
        instructions = ins_path.read_text(encoding="utf-8") + (
            f"\nThe notebook open in Ekara is `{turn['notebook']}`.\n")
        scratch = self._scratch()
        env = cli_env()
        s = str(scratch)
        env.update(TMPDIR=s, TEMP=s, TMP=s, EKARA_SCRATCH=s, EKARA_PROJECT=str(self.svc.root))
        cmd = self._command(instructions, resume)
        turn["cc"] = {"cli_version": self.provider.version, "alias": self.provider.model,
                      "resumed_from": resume, "permission_mode": self.mode,
                      "scratch": scratch.relative_to(self.svc.root).as_posix(),
                      "instructions": ins_path.relative_to(self.svc.root).as_posix()}
        shown = [a if not a.startswith("--append-system-prompt=") else
                 "--append-system-prompt=<.ekara/claude/EKARA.md + open notebook>" for a in cmd]
        turn["requests"].append({"driver": PROVIDER, "argv": shown[1:],
                                 "message": self.user_content})
        turn["context"][:2] = [
            {"label": "System prompt (Claude Code's own, plus Ekara's instructions)",
             "kind": "system", "tokens": len(instructions) // 4,
             "text": "Claude Code uses its own system prompt, which Ekara does not see. "
                     "Ekara appends:\n\n" + instructions},
            {"label": "Ekara tools (MCP server `ekara`)", "kind": "tools",
             "tokens": len(json.dumps(TOOLS)) // 4, "text": json.dumps(TOOLS, indent=1)},
        ]
        self.rt.on_interrupt = self._interrupt
        try:
            self.proc = _Process(cmd, self.svc.root, env)
        except OSError as e:
            return "error", f"could not start Claude Code ({type(e).__name__}: {e})", ""
        self.proc.on_control_request = self._control_request
        self.proc.on_cancel = self._cancel
        status, error, answer = "error", None, ""
        try:
            self.proc.request("initialize", INIT_TIMEOUT_S, hooks={
                "PreToolUse": [{"matcher": policy.HOOK_MATCHER, "hookCallbackIds": [GUARD_ID]}]})
            if not self.proc.send({"type": "user", "session_id": "default",
                                   "parent_tool_use_id": None,
                                   "message": {"role": "user", "content": self.user_content}}):
                raise EkaraError("claude_code", "Claude Code stopped before reading the message")
            status, error, answer = self._loop()
        except EkaraError as e:
            status, error = ("interrupted", None) if self.rt.stop.is_set() else ("error", e.message)
            tail = self.proc.last_error_line()
            if error and tail:
                error = f"{error} ({tail})"
        finally:
            self.rt.on_interrupt = None
            for ev in list(self.cancelled.values()):
                ev.set()
            code = self.proc.close()
            turn["cc"]["exit_code"] = code
            for call in self.calls.values():
                if call["status"] == "running":
                    self._close_window(call["tool_call_id"])
                    call.update(status="error", result_summary="not finished", finished_at=_now())
        return status, error, answer

    def _loop(self) -> tuple[str, str | None, str]:
        assert self.proc is not None
        deadline = None
        while True:
            if self.rt.stop.is_set() and not self.interrupt_sent:
                self._interrupt()
            if self.interrupt_sent and deadline is None:
                deadline = time.monotonic() + INTERRUPT_GRACE_S
            if deadline is not None and time.monotonic() > deadline:
                return "interrupted", None, "".join(self.texts)
            try:
                msg = self.proc.messages.get(timeout=0.2)
            except queue.Empty:
                continue
            t = msg.get("type")
            if t == "_eof":
                if self.interrupt_sent:
                    return "interrupted", None, "".join(self.texts)
                try:
                    code = self.proc.p.wait(5)
                except subprocess.TimeoutExpired:
                    code = None
                self.proc._err_thread.join(2)
                tail = self.proc.last_error_line()
                err = f"Claude Code exited before finishing the turn (exit code {code})"
                if tail:
                    err += f": {tail}"
                if "login" in tail.lower() or "logged in" in tail.lower():
                    err += f". {SIGN_IN_REASON}"
                return "error", err, "".join(self.texts)
            if t == "system":
                self._on_system(msg)
            elif t == "stream_event":
                self._on_stream(msg.get("event") or {})
            elif t == "assistant":
                self._on_assistant(msg)
            elif t == "user":
                self._on_user(msg)
            elif t == "rate_limit_event":
                info = msg.get("rate_limit_info")
                if isinstance(info, dict):
                    self.m.set_limits(PROVIDER, info)
            elif t == "result":
                return self._on_result(msg)

    def _interrupt(self) -> None:
        """Ask the CLI to stop (the SDK's interrupt). Pending permission asks end as denied."""
        if self.interrupt_sent or self.proc is None:
            return
        self.interrupt_sent = True
        for ev in list(self.cancelled.values()):
            ev.set()
        proc = self.proc

        def send() -> None:
            try:
                proc.request("interrupt", 10.0)
            except EkaraError:
                proc.p.terminate()

        threading.Thread(target=send, name="ekara-cc-interrupt", daemon=True).start()

    # ---- messages -----------------------------------------------------------------------------

    def _on_system(self, msg: dict[str, Any]) -> None:
        if msg.get("subtype") != "init":
            return
        cc = self.turn["cc"]
        if msg.get("session_id"):
            cc["session_id"] = msg["session_id"]
            self.turn["cc_session_id"] = msg["session_id"]
        for k in ("model", "permissionMode", "claude_code_version"):
            if isinstance(msg.get(k), str):
                cc[k] = msg[k]
        servers = msg.get("mcp_servers")
        if isinstance(servers, list):
            ek = next((s for s in servers if isinstance(s, dict) and s.get("name") == SERVER), None)
            cc["ekara_mcp"] = ek.get("status") if ek else "missing"

    def _on_stream(self, ev: dict[str, Any]) -> None:
        if ev.get("type") == "content_block_delta":
            d = ev.get("delta") or {}
            if d.get("type") == "text_delta" and d.get("text"):
                self.partial_text = True
                self._emit("agent.delta", {"turn_id": self.tid, "text": d["text"]})

    def _on_assistant(self, msg: dict[str, Any]) -> None:
        message = msg.get("message") or {}
        usage = message.get("usage")
        if isinstance(usage, dict) and not msg.get("parent_tool_use_id"):
            self.last_call_usage = usage
        text_now = []
        for b in message.get("content") or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and b.get("text"):
                text_now.append(b["text"])
                if not self.partial_text:
                    self._emit("agent.delta", {"turn_id": self.tid, "text": b["text"]})
            elif b.get("type") == "tool_use":
                self._on_tool_use(b, msg.get("parent_tool_use_id"))
        if text_now and not msg.get("parent_tool_use_id"):
            self.texts = text_now  # the answer is the last assistant text

    def _on_user(self, msg: dict[str, Any]) -> None:
        content = (msg.get("message") or {}).get("content")
        if not isinstance(content, list):
            return
        for b in content:
            if isinstance(b, dict) and b.get("type") == "tool_result":
                self._on_tool_result(b)

    def _on_result(self, msg: dict[str, Any]) -> tuple[str, str | None, str]:
        turn = self.turn
        if msg.get("session_id"):
            turn["cc_session_id"] = msg["session_id"]
            turn["cc"]["session_id"] = msg["session_id"]
        for k in ("duration_ms", "duration_api_ms", "num_turns", "subtype"):
            if k in msg:
                turn["cc"][k] = msg[k]
        if msg.get("permission_denials"):
            turn["cc"]["permission_denials"] = len(msg["permission_denials"])
        self._record_usage(msg)
        answer = msg.get("result") if isinstance(msg.get("result"), str) else "".join(self.texts)
        if self.interrupt_sent:
            return "interrupted", None, "".join(self.texts) if msg.get("is_error") else answer
        if msg.get("subtype") == "success" and not msg.get("is_error"):
            return "ok", None, answer
        detail = answer or "; ".join(str(e) for e in msg.get("errors") or []) or str(msg.get("subtype"))
        err = f"Claude Code ended the turn with an error: {detail}"
        low = detail.lower()
        if "login" in low or "logged in" in low or "authenticat" in low:
            err += f". {SIGN_IN_REASON}"
        return "error", err, ""

    def _record_usage(self, msg: dict[str, Any]) -> None:
        turn = self.turn
        actor = turn["actor"]
        raw = {k: msg.get(k) for k in ("duration_ms", "duration_api_ms", "num_turns", "session_id")
               if msg.get(k) is not None}
        lc = self.last_call_usage or {}
        context_used = None
        if lc:
            context_used = sum(int(lc.get(k) or 0) for k in (
                "input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
        main_model = turn["cc"].get("model")
        model_usage = msg.get("modelUsage")
        rows: list[tuple[str, dict[str, Any], Any, Any]] = []
        if isinstance(model_usage, dict) and model_usage:
            for model, u in model_usage.items():
                if not isinstance(u, dict):
                    continue
                rows.append((model, {
                    "input": u.get("inputTokens"), "cache_read": u.get("cacheReadInputTokens"),
                    "cache_write": u.get("cacheCreationInputTokens"),
                    "output": u.get("outputTokens"), "thinking": None,
                }, u.get("costUSD"), u.get("contextWindow")))
        elif isinstance(msg.get("usage"), dict):
            u = msg["usage"]
            rows.append((main_model or self.provider.model, {
                "input": u.get("input_tokens"), "cache_read": u.get("cache_read_input_tokens"),
                "cache_write": u.get("cache_creation_input_tokens"),
                "output": u.get("output_tokens"), "thinking": None,
            }, msg.get("total_cost_usd"), None))
        for model, tokens, cost, window in rows:
            is_main = model == main_model or len(rows) == 1
            rec = self.svc.usage.record(
                feature="chat", provider=PROVIDER, model=model, tokens=tokens, actor=actor,
                turn_id=self.tid, notebook=turn["notebook"], api_equivalent_usd=cost,
                context_window=window, context_used=context_used if is_main else None,
                raw=raw or None,
                duration_s=(msg.get("duration_ms") or 0) / 1000 if is_main else None,
            )
            turn["usage"].append(rec)

    # ---- tool calls -----------------------------------------------------------------------------

    def _window_tool(self, name: str) -> bool:
        return not (name in policy.READ_TOOLS or name.startswith(policy.MCP_PREFIX))

    def _on_tool_use(self, b: dict[str, Any], parent: str | None) -> None:
        tcid, name = str(b.get("id")), str(b.get("name"))
        if tcid in self.calls:
            return
        call = {"tool_call_id": tcid, "name": name, "input": _short_input(b.get("input")),
                "status": "running", "started_at": _now(), "driver": PROVIDER}
        if parent:
            call["parent_tool_call_id"] = parent
        if tcid in self.permissions:
            call["permission"] = self.permissions[tcid]
        self.calls[tcid] = call
        self.turn["tool_calls"].append(call)
        if self._window_tool(name) and not re.fullmatch(policy.HOOK_MATCHER, name):
            # Hooked tools get their window from the hook, before they can run (and a
            # denied call gets none); other tools get it here.
            self.svc.files.open_tool_window(tcid, self.turn["actor"], self.tid)
        ev = {"turn_id": self.tid, "tool_call_id": tcid, "name": name, "input": call["input"],
              "status": "running"}
        if tcid in self.permissions:
            ev["permission"] = self.permissions[tcid]
        self._emit("agent.tool_call", ev)

    def _close_window(self, tcid: str) -> None:
        self.svc.files.close_tool_window(tcid)

    def _on_tool_result(self, b: dict[str, Any]) -> None:
        tcid = str(b.get("tool_use_id"))
        call = self.calls.get(tcid)
        if call is None:
            return
        text = _text_of(b.get("content"))
        is_error = bool(b.get("is_error"))
        name = call["name"]
        summary = ""
        if name.startswith(policy.MCP_PREFIX):
            q = self.summaries.get(name[len(policy.MCP_PREFIX):])
            if q:
                summary = q.popleft()
        if not summary:
            first = text.strip().splitlines()[0] if text.strip() else ""
            summary = first[:200]
        perm = self.permissions.get(tcid)
        if perm and perm.get("decision") == "denied":
            is_error = True
            summary = perm.get("reason", summary)[:300]
        if self._window_tool(name):
            self._close_window(tcid)
        call.update(status="error" if is_error else "done", result_summary=summary,
                    result=text[:20000], finished_at=_now())
        if perm:
            call["permission"] = perm
        if not is_error and name in policy.WRITE_TOOLS and perm and perm.get("outside_project"):
            path = Path(perm["path"])
            if path.exists():
                self.svc.files.record_outside_event("modify" if perm.get("existed") else "create",
                                                    path, self.turn["actor"], self.tid, tcid)
        done = {"turn_id": self.tid, "tool_call_id": tcid, "name": name, "input": call["input"],
                "status": call["status"], "result_summary": summary}
        if perm:
            done["permission"] = perm
        self._emit("agent.tool_call", done)
        self.turn["context"].append({"label": f"Tool result: {name}", "kind": "tool_result",
                                     "tokens": len(text) // 4, "text": text[:4000]})

    # ---- control requests from the CLI -------------------------------------------------------

    def _cancel(self, request_id: str) -> None:
        ev = self.cancelled.get(request_id)
        if ev is not None:
            ev.set()

    def _control_request(self, msg: dict[str, Any]) -> None:
        assert self.proc is not None
        rid = msg.get("request_id")
        req = msg.get("request") or {}
        sub = req.get("subtype")
        try:
            if sub == "can_use_tool":
                resp = self._can_use_tool(str(rid), req)
            elif sub == "hook_callback":
                resp = self._hook(req)
            elif sub == "mcp_message":
                if req.get("server_name") != SERVER:
                    raise EkaraError("claude_code", f"unknown MCP server {req.get('server_name')!r}")
                out = self.mcp.handle(req.get("message") or {})
                resp = {"mcp_response": out if out is not None else {"jsonrpc": "2.0", "result": {}}}
            else:
                raise EkaraError("claude_code", f"unsupported control request {sub!r}")
            self.proc.send({"type": "control_response", "response": {
                "subtype": "success", "request_id": rid, "response": resp}})
        except Exception as e:  # noqa: BLE001 - every request gets an answer
            log.warning("claude code control request %s failed: %s", sub, type(e).__name__)
            self.proc.send({"type": "control_response", "response": {
                "subtype": "error", "request_id": rid, "error": str(getattr(e, "message", e))}})

    def _decide(self, tool: str, args: Any) -> policy.Decision:
        return policy.decide(tool, args, self.svc.root, approval_rules=self.approval_rules,
                             open_notebooks=self._open_notebooks())

    def _note_permission(self, tcid: str | None, perm: dict[str, Any]) -> None:
        if not tcid:
            return
        self.permissions[tcid] = perm
        call = self.calls.get(tcid)
        if call is not None:
            call["permission"] = perm
            self._emit("agent.tool_call", {"turn_id": self.tid, "tool_call_id": tcid,
                                           "name": call["name"], "input": call["input"],
                                           "status": "running", "permission": perm})

    def _hook(self, req: dict[str, Any]) -> dict[str, Any]:
        """PreToolUse guard: Ekara's deny rules hold even where the user's own Claude Code
        settings would allow the call; calls that need the user are routed to can_use_tool."""
        if req.get("callback_id") != GUARD_ID:
            return {}
        data = req.get("input") or {}
        tool = str(data.get("tool_name"))
        d = self._decide(tool, data.get("tool_input"))
        tcid = req.get("tool_use_id") or data.get("tool_use_id")
        if tcid and self._window_tool(tool) and d.behavior != "deny":
            # Open the attribution window before the tool can run (idempotent).
            self.svc.files.open_tool_window(str(tcid), self.turn["actor"], self.tid,
                                            d.path if tool in policy.WRITE_TOOLS else None)
        if d.behavior == "deny":
            perm = {"decision": "denied", "by": "policy", "reason": d.reason}
            if d.steered_to:
                perm["steered_to"] = d.steered_to
            if d.path:
                perm["path"] = d.path
            self._note_permission(tcid, perm)
            return {"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                           "permissionDecision": "deny",
                                           "permissionDecisionReason": d.reason}}
        if d.behavior == "ask":
            return {"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                           "permissionDecision": "ask",
                                           "permissionDecisionReason": d.reason}}
        return {}

    def _can_use_tool(self, control_id: str, req: dict[str, Any]) -> dict[str, Any]:
        tool = str(req.get("tool_name"))
        args = req.get("input") if isinstance(req.get("input"), dict) else {}
        tcid = req.get("tool_use_id")
        d = self._decide(tool, args)
        perm: dict[str, Any] = {"reason": d.reason}
        if d.path:
            perm["path"] = d.path
            root = self.svc.root
            real = Path(d.path)
            if not (real == root or root in real.parents):
                perm["outside_project"] = True
                perm["existed"] = real.exists()
        allow = False
        if d.behavior == "allow":
            allow = True
            perm.update(decision="allowed", by="policy")
        elif d.behavior == "deny":
            perm.update(decision="denied", by="policy")
            if d.steered_to:
                perm["steered_to"] = d.steered_to
        elif self.m.cc_rule_allows(self.turn["thread_id"], d.remember_key):
            allow = True
            perm.update(decision="allowed", by="session")
        else:
            self._note_permission(tcid, {**perm, "decision": "asked"})
            cancel = threading.Event()
            self.cancelled[control_id] = cancel
            try:
                allow, by = self.m.ask_permission(self.turn, self.rt, tool, d, args, tcid, cancel)
            finally:
                self.cancelled.pop(control_id, None)
            perm.update(decision="allowed" if allow else "denied", by=by)
            if not allow:
                perm["reason"] = {"user": "the user said no", "interrupt": "the turn was stopped",
                                  "timeout": "no answer from the user"}.get(by, perm["reason"])
        self._note_permission(tcid, perm)
        if allow and tcid and self._window_tool(tool):
            self.svc.files.open_tool_window(str(tcid), self.turn["actor"], self.tid,
                                            d.path if tool in policy.WRITE_TOOLS else None)
        if allow:
            return {"behavior": "allow", "updatedInput": args}
        return {"behavior": "deny", "message": perm["reason"] if perm["by"] == "policy"
                else f"Permission denied: {perm['reason']}."}
