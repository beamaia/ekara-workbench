import time

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
a = 1

# %% id=c000002
b = 2

# %% id=c000003
with open("out/result.csv", "w") as f:
    f.write("x,y\\n1,2\\n3,4\\n")

# %% id=c000004
import tempfile, os
fd, tmp = tempfile.mkstemp(suffix=".txt")
os.write(fd, b"scratch data")
os.close(fd)
print(tmp)
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    (tmp_path / "out").mkdir()
    svc = ProjectService(tmp_path)
    assert svc.files.ready.wait(10)
    time.sleep(0.2)
    yield svc
    svc.close()


def _wait_event(rpc, pred, timeout=10):
    return rpc.wait_for("file.changed", lambda p: pred(p["event"]), timeout)["event"]


def test_cell_write_is_attributed_to_run(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000003"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        ev = _wait_event(rpc, lambda e: e["path"] == "out/result.csv")
        assert ev["op"] == "create"
        assert ev["run_id"] == fin["run"]["run_id"]
        assert ev["actor"] == {"kind": "user"}
        assert ev["abs_path"] == str(tmp_path / "out" / "result.csv")
        listed = rpc.call("files.list", {})
        assert listed[0]["file_event_id"] == ev["file_event_id"]
        assert (tmp_path / ".ekara" / "events" / "files.jsonl").read_text().count("result.csv") >= 1

        prev = rpc.call("files.preview", {"path": "out/result.csv"})
        assert prev["kind"] == "table"
        assert prev["table"]["rows"] == [[1, 2], [3, 4]]


def test_external_write_and_diff(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("server.hello")
        (tmp_path / "notes.txt").write_text("one\ntwo\n")
        ev = _wait_event(rpc, lambda e: e["path"] == "notes.txt")
        assert ev["op"] == "create" and ev["actor"] == {"kind": "external"}
        time.sleep(0.3)
        (tmp_path / "notes.txt").write_text("one\nthree\n")
        ev = _wait_event(rpc, lambda e: e["path"] == "notes.txt" and e["op"] == "modify")
        assert "-two" in ev["diff"] and "+three" in ev["diff"]
        prev = rpc.call("files.preview", {"path": "notes.txt"})
        assert prev == {**prev, "kind": "text", "text": "one\nthree\n", "size": 10}


def test_delete_restore_move(project, tmp_path):
    (tmp_path / "data.txt").write_text("keep me")
    with Connected(project) as rpc:
        rpc.call("server.hello")
        ev = rpc.call("files.delete", {"path": "data.txt"})["event"]
        assert ev["op"] == "delete" and not (tmp_path / "data.txt").exists()
        assert (tmp_path / ev["trash_path"]).read_text() == "keep me"
        assert ev["trash_path"].startswith(".ekara/trash/")

        (tmp_path / "data.txt").write_text("someone else")
        with pytest.raises(RpcError) as e:
            rpc.call("files.restore", {"file_event_id": ev["file_event_id"]})
        assert e.value.kind == "exists"
        (tmp_path / "data.txt").unlink()
        restored = rpc.call("files.restore", {"file_event_id": ev["file_event_id"]})["event"]
        assert restored["op"] == "restore"
        assert (tmp_path / "data.txt").read_text() == "keep me"

        moved = rpc.call("files.move", {"src": "data.txt", "dst": "archive/data.txt"})["event"]
        assert moved["op"] == "move" and moved["src"] == "data.txt"
        assert (tmp_path / "archive" / "data.txt").exists()

        for bad in ({"src": "archive/data.txt", "dst": "../escape.txt"},
                    {"src": "/etc/hostname", "dst": "x.txt"}):
            with pytest.raises(RpcError) as e:
                rpc.call("files.move", bad)
            assert e.value.kind == "path_outside_root"
        with pytest.raises(RpcError) as e:
            rpc.call("files.delete", {"path": ".ekara/runlog.jsonl"})
        assert e.value.kind == "forbidden"
        with pytest.raises(RpcError) as e:
            rpc.call("files.preview", {"path": "../../etc/passwd"})
        assert e.value.kind == "path_outside_root"
        time.sleep(0.5)
        # Ekara's own moves are logged once, not again by the watcher.
        paths = [(e["op"], e["path"]) for e in rpc.call("files.list", {"limit": 50})]
        assert paths.count(("move", "archive/data.txt")) == 1


def test_kernel_tmpdir_is_scratch(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000004"]})
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000004")
        tmp = fin["outputs"][0]["text"].strip()
        assert tmp.startswith(str(tmp_path / ".ekara" / "scratch"))
        ev = _wait_event(rpc, lambda e: e["path"].startswith(".ekara/scratch/"))
        assert ev["run_id"] == fin["run"]["run_id"]
        scratch = rpc.call("files.scratch")
        assert any(s["abs_path"] == tmp for s in scratch)
        assert rpc.call("files.preview", {"path": scratch[0]["path"]})["text"] == "scratch data"
        # move it out of scratch into the project
        rpc.call("files.move", {"src": scratch[0]["path"], "dst": "kept.txt"})
        assert (tmp_path / "kept.txt").read_text() == "scratch data"


def test_image_and_binary_preview(project, tmp_path):
    (tmp_path / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 10)
    (tmp_path / "blob.bin").write_bytes(b"\x00\x01\x02" * 10)
    with Connected(project) as rpc:
        img = rpc.call("files.preview", {"path": "pic.png"})
        assert img["kind"] == "image" and img["data_url"].startswith("data:image/png;base64,")
        assert rpc.call("files.preview", {"path": "blob.bin"})["kind"] == "binary"


def test_external_notebook_edit_keeps_unchanged_states(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000001", "c000002"]})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000002")
        time.sleep(0.3)
        text = (tmp_path / "nb.py").read_text().replace("b = 2", "b = 3")
        (tmp_path / "nb.py").write_text(text)
        changed = rpc.wait_for("notebook.changed", timeout=10)
        assert changed["reason"] == "external" and changed["path"] == "nb.py"
        assert any(c["source"] == "b = 3" for c in changed["cells"])
        view = rpc.call("notebook.open", {"path": "nb.py"})
        assert view["states"]["c000001"] == "ok"
        assert view["states"]["c000002"] == "stale"
        assert view["revision"] == changed["revision"]


def test_own_saves_do_not_reload(project, tmp_path):
    with Connected(project) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("cell.update", {"path": "nb.py", "id": "c000001", "source": "a = 10"})
        rpc.call("notebook.save", {"path": "nb.py"})
        time.sleep(1.0)
        assert not rpc.events("notebook.changed")
        assert not [e for e in rpc.call("files.list", {}) if e["path"] == "nb.py"]
