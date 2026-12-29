"""Round 2: data.slice (MLE-r1-01, DA-r1-04), profile record/cache (UI ask 1),
cell.update meta (DA-r1-06), proposal edits (UI asks 4, 5)."""

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
import numpy as np, pandas as pd
rng = np.random.default_rng(1)
df = pd.DataFrame({"f0": rng.normal(size=2000), "city": rng.choice(["Paris", "Lyon", "Nice"], 2000)})
df.loc[5, "f0"] = -9.5
df.loc[1999, "f0"] = 8.25
df.loc[7, "city"] = None
df

# %% [sql] id=c000002
# SELECT 1 AS one
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def _run(rpc, cid="c000001"):
    rpc.call("cell.run", {"path": "nb.py", "ids": [cid]})
    return rpc.wait_for("cell.finished", lambda p: p["id"] == cid)


def test_slice_full_frame_then_sample(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        _run(rpc)
        asc = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 3,
                                      "sort": [{"col": "f0", "desc": False}]})
        assert asc["source"] == "kernel" and asc["total_rows"] == 2000
        assert asc["rows"][0][0] == -9.5  # row 5: beyond the 500-row sample would not matter
        assert asc["index"][0] == 5 and asc["index_name"] is None  # T3: original labels
        desc = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 2,
                                       "sort": [{"col": "f0", "desc": True}]})
        assert desc["rows"][0][0] == 8.25  # row 1999 is outside the stored sample
        assert desc["index"][0] == 1999
        flt = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 10,
                                      "filter": [{"col": "city", "op": "contains", "value": "par"},
                                                 {"col": "f0", "op": "gt", "value": 0}]})
        assert flt["filtered_rows"] > 100 and all(r[1] == "Paris" and r[0] > 0 for r in flt["rows"])
        nulls = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 5,
                                        "filter": [{"col": "city", "op": "isnull"}]})
        assert nulls["filtered_rows"] == 1
        page = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 1995, "limit": 10})
        assert len(page["rows"]) == 5 and page["offset"] == 1995
        with pytest.raises(RpcError) as e:
            rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 5,
                                    "sort": [{"col": "nope"}]})
        assert e.value.code == -32602
        with pytest.raises(RpcError) as e:
            rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 5,
                                    "filter": [{"col": "f0", "op": "like"}]})
        assert e.value.code == -32602

        # reassigned variable -> stored sample, labelled
        cell = rpc.call("cell.insert", {"path": "nb.py", "after": "c000001", "kind": "python",
                                        "source": "df = df.head(3)"})["cell"]
        _run(rpc, cell["id"])
        s = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 3,
                                    "sort": [{"col": "f0", "desc": True}]})
        assert s["source"] == "output_sample" and s["reason"] == "variable reassigned or gone"
        assert s["total_rows"] == 2000 and s["sample_rows"] == 500 and s["filtered_rows"] == 500
        assert len(s["index"]) == 3 and all(isinstance(i, int) and 0 <= i < 500 for i in s["index"])

        rpc.call("kernel.restart", {"path": "nb.py"})
        s = rpc.call("data.slice", {"path": "nb.py", "cell_id": "c000001", "offset": 0, "limit": 3})
        assert s["source"] == "output_sample" and s["reason"] == "kernel restarted"


def test_profile_record_and_cache(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        _run(rpc)
        p1 = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001"})
        assert "run_id" not in p1 and p1["source"] == "kernel" and p1["rows"] == 2000
        p2 = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001"})
        assert p2 == p1
        assert not [r for r in rpc.call("runs.list", {}) if r.get("kind") == "profile"]
        rec = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001", "record": True})
        assert rpc.call("run.get", {"run_id": rec["run_id"]})["run"]["kind"] == "profile"


def test_cell_meta_update(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.update", {"path": "nb.py", "id": "c000002", "meta": {"as": "ones"}})
        rpc.call("notebook.save", {"path": "nb.py"})
        assert "# %% [sql] id=c000002 as=ones" in (tmp_path / "nb.py").read_text()
        fin = _run(rpc, "c000002")
        tables = [o["data"]["application/vnd.ekara.table+json"] for o in fin["outputs"]
                  if "application/vnd.ekara.table+json" in o.get("data", {})]
        assert tables[0]["name"] == "ones"
        rpc.call("cell.update", {"path": "nb.py", "id": "c000002", "meta": {"as": None}})
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert view["cells"][1]["meta"] == {}
        for bad in ({"as": "not valid"}, {"id": "c123456"}, {"as": 3}, {"bad key": "x"}):
            with pytest.raises(RpcError) as e:
                rpc.call("cell.update", {"path": "nb.py", "id": "c000002", "meta": bad})
            assert e.value.code == -32602


def test_accept_with_edits(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        sent = rpc.call("agent.send", {"path": "nb.py", "message": "hi"})
        prop = rpc.wait_for("agent.proposal", lambda p: p["turn_id"] == sent["turn_id"])
        rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
        with pytest.raises(RpcError):
            rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"],
                                         "edits": [{"index": 3, "source": "x"}]})
        acc = rpc.call("proposal.accept", {"proposal_id": prop["proposal_id"], "run": True,
                                           "edits": [{"index": 0, "source": "print('edited by me')"}]})
        cell = acc["cells"][0]
        assert cell["source"] == "print('edited by me')"
        assert cell["meta"] == {"actor": "user (edited agent proposal)", "agent": "mock/ekara-mock"}
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == cell["id"])
        assert fin["run"]["actor"] == {"kind": "user", "via": "edited agent proposal",
                                       "provider": "mock", "model": "ekara-mock"}
        cont = rpc.wait_for("agent.turn_started", lambda p: p["kind"] == "continuation")
        rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == cont["turn_id"])
        props = rpc.call("agent.threads", {"path": "nb.py"})[0]["turns"][0]["proposals"]
        assert props[0]["accepted_cell_ids"] == [cell["id"]]
        assert props[0]["edits"] == [{"index": 0, "cell_id": cell["id"],
                                      "agent_source": 'print("hello from mock")',
                                      "user_source": "print('edited by me')"}]


