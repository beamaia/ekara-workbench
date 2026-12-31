"""A fake `claude` CLI for tests: it speaks the stream-json protocol the Ekara driver uses
and replays scripted turns. No network, no credentials.

Environment:
- FAKE_CLAUDE_VERSION: what `--version` prints (default 2.1.0).
- FAKE_CLAUDE_AUTH: "no" makes `auth status` report signed out; "missing" makes the
  `auth` command unknown (an older CLI).
- FAKE_CLAUDE_SCRIPT: JSON file `{"turns": [{"match": str, "steps": [...]}]}`.
- FAKE_CLAUDE_STATE: folder for sessions and the argv log (`calls.jsonl`).

Steps: {"text"}, {"tool", "input", "as"?}, {"sleep"}, {"rate_limit"}, {"fail"},
{"exit", "stderr"?}. Strings may hold `{{name.path}}` templates resolved against
earlier tool results stored with "as".
"""

import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

MODEL = "claude-fake-opus"


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main(argv):
    if "--version" in argv or "-v" in argv:
        print(f"{os.environ.get('FAKE_CLAUDE_VERSION', '2.1.0')} (Claude Code)")
        return 0
    if argv[:2] == ["auth", "status"]:
        mode = os.environ.get("FAKE_CLAUDE_AUTH", "yes")
        if mode == "missing":
            print("error: unknown command 'auth'", file=sys.stderr)
            return 1
        print(json.dumps({"loggedIn": mode != "no", "authMethod": "fake"}))
        return 0 if mode != "no" else 1
    return Session(argv).run()


