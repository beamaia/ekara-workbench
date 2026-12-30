"""Round 6: notebook.import, profile quantiles."""

import nbformat
import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel


def _ipynb(path):
    nb = nbformat.v4.new_notebook()
    a = nbformat.v4.new_code_cell("x = 40 + 2\nx", id="cimp001")
    a.outputs = [nbformat.v4.new_output("execute_result", {"text/plain": "42"}, execution_count=1)]
    b = nbformat.v4.new_markdown_cell("# Notes", id="cimp002")
    nb.cells = [a, b]
    path.write_text(nbformat.writes(nb))


def test_notebook_import(tmp_path):
    _ipynb(tmp_path / "old.ipynb")
    (tmp_path / "bad.ipynb").write_text("{not json")
    svc = ProjectService(tmp_path)
    try:
        with Connected(svc) as rpc:
            view = rpc.call("notebook.import", {"path": "old.ipynb"})
            assert view["path"] == "old.py"
            assert [c["kind"] for c in view["cells"]] == ["python", "markdown"]
            assert view["cells"][0]["id"] == "cimp001"
            assert view["outputs"]["cimp001"][0]["data"]["text/plain"] == "42"  # kept outputs
            assert "x = 40 + 2" in (tmp_path / "old.py").read_text()
            assert "old.py" in rpc.call("project.notebooks")
            ev = next(e for e in rpc.call("files.list", {}) if e["path"] == "old.py")
            assert ev["op"] == "create" and ev["imported_from"] == "old.ipynb"

            with pytest.raises(RpcError) as e:
                rpc.call("notebook.import", {"path": "old.ipynb"})
            assert e.value.kind == "exists"
            (tmp_path / "old.py").write_text("# %% id=cxxxxxx\nchanged = 1\n")
            view = rpc.call("notebook.import", {"path": "old.ipynb", "overwrite": True})
            assert view["cells"][0]["source"].startswith("x = 40 + 2")
            other = rpc.call("notebook.import", {"path": "old.ipynb", "dst": "sub/copy.py"})
            assert other["path"] == "sub/copy.py"

            for params, code, kind in (
                ({"path": "bad.ipynb"}, -32000, "format_error"),
                ({"path": "old.py"}, -32602, "invalid_params"),
                ({"path": "missing.ipynb"}, -32000, "not_found"),
                ({"path": "old.ipynb", "dst": "x.txt"}, -32602, "invalid_params"),
                ({"path": "old.ipynb", "dst": "../out.py"}, -32000, "path_outside_root"),
            ):
                with pytest.raises(RpcError) as e:
                    rpc.call("notebook.import", params)
                assert (e.value.code, e.value.kind) == (code, kind)

            # once the code changes, the imported output is no longer shown
            rpc.call("cell.update", {"path": "old.py", "id": "cimp001", "source": "x = 1"})
            assert "cimp001" not in rpc.call("notebook.open", {"path": "old.py"})["outputs"]
    finally:
        svc.close()


def test_profile_quantiles(tmp_path):
    (tmp_path / "q.py").write_text(
        "# %% id=cq00001\nimport pandas as pd\n"
        "big = pd.DataFrame({'v': [float(i) for i in range(1001)], 's': ['a'] * 1001})\nbig\n\n"
        "# %% id=cq00002\nsmall = pd.DataFrame({'v': [1.0, 2.0, 3.0, 4.0]})\nsmall\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            rpc.call("notebook.open", {"path": "q.py"})
            rpc.call("notebook.run_all", {"path": "q.py"})
            rpc.wait_for("cell.finished", lambda p: p["id"] == "cq00002")
            live = rpc.call("data.profile", {"path": "q.py", "cell_id": "cq00001"})
            v = next(c for c in live["columns"] if c["name"] == "v")
            assert live["source"] == "kernel"
            assert (v["p25"], v["p50"], v["p75"]) == (250.0, 500.0, 750.0)
            s = next(c for c in live["columns"] if c["name"] == "s")
            assert "p50" not in s  # numeric columns only
            rpc.call("kernel.restart", {"path": "q.py"})
            sample = rpc.call("data.profile", {"path": "q.py", "cell_id": "cq00001", "column": "v"})
            assert sample["source"] == "output_sample"
            assert not {"p25", "p50", "p75"} & set(sample["columns"][0])
            full = rpc.call("data.profile", {"path": "q.py", "cell_id": "cq00002"})
            assert full["source"] == "output" and full["columns"][0]["p50"] == 2.5
    finally:
        svc.close()
