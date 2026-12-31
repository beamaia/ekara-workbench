"""Sections over RPC and agent plans (NB-13, NB-14, AG-09; design doc 15)."""

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
import pandas as pd
df = pd.DataFrame({"x": [1, 2, 3], "y": [2.0, 4.0, 6.0]})
df

# %% [markdown] id=h000001
# ## Prepare

# %% id=c000002
doubled = df * 2

# %% id=c000003
total = int(doubled.x.sum())
print(total)

# %% [markdown] id=h000002
# ## Fail here

# %% id=c000004
raise RuntimeError("stop")

# %% id=c000005
after_error = 1
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def _sec(view, sid):
    return next(s for s in view["sections"] if s["id"] == sid)


def test_section_rpc(project):
    with Connected(project) as rpc:
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert [s["id"] for s in view["sections"]] == ["preamble", "h000001", "h000002"]
        assert _sec(view, "h000001")["states"]["never_run"] == 2

        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        rpc.call("section.run", {"path": "nb.py", "section_id": "h000001"})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        st = rpc.wait_for("cell.states", lambda p: _sec(p, "h000001")["states"]["ok"] == 2)
        assert "sections" in st
        # stop on error (the default): c000005 does not run
        rpc.call("section.run", {"path": "nb.py", "section_id": "h000002"})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000004")
        assert fin["run"]["status"] == "error"
        rpc.call("section.run", {"path": "nb.py", "section_id": "h000002", "stop_on_error": False})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000005")

        # move a section to the top, and refuse moving it into itself
        with pytest.raises(RpcError) as e:
            rpc.call("section.move", {"path": "nb.py", "section_id": "h000002", "after": "c000004"})
        assert e.value.code == -32602
        rev = rpc.call("section.move", {"path": "nb.py", "section_id": "h000002", "after": None})["revision"]
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert [c["id"] for c in view["cells"]][:3] == ["h000002", "c000004", "c000005"]
        assert view["revision"] == rev

        # delete, then undo with insert_many (one revision)
        out = rpc.call("section.delete", {"path": "nb.py", "section_id": "h000001"})
        assert [c["id"] for c in out["deleted"]] == ["h000001", "c000002", "c000003"]
        back = rpc.call("cells.insert_many", {"path": "nb.py", "after": "c000001",
                                              "cells": [{"kind": c["kind"], "source": c["source"],
                                                         "meta": c["meta"]} for c in out["deleted"]]})
        assert back["revision"] == out["revision"] + 1 and len(back["cells"]) == 3
        with pytest.raises(RpcError) as e:
            rpc.call("section.delete", {"path": "nb.py", "section_id": "nope"})
        assert e.value.kind == "not_found"

        # templates insert as one section
        templates = rpc.call("templates.list")
        assert len(templates) == 6
        explore = next(t for t in templates if t["id"] == "explore")
        ins = rpc.call("cells.insert_many", {"path": "nb.py", "after": None, "cells": explore["cells"]})
        view = rpc.call("notebook.open", {"path": "nb.py"})
        sec = _sec(view, ins["cells"][0]["id"])
        assert sec["title"] == "Explore (EDA)" and len(sec["cell_ids"]) == len(explore["cells"])


def test_mock_plan_end_to_end(project):
    project.settings.update({"review_model": "mock/ekara-mock", "auto_run_accepted": True})
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "Make a plan to explore df"})
        plan = rpc.wait_for("agent.plan", lambda p: p["turn_id"] == sent["turn_id"])
        first = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
        assert first["answer"].startswith("I proposed a plan with three sections")
        assert [s["heading"] for s in plan["sections"]] == ["## Load and check", "## Explore",
                                                           "## Summarise"]
        assert [s["section_key"] for s in plan["sections"]] == ["s1", "s2", "s3"]
        assert plan["sections"][1]["cells"] == [{"kind": "python", "source": "df.describe()"}]
        assert plan["after"] == "c000005"
        rev = rpc.wait_for("review.finished", lambda p: p.get("plan_id") == plan["plan_id"])
        assert rev["review"]["status"] == "done"  # the plan is reviewed as one unit

        acc = rpc.call("plan.accept", {"plan_id": plan["plan_id"]})  # run from auto_run_accepted
        assert len(acc["cells"]) == 6 and acc["job_id"]
        upd = rpc.wait_for("proposal.updated", lambda p: p.get("plan_id") == plan["plan_id"])
        assert upd["status"] == "accepted" and upd["accepted_section_keys"] == ["s1", "s2", "s3"]
        view = rpc.call("notebook.open", {"path": "nb.py"})
        titles = [s["title"] for s in view["sections"]]
        assert titles[-3:] == ["Load and check", "Explore", "Summarise"]

        cont = rpc.wait_for("agent.turn_started", lambda p: p["kind"] == "continuation", timeout=60)
        done = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == cont["turn_id"], timeout=60)
        assert done["status"] == "ok" and len(done["citations"]) == 3
        assert all(c["valid"] for c in done["citations"]), done["citations"]
        assert done["answer"].startswith("Load and check: 3 ⟦run:")
        assert "Summarise: 3 ⟦run:" in done["answer"] and done["uncited"] == []

        threads = rpc.call("agent.threads", {"path": "nb.py"})
        plans = threads[0]["turns"][0]["plans"]
        assert plans[0]["plan_id"] == plan["plan_id"] and plans[0]["status"] == "accepted"
        assert plans[0]["review"]["review_id"] == rev["review"]["review_id"]


