"""The RPC contract in docs/v1/rpc.md and the server's method table must agree."""

import re
import time
from pathlib import Path

import pytest
from ekara_core.agent.providers.base import ModelResponse
from ekara_core.project.service import ProjectService
from ekara_core.server.rpc import method_table

from .rpcclient import Connected, RpcError

RPC_MD = Path(__file__).resolve().parents[3] / "docs" / "v1" / "rpc.md"


def test_methods_match_rpc_md(tmp_path):
    text = RPC_MD.read_text()
    section = text.split("## Methods", 1)[1].split("```ts", 1)[0]
    documented = set(re.findall(r"^\| `([a-z_]+\.[a-z_]+)` \|", section, re.MULTILINE))
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        implemented = set(method_table(svc))
    finally:
        svc.close()
    assert documented == implemented


def test_settings_rpc(tmp_path):
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            s = rpc.call("settings.get")
            assert s["theme"] == "system" and s["providers"]["mock"]["configured"] is True
            s = rpc.call("settings.update", {"theme": "dark", "auto_run_accepted": True})
            assert s["theme"] == "dark" and s["auto_run_accepted"] is True
            assert 'theme = "dark"' in (tmp_path / ".ekara" / "settings.toml").read_text()
            with pytest.raises(RpcError) as e:
                rpc.call("settings.update", {"theme": "neon"})
            assert e.value.code == -32602
            with pytest.raises(RpcError) as e:
                rpc.call("usage.summary", {"days": -1})
            assert e.value.code == -32602
            assert rpc.call("usage.summary", {"days": 7})["total_usd"] == 0
    finally:
        svc.close()


class SlowProvider:
    name, model, remote, local = "mock", "slow", False, True

    def complete(self, req, on_text, should_stop):
        while not should_stop():
            on_text(".")
            time.sleep(0.05)
        return ModelResponse([], "interrupted", {}, {"model": "mock/slow"})


def test_agent_interrupt(tmp_path, monkeypatch):
    (tmp_path / "nb.py").write_text("# %% id=c000001\nx = 1\n")
    monkeypatch.setattr("ekara_core.agent.manager.make_provider", lambda *a, **k: SlowProvider())
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            sent = rpc.call("agent.send", {"path": "nb.py", "message": "go"})
            rpc.wait_for("agent.delta", lambda p: p["turn_id"] == sent["turn_id"])
            with pytest.raises(RpcError) as e:
                rpc.call("agent.send", {"path": "nb.py", "message": "again",
                                        "thread_id": sent["thread_id"]})
            assert e.value.kind == "busy"
            assert rpc.call("agent.interrupt", {"turn_id": sent["turn_id"]}) == {}
            fin = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
            assert fin["status"] == "interrupted"
    finally:
        svc.close()
