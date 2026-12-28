"""Ekara's kernel extension, executed inside every kernel Ekara starts.

It must work in any kernel environment, so it depends only on the standard library and
IPython; pandas and numpy are used when the kernel has them. Nothing here may raise
into user code: every hook swallows its own errors.

What it adds:
- DataFrame display as `application/vnd.ekara.table+json` (DV-01), with the variable
  name when the frame was the cell's last expression and a plain name.
- `ekara.chart(df, mark=..., x=..., y=..., color=...)`: Vega-Lite with inline data (DV-03).
- Row-count metadata `application/vnd.ekara.rowcount+json` on cells that turn
  DataFrames into DataFrames (TR-06). The core calls `expect(used, defined)` before
  each cell with the names from its dependency graph.
- `profile(...)`: column profiles for `data.profile` (DV-02).
"""

import ast
import json
import math
import sys
import types

TABLE_MIME = "application/vnd.ekara.table+json"
ROWCOUNT_MIME = "application/vnd.ekara.rowcount+json"
VEGA_MIME = "application/vnd.vegalite.v5+json"
PROFILE_MIME = "application/vnd.ekara.profile+json"
MAX_ROWS = 500
CHART_MAX_ROWS = 5000
NULL_COUNT_MAX_CELLS = 20_000_000
HIST_BINS = 30

_state = {"ip": None, "last_name": None, "expect": None, "before": {}}


def _is_frame(obj):
    pd = sys.modules.get("pandas")
    return pd is not None and isinstance(obj, pd.DataFrame)


def _json_rows(df):
    return json.loads(df.to_json(orient="values", date_format="iso", double_precision=15, default_handler=str))


def _flat(name):
    if isinstance(name, tuple):
        return " / ".join(str(p) for p in name)
    return "" if name is None else str(name)


def table_json(df, name=None, max_rows=MAX_ROWS):
    """The table payload for a DataFrame: shape, columns, first rows."""
    import pandas as pd

    head = df.head(max_rows)
    index_cols = []
    if not (isinstance(head.index, pd.RangeIndex) and head.index.start == 0 and head.index.step == 1):
        names = list(head.index.names)
        index_cols = [_flat(n) if n is not None else ("index" if len(names) == 1 else f"level_{i}")
                      for i, n in enumerate(names)]
        head = head.reset_index()
        head.columns = index_cols + [_flat(c) for c in df.columns]
    else:
        head = head.copy()
        head.columns = [_flat(c) for c in df.columns]
    columns = []
    for i, (col, dtype) in enumerate(zip(head.columns, head.dtypes, strict=False)):
        entry = {"name": col, "dtype": str(dtype)}
        if i < len(index_cols):
            entry["index"] = True
        columns.append(entry)
    out = {
        "shape": [int(df.shape[0]), int(df.shape[1])],
        "columns": columns,
        "rows": _json_rows(head),
        "truncated": bool(df.shape[0] > max_rows),
    }
    if name:
        out["name"] = name
    return out


# ---- display hooks -------------------------------------------------------------------


def _last_expr_name(ip, raw):
    try:
        code = ip.transform_cell(raw)
        tree = ast.parse(code)
    except Exception:  # noqa: BLE001
        return None
    if tree.body and isinstance(tree.body[-1], ast.Expr) and isinstance(tree.body[-1].value, ast.Name):
        return tree.body[-1].value.id
    return None


def _format_table(df):
    try:
        ip = _state["ip"]
        name = _state["last_name"]
        if name and ip is not None and ip.user_ns.get(name) is not df:
            name = None
        return table_json(df, name)
    except Exception:  # noqa: BLE001
        return None


def _format_series_table(s):
    try:
        return table_json(s.to_frame())
    except Exception:  # noqa: BLE001
        return None


def _no_html(obj):
    return None


def _pre_run_cell(info):
    try:
        ip = _state["ip"]
        _state["last_name"] = _last_expr_name(ip, info.raw_cell or "")
        exp = _state["expect"]
        _state["before"] = {}
        if exp is not None:
            for name in exp["used"]:
                obj = ip.user_ns.get(name)
                if _is_frame(obj):
                    _state["before"][name] = _shape_nulls(obj)
    except Exception:  # noqa: BLE001
        _state["before"] = {}


def _shape_nulls(df):
    nulls = {}
    if df.shape[0] * max(df.shape[1], 1) <= NULL_COUNT_MAX_CELLS:
        try:
            nulls = {_flat(k): int(v) for k, v in df.isna().sum().items()}
        except Exception:  # noqa: BLE001
            nulls = {}
    return {"rows": int(df.shape[0]), "nulls": nulls}