def test_slice_keeps_named_index(tmp_path):
    (tmp_path / "n.py").write_text(
        "# %% id=c0000b1\nimport pandas as pd\n"
        "s = pd.DataFrame({'v': range(600)}, index=pd.Index([f'id{i}' for i in range(600)], name='sample'))\n"
        "s\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "n.py"})
            rpc.call("cell.run", {"path": "n.py", "ids": ["c0000b1"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000b1")
            r = rpc.call("data.slice", {"path": "n.py", "cell_id": "c0000b1", "offset": 0, "limit": 2,
                                        "sort": [{"col": "v", "desc": True}]})
            assert r["source"] == "kernel" and r["index"] == ["id599", "id598"]
            assert r["index_name"] == "sample" and r["rows"][0] == ["id599", 599]
            rpc.call("kernel.restart", {"path": "n.py"})
            r = rpc.call("data.slice", {"path": "n.py", "cell_id": "c0000b1", "offset": 0, "limit": 2,
                                        "sort": [{"col": "v", "desc": True}]})
            assert r["source"] == "output_sample" and r["index"] == ["id499", "id498"]
            assert r["index_name"] == "sample"
    finally:
        svc.close()


def test_profile_waits_for_busy_kernel_and_is_honest(tmp_path):
    """T4 / DA-r2-01: a profile asked for during Run all uses the live frame."""
    (tmp_path / "p.py").write_text(
        "# %% id=c0000c1\nimport pandas as pd\n"
        "orders = pd.DataFrame({'amount': [float(i) for i in range(2000)]})\norders\n\n"
        "# %% id=c0000c2\nimport time\ntime.sleep(1.5)\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "p.py"})
            rpc.call("notebook.run_all", {"path": "p.py"})
            rpc.wait_for("cell.started", lambda p: p["id"] == "c0000c2")
            first = rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000c1")["run"]["run_id"]
            prof = rpc.call("data.profile", {"path": "p.py", "cell_id": "c0000c1", "column": "amount"})
            assert prof["source"] == "kernel" and prof["rows"] == 2000
            assert prof["columns"][0]["max"] == 1999.0 and prof["columns"][0]["distinct"] == 2000
            # reassigned elsewhere: the stored sample, labelled, and not cached
            cell = rpc.call("cell.insert", {"path": "p.py", "after": "c0000c2", "kind": "python",
                                            "source": "orders = orders.head(3)"})["cell"]
            rpc.call("cell.run", {"path": "p.py", "ids": [cell["id"]]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == cell["id"])
            samp = rpc.call("data.profile", {"path": "p.py", "cell_id": "c0000c1", "column": "amount"})
            assert samp["source"] == "kernel"  # cached full-frame result of that run
            svc.invalidate_profiles("p.py", "c0000c1")
            samp = rpc.call("data.profile", {"path": "p.py", "cell_id": "c0000c1"})
            assert samp["source"] == "output_sample" and samp["total_rows"] == 2000
            # re-running the cell invalidates and the live frame is used again
            rpc.call("cell.run", {"path": "p.py", "ids": ["c0000c1"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000c1"
                         and p["run"]["run_id"] != first)
            live = rpc.call("data.profile", {"path": "p.py", "cell_id": "c0000c1"})
            assert live["source"] == "kernel" and live["rows"] == 2000
    finally:
        svc.close()
