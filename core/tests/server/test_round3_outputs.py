"""T2: images never cost text; T6: output flushed before a crash survives."""

import base64

import pytest
from ekara_core import kernel as kmod
from ekara_core.kernel import IMAGE_REF_MIME, _Collector
from ekara_core.project.service import ProjectService

from .rpcclient import Connected

pytestmark = pytest.mark.kernel

GALLERY = """# %% id=c000001
import numpy as np
from PIL import Image
from IPython.display import display
rng = np.random.default_rng(0)
for k in range(200):
    display(Image.fromarray(rng.integers(0, 255, (256, 256, 3), dtype="uint8")))
print("done")

# %% id=c000002
import sys, os
print("before")
sys.stdout.flush()
os._exit(1)

# %% id=c000003
from PIL import Image
from IPython.display import display
for k in range(30):
    display(Image.new("RGB", (16, 16), (k * 8, 0, 0)))
print("small done")
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(GALLERY)
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def test_gallery_of_200_photos_and_the_final_print_survive(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000001", timeout=120)
        outs = fin["outputs"]
        refs = [o for o in outs if IMAGE_REF_MIME in o.get("data", {})]
        assert len(refs) == 200
        assert outs[-1] == {"output_type": "stream", "name": "stdout", "text": "done\n"}
        assert "truncated" not in fin["run"]
        media = tmp_path / ".ekara" / "runs" / fin["run"]["run_id"] / "media"
        assert len(list(media.iterdir())) == 200

        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})
        small = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        inline = [o for o in small["outputs"] if "image/png" in o.get("data", {})]
        assert len(inline) == 30 and small["outputs"][-1]["text"] == "small done\n"


def test_output_flushed_before_os_exit_is_kept(project):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})  # not the first cell
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000002"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000002")
        assert fin["run"]["status"] == "died"
        assert {"output_type": "stream", "name": "stdout", "text": "before\n"} in fin["outputs"]
        assert fin["outputs"][-1]["ename"] == "KernelDied"
        assert "may be missing" in fin["outputs"][-1]["evalue"]


def _img_msg(n_bytes):
    data = base64.b64encode(b"\x89PNG" + b"0" * n_bytes).decode()
    return {"header": {"msg_type": "display_data"}, "parent_header": {},
            "content": {"data": {"image/png": data, "text/plain": "<img>"}, "metadata": {}}}


def _stream(text):
    return {"header": {"msg_type": "stream"}, "parent_header": {},
            "content": {"name": "stdout", "text": text}}


def test_image_cap_has_one_marker_and_text_survives(monkeypatch):
    monkeypatch.setattr(kmod, "IMAGE_MAX_COUNT", 5)
    c = _Collector(1000)  # a tiny text budget: images must not use it
    for _ in range(8):
        c.add(_img_msg(2000))
    c.add(_stream("still here\n"))
    c.finish()
    images = [o for o in c.outputs if "image/png" in o.get("data", {})]
    markers = [o for o in c.outputs if o.get("text", "").startswith("[ekara] 3 more image(s)")]
    assert len(images) == 5 and len(markers) == 1
    assert c.outputs[-1]["text"] == "still here\n" and c.truncated


def test_kernel_death_is_announced_once(project):
    """Round 5 (DES-r1-12): one kernel.status "dead" and one died run per death."""
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        for death in (1, 2):
            rpc.call("cell.run", {"path": "nb.py", "ids": ["c000002"]})
            rpc.wait_for("cell.finished", lambda p, n=death: p["id"] == "c000002"
                         and sum(e["id"] == "c000002" for e in rpc.events("cell.finished")) == n)
            # the next run restarts the kernel; it must not announce the death again
            rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})
            rpc.wait_for("cell.finished", lambda p, n=death: p["id"] == "c000003"
                         and sum(e["id"] == "c000003" for e in rpc.events("cell.finished")) == n + 1)
        statuses = [e["status"] for e in rpc.events("kernel.status")]
        assert statuses.count("dead") == 2, statuses
        died = [e for e in rpc.events("cell.finished") if e["run"]["status"] == "died"]
        assert len(died) == 2
