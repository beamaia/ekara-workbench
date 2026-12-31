"""MLE-r5b-02: the Explore template bins whole-number columns on whole-number edges, so
no bin holds more values than its neighbour (no sawtooth from 30 bins over 1..72)."""

import numpy as np
import pandas as pd
from ekara_core.kernel_ext import ext
from ekara_core.templates import list_templates


def _histogram(df: pd.DataFrame) -> dict:
    explore = next(t for t in list_templates() if t["id"] == "explore")
    cell = next(c["source"] for c in explore["cells"] if "np.histogram" in c["source"])
    shown: list = []
    exec(cell, {"df": df, "ekara": ext, "display": shown.append})  # noqa: S102 - our own template
    assert len(shown) == 1
    return shown[0].to_dict()


def _bins(spec: dict) -> list[dict]:
    return spec["data"]["values"]


def test_integer_column_gets_whole_number_bins():
    tenure = pd.Series(np.tile(np.arange(1, 73), 70), name="tenure")  # every value 70 times
    spec = _histogram(pd.DataFrame({"tenure": tenure}))
    bins = _bins(spec)
    widths = {round(b["end"] - b["start"], 9) for b in bins}
    assert widths == {3.0}  # 72 values in 24 bins of 3
    assert len(bins) == 24
    assert {b["count"] for b in bins} == {210}  # flat data stays flat: no sawtooth
    assert sum(b["count"] for b in bins) == len(tenure)
    assert all(float(b["start"]) % 1 == 0.5 for b in bins)  # edges between whole numbers
    assert "bins of 3" in spec["title"]


def test_few_values_get_one_bar_each():
    df = pd.DataFrame({"rooms": [1, 2, 2, 3, 3, 3, 5]})
    bins = _bins(_histogram(df))
    assert [(b["start"] + 0.5, b["count"]) for b in bins] == [(1, 1), (2, 2), (3, 3), (4, 0), (5, 1)]


def test_floats_keep_30_bins_and_bars_from_zero():
    # shuffled: a unique, monotonic column would be skipped as an ID
    df = pd.DataFrame({"score": np.random.default_rng(1).permutation(np.linspace(0, 1, 301))})
    spec = _histogram(df)
    assert len(_bins(spec)) == 30
    assert spec["encoding"]["y2"] == {"datum": 0}
    assert spec["encoding"]["x"]["title"] == "score"


def test_whole_valued_floats_count_as_integers():
    df = pd.DataFrame({"a": [1.0, 2.0, 2.0, 4.0]})
    assert [b["count"] for b in _bins(_histogram(df))] == [1, 2, 0, 1]
