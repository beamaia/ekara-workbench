"""Clean & validate makes `df` from the loaded `raw` without exact duplicates: Train,
Explore and Report (which read `df`) use the cleaned rows (DA-r5b N2), and running it
again gives the same `df` and the same count (DA-r5c minor 1)."""

import contextlib
import io

import pandas as pd
from ekara_core.templates import list_templates


def _cell(tpl_id, needle):
    tpl = next(t for t in list_templates() if t["id"] == tpl_id)
    return next(c["source"] for c in tpl["cells"] if needle in c["source"])


def _run(src, ns):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(src, ns)  # noqa: S102 - our own template
    return out.getvalue()


def test_clean_drops_duplicates_into_df_and_keeps_raw(tmp_path):
    (tmp_path / "data.csv").write_text("a,b\n1,x\n1,x\n2,y\n3,z\n3,z\n3,w\n")
    load = _cell("load-data", "read_csv").replace('"data/orders.csv"', repr(str(tmp_path / "data.csv")))
    ns: dict = {}
    _run(load, ns)
    assert len(ns["raw"]) == 6 and ns["df"] is ns["raw"]
    clean = _cell("clean-validate", "duplicated")
    first = _run(clean, ns)
    assert len(ns["df"]) == 4 and not ns["df"].duplicated().any()
    assert list(ns["df"].index) == [0, 1, 2, 3]
    assert len(ns["raw"]) == 6  # the loaded frame is untouched
    assert first.strip() == "2 duplicate rows dropped: df has 4 rows (raw has 6)"
    # a second run is the same, not "0 duplicate rows dropped"
    second = _run(clean, ns)
    assert second == first
    pd.testing.assert_frame_equal(ns["df"], ns["raw"].drop_duplicates().reset_index(drop=True))


def test_every_template_after_load_reads_df_not_raw():
    # Only Clean & validate reads `raw`: the other sections keep working without it.
    for t in list_templates():
        if t["id"] in ("load-data", "clean-validate"):
            continue
        assert not any("raw" in c["source"].replace("raw=True", "") for c in t["cells"]), t["id"]
