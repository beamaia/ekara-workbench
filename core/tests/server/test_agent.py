import json
import time

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
import pandas as pd
orders = pd.DataFrame({"amount": [10.0, 20.0, 30.0], "m": [1, 2, 2]})
orders
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    (tmp_path / "empty.py").write_text("# %% id=c0000aa\nx = 1\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def _finished(rpc, turn_id):
    return rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == turn_id)


def test_mock_agent_end_to_end(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")

        sent = rpc.call("agent.send", {"path": "nb.py", "message": "Summarize the orders"})
        first = _finished(rpc, sent["turn_id"])
        assert first["status"] == "ok"
        assert first["answer"] == "I proposed one cell. Accept it to run."
        assert first["citations"] == [] and first["uncited"] == []
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        assert prop["cells"] == [{"kind": "python", "source": "orders.describe()"}]
        calls = [(c["name"], c["status"]) for c in rpc.events("agent.tool_call")]
        assert ("notebook_read", "done") in calls and ("propose_cells", "done") in calls
        assert "".join(d["text"] for d in rpc.events("agent.delta")) == first["answer"]
        assert first["usage"][0]["tokens"]["input"] == 100
        assert first["usage"][0]["cost"] == {"usd": 0.0, "source": "computed",
                                             "price_table": first["usage"][0]["cost"]["price_table"]}
        assert rpc.events("usage.recorded")

        acc = rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"], "run": True})
        new_id = acc["cells"][0]["id"]
        assert acc["cells"][0]["meta"] == {"actor": "agent:mock/ekara-mock"} and acc["job_id"]
        changed = rpc.wait_for("notebook.changed", lambda p: p["reason"] == "agent")
        assert changed["cells"][-1]["id"] == new_id
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == new_id)
        assert fin["run"]["actor"] == {"kind": "agent", "provider": "mock", "model": "ekara-mock"}

        cont = rpc.wait_for("agent.turn_started", lambda p: p["kind"] == "continuation")
        assert cont["thread_id"] == sent["thread_id"]
        assert cont["continuation_of"] == sent["turn_id"]
        second = _finished(rpc, cont["turn_id"])
        assert second["status"] == "ok"
        run_id = fin["run"]["run_id"]
        assert second["answer"] == f"The first value in the output is 3 ⟦run:{run_id}⟧."
        assert second["citations"] == [{"marker": f"⟦run:{run_id}⟧", "run_id": run_id,
                                        "figure": "3", "valid": True}]
        assert second["uncited"] == []

        # TR-05: the exact context and request payload are stored and served.
        got = rpc.call("turn.get", {"turn_id": cont["turn_id"]})
        kinds = [b["kind"] for b in got["context"]]
        assert kinds[:2] == ["system", "tools"] and "state" in kinds and "message" in kinds
        assert kinds.index("message") < kinds.index("tool_result")  # tool results follow
        assert all(b["tokens"] > 0 for b in got["context"])
        assert got["request_payload"]["model"] == "mock/ekara-mock"
        assert got["turn"]["actor"]["kind"] == "agent"
        stored = json.loads((tmp_path / ".ekara" / "turns" / f"{cont['turn_id']}.json").read_text())
        assert stored["status"] == "ok" and stored["requests"]

        threads = rpc.call("agent.threads", {"path": "nb.py"})
        assert len(threads) == 1 and threads[0]["title"] == "Summarize the orders"
        assert [t["kind"] for t in threads[0]["turns"]] == ["user", "continuation"]
        assert threads[0]["turns"][0]["proposals"][0]["status"] == "accepted"

        summary = rpc.call("usage.summary", {})
        assert summary["total_usd"] == 0.0 and len(summary["records"]) == 5
        assert summary["by_model"][0]["model"] == "mock/ekara-mock"
        assert summary["by_feature"][0]["feature"] == "chat"
        path = rpc.call("usage.export_csv")["path"]
        assert path.startswith(".ekara/exports/") and (tmp_path / path).read_text().count("\n") == 6

        with pytest.raises(RpcError) as e:
            rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"]})
        assert e.value.kind == "conflict"