class Session:
    def __init__(self, argv):
        self.argv = argv
        self.opts = {}
        i = 0
        while i < len(argv):
            a = argv[i]
            if a.startswith("--") and "=" in a:
                k, v = a[2:].split("=", 1)
                self.opts[k] = v
            elif a == "--mcp-config":
                self.opts["mcp-config"] = argv[i + 1]
                i += 1
            elif a.startswith("--"):
                self.opts[a[2:]] = True
            i += 1
        self.state = Path(os.environ["FAKE_CLAUDE_STATE"])
        self.state.mkdir(parents=True, exist_ok=True)
        self.script = json.loads(Path(os.environ["FAKE_CLAUDE_SCRIPT"]).read_text())
        self.lock = threading.Lock()
        self.pending = {}
        self.users = []
        self.user_ev = threading.Event()
        self.init_ev = threading.Event()
        self.interrupted = threading.Event()
        self.eof = threading.Event()
        self.hooks = {}
        self.n = 0
        self.vals = {}
        allowed = self.opts.get("allowedTools", "")
        self.allowed = set(allowed.split(",")) if isinstance(allowed, str) else set()

    # ---- protocol ------------------------------------------------------------------------

    def reader(self):
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            msg = json.loads(line)
            t = msg.get("type")
            if t == "control_response":
                r = msg["response"]
                with self.lock:
                    slot = self.pending.pop(r["request_id"], None)
                if slot:
                    slot[1].append(r)
                    slot[0].set()
            elif t == "control_request":
                req = msg["request"]
                if req["subtype"] == "initialize":
                    self.hooks = req.get("hooks") or {}
                    self.init_ev.set()
                elif req["subtype"] == "interrupt":
                    self.interrupted.set()
                out({"type": "control_response", "response": {
                    "subtype": "success", "request_id": msg["request_id"], "response": {}}})
            elif t == "user":
                self.users.append(msg)
                self.user_ev.set()
        self.eof.set()
        self.user_ev.set()

    def request(self, payload):
        self.n += 1
        rid = f"cli_{self.n}"
        ev, box = threading.Event(), []
        with self.lock:
            self.pending[rid] = (ev, box)
        out({"type": "control_request", "request_id": rid, "request": payload})
        while not ev.wait(0.1):
            if self.eof.is_set():
                raise SystemExit(0)
        r = box[0]
        if r.get("subtype") != "success":
            raise RuntimeError(r.get("error"))
        return r.get("response") or {}

    def log(self, **kw):
        with open(self.state / "calls.jsonl", "a") as f:
            f.write(json.dumps(kw) + "\n")

    # ---- the run -------------------------------------------------------------------------

    def run(self):
        threading.Thread(target=self.reader, daemon=True).start()
        resume = self.opts.get("resume")
        if resume:
            sess_file = self.state / f"session-{resume}.json"
            if not sess_file.exists():
                print(f"No conversation found with session ID: {resume}", file=sys.stderr)
                return 1
            self.sid = resume
            self.session = json.loads(sess_file.read_text())
        else:
            self.sid = str(uuid.uuid4())
            self.session = {"turns": 0, "messages": []}
        if not self.init_ev.wait(20):
            return 2
        mcp = json.loads(self.opts.get("mcp-config", "{}")).get("mcpServers", {})
        tools = ["Read", "Write", "Edit", "Bash", "Grep", "Glob"]
        servers = []
        for name, cfg in mcp.items():
            if cfg.get("type") == "sdk":
                self.mcp_call(name, "initialize", {"protocolVersion": "2025-06-18",
                                                   "capabilities": {}, "clientInfo": {"name": "fake"}})
                self.request({"subtype": "mcp_message", "server_name": name, "message": {
                    "jsonrpc": "2.0", "method": "notifications/initialized"}})
                listed = self.mcp_call(name, "tools/list", {})["tools"]
                tools += [f"mcp__{name}__{t['name']}" for t in listed]
                servers.append({"name": name, "status": "connected"})
        self.log(argv=self.argv, tmpdir=os.environ.get("TMPDIR"), cwd=os.getcwd(),
                 ekara_project=os.environ.get("EKARA_PROJECT"), resume=resume)
        out({"type": "system", "subtype": "init", "session_id": self.sid, "model": MODEL,
             "tools": tools, "mcp_servers": servers,
             "permissionMode": self.opts.get("permission-mode", "default"),
             "claude_code_version": "2.1.0", "cwd": os.getcwd()})
        while not self.users and not self.eof.is_set():
            self.user_ev.wait(0.1)
        if not self.users:
            return 0
        user = self.users.pop(0)
        text = user["message"]["content"]
        text = text if isinstance(text, str) else json.dumps(text)
        turn = next((t for t in self.script["turns"] if t["match"] in text), None)
        self.session["messages"].append(text)
        self.session["turns"] += 1
        self.vals["session"] = self.sid
        self.vals["turn_number"] = self.session["turns"]
        self.vals["history"] = len(self.session["messages"])
        last_text = ""
        ended = None
        for step in (turn or {"steps": [{"text": "(no scripted turn)"}]})["steps"]:
            if self.interrupted.is_set():
                ended = "interrupted"
                break
            if "text" in step:
                last_text = self.tpl(step["text"])
                self.say(last_text)
            elif "tool" in step:
                self.tool(step)
            elif "sleep" in step:
                end = time.time() + step["sleep"]
                while time.time() < end and not self.interrupted.is_set():
                    time.sleep(0.05)
            elif "rate_limit" in step:
                out({"type": "rate_limit_event", "uuid": str(uuid.uuid4()), "session_id": self.sid,
                     "rate_limit_info": step["rate_limit"]})
            elif "fail" in step:
                ended = step["fail"]
                break
            elif "exit" in step:
                if step.get("stderr"):
                    print(step["stderr"], file=sys.stderr, flush=True)
                return step["exit"]
        (self.state / f"session-{self.sid}.json").write_text(json.dumps(self.session))
        if self.interrupted.is_set():
            ended = "interrupted"
        usage = {"input_tokens": 1200, "output_tokens": 300, "cache_read_input_tokens": 5000,
                 "cache_creation_input_tokens": 200}
        res = {"type": "result", "session_id": self.sid, "duration_ms": 1234,
               "duration_api_ms": 1000, "num_turns": 2, "usage": usage, "total_cost_usd": 0.0123,
               "modelUsage": {MODEL: {"inputTokens": 1200, "outputTokens": 300,
                                      "cacheReadInputTokens": 5000,
                                      "cacheCreationInputTokens": 200, "costUSD": 0.0123,
                                      "contextWindow": 200000}}}
        if ended == "interrupted":
            res.update(subtype="error_during_execution", is_error=True)
        elif ended:
            res.update(subtype="success", is_error=True, result=ended)
        else:
            res.update(subtype="success", is_error=False, result=last_text)
        out(res)
        while not self.eof.wait(0.1):
            pass
        return 0

    def mcp_call(self, server, method, params):
        self.n += 1
        resp = self.request({"subtype": "mcp_message", "server_name": server, "message": {
            "jsonrpc": "2.0", "id": self.n, "method": method, "params": params}})
        return resp["mcp_response"]["result"]

    def tpl(self, v):
        if isinstance(v, str):
            m = re.fullmatch(r"\{\{([^}]+)\}\}", v)
            if m:
                return self.lookup(m.group(1))
            return re.sub(r"\{\{([^}]+)\}\}", lambda mm: str(self.lookup(mm.group(1))), v)
        if isinstance(v, list):
            return [self.tpl(x) for x in v]
        if isinstance(v, dict):
            return {k: self.tpl(x) for k, x in v.items()}
        return v

    def lookup(self, path):
        cur = self.vals
        for part in path.split("."):
            cur = cur[int(part)] if isinstance(cur, list) else cur[part]
        return cur

    def say(self, text):
        out({"type": "stream_event", "session_id": self.sid,
             "event": {"type": "message_start", "message": {"id": "msg_fake"}}})
        for chunk in re.findall(r"\S+\s*", text):
            out({"type": "stream_event", "session_id": self.sid, "event": {
                "type": "content_block_delta", "index": 0,
                "delta": {"type": "text_delta", "text": chunk}}})
        out({"type": "assistant", "session_id": self.sid, "parent_tool_use_id": None,
             "message": {"id": "msg_fake", "role": "assistant", "model": MODEL,
                         "content": [{"type": "text", "text": text}],
                         "usage": {"input_tokens": 100, "cache_read_input_tokens": 4000,
                                   "cache_creation_input_tokens": 50, "output_tokens": 40}}})

    def tool(self, step):
        self.n += 1
        tuid = f"toolu_{self.n:04d}"
        name, args = step["tool"], self.tpl(step.get("input", {}))
        out({"type": "assistant", "session_id": self.sid, "parent_tool_use_id": None,
             "message": {"id": f"msg_{tuid}", "role": "assistant", "model": MODEL,
                         "content": [{"type": "tool_use", "id": tuid, "name": name, "input": args}],
                         "usage": {"input_tokens": 100, "output_tokens": 20}}})
        if name.startswith("mcp__"):
            _, server, tname = name.split("__", 2)
            r = self.mcp_call(server, "tools/call", {"name": tname, "arguments": args})
            text = r["content"][0]["text"]
            self.result(tuid, text, bool(r.get("isError")), step)
            return
        decided = None
        for m in self.hooks.get("PreToolUse", []):
            if re.fullmatch(m.get("matcher") or ".*", name):
                for cb in m["hookCallbackIds"]:
                    h = self.request({"subtype": "hook_callback", "callback_id": cb,
                                      "tool_use_id": tuid, "input": {
                                          "hook_event_name": "PreToolUse", "tool_name": name,
                                          "tool_input": args, "session_id": self.sid,
                                          "cwd": os.getcwd()}})
                    hso = h.get("hookSpecificOutput") or {}
                    if hso.get("permissionDecision") == "deny":
                        self.result(tuid, hso.get("permissionDecisionReason", "denied"), True, step)
                        return
                    decided = hso.get("permissionDecision") or decided
        needs = decided == "ask" or (decided != "allow" and name not in self.allowed
                                     and name not in ("Read", "Grep", "Glob", "LS"))
        if needs:
            p = self.request({"subtype": "can_use_tool", "tool_name": name, "input": args,
                              "tool_use_id": tuid, "permission_suggestions": []})
            if p.get("behavior") != "allow":
                self.result(tuid, p.get("message", "denied"), True, step)
                return
            args = p.get("updatedInput", args)
        try:
            text = self.execute(name, args)
            self.result(tuid, text, False, step)
        except Exception as e:  # noqa: BLE001
            self.result(tuid, f"{type(e).__name__}: {e}", True, step)

    def execute(self, name, args):
        if name == "Write":
            p = Path(args["file_path"])
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(args["content"])
            return f"File created successfully at: {p}"
        if name == "Edit":
            p = Path(args["file_path"])
            p.write_text(p.read_text().replace(args["old_string"], args["new_string"]))
            return f"The file {p} has been updated."
        if name == "Read":
            return Path(args["file_path"]).read_text()
        if name == "Bash":
            r = subprocess.run(args["command"], shell=True, capture_output=True, text=True,
                               timeout=60, check=False)
            return (r.stdout + r.stderr).strip() or "(no output)"
        raise RuntimeError(f"fake claude cannot run {name}")

    def result(self, tuid, text, is_error, step):
        out({"type": "user", "session_id": self.sid, "parent_tool_use_id": None,
             "message": {"role": "user", "content": [
                 {"type": "tool_result", "tool_use_id": tuid, "content": text,
                  "is_error": is_error}]}})
        if step.get("as"):
            try:
                self.vals[step["as"]] = json.loads(text)
            except ValueError:
                self.vals[step["as"]] = text


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
