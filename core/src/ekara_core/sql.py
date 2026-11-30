"""SQL cells: translate a SQL cell into Python that runs on DuckDB."""

import keyword

from ekara_core.notebook.model import Cell, FormatError


def sql_result_name(cell: Cell) -> str:
    name = cell.meta.get("as") or "df_" + cell.id.replace("-", "_")
    if not name.isidentifier() or keyword.iskeyword(name):
        raise FormatError(f"invalid SQL result name {name!r} in cell {cell.id!r}")
    return name


def sql_to_python(cell: Cell) -> str:
    if cell.kind != "sql":
        raise FormatError(f"cell {cell.id!r} is not a SQL cell")
    name = sql_result_name(cell)
    # duckdb.sql returns None when there is no result (empty or comment-only SQL, DDL
    # on some versions); the name is then None, which displays nothing.
    return (
        "import duckdb as __ekara_duckdb\n"
        f"{name} = getattr(__ekara_duckdb.sql({cell.source!r}), 'df', lambda: None)()\n"
        f"{name}\n"
    )
