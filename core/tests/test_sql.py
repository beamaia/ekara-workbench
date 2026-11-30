import pandas as pd
import pytest
from ekara_core.notebook.model import Cell, FormatError
from ekara_core.sql import sql_result_name, sql_to_python


def run(cell, ns):
    exec(sql_to_python(cell), ns)  # noqa: S102 - executing generated code is the test
    return ns


def test_queries_dataframe_in_namespace():
    ns = run(
        Cell("s", "sql", "SELECT m, count(*) AS n FROM orders GROUP BY m ORDER BY m"),
        {"orders": pd.DataFrame({"m": [1, 1, 2]})},
    )
    assert ns["df_s"].to_dict("list") == {"m": [1, 2], "n": [2, 1]}


def test_quotes_survive():
    ns = run(Cell("q", "sql", "SELECT '\"\"\"' AS a, '''' AS b"), {})
    assert ns["df_q"].iloc[0].tolist() == ['"""', "'"]


def test_result_name_override_and_validation():
    assert sql_result_name(Cell("x-1", "sql", "", {"as": "monthly"})) == "monthly"
    assert sql_result_name(Cell("x-1", "sql", "")) == "df_x_1"
    with pytest.raises(FormatError):
        sql_result_name(Cell("x", "sql", "", {"as": "class"}))


def test_non_sql_cell_rejected():
    with pytest.raises(FormatError):
        sql_to_python(Cell("p", "python", "1"))


def test_does_not_pollute_namespace():
    ns = run(Cell("s", "sql", "SELECT 1 AS a"), {})
    assert not [k for k in ns if k not in ("__builtins__", "df_s", "__ekara_duckdb")]


@pytest.mark.parametrize("src", ["-- just a comment", ""])
def test_sql_without_result_assigns_none(src):
    ns = run(Cell("s", "sql", src), {})
    assert ns["df_s"] is None
