"""Template correctness (CV-r5 B1, MLE-r5-01, CV-r5 M1, DA-r5 M2).

Every bundled template is inserted into a real notebook, the way a user does it, and
run end to end in a real kernel on known synthetic data: an ID column, a constant
column, a score between 0 and 1, and integer (or string) class labels. The numbers the
templates show are checked against pandas and scikit-learn, and every chart they emit
must compile with the app's own vega-lite.
"""

import json
import shutil
import subprocess

import numpy as np
import pandas as pd
import pytest
from ekara_core.project.service import ProjectService

from ..test_chart_compiles import COMPILE_JS, VEGA_LITE, assert_bars_from_zero
from .rpcclient import Connected

pytestmark = pytest.mark.kernel
sklearn = pytest.importorskip("sklearn")

TABLE = "application/vnd.ekara.table+json"
VEGA = "application/vnd.vegalite.v5+json"
N = 300
ORDER = ["load-data", "clean-validate", "explore", "train-model", "evaluate", "report"]


def _data(labels: str) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    cls = rng.integers(0, 3, N)
    # three well separated clusters in [0, 1]: a histogram with whole-number bins
    # would show two bars here (CV-r5 M1)
    score = np.clip(np.array([0.23, 0.51, 0.78])[cls] + rng.normal(0, 0.03, N), 0, 1)
    x1 = cls + rng.normal(0, 0.9, N)  # noisy, so the model makes some mistakes
    x2 = rng.normal(0, 1, N)
    label = cls if labels == "int" else np.array(["bird", "cat", "dog"])[cls]
    return pd.DataFrame({"id": np.arange(1000, 1000 + N), "width": 64, "score": score.round(4),
                         "x1": x1.round(4), "x2": x2.round(4), "label": label})


@pytest.fixture(params=["int", "str"])
def project(request, tmp_path):
    (tmp_path / "data").mkdir()
    df = _data(request.param)
    df.to_csv(tmp_path / "data" / "meta.csv", index=False)
    (tmp_path / "nb.py").write_text("")
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc, df, request.param
    svc.close()


def _probe(name: str) -> str:
    # What the user would check by hand, printed as one JSON line.
    return (
        "import json as _json\n"
        "from sklearn.metrics import confusion_matrix as _cm\n"
        "_labels = sorted(set(map(str, y_test)) | set(map(str, pred)))\n"
        "print('PROBE', _json.dumps({'n_test': len(y_test), 'labels': _labels,\n"
        "    'cm': _cm([str(v) for v in y_test], [str(v) for v in pred], labels=_labels).tolist(),\n"
        "    'errors': int((np.asarray(y_test) != np.asarray(pred)).sum()),\n"
        f"    'rows': len({name})}}))\n"
    )


def _text(outputs) -> str:
    return "".join(o.get("text", "") for o in outputs if o.get("output_type") == "stream")


def _charts(outputs) -> list[dict]:
    return [o["data"][VEGA] for o in outputs if VEGA in o.get("data", {})]


