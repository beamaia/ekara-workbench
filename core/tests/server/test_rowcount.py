"""Row-count strip correctness (DA-r1-01, DA-r1-02, CV-r1-05) and heatmap text (CV-r1-07)."""

import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected

pytestmark = pytest.mark.kernel

ROWS = "application/vnd.ekara.rowcount+json"
VEGA = "application/vnd.vegalite.v5+json"

NB = """# %% id=c000001
import pandas as pd
orders = pd.DataFrame({"customer_id": [1, 2, 3, 7, 7, 8], "amount": [1.0, 2.0, 3.0, 4.0, 5.0, None]})
cm = pd.DataFrame({"p": [1, 0, 2], "q": [0, 3, 1], "r": [4, 1, 0]}, index=["p", "q", "r"])

# %% id=c000002
customers = pd.DataFrame({"customer_id": [1, 2, 3, 7, 7, 8], "name": list("abcdde")})
joined = orders.merge(customers, on="customer_id", how="left")
joined

# %% id=c000003
cmlong = cm.stack().reset_index(name="count")
cmlong.columns = ["y_true", "y_pred", "count"]

# %% id=c000004
clean = orders.dropna()

# %% id=c000005
heat = ekara.chart(cmlong, mark="rect", x="y_pred", y="y_true", color="count", text=True)
heat

# %% [sql] id=c000006 as=big_orders
# SELECT * FROM orders WHERE amount > 2

# %% id=c000007
pd.merge(clean, customers.drop_duplicates("customer_id"), on="customer_id")

# %% id=c000008
by_customer = orders.groupby("customer_id", as_index=False)["amount"].sum()

# %% [sql] id=c000009 as=per_customer
# SELECT customer_id, sum(amount) AS s FROM orders GROUP BY customer_id

# %% id=c000010
joined2 = orders.merge(customers, on="customer_id", how="left")

# %% [sql] id=c000011 as=counts
# SELECT customer_id, count(*) AS cm FROM orders GROUP BY 1
"""


@pytest.fixture
def fin(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path, start_watcher=False)
    with Connected(svc) as rpc:
        rpc.call("notebook.open", {"path": "nb.py"})
        rpc.call("notebook.run_all", {"path": "nb.py"})
        rpc.wait_for("cell.finished", lambda p: p["id"] == "c000011")
        first = {e["id"]: e for e in rpc.events("cell.finished")}
        # re-run the join cell: the old `joined` and `customers` must not count as inputs
        rpc.call("cell.run", {"path": "nb.py", "ids": ["c000002"]})
        rerun = rpc.wait_for("cell.finished", lambda p: p["id"] == "c000002"
                             and p["run"]["run_id"] != first["c000002"]["run"]["run_id"])
        yield first, rerun
    svc.close()


def _strip(event):
    found = [o["data"][ROWS] for o in event["outputs"] if ROWS in o.get("data", {})]
    return found[0] if found else None


def test_join_fanout_compares_to_left_input(fin):
    first, rerun = fin
    for ev in (first["c000002"], rerun):
        s = _strip(ev)
        assert s["inputs"] == [{"name": "orders", "rows": 6}]
        out = {o["name"]: o for o in s["outputs"]}
        assert out["customers"]["from"] == [] and "change" not in out["customers"]
        assert out["joined"] == {"name": "joined", "rows": 8, "from": ["orders"], "change": 2,
                                  "base": "orders"}
        assert s["fanout"]["left"] == "orders" and s["fanout"]["output"] == "joined"
        assert s["fanout"]["key"] == ["customer_id"]
        assert s["fanout"]["duplicated_keys"] == 1 and s["fanout"]["example"] == [7]


def test_reshape_is_not_a_fanout(fin):
    s = _strip(fin[0]["c000003"])
    out = {o["name"]: o for o in s["outputs"]}
    assert out["cmlong"] == {"name": "cmlong", "rows": 9, "from": ["cm"], "change": 6,
                              "base": "cm"}
    assert "fanout" not in s


def test_filter_and_sql(fin):
    s = _strip(fin[0]["c000004"])
    assert s["outputs"] == [{"name": "clean", "rows": 5, "from": ["orders"], "change": -1,
                             "base": "orders"}]
    sql = _strip(fin[0]["c000006"])
    assert sql["outputs"][0]["from"] == ["orders"] and sql["outputs"][0]["change"] == -3
    assert "kind" not in s["outputs"][0] and "kind" not in sql["outputs"][0]


def test_aggregate_is_labelled(fin):
    s = _strip(fin[0]["c000008"])
    assert s["outputs"] == [{"name": "by_customer", "rows": 5, "from": ["orders"], "change": -1,
                             "kind": "aggregate", "base": "orders"}]
    sql = _strip(fin[0]["c000009"])
    assert sql["outputs"][0]["kind"] == "aggregate" and sql["outputs"][0]["change"] == -1


def test_unique_key_merge_has_no_fanout(fin):
    assert _strip(fin[0]["c000007"]) is None  # an expression output defines no frame


def test_heatmap_text_layer(fin):
    spec = next(o["data"][VEGA] for o in fin[0]["c000005"]["outputs"] if VEGA in o.get("data", {}))
    assert spec["encoding"]["x"]["field"] == "y_pred"
    rect, text = spec["layer"]
    assert rect["mark"]["type"] == "rect" and rect["encoding"]["color"]["field"] == "count"
    assert text["mark"]["type"] == "text" and text["encoding"]["text"]["field"] == "count"
    # T10: label colour per cell from the cell's own (viridis) colour
    assert rect["encoding"]["color"]["scale"] == {"scheme": "viridis"}
    assert text["encoding"]["color"]["field"] == "__ekara_text_color"
    colors = {row["count"]: row["__ekara_text_color"] for row in spec["data"]["values"]}
    assert colors[0] == "white" and colors[4] == "black"


def test_join_base_is_the_left_frame_when_both_preexist(fin):
    """DA-r3-01: both frames exist before the join cell."""
    s = _strip(fin[0]["c000010"])
    out = s["outputs"][0]
    assert out["from"] == ["orders", "customers"] and out["base"] == "orders"
    assert out["change"] == 2 and s["fanout"]["left"] == "orders"
    assert {i["name"] for i in s["inputs"]} == {"orders", "customers"}


def test_sql_alias_is_not_an_input(fin):
    """DA-r3-03: `count(*) AS cm` does not read the frame `cm`."""
    s = _strip(fin[0]["c000011"])
    assert s["inputs"] == [{"name": "orders", "rows": 6}]
    assert s["outputs"][0]["from"] == ["orders"] and s["outputs"][0]["kind"] == "aggregate"
