"""CI: the python3 kernel runs Ekara's own interpreter, even when the user's Jupyter directory
has a `python3` kernelspec that points elsewhere (as on some GitHub runners)."""

import json
import sys

import pytest
from ekara_core.kernel import KernelSession

pytestmark = pytest.mark.kernel


def test_python3_kernel_is_this_interpreter(tmp_path, monkeypatch):
    spec = tmp_path / "jupyter" / "kernels" / "python3"
    spec.mkdir(parents=True)
    (spec / "kernel.json").write_text(json.dumps({
        "argv": [str(tmp_path / "no-such-python"), "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": "Some other Python", "language": "python",
    }))
    monkeypatch.setenv("JUPYTER_DATA_DIR", str(tmp_path / "jupyter"))
    monkeypatch.setenv("JUPYTER_PATH", str(tmp_path / "jupyter"))
    with KernelSession(cwd=tmp_path) as k:
        r = k.execute("import sys; print(sys.executable)")
    assert r.status == "ok", r.error
    out = "".join(o.get("text", "") for o in r.outputs if o["output_type"] == "stream").strip()
    assert out == sys.executable