def test_hello_proposal_reject_and_continue(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "empty.py"})
        sent = rpc.call("agent.send", {"path": "empty.py", "message": "hi"})
        _finished(rpc, sent["turn_id"])
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        assert prop["cells"][0]["source"] == 'print("hello from mock")'
        rpc.call("proposal.reject", {"proposal_id": prop["proposal_id"]})
        with pytest.raises(RpcError):
            rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"]})

        # A second proposal, accepted without running; then the user runs it and says continue.
        again = rpc.call("agent.send", {"path": "empty.py", "message": "try again",
                                        "thread_id": sent["thread_id"]})
        _finished(rpc, again["turn_id"])
        prop2 = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == again["turn_id"])
        acc = rpc.call("proposal.accept", {"proposal_id": prop2["proposal_id"], "run": False})
        assert "job_id" not in acc
        cid = acc["cells"][0]["id"]
        rpc.call("cell.run", {"path": "empty.py", "ids": [cid]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == cid)
        cont = rpc.call("agent.send", {"path": "empty.py", "message": "continue",
                                       "thread_id": sent["thread_id"]})
        done = _finished(rpc, cont["turn_id"])
        assert done["citations"][0]["run_id"] == fin["run"]["run_id"]
        assert done["citations"][0]["valid"] is True and done["citations"][0]["figure"] == ""
        assert len(rpc.call("agent.threads", {"path": "empty.py"})[0]["turns"]) == 3


def test_agent_errors_and_local_only(project):
    with Connected(project) as rpc:
        with pytest.raises(RpcError) as e:
            rpc.call("agent.send", {"path": "nb.py", "message": " "})
        assert e.value.code == -32602
        with pytest.raises(RpcError) as e:
            rpc.call("agent.send", {"path": "nb.py", "message": "x", "pins": ["c999999"]})
        assert e.value.code == -32602
        with pytest.raises(RpcError) as e:
            rpc.call("turn.get", {"turn_id": "t-nope"})
        assert e.value.kind == "not_found"
        with pytest.raises(RpcError) as e:
            rpc.call("agent.interrupt", {"turn_id": "t-nope"})
        assert e.value.kind == "not_found"

        rpc.call("settings.update", {"model": "anthropic/claude-opus-5-5"})
        with pytest.raises(RpcError) as e:
            rpc.call("agent.send", {"path": "nb.py", "message": "x"})
        assert e.value.kind == "no_key"
        assert rpc.call("agent.set_key", {"provider": "anthropic", "key": "sk-test-123"}) == {
            "configured": True}
        assert rpc.call("settings.get")["providers"]["anthropic"]["configured"] is True
        rpc.call("settings.update", {"local_only": True})
        with pytest.raises(RpcError) as e:
            rpc.call("agent.send", {"path": "nb.py", "message": "x"})
        assert e.value.kind == "local_only"
        # a local model is still allowed
        rpc.call("settings.update", {"model": "mock/ekara-mock"})
        ok = rpc.call("agent.send", {"path": "nb.py", "message": "x", "pins": ["c000001"]})
        done = _finished(rpc, ok["turn_id"])
        assert done["status"] == "ok"
        ctx = rpc.call("turn.get", {"turn_id": ok["turn_id"]})["context"]
        assert any(b["kind"] == "pin" and "orders" in b["text"] for b in ctx)


def test_daily_budget_blocks(project):
    project.settings.update({"budget": {"per_day_usd": 0.0}})
    with Connected(project) as rpc, pytest.raises(RpcError) as e:
        rpc.call("agent.send", {"path": "nb.py", "message": "x"})
    assert e.value.kind == "budget"


def test_cross_model_review(project, monkeypatch):
    # A slow runner's order, every time: the review is in before its turn has ended.
    from ekara_core.agent.manager import AgentManager
    finish = AgentManager._finish_turn
    monkeypatch.setattr(AgentManager, "_finish_turn",
                        lambda self, *a: (time.sleep(0.5), finish(self, *a))[1])
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "empty.py"})
        sent = rpc.call("agent.send", {"path": "empty.py", "message": "hi"})
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        rev = rpc.wait_for("review.finished", lambda p: p["proposal_id"] == prop["proposal_id"])
        assert rev["review"]["status"] == "unavailable"
        assert rev["review"]["reason"] == "no review_model is configured"
        assert rev["review"]["independent"] is False
        # The review can finish before its turn does (on a slow runner it did): the thread
        # takes a new message only once the turn is over.
        _finished(rpc, sent["turn_id"])

        rpc.call("settings.update", {"review_model": "mock/ekara-mock"})
        sent = rpc.call("agent.send", {"path": "empty.py", "message": "again",
                                       "thread_id": sent["thread_id"]})
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        rev = rpc.wait_for("review.finished", lambda p: p["proposal_id"] == prop["proposal_id"])
        r = rev["review"]
        assert r["status"] == "done" and r["verdict"] == "ok"
        assert r["reviewer_family"] == "mock" and r["author_family"] == "mock"
        assert r["independent"] is False  # same family: labelled, not hidden
        full = rpc.call("review.get", {"review_id": r["review_id"]})
        assert full["usage"]["feature"] == "review"
        _finished(rpc, sent["turn_id"])
        threads = rpc.call("agent.threads", {"path": "empty.py"})
        props = threads[0]["turns"][-1]["proposals"]
        assert props[0]["review"]["review_id"] == r["review_id"]
        with pytest.raises(RpcError) as e:
            rpc.call("review.get", {"review_id": "r-nope"})
        assert e.value.kind == "not_found"


def test_estimate(project):
    project.settings.update({"model": "anthropic/claude-opus-5-5"})
    with Connected(project) as rpc:
        est = rpc.call("agent.estimate", {"path": "nb.py", "message": "x" * 400, "pins": ["c000001"]})
        assert est["source"] == "estimate" and est["tokens"] > 100
        assert est["usd"] == pytest.approx(est["tokens"] * 4 / 1e6)
        assert est["blocks"][-1] == {"label": "Message", "kind": "message", "tokens": 100}


def test_no_duplicates_in_threads_or_runs(project):
    """T9 / DA-r2-02: every tool call and run is listed once, with unique ids."""
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        for message in ("first", "second"):
            sent = rpc.call("agent.send", {"path": "nb.py", "message": message})
            prop = rpc.wait_for("agent.proposal", lambda p, t=sent["turn_id"]: p["turn_id"] == t)
            _finished(rpc, sent["turn_id"])
            rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"], "run": True})
            cont = rpc.wait_for("agent.turn_started", lambda p, t=sent["turn_id"]: p["continuation_of"] == t)
            _finished(rpc, cont["turn_id"])
        rpc.call("notebook.run_all", {"path": "nb.py"})
        rpc.wait_for("cell.states", lambda p: "running" not in p["states"].values()
                     and "queued" not in p["states"].values())
        threads = rpc.call("agent.threads", {"path": "nb.py"})
        calls = [c["tool_call_id"] for th in threads for t in th["turns"] for c in t["tool_calls"]]
        assert len(calls) == len(set(calls)) == 6  # 2 per question, 1 per continuation
        turns = [t["turn_id"] for th in threads for t in th["turns"]]
        assert len(turns) == len(set(turns)) == 4
        runs = [r["run_id"] for r in rpc.call("runs.list", {})]
        assert len(runs) == len(set(runs))
