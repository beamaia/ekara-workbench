"""Cross-boundary: every spec `ekara.chart` can emit must compile with the app's own
vega-lite (CV-r3-01). Skipped when node or the app's node_modules are missing."""

import itertools
import json
import shutil
import subprocess
from pathlib import Path

import pandas as pd
import pytest
from ekara_core.kernel_ext import ext

APP = Path(__file__).resolve().parents[2] / "app"
VEGA_LITE = APP / "node_modules" / "vega-lite" / "build" / "index.js"

COMPILE_JS = """
import * as vl from %(path)s;
import { readFileSync } from "node:fs";
const specs = JSON.parse(readFileSync(0, "utf8"));
const failures = [];
specs.forEach(([label, spec]) => {
  try { vl.compile(spec); } catch (e) { failures.push([label, String(e && e.message || e)]); }
});
process.stdout.write(JSON.stringify(failures));
"""

MARKS = ["bar", "line", "point", "area", "rect", "tick", "circle", "square", "text"]


def _frames():
    return {
        "matrix": pd.DataFrame({"t": list("aabb"), "p": list("abab"), "n": [9, 1, 2, 8],
                                "f": [0.9, 0.1, 0.25, 0.75], "g": list("xyxy")}),
        "series": pd.DataFrame({"x": pd.date_range("2026-01-01", periods=4),
                                "y": [1.5, 2.0, 0.5, 3.0], "g": list("ppqq")}),
    }


def all_specs():
    specs = []
    m, s = _frames()["matrix"], _frames()["series"]
    for mark, color, text in itertools.product(MARKS, [None, "n", "f", "g"], [None, True, "n"]):
        if text is True and color is None:
            continue  # text=True needs a colour field (ValueError by design)
        kwargs = {"mark": mark, "x": "p", "y": "t", "color": color, "text": text}
        specs.append((f"matrix {kwargs}", ext.chart(m, **kwargs).to_dict()))
    for mark, color in itertools.product(["line", "point", "bar", "area"], [None, "g", "y"]):
        specs.append((f"series {mark} {color}", ext.chart(s, mark=mark, x="x", y="y", color=color).to_dict()))
    specs.append(("titled heatmap", ext.chart(m, mark="rect", x="p", y="t", color="n", text=True,
                                              title="Confusion").to_dict()))
    specs.append(("typed shorthand", ext.chart(m, mark="bar", x="p:N", y="n:Q", color="g:N").to_dict()))
    for sort in (None, "x", "-x", ["b", "a"]):
        specs.append((f"bar sort={sort}", ext.chart(m, mark="bar", x="p", y="n", sort=sort).to_dict()))
    specs.append(("horizontal bars", ext.chart(m, mark="bar", x="n", y="p").to_dict()))
    specs.append(("series input", ext.chart(m.set_index("p")["n"], mark="bar", x="p", y="n").to_dict()))
    return specs


def test_every_chart_spec_compiles_with_the_apps_vega_lite(tmp_path):
    node = shutil.which("node")
    if node is None or not VEGA_LITE.is_file():
        pytest.skip("node or app/node_modules/vega-lite is not available")
    specs = all_specs()
    assert len(specs) > 100
    script = tmp_path / "compile.mjs"
    script.write_text(COMPILE_JS % {"path": json.dumps(VEGA_LITE.as_uri())})
    proc = subprocess.run([node, str(script)], input=json.dumps(specs, default=str),
                          capture_output=True, text=True, timeout=120, check=False)
    assert proc.returncode == 0, proc.stderr
    failures = json.loads(proc.stdout)
    assert failures == [], failures[:5]


def test_heatmap_labels_resolve_colour_independently():
    m = _frames()["matrix"]
    spec = ext.chart(m, mark="rect", x="p", y="t", color="n", text=True).to_dict()
    assert spec["resolve"] == {"scale": {"color": "independent"}}
    labels = {row["n"]: row["__ekara_text_color"] for row in spec["data"]["values"]}
    assert labels[1] == "white" and labels[9] == "black"


def test_bars_sort_by_value_by_default():
    """DES-r1-03: nominal bars sort by value; ordinal and temporal keep their order."""
    m, s = _frames()["matrix"], _frames()["series"]
    assert ext.chart(m, mark="bar", x="p", y="n").to_dict()["encoding"]["x"]["sort"] == "-y"
    assert ext.chart(m, mark="bar", x="n", y="p").to_dict()["encoding"]["y"]["sort"] == "-x"
    assert "sort" not in ext.chart(m, mark="bar", x="p", y="n", sort=None).to_dict()["encoding"]["x"]
    assert ext.chart(m, mark="bar", x="p", y="n", sort="x").to_dict()["encoding"]["x"]["sort"] == "x"
    assert "sort" not in ext.chart(m, mark="bar", x="p:O", y="n").to_dict()["encoding"]["x"]
    assert "sort" not in ext.chart(s, mark="bar", x="x", y="y").to_dict()["encoding"]["x"]
    assert "sort" not in ext.chart(m, mark="point", x="p", y="n").to_dict()["encoding"]["x"]
    labelled = ext.chart(m, mark="bar", x="p", y="n", color="n", text=True).to_dict()
    assert labelled["encoding"]["x"]["sort"] == "-y"  # shared by both layers
