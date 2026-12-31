"""The Claude Code driver (docs 08 and 08b) against a fake `claude` executable.

The fake speaks the stream-json protocol and replays scripted turns; no test runs the
real CLI or touches Claude credentials (conftest points EKARA_CLAUDE_CLI elsewhere).
"""

import json
import os
import stat
import sys
from pathlib import Path

import pytest
from ekara_core.agent import claude_code
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

FAKE = Path(__file__).with_name("fake_claude.py")

NB = """# %% id=c000001
import pandas as pd
df = pd.DataFrame({"x": [1, 2, 3]})
df
"""


class Fake:
    def __init__(self, tmp_path: Path, monkeypatch) -> None:
        self.dir = tmp_path / "fake"
        self.dir.mkdir()
        self.cli = self.dir / "claude"
        self.cli.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{FAKE}" "$@"\n')
        self.cli.chmod(self.cli.stat().st_mode | stat.S_IXUSR)
        self.script = self.dir / "script.json"
        self.state = self.dir / "state"
        monkeypatch.setenv("EKARA_CLAUDE_CLI", str(self.cli))
        monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", str(self.script))
        monkeypatch.setenv("FAKE_CLAUDE_STATE", str(self.state))
        self.turns([])
        claude_code.clear_cache()

    def turns(self, turns: list[dict]) -> None:
        self.script.write_text(json.dumps({"turns": turns}))

    def calls(self) -> list[dict]:
        p = self.state / "calls.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


@pytest.fixture
def fake(tmp_path, monkeypatch):
    f = Fake(tmp_path, monkeypatch)
    yield f
    claude_code.clear_cache()


@pytest.fixture
def project(tmp_path, fake):
    root = tmp_path / "proj"
    root.mkdir()
    (root / "nb.py").write_text(NB)
    svc = ProjectService(root, start_watcher=False)
    svc.settings.update({"model": "claude-code/default"})
    yield svc
    svc.close()


def _send(rpc, message, thread_id=None):
    params = {"path": "nb.py", "message": message}
    if thread_id:
        params["thread_id"] = thread_id
    sent = rpc.call("agent.send", params)
    fin = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"], timeout=60)
    return sent, fin


def _cc(rpc, refresh=True):
    return next(p for p in rpc.call("providers.list", {"refresh": refresh}) if p["id"] == "claude-code")


# ---- detection ---------------------------------------------------------------------------------


def test_detection(project, fake, monkeypatch, tmp_path):
    with Connected(project) as rpc:
        ok = _cc(rpc)
        assert ok["available"] is True and ok["version"] == "2.1.0"
        assert ok["cli_path"] == str(fake.cli) and ok["label"] == "Claude Code (your install)"
        assert ok["models"] == ["default", "opus", "sonnet"] and "reason" not in ok
        assert "never sees your credentials" in ok["disclosure"]

        monkeypatch.setenv("FAKE_CLAUDE_AUTH", "no")
        out = _cc(rpc)
        assert out["available"] is False and out["reason"] == "Run `claude` once in a terminal and sign in"
        with pytest.raises(RpcError) as e:  # agent.send fails up front, nothing starts
            rpc.call("agent.send", {"path": "nb.py", "message": "hi"})
        assert e.value.kind == "unavailable" and "sign in" in e.value.error["message"]

        monkeypatch.setenv("FAKE_CLAUDE_AUTH", "missing")  # an older CLI without `auth`
        out = _cc(rpc)
        assert out["available"] is True and out["auth"] == "unknown"

        monkeypatch.setenv("FAKE_CLAUDE_AUTH", "yes")
        monkeypatch.setenv("FAKE_CLAUDE_VERSION", "1.0.3")
        out = _cc(rpc)
        assert out["available"] is False and out["version"] == "1.0.3"
        assert "too old" in out["reason"] and out["min_version"] == "2.0.0"

        monkeypatch.setenv("EKARA_CLAUDE_CLI", str(tmp_path / "nowhere" / "claude"))
        out = _cc(rpc)
        assert out["available"] is False and out["cli_path"] is None
        assert "not installed" in out["reason"]
        others = {p["id"] for p in rpc.call("providers.list")}
        assert {"mock", "anthropic", "ollama", "claude-code"} <= others

        project.settings.update({"local_only": True})
        monkeypatch.setenv("EKARA_CLAUDE_CLI", str(fake.cli))
        monkeypatch.delenv("FAKE_CLAUDE_VERSION")
        claude_code.clear_cache()
        with pytest.raises(RpcError) as e:
            rpc.call("agent.send", {"path": "nb.py", "message": "hi"})
        assert e.value.kind == "local_only"