def _post_run_cell(result):
    exp, before = _state["expect"], _state["before"]
    _state["expect"] = None
    _state["before"] = {}
    try:
        if exp is None or not before or not getattr(result, "success", False):
            return
        ip = _state["ip"]
        after = {}
        for name in exp["defined"]:
            obj = ip.user_ns.get(name)
            if _is_frame(obj):
                after[name] = _shape_nulls(obj)
        if not after:
            return
        new_nulls = {}
        for name, info in after.items():
            ref = before.get(name)
            for col, n in info["nulls"].items():
                if ref is not None and col in ref["nulls"]:
                    base = ref["nulls"][col]
                else:
                    base = next((b["nulls"][col] for b in before.values() if col in b["nulls"]), 0)
                if n > base:
                    new_nulls[col] = new_nulls.get(col, 0) + (n - base)
        payload = {
            "inputs": [{"name": k, "rows": v["rows"]} for k, v in before.items()],
            "outputs": [{"name": k, "rows": v["rows"]} for k, v in after.items()],
            "new_nulls": new_nulls,
        }
        from IPython.display import display

        text = ", ".join(f"{i['name']} {i['rows']:,}" for i in payload["inputs"]) + " → " + ", ".join(
            f"{o['name']} {o['rows']:,}" for o in payload["outputs"]
        )
        display({ROWCOUNT_MIME: payload, "text/plain": f"rows: {text}"}, raw=True)
    except Exception as e:  # noqa: BLE001 - never break the user's cell
        _state["last_error"] = repr(e)


def expect(used, defined):
    """Called by the core (silently) before a cell runs."""
    _state["expect"] = {"used": list(used), "defined": list(defined)}


# ---- charts ----------------------------------------------------------------------------


def _vl_type(series):
    import pandas as pd

    if pd.api.types.is_bool_dtype(series):
        return "nominal"
    if pd.api.types.is_numeric_dtype(series):
        return "quantitative"
    if pd.api.types.is_datetime64_any_dtype(series):
        return "temporal"
    return "nominal"


class Chart:
    """A Vega-Lite chart with inline data; displays as `application/vnd.vegalite.v5+json`."""

    def __init__(self, spec):
        self.spec = spec

    def _repr_mimebundle_(self, include=None, exclude=None):
        n = len(self.spec.get("data", {}).get("values", []))
        return {VEGA_MIME: self.spec, "text/plain": f"<ekara.chart {self.spec.get('mark')} · {n} rows>"}

    def to_dict(self):
        return self.spec


def chart(df, mark="bar", x=None, y=None, color=None, title=None, **encoding):
    """Build a Vega-Lite chart from a DataFrame.

    `x`, `y` and `color` name columns; append `:Q`, `:N`, `:O` or `:T` to force a type.
    Extra keyword arguments are added to the encoding as Vega-Lite channel objects.
    """
    import pandas as pd

    if isinstance(df, pd.Series):
        df = df.reset_index()
    if not isinstance(df, pd.DataFrame):
        raise TypeError("ekara.chart expects a pandas DataFrame")
    data = df
    if not (isinstance(df.index, pd.RangeIndex) and df.index.start == 0):
        data = df.reset_index()
    data = data.copy()
    data.columns = [_flat(c) for c in data.columns]
    enc = {}
    types_ = {"Q": "quantitative", "N": "nominal", "O": "ordinal", "T": "temporal"}
    for channel, field in (("x", x), ("y", y), ("color", color)):
        if field is None:
            continue
        if isinstance(field, dict):
            enc[channel] = field
            continue
        name, _, t = str(field).partition(":")
        if name not in data.columns:
            raise KeyError(f"column {name!r} not in the DataFrame")
        enc[channel] = {"field": name, "type": types_.get(t.upper(), None) or _vl_type(data[name])}
    for channel, value in encoding.items():
        enc[channel] = value
    truncated = len(data) > CHART_MAX_ROWS
    values = json.loads(
        data.head(CHART_MAX_ROWS).to_json(orient="records", date_format="iso", double_precision=15, default_handler=str)
    )
    spec = {
        "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
        "data": {"values": values},
        "mark": mark if isinstance(mark, dict) else {"type": mark, "tooltip": True},
        "encoding": enc,
        "usermeta": {"ekara": {"rows": len(data), "truncated": bool(truncated)}},
    }
    if title:
        spec["title"] = title
    return Chart(spec)


# ---- profiles --------------------------------------------------------------------------


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