def test_plan_partial_accept_edits_and_stop_on_error(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "load, clean and model it"})
        plan = rpc.wait_for("agent.plan", lambda p: p["turn_id"] == sent["turn_id"])
        rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])

        # MLE-r5 minor 5: which names each section binds and reads from the others
        assert plan["sections"][0]["defines"] == ["df", "pd"] and plan["sections"][0]["uses"] == []
        assert plan["sections"][1]["uses"] == ["df"] and plan["sections"][2]["uses"] == ["df"]
        for bad in ({"section_keys": ["s9"]}, {"cell_indexes": {"s1": [5]}},
                    {"edits": {"s1": [{"index": 3, "source": "x"}]}}, {"edits": {"zz": []}}):
            with pytest.raises(RpcError) as e:
                rpc.call("plan.accept", {"plan_id": plan["plan_id"], **bad})
            assert e.value.code == -32602
        acc = rpc.call("plan.accept", {
            "plan_id": plan["plan_id"], "section_keys": ["s1", "s3"],
            "cell_indexes": {"s1": [0]},
            "edits": {"s1": [{"index": 0, "source": "raise ValueError('edited to fail')"}]},
            "run": True,
        })
        # s1 heading + its edited cell, s3 heading + its cell; s2 skipped
        assert [c["kind"] for c in acc["cells"]] == ["markdown", "python", "markdown", "python"]
        assert acc["cells"][1]["source"] == "raise ValueError('edited to fail')"
        assert acc["cells"][1]["meta"]["actor"] == "user (edited agent proposal)"
        assert acc["cells"][0]["source"] == "## Load and check"
        upd = rpc.wait_for("proposal.updated", lambda p: p.get("plan_id") == plan["plan_id"])
        assert upd["status"] == "partially_accepted" and upd["accepted_section_keys"] == ["s1", "s3"]
        assert upd["accepted_section_cells"] == {"s1": [c["id"] for c in acc["cells"][:2]],
                                                 "s3": [c["id"] for c in acc["cells"][2:]]}
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == acc["cells"][1]["id"])
        assert fin["run"]["status"] == "error"
        assert fin["run"]["actor"]["via"] == "edited agent proposal"
        cont = rpc.wait_for("agent.turn_started", lambda p: p["kind"] == "continuation", timeout=60)
        done = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == cont["turn_id"], timeout=60)
        # stop on error: the s3 cell never ran
        assert not [e for e in rpc.events("cell.started") if e["id"] == acc["cells"][3]["id"]]
        # CV-r5 minor 3, MLE-r5 minor 4, DA-r5 minor 1: the summary says what did not run
        assert "- Summarise: not run (1 cell; the run stopped at the error in Load and check)" \
            in cont["message"], cont["message"]
        assert "Not run: Summarise (1 cell), because the run stopped at the error in Load and check." \
            in done["answer"], done["answer"]
        # the reference to the failed run claims no number: valid, marked with its status
        assert done["citations"][0]["valid"] is True and done["citations"][0]["run_status"] == "error"
        assert done["uncited"] == []

        threads = rpc.call("agent.threads", {"path": "nb.py"})
        p = threads[0]["turns"][0]["plans"][0]
        assert p["status"] == "partially_accepted"
        assert p["edits"][0]["agent_source"] != p["edits"][0]["user_source"]
        with pytest.raises(RpcError) as e:
            rpc.call("plan.accept", {"plan_id": plan["plan_id"]})
        assert e.value.kind == "conflict"


def test_plan_reject_and_wrong_methods(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "outline the analysis"})
        plan = rpc.wait_for("agent.plan", lambda p: p["turn_id"] == sent["turn_id"])
        rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
        with pytest.raises(RpcError) as e:
            rpc.call("proposal.accept", {"proposal_id": plan["plan_id"]})
        assert e.value.kind == "conflict"
        assert rpc.call("plan.reject", {"plan_id": plan["plan_id"]}) == {}
        upd = rpc.wait_for("proposal.updated", lambda p: p.get("plan_id") == plan["plan_id"])
        assert upd["status"] == "rejected"
        with pytest.raises(RpcError) as e:
            rpc.call("plan.reject", {"plan_id": "plan-nope"})
        assert e.value.kind == "not_found"
        # a one-off request still gets propose_cells
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "describe it"})
        rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])


