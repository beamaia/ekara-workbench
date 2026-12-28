import pytest
from ekara_core.project.service import ProjectService
from ekara_core.server.app import create_app
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from .rpcclient import TOKEN, Connected, RpcError

pytestmark = pytest.mark.kernel

NB = """# %% id=c000001
x = 6 * 7
x

# %% [markdown] id=c000002
# Notes

# %% id=c000003
print(x + 1)
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "analysis.py").write_text(NB)
    (tmp_path / "plain.py").write_text("print('not a notebook')\n")
    svc = ProjectService(tmp_path)
    yield svc
    svc.close()


def test_token_required(project):
    with (
        TestClient(create_app(project, TOKEN)) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/rpc?token=wrong") as ws,
    ):
        ws.receive_text()


def test_placeholder_page(project, tmp_path):
    with TestClient(create_app(project, TOKEN, web_dir=tmp_path / "nope")) as client:
        r = client.get("/")
        assert r.status_code == 200 and "Ekara core is running" in r.text


def test_static_ui_served(project, tmp_path):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<html>ekara ui</html>")
    with TestClient(create_app(project, TOKEN, web_dir=web)) as client:
        assert "ekara ui" in client.get("/").text


def test_hello_and_notebooks(project):
    with Connected(project) as rpc:
        hello = rpc.call("server.hello")
        assert hello["project"]["name"] == project.root.name
        assert hello["notebooks"] == ["analysis.py"]
        assert hello["settings"]["model"] == "mock/ekara-mock"
        assert rpc.call("project.notebooks") == ["analysis.py"]


def test_protocol_errors(project):
    with Connected(project) as rpc:
        assert rpc.request("no.such")["error"]["code"] == -32601
        assert rpc.request("notebook.open", {"bogus": 1})["error"]["code"] == -32602
        err = rpc.request("notebook.open", {"path": "../outside.py"})["error"]
        assert err["code"] == -32000 and err["data"]["kind"] == "path_outside_root"
        err = rpc.request("notebook.open", {"path": "missing.py"})["error"]
        assert err["data"]["kind"] == "not_found"


def test_round_trip_edit_and_run(project, tmp_path):
    with Connected(project) as rpc:
        view = rpc.call("notebook.open", {"path": "analysis.py"})
        assert [c["id"] for c in view["cells"]] == ["c000001", "c000002", "c000003"]
        assert view["states"] == {"c000001": "never_run", "c000003": "never_run"}

        ins = rpc.call(
            "cell.insert",
            {"path": "analysis.py", "after": "c000003", "kind": "python", "source": "y = x * 2"},
        )
        new_id = ins["cell"]["id"]
        assert ins["revision"] == 1
        assert rpc.call("cell.update", {"path": "analysis.py", "id": new_id, "source": "y = x * 3"})[
            "revision"
        ] == 2
        assert rpc.call("cell.move", {"path": "analysis.py", "id": new_id, "index": 0})["revision"] == 3
        assert rpc.call("cell.move", {"path": "analysis.py", "id": new_id, "index": 3})["revision"] == 4
        rpc.call("notebook.save", {"path": "analysis.py"})
        assert "y = x * 3" in (tmp_path / "analysis.py").read_text()

        job = rpc.call("cell.run", {"path": "analysis.py", "ids": ["c000001", "c000003"]})
        assert job["job_id"].startswith("j-")
        fin = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000003")
        assert fin["run"]["status"] == "ok"
        assert fin["outputs"][0]["text"] == "43\n"
        assert rpc.events("cell.queued") and rpc.events("cell.started")
        streamed = [e for e in rpc.events("cell.output") if e["id"] == "c000003"]
        assert streamed and streamed[0]["output"]["text"] == "43\n"
        rpc.wait_for("cell.states", lambda p: p["states"].get("c000003") == "ok")

        view = rpc.call("notebook.open", {"path": "analysis.py"})
        assert view["states"]["c000001"] == "ok"
        assert view["outputs"]["c000001"][0]["data"]["text/plain"] == "42"
        assert view["last_runs"]["c000001"]["actor"] == {"kind": "user"}

        rpc.call("cell.delete", {"path": "analysis.py", "id": new_id})
        with pytest.raises(RpcError) as e:
            rpc.call("cell.delete", {"path": "analysis.py", "id": new_id})
        assert e.value.kind == "not_found"


def test_create_notebook(project, tmp_path):
    with Connected(project) as rpc:
        view = rpc.call("notebook.create", {"path": "sub/new.py"})
        assert view["path"] == "sub/new.py" and len(view["cells"]) == 1
        assert (tmp_path / "sub" / "new.py").exists()
        assert "sub/new.py" in rpc.call("project.notebooks")
        with pytest.raises(RpcError) as e:
            rpc.call("notebook.create", {"path": "sub/new.py"})
        assert e.value.kind == "exists"
        with pytest.raises(RpcError) as e:
            rpc.call("notebook.create", {"path": "x.txt"})
        assert e.value.code == -32602


def test_ipynb_outputs_survive_editing(tmp_path):
    import nbformat

    nb = nbformat.v4.new_notebook()
    cell = nbformat.v4.new_code_cell("1 + 1", id="keep01")
    cell.outputs = [nbformat.v4.new_output("execute_result", {"text/plain": "2"}, execution_count=1)]
    nb.cells = [cell, nbformat.v4.new_code_cell("x = 3", id="other1")]
    (tmp_path / "old.ipynb").write_text(nbformat.writes(nb))
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            view = rpc.call("notebook.open", {"path": "old.ipynb"})
            assert view["outputs"]["keep01"][0]["data"]["text/plain"] == "2"
            rpc.call("cell.update", {"path": "old.ipynb", "id": "other1", "source": "x = 4"})
            rpc.call("notebook.save", {"path": "old.ipynb"})
            saved = nbformat.read(tmp_path / "old.ipynb", as_version=4)
            assert saved.cells[0].outputs[0]["data"]["text/plain"] == "2"
            assert saved.cells[1].source == "x = 4"
    finally:
        svc.close()
