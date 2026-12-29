import json
import time

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
import time
a = 1

# %% id=c000002
b = a + 1
print(b)

# %% id=c000003
raise ValueError("boom")

# %% id=c000004
c = b * 10
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path)
    yield svc
    svc.close()


def test_run_all_stops_on_error_and_records_runs(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("notebook.run_all", {"path": "nb.py"})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        assert fin["run"]["status"] == "error" and fin["run"]["error_name"] == "ValueError"
        states = rpc.wait_for(
            "cell.states", lambda p: p["states"].get("c000004") == "never_run"
            and p["states"].get("c000003") == "error"
        )["states"]
        assert states["c000001"] == "ok" and states["c000002"] == "ok"
        assert not [e for e in rpc.events("cell.started") if e["id"] == "c000004"]

        runs = rpc.call("runs.list", {"path": "nb.py"})
        assert [r["cell_id"] for r in runs] == ["c000003", "c000002", "c000001"]
        assert rpc.call("runs.list", {"cell_id": "c000002"})[0]["status"] == "ok"
        assert len(rpc.call("runs.list", {"limit": 1})) == 1

        got = rpc.call("run.get", {"run_id": runs[1]["run_id"]})
        assert got["code"].startswith("b = a + 1")
        assert got["outputs"][0]["text"] == "2\n"
        assert got["run"]["actor"] == {"kind": "user"}
        run_dir = tmp_path / ".ekara" / "runs" / runs[1]["run_id"]
        assert json.loads((run_dir / "outputs.json").read_text())[0]["text"] == "2\n"
        assert (run_dir / "code.py").read_text().startswith("b = a + 1")
        with pytest.raises(RpcError) as e:
            rpc.call("run.get", {"run_id": "deadbeefdeadbeef"})
        assert e.value.kind == "not_found"


def test_interrupt_and_restart(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        ins = rpc.call(
            "cell.insert",
            {"path": "nb.py", "after": "c000001", "kind": "python", "source": "time.sleep(30)"},
        )["cell"]
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        rpc.call("cell.run", {"path": "nb.py", "ids": [ins["id"]]})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000002"]})  # queued behind
        rpc.wait_for("cell.started", lambda p: p["id"] == ins["id"])
        t0 = time.monotonic()
        rpc.call("kernel.interrupt", {"path": "nb.py"})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == ins["id"])
        assert fin["run"]["status"] == "interrupted", fin
        assert time.monotonic() - t0 < 10
        # the queued job was dropped, not run
        time.sleep(0.3)
        assert not [e for e in rpc.events("cell.started") if e["id"] == "c000002"]
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert view["states"]["c000002"] == "never_run"
        assert view["states"]["c000001"] == "ok"

        rpc.call("kernel.restart", {"path": "nb.py"})
        statuses = [e["status"] for e in rpc.events("kernel.status")]
        assert "starting" in statuses and statuses[-1] == "idle"
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert set(view["states"].values()) == {"never_run"}
        # outputs of earlier runs are still shown
        assert ins["id"] in view["last_runs"]


def test_stale_after_edit_and_autosave(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001", "c000002"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000002")
        rpc.call("cell.update", {"path": "nb.py", "id": "c000001", "source": "a = 5"})
        st = rpc.wait_for("cell.states", lambda p: p["states"].get("c000001") == "stale")
        assert st["states"]["c000002"] == "stale"
        deadline = time.monotonic() + 5
        while "a = 5" not in (tmp_path / "nb.py").read_text():
            assert time.monotonic() < deadline, "autosave did not happen"
            time.sleep(0.1)
        assert not list(tmp_path.glob(".nb.py.*.tmp"))


def test_sql_cell_runs(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        cell = rpc.call(
            "cell.insert",
            {"path": "nb.py", "after": None, "kind": "sql", "source": "SELECT 41 + 1 AS answer"},
        )["cell"]
        rpc.call("cell.run", {"path": "nb.py", "ids": [cell["id"]]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == cell["id"])
        assert fin["run"]["status"] == "ok"
        got = rpc.call("run.get", {"run_id": fin["run"]["run_id"]})
        assert "duckdb" in got["code"] and got["source"] == "SELECT 41 + 1 AS answer"


def test_run_all_skips_empty_cells(tmp_path):
    (tmp_path / "e.py").write_text("# %% id=c0000e1\nx = 1\n\n# %% id=c0000e2\n\n# %% id=c0000e3\ny = x\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "e.py"})
            rpc.call("notebook.run_all", {"path": "e.py"})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000e3")
            assert [e["id"] for e in rpc.events("cell.started")] == ["c0000e1", "c0000e3"]
    finally:
        svc.close()