# ---- turns ----------------------------------------------------------------------------------------


def test_text_turn_resume_usage_and_limits(project, fake):
    fake.turns([
        {"match": "first", "steps": [
            {"rate_limit": {"status": "allowed_warning", "rateLimitType": "five_hour",
                            "utilization": 0.81, "resetsAt": 1798761600}},
            {"text": "Hello from Claude Code, turn {{turn_number}}."}]},
        {"match": "second", "steps": [{"text": "I remember {{history}} messages."}]},
    ])
    with Connected(project) as rpc:
        assert rpc.call("usage.limits", {"provider": "claude-code"}) == {
            "provider": "claude-code", "reported": False, "windows": [], "note": "not reported"}
        sent, fin = _send(rpc, "first message")
        assert fin["status"] == "ok", fin
        assert fin["answer"] == "Hello from Claude Code, turn 1."
        deltas = "".join(p["text"] for p in rpc.events("agent.delta") if p["turn_id"] == sent["turn_id"])
        assert deltas == fin["answer"]  # streamed once, from the partial messages

        rec = fin["usage"][0]
        assert rec["provider"] == "claude-code" and rec["model"] == "claude-fake-opus"
        assert rec["cost"] == {"usd": 0.0123, "source": "api_equivalent", "billed": False,
                               "label": "API-equivalent $0.0123 (not billed by Ekara)"}
        assert rec["tokens"]["input"] == 1200 and rec["tokens"]["cache_read"] == 5000
        assert rec["context"] == {"used": 4150, "window": 200000}  # the last call, not the sum
        summary = rpc.call("usage.summary")
        assert summary["total_usd"] == 0 and summary["api_equivalent_usd"] == 0.0123

        lim = rpc.wait_for("usage.limits")
        assert lim["reported"] is True and lim["windows"][0]["name"] == "five_hour"
        assert lim["windows"][0]["used_pct"] == 81.0
        assert lim["windows"][0]["resets_at"].startswith("2027-01-01")
        assert rpc.call("usage.limits")["windows"] == lim["windows"]

        _, fin2 = _send(rpc, "second message", sent["thread_id"])
        assert fin2["answer"] == "I remember 2 messages."
        first, second = fake.calls()
        assert first["resume"] is None
        threads = rpc.call("agent.threads", {"path": "nb.py"})
        t1, t2 = threads[0]["turns"]
        assert t1["driver"] == "claude-code" and t1["session_id"]
        assert second["resume"] == t1["session_id"] == t2["session_id"]
        scratch = project.root / ".ekara" / "scratch" / f"cc-{sent['thread_id']}"
        assert first["tmpdir"] == str(scratch) and scratch.is_dir()
        assert first["cwd"] == str(project.root) and first["ekara_project"] == str(project.root)
        argv = first["argv"]
        assert "--permission-prompt-tool=stdio" in argv and "--permission-mode=default" in argv
        assert any(a.startswith("--append-system-prompt=") and "ekara_propose_cells" in a for a in argv)
        assert (project.root / ".ekara" / "claude" / "EKARA.md").is_file()

        turn = rpc.call("turn.get", {"turn_id": sent["turn_id"]})
        assert turn["request_payload"]["driver"] == "claude-code"
        assert turn["context"][0]["kind"] == "system"
        assert "Ekara appends" in turn["context"][0]["text"]


