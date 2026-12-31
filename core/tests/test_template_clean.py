"""DA-r5b N2: Clean & validate drops duplicates from `df` itself, so Train, Explore and
Report (which read `df`) use the cleaned rows and no duplicate lands in both splits."""

import pandas as pd
from ekara_core.templates import list_templates


def test_clean_drops_duplicates_from_df():
    clean = next(t for t in list_templates() if t["id"] == "clean-validate")
    cell = next(c["source"] for c in clean["cells"] if "duplicated" in c["source"])
    df = pd.DataFrame({"a": [1, 1, 2, 3, 3, 3], "b": ["x", "x", "y", "z", "z", "w"]})
    ns = {"df": df}
    exec(cell, ns)  # noqa: S102 - our own template
    assert len(ns["df"]) == 4
    assert not ns["df"].duplicated().any()
    assert list(ns["df"].index) == [0, 1, 2, 3]
