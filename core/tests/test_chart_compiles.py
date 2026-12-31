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
VEGA = APP / "node_modules" / "vega" / "build" / "vega.module.js"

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

# Compiles each spec and reports every bar that does not grow from zero: a bar mark must
# have a second edge (y2 or x2) at the value 0, or on a scale whose domain includes 0.
# A ranged bar along x with a fixed 5 px height (the "floating dashes" of MLE-r5b-01) fails.
BASELINE_JS = """
import * as vl from %(path)s;
import * as vega from %(vega)s;
import { readFileSync } from "node:fs";
// The app's own bar look (VegaView.tsx vegaConfig): rounded ends interact with stacking.
const CONFIG = { bar: { cornerRadiusEnd: 4, discreteBandSize: { band: 0.78 } } };
const specs = JSON.parse(readFileSync(0, "utf8"));
const failures = [];
const walk = (node, marks, scales) => {
  (node.scales || []).forEach((s) => scales.set(s.name, s));
  (node.marks || []).forEach((m) => { marks.push(m); walk(m, marks, scales); });
};
const sceneMarks = (node, names, out) => {
  if (!node) return out;
  if (node.marktype && names.has(node.name)) out.push(node);
  (node.items || []).forEach((i) => sceneMarks(i, names, out));
  return out;
};
for (const [label, spec] of specs) {
  let v;
  try { v = vl.compile({ ...spec, width: 400, height: 200 }, { config: CONFIG }).spec; }
  catch (e) { failures.push([label, "compile: " + (e && e.message || e)]); continue; }
  const marks = [], scales = new Map();
  walk(v, marks, scales);
  const bars = marks.filter((m) => m.type === "rect" && [].concat(m.style || []).includes("bar"));
  if (!bars.length) { failures.push([label, "no bar mark"]); continue; }
  const dirs = new Map();
  for (const m of bars) {
    const u = (m.encode && m.encode.update) || {};
    // The bar's length runs along y (vertical) or x (horizontal). Its far edge must be the
    // value 0 or sit on a scale that includes 0, and its thickness must not be a fixed
    // number of pixels (a fixed 5 px height is how the dashes drew).
    const dir = ["y", "x"].find((ch) => {
      const edge = u[ch + "2"];
      const thick = u[ch === "y" ? "width" : "height"];
      if (!edge || (thick && typeof thick.value === "number")) return false;
      if (edge.value === 0) return true;
      const sc = scales.get(edge.scale);
      return !!sc && sc.type !== "band" && sc.type !== "point" && sc.zero === true;
    });
    if (!dir) failures.push([label, "bar not from zero: " + JSON.stringify({ y: u.y, y2: u.y2, x2: u.x2, height: u.height })]);
    else dirs.set(m.name, dir);
  }
  if (dirs.size !== bars.length) continue;
  // Then draw it: every bar has a thickness, and its base sits on the zero line.
  const view = new vega.View(vega.parse(v), { renderer: "none" });
  await view.runAsync();
  const drawn = sceneMarks(view.scenegraph().root, new Set(dirs.keys()), []);
  const items = drawn.flatMap((m) => m.items.map((i) => [dirs.get(m.name), i]));
  if (!items.length) failures.push([label, "no bars drawn"]);
  for (const [dir, i] of items) {
    const thick = dir === "y" ? i.width : i.height;
    const zero = view.scale(dir)(0);
    const ends = dir === "y" ? [i.y, i.y + i.height] : [i.x, i.x + i.width];
    if (!(thick > 0.5)) failures.push([label, "bar drawn with no thickness: " + JSON.stringify({ x: i.x, y: i.y, width: i.width, height: i.height })]);
    else if (!ends.some((e) => Math.abs(e - zero) < 1)) failures.push([label, "bar base off the zero line: " + JSON.stringify({ ends, zero })]);
  }
}
process.stdout.write(JSON.stringify(failures));
"""