def profile_frame(df, column=None):
    import numpy as np
    import pandas as pd

    cols = [column] if column is not None else list(df.columns)
    out = []
    n = len(df)
    for col in cols:
        if col not in df.columns:
            matches = [c for c in df.columns if _flat(c) == str(col)]
            if not matches:
                raise KeyError(f"column {col!r} not found")
            col = matches[0]
        s = df[col]
        nulls = int(s.isna().sum())
        entry = {
            "name": _flat(col),
            "dtype": str(s.dtype),
            "nulls": nulls,
            "null_pct": round(100.0 * nulls / n, 4) if n else 0.0,
        }
        try:
            entry["distinct"] = int(s.nunique(dropna=True))
        except TypeError:  # unhashable values
            entry["distinct"] = None
        nonnull = s.dropna()
        if pd.api.types.is_numeric_dtype(s) and not pd.api.types.is_bool_dtype(s):
            vals = nonnull.astype("float64")
            if len(vals):
                entry.update(min=_num(vals.min()), max=_num(vals.max()),
                             mean=_num(vals.mean()), std=_num(vals.std()))
                finite = vals[np.isfinite(vals)]
                if len(finite):
                    counts, edges = np.histogram(finite, bins=HIST_BINS)
                    entry["histogram"] = {"bins": [float(e) for e in edges],
                                          "counts": [int(c) for c in counts]}
        elif pd.api.types.is_datetime64_any_dtype(s) and len(nonnull):
            entry.update(min=str(nonnull.min()), max=str(nonnull.max()))
        if entry.get("distinct") is not None and len(nonnull):
            top = nonnull.value_counts().head(5)
            entry["top"] = [[json.loads(pd.Series([k]).to_json(orient="values",
                                                              date_format="iso",
                                                              default_handler=str))[0], int(v)]
                            for k, v in top.items()]
        out.append(entry)
    return {"rows": n, "columns": out}


def profile(candidates, column=None):
    """Profile the first DataFrame among `candidates` (variable names); display JSON."""
    from IPython.display import display

    ip = _state["ip"]
    for name in candidates:
        obj = ip.user_ns.get(name)
        if _is_frame(obj):
            result = profile_frame(obj, column)
            result["name"] = name
            display({PROFILE_MIME: result, "text/plain": f"profile of {name}"}, raw=True)
            return
    display({PROFILE_MIME: {"error": "no DataFrame variable found", "candidates": list(candidates)},
             "text/plain": "no DataFrame"}, raw=True)


def digest_frame(name, max_rows=20):
    """A compact digest of a DataFrame variable for the agent (CX-02)."""
    from IPython.display import display

    ip = _state["ip"]
    obj = ip.user_ns.get(name)
    if not _is_frame(obj):
        display({PROFILE_MIME: {"error": f"{name} is not a DataFrame"}, "text/plain": ""}, raw=True)
        return
    display({PROFILE_MIME: {"table": table_json(obj, name, max_rows=max_rows)}, "text/plain": ""}, raw=True)


# ---- install ---------------------------------------------------------------------------


def install(ip):
    from IPython.core.formatters import BaseFormatter
    from traitlets import ObjectName, Unicode

    _state["ip"] = ip

    class _TableFormatter(BaseFormatter):
        format_type = Unicode(TABLE_MIME)
        print_method = ObjectName("_repr_ekara_table_")
        _return_type = (dict,)

    df_fmt = ip.display_formatter
    if TABLE_MIME not in df_fmt.formatters:
        fmt = _TableFormatter(parent=df_fmt)
        df_fmt.formatters[TABLE_MIME] = fmt
        html = df_fmt.formatters["text/html"]
        # pandas 3 reports `pandas` as the module of its classes, pandas 2 the submodule.
        for mod in ("pandas", "pandas.core.frame"):
            fmt.for_type_by_name(mod, "DataFrame", _format_table)
            # The table MIME replaces pandas' HTML; text/plain stays for other clients.
            html.for_type_by_name(mod, "DataFrame", _no_html)
        for mod in ("pandas", "pandas.core.series"):
            fmt.for_type_by_name(mod, "Series", _format_series_table)
        active = list(df_fmt.active_types)
        if TABLE_MIME not in active:
            df_fmt.active_types = active + [TABLE_MIME]
    ip.events.register("pre_run_cell", _pre_run_cell)
    ip.events.register("post_run_cell", _post_run_cell)

    mod = types.ModuleType("ekara")
    mod.__doc__ = "Helpers available in every Ekara kernel."
    mod.chart = chart
    mod.Chart = Chart
    mod.table = table_json
    mod.profile = profile_frame
    sys.modules["ekara"] = mod
    ip.user_ns["ekara"] = mod
    ip.user_ns_hidden["ekara"] = mod