@pytest.mark.kernel
def test_cited_figure_through_run_cells(project, fake):
    fake.turns([{"match": "propose", "steps": [
        {"tool": "mcp__ekara__ekara_notebook_read", "input": {}},
        {"tool": "mcp__ekara__ekara_propose_cells", "as": "p", "input": {
            "cells": [{"kind": "python", "source": "total = int(df.x.sum())\nprint(total)"}],
            "rationale": "Sum x."}},
        {"text": "I proposed one cell."}]}])
    project.settings.update({"review_model": "mock/ekara-mock"})
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        sent, fin = _send(rpc, "propose a sum")
        assert fin["status"] == "ok", fin
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        rev = rpc.wait_for("review.finished", lambda p: p["proposal_id"] == prop["proposal_id"])
        assert rev["review"]["author_family"] == "anthropic" and rev["review"]["independent"] is True
        calls = [p for p in rpc.events("agent.tool_call") if p["status"] == "done"]
        assert [c["name"] for c in calls] == ["mcp__ekara__ekara_notebook_read",
                                              "mcp__ekara__ekara_propose_cells"]
        assert calls[1]["result_summary"] == "proposed 1 cell(s)"
        cell_id = rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"]})["cells"][0]["id"]

        fake.turns([{"match": "run it", "steps": [
            {"tool": "mcp__ekara__ekara_run_cells", "as": "r", "input": {"cell_ids": [cell_id]}},
            {"tool": "mcp__ekara__ekara_cite", "as": "c", "input": {"run_id": "{{r.runs.0.run_id}}"}},
            {"text": "The total is 6 {{c.marker}}."}]}])
        _, fin2 = _send(rpc, "run it please", sent["thread_id"])
        assert fin2["status"] == "ok", fin2
        assert fin2["answer"].startswith("The total is 6 ⟦run:")
        assert len(fin2["citations"]) == 1 and fin2["citations"][0]["valid"] is True
        assert fin2["uncited"] == []


def test_plan_then_partial_accept(project, fake):
    fake.turns([{"match": "plan", "steps": [
        {"tool": "mcp__ekara__ekara_propose_plan", "input": {"title": "Look at df", "sections": [
            {"heading": "Load", "purpose": "Check it", "cells": [{"kind": "python", "source": "df.info()"}]},
            {"heading": "## Explore", "purpose": "Stats", "cells": [
                {"kind": "python", "source": "df.describe()"}, {"kind": "python", "source": "len(df)"}]}]}},
        {"text": "I proposed a plan with two sections."}]}])
    project.settings.update({"review_model": "mock/ekara-mock"})
    with Connected(project) as rpc:
        sent, fin = _send(rpc, "make a plan")
        assert fin["status"] == "ok", fin
        plan = rpc.wait_for("agent.plan", lambda p: p["turn_id"] == sent["turn_id"])
        assert [s["heading"] for s in plan["sections"]] == ["## Load", "## Explore"]
        rev = rpc.wait_for("review.finished", lambda p: p.get("plan_id") == plan["plan_id"])
        assert rev["review"]["author_family"] == "anthropic"
        acc = rpc.call("plan.accept", {"plan_id": plan["plan_id"], "section_keys": ["s2"],
                                       "cell_indexes": {"s2": [1]}, "run": False})
        assert [c["source"] for c in acc["cells"]] == ["## Explore", "len(df)"]
        upd = rpc.wait_for("proposal.updated", lambda p: p.get("plan_id") == plan["plan_id"])
        assert upd["status"] == "partially_accepted" and upd["accepted_section_keys"] == ["s2"]
        meta = acc["cells"][1]["meta"]
        assert meta["actor"] == "agent:claude-code/default"