def assert_bars_from_zero(script: Path, specs: list[tuple[str, dict]]) -> None:
    """Every bar in these specs starts at zero once compiled by the app's vega-lite."""
    node = shutil.which("node")
    if node is None or not VEGA_LITE.is_file() or not VEGA.is_file():
        pytest.skip("node or app/node_modules/vega-lite is not available")
    script.write_text(BASELINE_JS % {"path": json.dumps(VEGA_LITE.as_uri()), "vega": json.dumps(VEGA.as_uri())})
    proc = subprocess.run([node, str(script)], input=json.dumps(specs, default=str),
                          capture_output=True, text=True, timeout=120, check=False)
    assert proc.returncode == 0, proc.stderr
    failures = json.loads(proc.stdout)
    assert failures == [], failures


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
    ints = pd.DataFrame({"a": [0, 0, 1, 1], "b": [0, 1, 0, 1], "n": [9, 1, 2, 8]})
    specs.append(("integer heatmap", ext.chart(ints, mark="rect", x="b", y="a", color="n", text=True).to_dict()))
    specs.append(("titled heatmap", ext.chart(m, mark="rect", x="p", y="t", color="n", text=True,
                                              title="Confusion").to_dict()))
    specs.append(("typed shorthand", ext.chart(m, mark="bar", x="p:N", y="n:Q", color="g:N").to_dict()))
    for sort in (None, "x", "-x", ["b", "a"]):
        specs.append((f"bar sort={sort}", ext.chart(m, mark="bar", x="p", y="n", sort=sort).to_dict()))
    specs.append(("horizontal bars", ext.chart(m, mark="bar", x="n", y="p").to_dict()))
    regions = pd.DataFrame({"c": ["North", "Central", "South", "East"], "v": [3.0, 9.0, 1.0, 7.0]})
    months = pd.DataFrame({"c": ["2026-03", "2026-01", "2026-02", "2026-04"], "v": [3.0, 9.0, 1.0, 7.0]})
    for df, name in ((regions, "regions"), (months, "months")):
        for text in (None, True):
            specs.append((f"{name} bars text={text}", ext.chart(
                df, mark="bar", x="c", y="v", color="v" if text else None, text=text).to_dict()))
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


def _bars(cat, values=None, **kw):
    df = pd.DataFrame({"c": cat, "v": values if values is not None else [3.0, 9.0, 1.0, 7.0][:len(cat)]})
    return ext.chart(df, mark="bar", x="c", y="v", **kw).to_dict()["encoding"]["x"]


def test_unordered_categories_sort_by_value():
    """DES-r1-03: plain categories are sorted by value, largest first."""
    assert _bars(["North", "Central", "South", "East"])["sort"] == "-y"
    df = pd.DataFrame({"c": ["North", "Central", "South"], "v": [2.0, 5.0, 1.0]})
    assert ext.chart(df, mark="bar", x="v", y="c").to_dict()["encoding"]["y"]["sort"] == "-x"


@pytest.mark.parametrize("cat", [
    ["2026-01", "2026-02", "2026-03", "2026-04"],          # ISO months
    ["2026-04", "2026-01", "2026-03", "2026-02"],          # ...in any order
    ["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"],          # quarters
    ["Q3 2026", "Q1 2026", "Q4 2026", "Q2 2026"],
    ["2026-01-15", "2026-01-16", "2026-01-17", "2026-01-18"],
    ["2026-W05", "2026-W06", "2026-W07", "2026-W08"],
    ["Jan", "Feb", "Mar", "Apr"],                          # month names
    ["March", "January", "April", "February"],
    ["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026"],
    ["Mon", "Tue", "Wed", "Thu"],                          # weekdays
    ["Friday", "Monday", "Sunday", "Tuesday"],
    ["1", "10", "2.5", "7"],                               # numbers in strings
    ["a", "b", "c", "d"],                                  # already sorted by the user
    ["only", "two"],                                       # too few to judge
])
def test_ordered_looking_categories_keep_data_order(cat):
    """DA-rc-02: a wrong re-order misleads; keep the data order when in doubt."""
    enc = _bars(cat)
    assert "sort" in enc and enc["sort"] is None


