"""Round 8: .ipynb files are read-only (MLE-rc-01); external versions are never lost."""

import base64
import io
import time

import nbformat
import pytest
from ekara_core.project.service import ProjectService
from PIL import Image

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel


def _experiment(path):
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 0, 0)).save(buf, format="PNG")
    nb = nbformat.v4.new_notebook()
    nb.metadata["kernelspec"] = {"name": "myenv", "display_name": "My env", "language": "python"}
    nb.metadata["custom"] = {"run": "long-training-2026"}
    a = nbformat.v4.new_code_cell("print('accuracy 0.91')", id="cexp001")
    a.metadata["tags"] = ["result"]
    a.outputs = [nbformat.v4.new_output("stream", name="stdout", text="accuracy 0.91\n")]
    a.execution_count = 7
    b = nbformat.v4.new_code_cell("fig")
    b.outputs = [nbformat.v4.new_output("display_data", {
        "image/png": base64.b64encode(buf.getvalue()).decode(), "text/plain": "<Figure>"})]
    b.execution_count = 8
    nb.cells = [a, b]
    # An older notebook (format 4.4): cells have no ids.
    for c in nb.cells:
        del c["id"]
    nb.nbformat_minor = 4
    path.write_text(nbformat.writes(nb))
    return path.read_bytes()


def test_ipynb_is_read_only(tmp_path):
    original = _experiment(tmp_path / "experiment.ipynb")
    svc = ProjectService(tmp_path)
    try:
        with Connected(svc) as rpc:
            view = rpc.call("notebook.open", {"path": "experiment.ipynb"})
            assert view["read_only"] is True and view["import_hint"] == "experiment.py"
            ids = [c["id"] for c in view["cells"]]
            # saved outputs are shown, although the cells have no ids in the file
            assert view["outputs"][ids[0]][0]["text"] == "accuracy 0.91\n"
            assert "image/png" in view["outputs"][ids[1]][0]["data"]

            mutations = [
                ("cell.insert", {"path": "experiment.ipynb", "after": None, "kind": "python",
                                 "source": "x"}),
                ("cell.update", {"path": "experiment.ipynb", "id": ids[0], "source": "y"}),
                ("cell.update", {"path": "experiment.ipynb", "id": ids[0], "meta": {"a": "b"}}),
                ("cell.delete", {"path": "experiment.ipynb", "id": ids[0]}),
                ("cell.move", {"path": "experiment.ipynb", "id": ids[0], "index": 1}),
                ("notebook.save", {"path": "experiment.ipynb"}),
            ]
            for method, params in mutations:
                with pytest.raises(RpcError) as e:
                    rpc.call(method, params)
                assert e.value.kind == "read_only", method
                assert "notebook.import" in e.value.error["message"]
                assert e.value.error["data"]["import_hint"] == "experiment.py"

            # running is allowed; outputs go to Ekara's store only
            rpc.call("cell.run", {"path": "experiment.ipynb", "ids": [ids[0]]})
            fin = rpc.wait_for("cell.finished", lambda p: p["id"] == ids[0])
            assert fin["run"]["status"] == "ok"

            # the agent cannot get cells into it either
            sent = rpc.call("agent.send", {"path": "experiment.ipynb", "message": "hi"})
            done = rpc.wait_for("agent.turn_finished", lambda p: p["turn_id"] == sent["turn_id"])
            assert not rpc.events("agent.proposal")
            assert done["status"] == "ok"
            time.sleep(1.2)  # past the autosave delay
        assert (tmp_path / "experiment.ipynb").read_bytes() == original
        assert not [e for e in svc.files.events() if e["path"] == "experiment.ipynb"]
    finally:
        svc.close()
    assert (tmp_path / "experiment.ipynb").read_bytes() == original  # also after close


def test_accepting_into_an_ipynb_is_refused(tmp_path):
    original = _experiment(tmp_path / "experiment.ipynb")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        # a proposal made before the notebook became read-only (or by an old client)
        svc.agent._proposals["p-x"] = {
            "proposal_id": "p-x", "turn_id": "t-x", "thread_id": "th-x",
            "notebook": "experiment.ipynb", "cells": [{"kind": "python", "source": "x = 1"}],
            "rationale": "", "status": "pending",
            "actor": {"kind": "agent", "provider": "mock", "model": "ekara-mock"}}
        with Connected(svc) as rpc:
            with pytest.raises(RpcError) as e:
                rpc.call("proposal.accept", {"proposal_id": "p-x", "run": True})
            assert e.value.kind == "read_only"
        assert svc.agent._proposals["p-x"]["status"] == "pending"
        assert (tmp_path / "experiment.ipynb").read_bytes() == original
    finally:
        svc.close()


def test_conflicting_external_version_goes_to_trash(tmp_path):
    """Defence in depth: an external change Ekara has not loaded is kept in trash
    before Ekara's save overwrites it."""
    nb = tmp_path / "nb.py"
    nb.write_text("# %% id=c0000f1\nx = 1\n")
    svc = ProjectService(tmp_path, start_watcher=False)  # no watcher: no merge happens
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "nb.py"})
            external = "# %% id=c0000f1\nx = 1\n\n# %% id=c0000f2\nimportant = 'written elsewhere'\n"
            nb.write_text(external)
            rpc.call("cell.update", {"path": "nb.py", "id": "c0000f1", "source": "x = 2"})
            rpc.call("notebook.save", {"path": "nb.py"})
            assert "x = 2" in nb.read_text()
            ev = next(e for e in rpc.call("files.list", {}) if e.get("trash_path"))
            assert ev["path"] == "nb.py" and "outside Ekara" in ev["reason"]
            assert (tmp_path / ev["trash_path"]).read_text() == external
            # a normal save afterwards keeps nothing more
            rpc.call("cell.update", {"path": "nb.py", "id": "c0000f1", "source": "x = 3"})
            rpc.call("notebook.save", {"path": "nb.py"})
            assert len([e for e in rpc.call("files.list", {}) if e.get("trash_path")]) == 1
            # and it can be restored (after moving the current file aside)
            rpc.call("files.move", {"src": "nb.py", "dst": "nb_mine.py"})
            rpc.call("files.restore", {"file_event_id": ev["file_event_id"]})
            assert nb.read_text() == external
    finally:
        svc.close()


def test_import_overwrite_keeps_the_old_py(tmp_path):
    _experiment(tmp_path / "experiment.ipynb")
    (tmp_path / "experiment.py").write_text("# %% id=c0000g1\nmine = 1\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.import", {"path": "experiment.ipynb", "overwrite": True})
            ev = next(e for e in rpc.call("files.list", {}) if e.get("trash_path"))
            assert (tmp_path / ev["trash_path"]).read_text() == "# %% id=c0000g1\nmine = 1\n"
    finally:
        svc.close()