def test_delete_then_restore_is_exact(project, tmp_path):
    """CV-r5 M2, MLE-r5-03, DA-r5 M1: Undo of a section delete brings back the same cell
    ids, outputs and run states, and the saved .py has the same bytes."""
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        rpc.call("section.run", {"path": "nb.py", "section_id": "h000001"})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        rpc.call("notebook.save", {"path": "nb.py"})
        before_bytes = (tmp_path / "nb.py").read_bytes()
        before = rpc.call("notebook.open", {"path": "nb.py"})
        assert before["states"]["c000003"] == "ok" and before["outputs"]["c000003"]

        out = rpc.call("section.delete", {"path": "nb.py", "section_id": "h000001"})
        back = rpc.call("cells.restore", {"path": "nb.py", "after": "c000001", "cells": out["deleted"]})
        assert back["revision"] == out["revision"] + 1
        assert [c["id"] for c in back["cells"]] == ["h000001", "c000002", "c000003"]
        rpc.call("notebook.save", {"path": "nb.py"})
        after = rpc.call("notebook.open", {"path": "nb.py"})
        assert [c["id"] for c in after["cells"]] == [c["id"] for c in before["cells"]]
        for cid in ("c000002", "c000003"):
            assert after["states"][cid] == before["states"][cid] == "ok"
            assert after["outputs"][cid] == before["outputs"][cid]
            assert after["last_runs"][cid]["run_id"] == before["last_runs"][cid]["run_id"]
        assert _sec(after, "h000001")["states"] == _sec(before, "h000001")["states"]
        assert (tmp_path / "nb.py").read_bytes() == before_bytes

        # one deleted cell comes back the same way (single-cell Undo)
        rpc.call("cell.delete", {"path": "nb.py", "id": "c000003"})
        cell = next(c for c in before["cells"] if c["id"] == "c000003")
        rpc.call("cells.restore", {"path": "nb.py", "after": "c000002", "cells": [cell]})
        again = rpc.call("notebook.open", {"path": "nb.py"})
        assert again["states"]["c000003"] == "ok" and again["outputs"]["c000003"] == before["outputs"]["c000003"]

        # an id that exists is refused; nothing is inserted
        with pytest.raises(RpcError) as e:
            rpc.call("cells.restore", {"path": "nb.py", "after": None, "cells": [cell]})
        assert e.value.kind == "conflict"
        assert len(rpc.call("notebook.open", {"path": "nb.py"})["cells"]) == len(before["cells"])


LOADED = """# %% id=c000001
import pandas as pd
df = pd.DataFrame({"x": range(60), "y": [i * 0.5 for i in range(60)]})
df.head(20)

# %% id=c000002
other = 1
"""


def test_plan_reuses_the_loaded_dataframe(tmp_path):
    """CV-r5 M3, MLE-r5-04: notebook_read lists the frames in the kernel, not only the
    displayed and named ones, and the mock plan uses the loaded df, never a toy one."""
    (tmp_path / "nb.py").write_text(LOADED)
    svc = ProjectService(tmp_path, start_watcher=False)
    svc.settings.update({"auto_run_accepted": True})
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "nb.py"})
            rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
            sent = rpc.call("agent.send", {"path": "nb.py",
                                           "message": "plan: load, explore and report on this dataset"})
            plan = rpc.wait_for("agent.plan", lambda p: p["turn_id"] == sent["turn_id"])
            rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
            read = next(e for e in rpc.events("agent.tool_call")
                        if e["turn_id"] == sent["turn_id"] and e["name"] == "notebook_read"
                        and e["status"] == "done")
            assert "1 DataFrame" in read["result_summary"], read
            sources = [c["source"] for s in plan["sections"] for c in s["cells"]]
            assert not any("pd.DataFrame(" in s for s in sources), sources
            assert sources[0] == "df.info()" and plan["title"] == "A first pass over df"

            rpc.call("plan.accept", {"plan_id": plan["plan_id"]})
            cont = rpc.wait_for("agent.turn_started", lambda p: p["kind"] == "continuation", timeout=60)
            done = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == cont["turn_id"], timeout=60)
            assert "Summarise: 60 ⟦run:" in done["answer"], done["answer"]
    finally:
        svc.close()


def test_notebook_read_lists_kernel_frames(tmp_path):
    (tmp_path / "nb.py").write_text(LOADED)
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "nb.py"})
            rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        mgr = svc.agent
        turn = {"notebook": "nb.py"}
        out = mgr._tool_notebook_read(turn, None, {})
        frames = {f["name"]: f for f in out["dataframes"]}
        assert frames["df"]["shape"] == [60, 2] and frames["df"]["in_kernel"] is True
        assert frames["df"]["columns"] == ["x", "y"] and frames["df"]["cell_id"] == "c000001"
        assert out["_summary"] == "2 cells, 1 DataFrame"
    finally:
        svc.close()