def test_notebook_write_denied_and_steered(project, fake):
    before = (project.root / "nb.py").read_text()
    fake.turns([{"match": "edit", "steps": [
        {"tool": "Write", "input": {"file_path": str(project.root / "nb.py"), "content": "# %%\nx = 2\n"}},
        {"tool": "Edit", "input": {"file_path": "nb.py", "old_string": "df", "new_string": "frame"}},
        {"tool": "mcp__ekara__ekara_propose_cells", "input": {
            "cells": [{"kind": "python", "source": "x = 2"}], "rationale": "As asked."}},
        {"text": "I proposed the change instead."}]}])
    with Connected(project) as rpc:
        sent, fin = _send(rpc, "edit the notebook")
        assert fin["status"] == "ok", fin
        assert (project.root / "nb.py").read_text() == before
        denied = [p for p in rpc.events("agent.tool_call")
                  if p["status"] == "error" and p["name"] in ("Write", "Edit")]
        assert len(denied) == 2
        for d in denied:
            perm = d["permission"]
            assert perm["decision"] == "denied" and perm["by"] == "policy"
            assert perm["steered_to"] == "ekara_propose_cells"
            assert "ekara_propose_cells" in d["result_summary"]
        assert rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        assert rpc.events("agent.permission_request") == []


def test_outside_write_asks_the_user(project, fake, tmp_path):
    out = tmp_path / "outside"
    a, b, c = out / "a.txt", out / "b.txt", out / "c.txt"
    fake.turns([
        {"match": "one", "steps": [
            {"tool": "Write", "input": {"file_path": str(a), "content": "A"}}, {"text": "done"}]},
        {"match": "two", "steps": [
            {"tool": "Write", "input": {"file_path": str(b), "content": "B"}},
            {"tool": "Write", "input": {"file_path": str(c), "content": "C"}}, {"text": "done"}]},
    ])
    with Connected(project) as rpc:
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "write one"})
        req = rpc.wait_for("agent.permission_request", lambda p: p["turn_id"] == sent["turn_id"])
        assert req["tool"] == "Write" and req["path"] == str(a)
        assert "outside the project" in req["summary"] and req["can_remember"] is True
        assert rpc.call("agent.permission_respond", {"request_id": req["request_id"], "allow": False}) == {}
        with pytest.raises(RpcError) as e:
            rpc.call("agent.permission_respond", {"request_id": req["request_id"], "allow": True})
        assert e.value.kind == "not_found"
        res = rpc.wait_for("agent.permission_resolved", lambda p: p["request_id"] == req["request_id"])
        assert res["allow"] is False and res["by"] == "user"
        fin = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
        assert fin["status"] == "ok" and not a.exists()
        call = next(p for p in rpc.events("agent.tool_call")
                    if p["name"] == "Write" and p["status"] != "running")
        assert call["status"] == "error" and call["permission"]["by"] == "user"

        sent2 = rpc.call("agent.send", {"path": "nb.py", "message": "write two",
                                        "thread_id": sent["thread_id"]})
        req2 = rpc.wait_for("agent.permission_request", lambda p: p["turn_id"] == sent2["turn_id"])
        rpc.call("agent.permission_respond", {"request_id": req2["request_id"], "allow": True,
                                              "remember_for_session": True})
        fin2 = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent2["turn_id"])
        assert fin2["status"] == "ok" and b.read_text() == "B" and c.read_text() == "C"
        # c.txt is in the same folder: remembered for this thread's session, no second ask
        asks = [p for p in rpc.events("agent.permission_request") if p["turn_id"] == sent2["turn_id"]]
        assert len(asks) == 1
        last = [p for p in rpc.events("agent.tool_call")
                if p["status"] == "done" and p["turn_id"] == sent2["turn_id"]]
        assert [p["permission"]["by"] for p in last] == ["user", "session"]
        events = [e for e in rpc.call("files.list") if e.get("outside_project")]
        assert {e["path"] for e in events} == {str(b), str(c)}
        assert all(e["turn_id"] == sent2["turn_id"] and e["tool_call_id"] for e in events)
        assert all(e["actor"]["provider"] == "claude-code" for e in events)


