"""T1: a cell's uses are its free variables (CV-r2-02, MLE-r2-02, MLE-r1-10)."""

import ast

import pytest
from ekara_core.freevars import free_variables
from ekara_core.graph import build_graph, cell_warnings
from ekara_core.notebook.percent import parse_percent


def fv(src):
    return free_variables(ast.parse(src)) - {"print", "range", "open", "len", "ValueError"}


@pytest.mark.parametrize(("src", "want"), [
    # loops: the target is bound by the cell itself
    ("for p in ['x']:\n    y = p\nprint(y)", set()),
    ("for i, (a, b) in enumerate(pairs):\n    t = a + b + i", {"enumerate", "pairs"}),
    # with … as
    ("with open(path) as f:\n    data = f.read()", {"path"}),
    # comprehensions: targets are local; the first iterable is read outside
    ("cols = [f'f{i}' for i in range(n)]", {"n"}),
    ("[y for x in xs for y in x if y > lim]", {"xs", "lim"}),
    ("{k: v for k, v in items.items()}", {"items"}),
    ("s = sum(v * w for v in vals)", {"sum", "w", "vals"}),
    # lambdas: parameters are local, defaults are read outside
    ("g = lambda a, b=k: a + b + c", {"k", "c"}),
    # function bodies: parameters and locals are not uses; free names are
    ("def h(x):\n    t = x * scale\n    return t\nr = h(df)", {"scale", "df"}),
    ("def fact(n):\n    return 1 if n < 2 else n * fact(n - 1)", set()),
    # try/except
    ("try:\n    v = risky()\nexcept KeyError as e:\n    msg = str(e)", {"risky", "KeyError", "str"}),
    # read before own write is a use; write before read is not
    ("df = df.dropna()", {"df"}),
    ("x = 1\ny = x + 1", set()),
    ("total += amount", {"total", "amount"}),
    ("d[k] = 1", {"d", "k"}),
    ("import numpy as np\nm = np.mean(a)", {"a"}),
    ("if (n := compute()) > 3:\n    z = n", {"compute"}),
    ("class A:\n    z = base\n    def m(self):\n        return other", {"base", "other"}),
    ("del tmp", {"tmp"}),
])
def test_free_variables(src, want):
    assert fv(src) == want


CV_REPRO = """# %% id=b000001
for p in ["x"]:
    y = p
print(y)

# %% id=b000002
for p in ["z"]:
    print(p)
"""

ML_NOTEBOOK = """# %% id=d000001
import pandas as pd
cols = [f"f{i}" for i in range(3)]
df = pd.DataFrame([[1, 2, 3]], columns=cols)

# %% id=d000002
with open(__file__ if False else "data.txt", "w") as f:
    f.write("x")
for i in range(3):
    print(i)

# %% id=d000003
scaled = df.apply(lambda col: col * 2)
for i in range(2):
    pass

# %% id=d000004
with open("data.txt") as f:
    text = f.read()
"""


def test_no_false_edges_or_warnings():
    for src in (CV_REPRO, ML_NOTEBOOK):
        nb = parse_percent(src)
        assert cell_warnings(nb) == {}
    g = build_graph(parse_percent(CV_REPRO))
    assert g.upstream_direct["b000002"] == frozenset()
    g = build_graph(parse_percent(ML_NOTEBOOK))
    assert g.upstream_direct["d000003"] == frozenset({"d000001"})
    assert g.upstream_direct["d000004"] == frozenset()
    assert g.upstream_direct["d000002"] == frozenset()


@pytest.mark.kernel
@pytest.mark.parametrize("src", [CV_REPRO, ML_NOTEBOOK])
def test_run_all_leaves_every_cell_ok(tmp_path, src):
    from ekara_core.project.service import ProjectService

    from .server.rpcclient import Connected

    (tmp_path / "nb.py").write_text(src)
    svc = ProjectService(tmp_path, start_watcher=False)
    try:
        with Connected(svc) as rpc:
            view = rpc.call("notebook.open", {"path": "nb.py"})
            last = view["cells"][-1]["id"]
            for _ in range(2):  # twice, as the tester did
                rpc.call("notebook.run_all", {"path": "nb.py"})
                rpc.wait_for("cell.finished", lambda p, last=last: p["id"] == last)
                rpc.notifications.clear()
            view = rpc.call("notebook.open", {"path": "nb.py"})
            assert set(view["states"].values()) == {"ok"}, view["states"]
            assert view["warnings"] == {}
    finally:
        svc.close()


def test_sql_reads_tables_not_aliases():
    """DA-r3-03: a column alias that matches a frame name is not an input."""
    from ekara_core.graph import used_names
    from ekara_core.notebook.model import Cell

    known = {"invoices", "joined", "x"}
    sql = Cell("c1", "sql", "SELECT month, count(*) AS invoices FROM joined GROUP BY 1")
    assert used_names(sql, known) == {"joined"}
    cte = Cell("c2", "sql", "WITH t AS (SELECT * FROM x) SELECT * FROM t JOIN joined USING (k)")
    assert used_names(cte, known) == {"x", "joined"}
    broken = Cell("c3", "sql", "SELEC * FROM joined")  # unparsable: identifiers as before
    assert used_names(broken, known) == {"joined"}
