"""Round 2: large images (CV-r1-01), legible interrupt and death (MLE-r1-03),
uses-before-definition warnings (DA-r1-03)."""

import time

import pytest
from ekara_core.project.service import ProjectService
from ekara_core.server.app import create_app
from starlette.testclient import TestClient

from .rpcclient import TOKEN, Connected

pytestmark = pytest.mark.kernel

REF = "application/vnd.ekara.image-ref+json"

NB = """# %% id=c000001
import numpy as np
from PIL import Image
from IPython.display import display
rng = np.random.default_rng(0)
display(Image.fromarray(rng.integers(0, 255, (1024, 1024, 3), dtype="uint8")))
print("after the big image")
display(Image.fromarray(rng.integers(0, 255, (16, 16, 3), dtype="uint8")))

# %% id=c000002
import os, time
print("about to die", flush=True)
time.sleep(0.3)  # under pytest's fd capture ipykernel needs a moment to publish
os._exit(1)

# %% id=c000003
import time
time.sleep(30)

# %% id=c000004
x = 1
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def test_large_image_becomes_reference_and_nothing_is_lost(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001")
        outs = fin["outputs"]
        assert fin["run"]["status"] == "ok" and "truncated" not in fin["run"]
        ref = outs[0]["data"][REF]
        run_id = fin["run"]["run_id"]
        assert ref["url"] == f"/media/{run_id}/1.png" and ref["mime"] == "image/png"
        assert (ref["width"], ref["height"]) == (1024, 1024) and ref["bytes"] > 3_000_000
        assert outs[1]["text"] == "after the big image\n"
        assert "image/png" in outs[2]["data"]  # small images stay inline
        assert (tmp_path / ".ekara" / "runs" / run_id / "media" / "1.png").stat().st_size == ref["bytes"]
        streamed = [e["output"] for e in rpc.events("cell.output") if e["id"] == "c000001"]
        assert REF in streamed[0]["data"]  # the stream never carries the 3 MB image
        # served with the token only
    with TestClient(create_app(project, TOKEN)) as client:
        assert client.get(f"{ref['url']}?token={TOKEN}").content[:8] == b"\x89PNG\r\n\x1a\n"
        assert client.get(f"{ref['url']}?token=nope").status_code == 403
        assert client.get(f"/media/{run_id}/../../x.png?token={TOKEN}").status_code == 404


def test_budget_truncation_is_flagged(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        cell = rpc.call("cell.insert", {"path": "nb.py", "after": None, "kind": "python",
                                        "source": "for i in range(30000): print('line', i, 'x' * 40)\n"
                                                  "print('the end')"})["cell"]
        rpc.call("cell.run", {"path": "nb.py", "ids": [cell["id"]]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == cell["id"])
        assert fin["run"]["truncated"] is True
        assert fin["outputs"][-1]["text"].startswith("[ekara] output truncated after")
        assert "were not kept" in fin["outputs"][-1]["text"]
        assert rpc.call("runs.list", {"cell_id": cell["id"]})[0]["truncated"] is True


def test_kernel_death_is_legible(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000004"]})
        first = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000004")["run"]["run_id"]
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000002"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000002")
        assert fin["run"]["status"] == "died" and fin["run"]["error_name"] == "KernelDied"
        last = fin["outputs"][-1]
        assert last["ename"] == "KernelDied" and "All variables are lost" in last["evalue"]
        assert any(o.get("text") == "about to die\n" for o in fin["outputs"]), fin["outputs"]
        rpc.wait_for("kernel.status", lambda p: p["status"] == "dead")
        # MLE-r2-04: once the kernel is dead, the other cells' variables are gone too.
        rpc.wait_for("cell.states", lambda p: p["states"].get("c000002") == "dead"
                     and p["states"].get("c000004") == "never_run")
        # The next run restarts the kernel visibly: dead -> starting -> idle.
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000004"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000004"
                     and p["run"]["status"] == "ok" and p["run"]["run_id"] != first)
        ks = [n for n in rpc.notifications if n["method"] == "kernel.status"]
        dead_at = next(i for i, n in enumerate(ks) if n["params"]["status"] == "dead")
        assert any(n["params"]["status"] == "starting" for n in ks[dead_at:])
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert view["states"]["c000002"] == "dead"  # until it runs again or a manual restart
        rpc.call("kernel.restart", {"path": "nb.py"})
        assert rpc.call("notebook.open", {"path": "nb.py"})["states"]["c000002"] == "never_run"


def test_interrupt_state_and_output(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})
        rpc.wait_for("cell.started", lambda p: p["id"] == "c000003")
        time.sleep(0.3)
        rpc.call("kernel.interrupt", {"path": "nb.py"})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        assert fin["run"]["status"] == "interrupted"
        assert fin["outputs"][-1]["ename"] == "Interrupted"
        assert sum(o.get("output_type") == "error" for o in fin["outputs"]) == 1
        rpc.wait_for("cell.states", lambda p: p["states"].get("c000003") == "interrupted")


def test_uses_before_definition_warning_and_stale(tmp_path):
    (tmp_path / "w.py").write_text(
        "# %% id=c0000a1\nbase = 1\n\n"
        "# %% id=c0000a2\nprint(later)\n\n"
        "# %% id=c0000a3\nlater = base + 1\n"
    )
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            view = rpc.call("notebook.open", {"path": "w.py"})
            assert view["warnings"] == {
                "c0000a2": ["uses 'later', which is defined below in cell c0000a3 (cell 3)"]}
            rpc.call("cell.run", {"path": "w.py", "ids": ["c0000a1", "c0000a3"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000a3")
            rpc.call("cell.run", {"path": "w.py", "ids": ["c0000a2"]})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000a2")
            assert rpc.call("notebook.open", {"path": "w.py"})["states"]["c0000a2"] == "ok"
            rpc.call("cell.run", {"path": "w.py", "ids": ["c0000a3"]})
            st = rpc.wait_for("cell.states", lambda p: p["states"].get("c0000a2") == "stale"
                              and p["states"].get("c0000a3") == "ok")
            assert st["warnings"]["c0000a2"]
    finally:
        svc.close()
