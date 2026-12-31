"""Round 2 file activity: attribution under Run all (MLE-r1-02), collapsed activity
(CV-r1-04), export visible (DA-r1-12), preview shape (UI ask 2)."""

import time

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
import time, pathlib
pathlib.Path("out").mkdir(exist_ok=True)
time.sleep(0.05)
pathlib.Path("out/a.bin").write_bytes(b"a" * 1000)

# %% id=c000002
time.sleep(0.05)
pathlib.Path("out/b.bin").write_bytes(b"b" * 1000)

# %% id=c000003
pathlib.Path("out/c.bin").write_bytes(b"c" * 1000)
for epoch in range(5):
    pathlib.Path("out/metrics.json").write_text('{"epoch": %d}' % epoch)
    time.sleep(0.01)
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path)
    assert svc.files.ready.wait(10)
    time.sleep(0.2)
    yield svc
    svc.close()


def _settle(rpc, pred, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        evs = rpc.call("files.list", {"limit": 200})
        if pred(evs):
            return evs
        time.sleep(0.2)
    raise AssertionError(f"file events did not settle: {evs}")


def test_run_all_attribution_and_collapse(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("notebook.run_all", {"path": "nb.py"})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        runs = {e["id"]: e["run"]["run_id"] for e in rpc.events("cell.finished")}
        evs = _settle(rpc, lambda evs: {"out/a.bin", "out/b.bin", "out/c.bin", "out/metrics.json"}
                      <= {e["path"] for e in evs})
        by_path = {}
        for e in evs:
            by_path.setdefault(e["path"], e)
        assert by_path["out/a.bin"]["run_id"] == runs["c000001"]
        assert by_path["out/b.bin"]["run_id"] == runs["c000002"]
        assert by_path["out/c.bin"]["run_id"] == runs["c000003"]
        assert all(not e.get("overlap") for e in evs)
        metrics = [e for e in evs if e["path"] == "out/metrics.json"]
        assert len(metrics) == 1 and metrics[0]["run_id"] == runs["c000003"]
        assert metrics[0].get("count", 1) >= 1
        collapsed = rpc.call("files.list", {"collapse": True})
        assert len([e for e in collapsed if e["path"] == "out/metrics.json"]) == 1
        assert all("count" in e and "first_ts" in e for e in collapsed)
        # A restart keeps the merged event (last line per id wins).
        reloaded = project.files.__class__(project, start=False).events()
        assert len([e for e in reloaded if e["path"] == "out/metrics.json"]) == 1


def test_repeated_modifications_merge(project, tmp_path):
    files = project.files
    p = tmp_path / "m.txt"
    p.write_text("0")
    files._remember(p)
    files.open_window("a" * 32, {"kind": "user"})
    e1 = files._record({"op": "modify", "path": "m.txt", "abs_path": str(p), "run_id": "a" * 32,
                        "actor": {"kind": "user"}})
    e2 = files._record({"op": "modify", "path": "m.txt", "abs_path": str(p), "run_id": "a" * 32,
                        "actor": {"kind": "user"}, "size": 5})
    assert e2["file_event_id"] == e1["file_event_id"] and e2["count"] == 2 and e2["size"] == 5
    e3 = files._record({"op": "modify", "path": "m.txt", "abs_path": str(p), "run_id": "b" * 32,
                        "actor": {"kind": "user"}})
    assert e3["file_event_id"] != e1["file_event_id"]
    assert files._ignored(str(tmp_path / ".ekara/scratch/s1/ipykernel_123/abc.py"))
    assert not files._ignored(str(tmp_path / ".ekara/scratch/s1/tmp_eval.csv"))


def test_export_is_visible_and_preview_shape(project, tmp_path):
    (tmp_path / "big.csv").write_text("x,y\n" + "".join(f"{i},{i * 2}\n" for i in range(250)))
    with Connected(project) as rpc:
        path = rpc.call("usage.export_csv")["path"]
        assert any(e["path"] == path and e["op"] == "create" for e in rpc.call("files.list", {}))
        prev = rpc.call("files.preview", {"path": "big.csv"})
        assert prev["table"]["shape"] == [250, 2] and prev["table"]["truncated"] is True
        assert len(prev["table"]["rows"]) == 100


STREAM_NB = """# %% id=c0000d1
import os, time
with open("big.bin", "wb") as f:
    for k in range(10):
        f.write(os.urandom(300_000))
        f.flush()
        time.sleep(0.03)
with open("small.txt", "w") as f:
    f.write("x" * 100)
"""


def test_one_event_per_write_with_final_size(tmp_path):
    """T5 / CV-r2-03: one event per path per run, final size re-sent when the run ends."""
    (tmp_path / "s.py").write_text(STREAM_NB)
    svc = ProjectService(tmp_path)
    assert svc.files.ready.wait(10)
    time.sleep(0.2)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "s.py"})
            rpc.call("cell.run", {"path": "s.py", "ids": ["c0000d1"]})
            run_id = rpc.wait_for("cell.finished", lambda p: p["id"] == "c0000d1")["run"]["run_id"]
            final = rpc.wait_for("file.changed", lambda p: p.get("final")
                                 and p["event"]["path"] == "big.bin", timeout=10)["event"]
            assert final["size"] == 3_000_000 and final["run_id"] == run_id
            assert final["op"] == "create" and final["first_op"] == "create"
            evs = rpc.call("files.list", {})
            big = [e for e in evs if e["path"] == "big.bin"]
            assert len(big) == 1 and big[0]["size"] == 3_000_000
            assert big[0]["sha256"] == final["sha256"]
            small = [e for e in evs if e["path"] == "small.txt"]
            assert len(small) == 1 and small[0]["op"] == "create" and small[0]["size"] == 100
            collapsed = rpc.call("files.list", {"collapse": True})
            assert next(e for e in collapsed if e["path"] == "big.bin")["first_op"] == "create"
    finally:
        svc.close()


def test_scratch_cleanup(tmp_path):
    scratch = tmp_path / ".ekara" / "scratch"
    (scratch / "old1" / "ipykernel_123").mkdir(parents=True)
    (scratch / "old1" / "ipykernel_123" / "abc.py").write_text("x")
    (scratch / "old2").mkdir()
    (scratch / "keep").mkdir()
    (scratch / "keep" / "user.csv").write_text("a,b")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        assert sorted(p.name for p in scratch.iterdir()) == ["keep"]
        assert [s["session"] for s in svc.files.scratch()] == ["keep"]
    finally:
        svc.close()


def test_collapsed_listing_has_current_sizes(tmp_path):
    """CV-r5 minor 4, MLE-r5 minor 3: the Files panel showed the size at creation (a new
    notebook stayed "16 B"). The collapsed listing carries each file's size now."""
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.create", {"path": "kb.py"})
            rpc.call("cell.insert", {"path": "kb.py", "kind": "python", "source": "x = 1\n" * 40})
            rpc.call("notebook.save", {"path": "kb.py"})
            listed = {e["path"]: e for e in rpc.call("files.list", {"collapse": True})}
        on_disk = (tmp_path / "kb.py").stat().st_size
        assert on_disk > 100
        assert listed["kb.py"]["current_size"] == on_disk
    finally:
        svc.close()