def test_every_template_runs_and_shows_the_right_numbers(project, tmp_path_factory):
    svc, df, _labels = project
    with Connected(svc) as rpc:
        templates = {t["id"]: t for t in rpc.call("templates.list")}
        assert list(templates) == ORDER
        rpc.call("notebook.open", {"path": "nb.py"})
        after = None
        owner: dict[str, str] = {}
        for tid in ORDER:
            cells = []
            for c in templates[tid]["cells"]:
                src = c["source"].replace('"data/orders.csv"', '"data/meta.csv"')
                src = src.replace('TARGET = "target"', 'TARGET = "label"')
                cells.append({"kind": c["kind"], "source": src})
            ins = rpc.call("cells.insert_many", {"path": "nb.py", "after": after, "cells": cells})
            for c in ins["cells"]:
                owner[c["id"]] = tid
            after = ins["cells"][-1]["id"]
        probe = rpc.call("cell.insert", {"path": "nb.py", "kind": "python", "after": after,
                                         "source": "import numpy as np\n" + _probe("df")})["cell"]["id"]
        rpc.call("notebook.run_all", {"path": "nb.py"})
        rpc.wait_for("cell.finished", lambda p: p["id"] == probe, timeout=180)
        fin = {e["id"]: e for e in rpc.events("cell.finished")}
        view = rpc.call("notebook.open", {"path": "nb.py"})

    code = [c["id"] for c in view["cells"] if c["kind"] != "markdown"]
    bad = {cid: (owner.get(cid), fin[cid]["outputs"]) for cid in code
           if fin.get(cid, {}).get("run", {}).get("status") != "ok"}
    assert not bad, bad
    by_tpl: dict[str, list[dict]] = {}
    for cid in code:
        if cid in owner:
            by_tpl.setdefault(owner[cid], []).extend(fin[cid]["outputs"])
    p = json.loads(_text(fin[probe]["outputs"]).split("PROBE ", 1)[1])
    n_test = p["n_test"]
    assert n_test == round(N * 0.2) and p["rows"] == N

    # Load data and Clean & validate
    assert f"{N:,} rows x {df.shape[1]} columns" in _text(by_tpl["load-data"])
    assert "0 duplicate rows" in _text(by_tpl["clean-validate"])

    # Train a model: the test split, and the ID column is not a feature
    assert f"test {n_test:,}" in _text(by_tpl["train-model"])

    # Evaluate: the matrix totals the test rows and equals sklearn's
    ev = _charts(by_tpl["evaluate"])
    assert len(ev) == 1
    heat = ev[0]
    values = heat["data"]["values"]
    assert sum(v["count"] for v in values) == n_test
    got = {(str(v["actual"]), str(v["predicted"])): v["count"] for v in values}
    want = {(a, b): p["cm"][i][j] for i, a in enumerate(p["labels"]) for j, b in enumerate(p["labels"])}
    assert got == want
    # integer labels are categories on both axes, not a continuous 0..1 scale (MLE-r5-01)
    for ch in ("x", "y"):
        assert heat["encoding"][ch]["type"] in ("ordinal", "nominal"), heat["encoding"]
    assert f"{p['errors']:,} misclassified rows" in _text(by_tpl["evaluate"])
    assert p["errors"] == n_test - sum(p["cm"][i][i] for i in range(len(p["labels"])))

    # Explore: a real histogram (about 30 bins) of a meaningful column: not the ID,
    # not the constant width; counts add up to the non-null rows
    hist = _charts(by_tpl["explore"])
    assert len(hist) == 1
    hv = hist[0]["data"]["values"]
    assert 20 <= len(hv) <= 40
    assert sum(v["count"] for v in hv) == N
    title = json.dumps(hist[0].get("title", ""))
    assert "score" in title and "id" not in title.replace("width", "")
    lo, hi = min(v["start"] for v in hv), max(v["end"] for v in hv)
    assert lo == pytest.approx(df.score.min()) and hi == pytest.approx(df.score.max())
    assert sum(1 for v in hv if v["count"] > 0) >= 3  # the three clusters show

    # Report: no ID or constant column in the summary or the chart
    rep_tables = [o["data"][TABLE] for o in by_tpl["report"] if TABLE in o.get("data", {})]
    summary_rows = [r[0] for r in rep_tables[0]["rows"]]
    assert "id" not in summary_rows and "width" not in summary_rows and "score" in summary_rows
    rep_chart = _charts(by_tpl["report"])
    assert len(rep_chart) == 1
    rep_values = rep_chart[0]["data"]["values"]
    assert sum(v["rows"] for v in rep_values) == N  # rows per class of TARGET
    assert sorted(str(v["label"]) for v in rep_values) == sorted(map(str, df.label.unique()))

    _assert_compile(tmp_path_factory.mktemp("vl") / "compile.mjs",
                    [("evaluate", heat), ("explore", hist[0]), ("report", rep_chart[0])])
    # Every bar or histogram any template draws grows from zero (MLE-r5b-01): compiled by
    # the app's vega-lite, each bar has a second edge at 0 or on a scale that includes 0.
    bars = [(f"{tid} chart {i}", spec) for tid, outs in by_tpl.items()
            for i, spec in enumerate(_charts(outs)) if _is_bar(spec)]
    assert {label.split()[0] for label, _ in bars} >= {"explore", "report"}
    assert_bars_from_zero(tmp_path_factory.mktemp("vl") / "baseline.mjs", bars)


def _is_bar(spec: dict) -> bool:
    units = [spec] + list(spec.get("layer", []))
    return any((u.get("mark", {}).get("type") if isinstance(u.get("mark"), dict) else u.get("mark")) == "bar"
               for u in units)


def _assert_compile(script, specs: list[tuple[str, dict]]) -> None:
    node = shutil.which("node")
    if node is None or not VEGA_LITE.is_file():
        pytest.skip("node or app/node_modules/vega-lite is not available")
    script.write_text(COMPILE_JS % {"path": json.dumps(VEGA_LITE.as_uri())})
    proc = subprocess.run([node, str(script)], input=json.dumps(specs, default=str),
                          capture_output=True, text=True, timeout=120, check=False)
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout) == []
