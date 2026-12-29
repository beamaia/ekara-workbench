"""T7: GET /raw/<path>?token= serves project files, and nothing outside."""

import os

from ekara_core.project.service import ProjectService
from ekara_core.server.app import create_app
from starlette.testclient import TestClient

from .rpcclient import TOKEN


def test_raw_endpoint(tmp_path):
    proj = tmp_path / "proj"
    (proj / "models").mkdir(parents=True)
    (proj / "models" / "rf.joblib").write_bytes(b"\x00\x01binary")
    (proj / "report.md").write_text("# Report\n")
    (proj / "fig.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8)
    (proj / "page.html").write_text("<script>alert(1)</script>")
    (tmp_path / "secret.txt").write_text("outside")
    os.symlink(tmp_path / "secret.txt", proj / "link.txt")
    svc = ProjectService(proj, start_watcher=False)
    try:
        with TestClient(create_app(svc, TOKEN)) as c:
            r = c.get(f"/raw/report.md?token={TOKEN}")
            assert r.status_code == 200 and r.text == "# Report\n"
            assert r.headers["content-disposition"].startswith("inline")
            assert r.headers["content-type"].startswith("text/")
            r = c.get(f"/raw/fig.png?token={TOKEN}")
            assert r.headers["content-type"] == "image/png"
            assert r.headers["content-disposition"].startswith("inline")
            r = c.get(f"/raw/models/rf.joblib?token={TOKEN}")
            assert r.content == b"\x00\x01binary"
            assert r.headers["content-disposition"].startswith("attachment")
            r = c.get(f"/raw/page.html?token={TOKEN}")
            assert "sandbox" in r.headers["content-security-policy"]
            assert c.get("/raw/report.md?token=wrong").status_code == 403
            assert c.get(f"/raw/link.txt?token={TOKEN}").status_code == 404
            assert c.get(f"/raw/..%2Fsecret.txt?token={TOKEN}").status_code == 404
            assert c.get(f"/raw/missing.txt?token={TOKEN}").status_code == 404
            assert c.get(f"/raw/models?token={TOKEN}").status_code == 404
    finally:
        svc.close()