def test_bash_and_write_attributed_and_reviewed(tmp_path, fake):
    root = tmp_path / "proj"
    root.mkdir()
    (root / "nb.py").write_text(NB)
    svc = ProjectService(root, start_watcher=True)
    svc.files.ready.wait(10)
    svc.settings.update({"model": "claude-code/opus", "review_model": "mock/ekara-mock"})
    fake.turns([{"match": "files", "steps": [
        {"tool": "Bash", "input": {"command": "echo hi > made_by_bash.txt"}},
        {"tool": "Bash", "input": {"command": 'echo tmp > "$TMPDIR/scratch1.txt"'}},
        {"tool": "Write", "input": {"file_path": "clean.py",
                                    "content": "import pandas as pd\ndf = df.dropna()\n"}},
        {"tool": "Bash", "input": {"command": "sudo rm -rf build"}},
        {"text": "Wrote the files."}]}])
    try:
        with Connected(svc) as rpc:
            sent, fin = _send(rpc, "make files")
            assert fin["status"] == "ok", fin
            assert "--model=opus" in fake.calls()[0]["argv"]
            tool_ids = {p["tool_call_id"]: p for p in rpc.events("agent.tool_call") if p["status"] != "running"}

            def changed(path):
                return rpc.wait_for("file.changed", lambda p: p["event"]["path"] == path, timeout=20)["event"]

            ev = changed("made_by_bash.txt")
            assert ev["actor"] == {"kind": "agent", "provider": "claude-code", "model": "opus"}
            assert ev["turn_id"] == sent["turn_id"] and tool_ids[ev["tool_call_id"]]["name"] == "Bash"
            ev = changed(f".ekara/scratch/cc-{sent['thread_id']}/scratch1.txt")
            assert ev["turn_id"] == sent["turn_id"]
            ev = changed("clean.py")
            assert tool_ids[ev["tool_call_id"]]["name"] == "Write" and ev["turn_id"] == sent["turn_id"]
            denied = [p for p in tool_ids.values() if p["name"] == "Bash" and p["status"] == "error"]
            assert len(denied) == 1 and "runs as root" in denied[0]["result_summary"]

            rev = rpc.wait_for("review.finished", lambda p: p.get("kind") == "files", timeout=30)
            assert rev["turn_id"] == sent["turn_id"] and rev["proposal_id"] == f"files-{sent['turn_id']}"
            assert set(rev["paths"]) == {"made_by_bash.txt", "clean.py"}  # scratch is not reviewed
            r = rev["review"]
            assert r["author_family"] == "anthropic" and r["independent"] is True
            assert r["verdict"] == "concerns"
            assert any(f.get("path") == "clean.py" for f in r["findings"])
            turn = rpc.call("agent.threads", {"path": "nb.py"})[0]["turns"][0]
            assert turn["file_review"]["review_id"] == r["review_id"]
    finally:
        svc.close()


def test_interrupt(project, fake):
    fake.turns([{"match": "slow", "steps": [{"text": "Starting."}, {"sleep": 30},
                                           {"text": "never said"}]}])
    with Connected(project) as rpc:
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "slow work"})
        rpc.wait_for("agent.delta", lambda p: p["turn_id"] == sent["turn_id"])
        assert rpc.call("agent.interrupt", {"turn_id": sent["turn_id"]}) == {}
        fin = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"], timeout=20)
        assert fin["status"] == "interrupted"
        assert "never said" not in fin["answer"]


def test_cli_errors_end_the_turn(project, fake):
    fake.turns([{"match": "login", "steps": [
        {"exit": 1, "stderr": "Invalid API key · Please run /login"}]}])
    with Connected(project) as rpc:
        _, fin = _send(rpc, "login please")
        assert fin["status"] == "error"
        assert "exit code 1" in fin["error"] and "sign in" in fin["error"]


def test_settings_claude_code(project):
    s = project.settings.update({"claude_code": {"permission_mode": "plan",
                                                 "bash_approval": ["git push*", "pip install *"]}})
    assert s["claude_code"] == {"permission_mode": "plan", "bash_approval": ["git push*", "pip install *"]}
    text = (project.root / ".ekara" / "settings.toml").read_text()
    assert 'bash_approval = ["git push*", "pip install *"]' in text
    from ekara_core.errors import InvalidParams

    with pytest.raises(InvalidParams):
        project.settings.update({"claude_code": {"permission_mode": "bypassPermissions"}})
    with pytest.raises(InvalidParams):
        project.settings.update({"claude_code": {"cli_path": "/tmp/x"}})
    assert os.environ["EKARA_CLAUDE_CLI"]  # the CLI path comes from the environment only
