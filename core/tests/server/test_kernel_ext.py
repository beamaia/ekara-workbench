import pytest
from ekara_core.project.service import ProjectService

from .rpcclient import Connected, RpcError

pytestmark = pytest.mark.kernel

TABLE = "application/vnd.ekara.table+json"
ROWS = "application/vnd.ekara.rowcount+json"
VEGA = "application/vnd.vegalite.v5+json"

NB = """# %% id=c000001
import pandas as pd
orders = pd.DataFrame({"m": [1, 1, 2, 3], "amount": [10.0, None, 30.0, 40.0], "k": list("abcd")})
orders

# %% id=c000002
big = orders[orders.m > 1].assign(extra=[None, 1.0])

# %% id=c000003
orders.describe()

# %% id=c000004
ekara.chart(orders, mark="bar", x="k", y="amount", color="m:N")

# %% [sql] id=c000005 as=by_m
# SELECT m, count(*) AS n FROM orders GROUP BY m ORDER BY m

# %% id=c000006
x = 1
"""


@pytest.fixture
def project(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    svc = ProjectService(tmp_path, start_watcher=False)
    yield svc
    svc.close()


def _run_all(rpc):
    rpc.call("notebook.open", {"path": "nb.py"})
    rpc.call("notebook.run_all", {"path": "nb.py"})
    rpc.wait_for("cell.finished", lambda p: p["id"] == "c000006")
    return {e["id"]: e for e in rpc.events("cell.finished")}


def test_table_rowcount_chart_sql(project):
    with Connected(project) as rpc:
        fin = _run_all(rpc)
        assert all(f["run"]["status"] == "ok" for f in fin.values())
        t = fin["c000001"]["outputs"][0]["data"][TABLE]
        assert t["name"] == "orders" and t["shape"] == [4, 3]
        assert t["columns"][0] == {"name": "m", "dtype": "int64"}
        assert t["rows"][1] == [1, None, "b"] and t["truncated"] is False
        assert "text/html" not in fin["c000001"]["outputs"][0]["data"]

        rc = fin["c000002"]["outputs"][0]["data"][ROWS]
        assert rc == {"inputs": [{"name": "orders", "rows": 4}],
                      "outputs": [{"name": "big", "rows": 2, "from": ["orders"], "change": -2,
                                   "base": "orders"}],
                      "new_nulls": {"extra": 1}}
        # x = 1 is not a frame transformation
        assert fin["c000006"]["outputs"] == []

        desc = fin["c000003"]["outputs"][0]["data"][TABLE]
        assert "name" not in desc and desc["columns"][0]["index"] is True
        assert desc["rows"][0][0] == "count"

        spec = fin["c000004"]["outputs"][0]["data"][VEGA]
        # k is a, b, c, d: already in order, so the data order is kept (DA-rc-02)
        assert spec["encoding"]["x"] == {"field": "k", "type": "nominal", "sort": None}
        assert spec["encoding"]["color"]["type"] == "nominal"
        assert len(spec["data"]["values"]) == 4

        sql_out = fin["c000005"]["outputs"]
        tables = [o["data"][TABLE] for o in sql_out if TABLE in o.get("data", {})]
        assert tables[0]["name"] == "by_m" and tables[0]["shape"] == [3, 2]
        assert any(ROWS in o.get("data", {}) for o in sql_out)


def test_data_profile(project):
    with Connected(project) as rpc:
        _run_all(rpc)
        prof = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001"})
        assert prof["source"] == "kernel" and prof["name"] == "orders"
        amount = next(c for c in prof["columns"] if c["name"] == "amount")
        assert amount["nulls"] == 1 and amount["null_pct"] == 25.0
        assert amount["min"] == 10.0 and amount["max"] == 40.0
        assert sum(amount["histogram"]["counts"]) == 3
        assert next(c for c in prof["columns"] if c["name"] == "k")["top"][0][1] == 1
        assert "run_id" not in prof  # not recorded unless asked (record: true)

        one = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001", "column": "m"})
        assert [c["name"] for c in one["columns"]] == ["m"] and one["columns"][0]["distinct"] == 3
        with pytest.raises(RpcError) as e:
            rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001", "column": "nope"})
        assert e.value.kind == "not_found"

        rpc.call("kernel.restart", {"path": "nb.py"})
        # Cached per (cell run, column): the full-frame result survives the restart.
        assert rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001"})["source"] == "kernel"
        # Not profiled before: computed from the stored output, which holds all 4 rows.
        stored = rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000001", "column": "k"})
        assert stored["source"] == "output" and stored["total_rows"] == 4
        with pytest.raises(RpcError) as e:
            rpc.call("data.profile", {"path": "nb.py", "cell_id": "c000006"})
        assert e.value.kind == "no_dataframe"