def test_ordered_categorical_and_presorted_values_keep_order():
    cat = pd.Categorical(["low", "high", "mid", "low"], categories=["low", "mid", "high"], ordered=True)
    df = pd.DataFrame({"c": cat, "v": [1.0, 3.0, 2.0, 1.5]})
    assert ext.chart(df, mark="bar", x="c", y="v").to_dict()["encoding"]["x"]["sort"] is None
    by_value = _bars(["North", "Central", "South", "East"], [9.0, 7.0, 3.0, 1.0])
    assert by_value["sort"] is None  # the user sorted by value already
    plain = pd.Categorical(["North", "Central", "South", "East"])  # unordered categorical
    df = pd.DataFrame({"c": plain, "v": [3.0, 9.0, 1.0, 7.0]})
    assert ext.chart(df, mark="bar", x="c", y="v").to_dict()["encoding"]["x"]["sort"] == "-y"


def test_explicit_sort_wins_both_ways():
    assert _bars(["2026-01", "2026-02", "2026-03", "2026-04"], sort="-y")["sort"] == "-y"
    assert _bars(["North", "Central", "South", "East"], sort=None)["sort"] is None
    assert _bars(["North", "Central", "South", "East"], sort="x")["sort"] == "x"


def test_sort_applies_to_bars_on_nominal_axes_only():
    m, s = _frames()["matrix"], _frames()["series"]
    assert "sort" not in ext.chart(m, mark="bar", x="p:O", y="n").to_dict()["encoding"]["x"]
    assert "sort" not in ext.chart(s, mark="bar", x="x", y="y").to_dict()["encoding"]["x"]
    df = pd.DataFrame({"c": ["North", "Central", "South", "East"], "v": [3.0, 9.0, 1.0, 7.0]})
    assert "sort" not in ext.chart(df, mark="point", x="c", y="v").to_dict()["encoding"]["x"]
    labelled = ext.chart(df, mark="bar", x="c", y="v", color="v", text=True).to_dict()
    assert labelled["encoding"]["x"]["sort"] == "-y"  # shared by both layers


def test_heatmap_with_integer_labels_uses_discrete_axes():
    """MLE-r5-01: integer class labels on a rect heatmap are categories, not a 0..1 scale."""
    m = pd.DataFrame({"actual": [0, 0, 1, 1], "predicted": [0, 1, 0, 1], "count": [9, 1, 2, 8]})
    spec = ext.chart(m, mark="rect", x="predicted", y="actual", color="count", text=True).to_dict()
    assert spec["encoding"]["x"]["type"] == "ordinal" and spec["encoding"]["y"]["type"] == "ordinal"
    # an explicit type still wins, and other marks keep numbers quantitative
    spec = ext.chart(m, mark="rect", x="predicted:Q", y="actual", color="count").to_dict()
    assert spec["encoding"]["x"]["type"] == "quantitative"
    assert ext.chart(m, mark="point", x="predicted", y="actual").to_dict()["encoding"]["x"]["type"] == "quantitative"
    assert spec["encoding"]["color"]["type"] == "quantitative"


def test_histogram_from_bin_edges_draws_bars_from_zero(tmp_path):
    """MLE-r5b-01, CV-r5b M1, DA-r5b N1: bars from x to x2 with a count on y are a
    histogram. They must compile to vertical bars from zero, not 5 px dashes."""
    h = pd.DataFrame({"start": [0.0, 0.5, 1.0], "end": [0.5, 1.0, 1.5], "count": [3, 9, 4]})
    spec = ext.chart(h, mark="bar", x="start:Q", x2={"field": "end"}, y="count:Q").to_dict()
    assert spec["encoding"]["y2"] == {"datum": 0}
    plain = ext.chart(pd.DataFrame({"c": ["a", "b"], "v": [2, 5]}), mark="bar", x="c", y="v").to_dict()
    horiz = ext.chart(pd.DataFrame({"c": ["a", "b"], "v": [2, 5]}), mark="bar", x="v", y="c").to_dict()
    assert_bars_from_zero(tmp_path / "baseline.mjs", [("histogram", spec), ("bars", plain), ("horizontal", horiz)])
