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
import re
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
        raw = info.raw_cell or ""
        _state["last_name"] = _last_expr_name(ip, raw)
        _state["raw"] = raw
        exp = _state["expect"]
        _state["before"] = {}
        _state["before_frames"] = {}
        if exp is not None:
            for name in exp["inputs"]:
                obj = ip.user_ns.get(name)
                if _is_frame(obj):
                    _state["before"][name] = _shape_nulls(obj)
                    _state["before_frames"][name] = obj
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


def _loads_in_order(node):
    """Names read in an expression, in source order (not ast.walk's breadth-first order)."""
    names = [n for n in ast.walk(node) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)]
    names.sort(key=lambda n: (n.lineno, n.col_offset))
    seen = []
    for n in names:
        if n.id not in seen:
            seen.append(n.id)
    return seen


def _targets(stmt):
    if isinstance(stmt, ast.Assign):
        nodes = stmt.targets
    elif isinstance(stmt, (ast.AnnAssign, ast.AugAssign)):
        nodes = [stmt.target]
    else:
        return []
    names = []
    for t in nodes:
        for n in ast.walk(t):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
                names.append(n.id)
    return names


def _literal(node):
    try:
        return ast.literal_eval(node)
    except (ValueError, SyntaxError, TypeError):
        return None


def _merge_info(value):
    """(left, right, keys) for `a.merge(b, on=...)`, `a.join(b)` or `pd.merge(a, b, ...)`."""
    for call in ast.walk(value):
        if not isinstance(call, ast.Call):
            continue
        f = call.func
        left = right = None
        if isinstance(f, ast.Attribute) and f.attr in ("merge", "join"):
            if isinstance(f.value, ast.Name) and f.value.id not in ("pd", "pandas"):
                left = f.value.id
                right = call.args[0].id if call.args and isinstance(call.args[0], ast.Name) else None
            elif len(call.args) >= 2:  # pd.merge(a, b)
                left = call.args[0].id if isinstance(call.args[0], ast.Name) else None
                right = call.args[1].id if isinstance(call.args[1], ast.Name) else None
        elif isinstance(f, ast.Name) and f.id == "merge" and len(call.args) >= 2:
            left = call.args[0].id if isinstance(call.args[0], ast.Name) else None
            right = call.args[1].id if isinstance(call.args[1], ast.Name) else None
        if left is None:
            continue
        keys = None
        for kw in call.keywords:
            if kw.arg in ("on", "left_on"):
                v = _literal(kw.value)
                if isinstance(v, str):
                    keys = [v]
                elif isinstance(v, (list, tuple)):
                    keys = [k for k in v if isinstance(k, str)]
        return left, right, keys
    return None


def _lineage(raw, inputs, defined):
    """For each assigned name: the input frames it derives from (in order of first use),
    and merge details when it is made by a join or merge."""
    ip = _state["ip"]
    try:
        tree = ast.parse(ip.transform_cell(raw))
    except Exception:  # noqa: BLE001
        return {}, {}
    deps = {}
    merges = {}
    aggregates = set()
    for stmt in tree.body:
        targets = _targets(stmt)
        if not targets:
            continue
        value = getattr(stmt, "value", None)
        loads = _loads_in_order(value) if value is not None else []
        if isinstance(stmt, ast.AugAssign):
            loads = [t for t in targets if t not in loads] + loads
        resolved = []
        for n in loads:
            src = deps.get(n, [n] if n in inputs else [])
            for x in src:
                if x not in resolved:
                    resolved.append(x)
        info = _merge_info(value) if value is not None else None
        agg = value is not None and (_is_aggregate(value) or any(n in aggregates for n in loads))
        for t in targets:
            deps[t] = list(resolved)
            if agg:
                aggregates.add(t)
            else:
                aggregates.discard(t)
            if info is not None:
                left, right, keys = info
                left_src = deps.get(left, [left]) if left not in inputs else [left]
                merges[t] = {"left": left_src[0] if left_src else left, "left_var": left,
                             "right": right, "keys": keys}
    _state["aggregates"] = aggregates
    return deps, merges


_AGG_ATTRS = {"groupby", "agg", "aggregate", "pivot_table", "pivot", "value_counts",
              "resample", "crosstab", "describe"}
_SQL_AGG = re.compile(r"\bgroup\s+by\b|\b(count|sum|avg|mean|min|max|median)\s*\(", re.IGNORECASE)


def _is_aggregate(value):
    """A group-by or aggregate expression: fewer rows are expected, not lost."""
    for n in ast.walk(value):
        if isinstance(n, ast.Attribute) and n.attr in _AGG_ATTRS:
            return True
        if isinstance(n, ast.Name) and n.id in ("crosstab", "pivot_table"):
            return True
    return False


def _fanout(out_name, out_rows, merge, before, before_frames):
    left = merge["left"]
    if left not in before or out_rows <= before[left]["rows"]:
        return None
    left_rows = before[left]["rows"]
    info = {"output": out_name, "left": left, "factor": round(out_rows / left_rows, 4) if left_rows else None}
    ip = _state["ip"]
    right = ip.user_ns.get(merge["right"]) if merge.get("right") else None
    keys = merge.get("keys")
    left_df = before_frames.get(left)
    if keys is None and _is_frame(right) and _is_frame(left_df):
        common = [c for c in left_df.columns if c in right.columns]
        keys = common or None
    if keys:
        info["key"] = [_flat(k) for k in keys]
        if _is_frame(right) and all(k in right.columns for k in keys):
            dup = right[right.duplicated(subset=keys, keep=False)]
            n = int(right.duplicated(subset=keys).sum())
            if n:
                info["duplicated_keys"] = n
                first = [v.item() if hasattr(v, "item") else v for v in dup.iloc[0][keys].tolist()]
                info["example"] = json.loads(json.dumps(first, default=str))
    return info


def _post_run_cell(result):
    exp, before = _state["expect"], _state["before"]
    before_frames = _state.get("before_frames", {})
    _state["expect"] = None
    _state["before"] = {}
    _state["before_frames"] = {}
    try:
        if exp is None or not before or not getattr(result, "success", False):
            return
        ip = _state["ip"]
        inputs = [n for n in exp["inputs"] if n in before]
        if exp.get("sql"):
            deps = {name: list(inputs) for name in exp["defined"]}
            merges = {}
            aggregates = set(exp["defined"]) if _SQL_AGG.search(_state.get("raw", "")) else set()
        else:
            _state["aggregates"] = set()
            deps, merges = _lineage(_state.get("raw", ""), set(inputs), exp["defined"])
            aggregates = _state.get("aggregates", set())
        outputs = []
        new_nulls = {}
        fanout = None
        for name in exp["defined"]:
            obj = ip.user_ns.get(name)
            if not _is_frame(obj):
                continue
            info = _shape_nulls(obj)
            src = [n for n in deps.get(name, []) if n in before]
            entry = {"name": name, "rows": info["rows"], "from": src}
            if name in aggregates and src:
                entry["kind"] = "aggregate"  # fewer rows by design, not data loss
            merge = merges.get(name)
            primary = merge["left"] if merge and merge["left"] in before else (src[0] if src else None)
            if primary is not None and primary in src:
                # The base comes first, and is named, so nobody has to guess it (DA-r3-01).
                entry["from"] = [primary] + [n for n in src if n != primary]
            if primary is not None:
                entry["base"] = primary
                change = info["rows"] - before[primary]["rows"]
                entry["change"] = change
                ref = before[primary]["nulls"]
                for col, n in info["nulls"].items():
                    base = ref.get(col, 0)
                    if n > base:
                        new_nulls[col] = new_nulls.get(col, 0) + (n - base)
                if merge and fanout is None:
                    fanout = _fanout(name, info["rows"], merge, before, before_frames)
            outputs.append(entry)
        if not any(o["from"] for o in outputs):
            return  # not a frame -> frame transformation
        payload = {
            "inputs": [{"name": k, "rows": before[k]["rows"]} for k in inputs],
            "outputs": outputs,
            "new_nulls": new_nulls,
        }
        if fanout:
            payload["fanout"] = fanout
        from IPython.display import display

        parts = []
        for o in outputs:
            if o["from"]:
                ch = o.get("change")
                sign = f" ({ch:+,})" if ch is not None else ""
                parts.append(f"{', '.join(o['from'])} → {o['name']} {o['rows']:,}{sign}")
        text = "rows: " + "; ".join(parts)
        if fanout:
            text += f"; fan-out {fanout['factor']}x"
            if fanout.get("key"):
                text += f" on {', '.join(fanout['key'])}"
        display({ROWCOUNT_MIME: payload, "text/plain": text}, raw=True)
    except Exception as e:  # noqa: BLE001 - never break the user's cell
        _state["last_error"] = repr(e)


def expect(inputs, defined, sql=False):
    """Called by the core (silently) before a cell runs: the cell's real inputs (names
    read before written), the names it defines, and whether it is a SQL cell."""
    _state["expect"] = {"inputs": list(inputs), "defined": list(defined), "sql": bool(sql)}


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


_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august",
           "september", "october", "november", "december"]
_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
_CALENDAR_WORDS = set(_MONTHS) | set(_WEEKDAYS) | {m[:3] for m in _MONTHS} | {
    d[:3] for d in _WEEKDAYS} | {"sept", "tues", "thur", "thurs"}
_PERIOD = re.compile(
    r"^(\d{4}([-/.]\d{1,2}([-/.]\d{1,2})?)?"          # 2026, 2026-01, 2026-01-15
    r"|\d{4}[-/ ]?[qh][1-4]|[qh][1-4][-/ ]?\d{4}"     # 2026-Q1, Q1 2026, 2026H2
    r"|\d{4}-?w\d{1,2}|w\d{1,2}[-/ ]?\d{4}"           # 2026-W05
    r"|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}"               # 15/01/2026
    r"|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ t]\d{1,2}:\d{2}.*"  # datetimes
    r"|[qh][1-4]|fy\d{2,4}(-?[qh][1-4])?)$",
    re.IGNORECASE,
)


def _calendar_word(value):
    """'Jan', 'january 2026', '2026 Jan', 'Mon' -> True."""
    words = [w for w in re.split(r"[\s,/-]+", value.strip().lower()) if w]
    names = [w.rstrip(".") for w in words if not w.isdigit()]
    return bool(names) and all(n in _CALENDAR_WORDS for n in names)


def _numeric_string(value):
    try:
        float(value.replace(",", ""))
    except ValueError:
        return False
    return True


def _keeps_data_order(data, cat_field, val_field):
    """Whether a category axis already has a meaningful order (DA-rc-02).

    Only unordered categories are sorted by value. Dates and periods, month and
    weekday names, numbers in strings, ordered categoricals, and columns that are
    already sorted keep the data order: a wrong re-order misleads, a missing sort
    only looks plain. When in doubt, the data order is kept."""
    import pandas as pd

    try:
        col = data[cat_field]
    except KeyError:
        return True
    if isinstance(col.dtype, pd.CategoricalDtype) and col.dtype.ordered:
        return True
    uniques = list(pd.unique(col.dropna()))
    if len(uniques) < 3:
        return True
    texts = [str(v).strip() for v in uniques]
    if all(_numeric_string(t) for t in texts):
        return True
    if all(_PERIOD.match(t) or _calendar_word(t) for t in texts):
        return True
    try:  # the categories are already in order (sorted by the user, or a range)
        ordered = pd.Series(uniques)
        if ordered.is_monotonic_increasing or ordered.is_monotonic_decreasing:
            return True
    except TypeError:
        return True  # mixed types: no safe judgement
    try:  # already sorted by value
        values = data[val_field].dropna()
        if len(values) > 1 and (values.is_monotonic_increasing or values.is_monotonic_decreasing):
            return True
    except (KeyError, TypeError):
        return True
    return False


def _apply_sort(enc, mark, sort, data=None):
    """Sort the category axis of a bar chart by value (DES-r1-03), but only for
    unordered categories (see `_keeps_data_order`). `sort=` overrides either way:
    `sort=None` keeps the data order, any Vega-Lite sort is applied as given."""
    mark_type = mark.get("type") if isinstance(mark, dict) else mark
    for cat, val in (("x", "y"), ("y", "x")):
        c, v = enc.get(cat), enc.get(val)
        if not isinstance(c, dict) or not isinstance(v, dict) or "sort" in c:
            continue
        if c.get("type") != "nominal" or v.get("type") != "quantitative":
            continue
        if sort is _DEFAULT_SORT:
            if mark_type != "bar":
                return
            if data is not None and _keeps_data_order(data, c.get("field"), v.get("field")):
                c["sort"] = None  # Vega-Lite's null: the order of the data
            else:
                c["sort"] = f"-{val}"
        else:
            c["sort"] = sort  # None keeps the data order
        return


TEXT_COLOR_FIELD = "__ekara_text_color"
# Vega's "viridis" scheme, 11 stops from low to high.
_VIRIDIS = ["#440154", "#482475", "#414487", "#355f8d", "#2a788e", "#21918c",
            "#22a884", "#44bf70", "#7ad151", "#bddf26", "#fde725"]


def _luminance(rgb):
    def lin(c):
        c /= 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (lin(float(x)) for x in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _viridis(t):
    t = min(max(t, 0.0), 1.0) * (len(_VIRIDIS) - 1)
    i = min(int(t), len(_VIRIDIS) - 2)
    f = t - i
    a = [int(_VIRIDIS[i][k:k + 2], 16) for k in (1, 3, 5)]
    b = [int(_VIRIDIS[i + 1][k:k + 2], 16) for k in (1, 3, 5)]
    return [a[j] + (b[j] - a[j]) * f for j in range(3)]


def _label_color(v, lo, hi):
    t = 0.5 if hi == lo else (float(v) - lo) / (hi - lo)
    lum = _luminance(_viridis(t))
    return "black" if (lum + 0.05) / 0.05 >= 1.05 / (lum + 0.05) else "white"


class Chart:
    """A Vega-Lite chart with inline data; displays as `application/vnd.vegalite.v5+json`."""

    def __init__(self, spec):
        self.spec = spec

    def _repr_mimebundle_(self, include=None, exclude=None):
        n = len(self.spec.get("data", {}).get("values", []))
        return {VEGA_MIME: self.spec, "text/plain": f"<ekara.chart {self.spec.get('mark')} · {n} rows>"}

    def to_dict(self):
        return self.spec


_DEFAULT_SORT = object()


def chart(df, mark="bar", x=None, y=None, color=None, title=None, text=None,
          sort=_DEFAULT_SORT, **encoding):
    """Build a Vega-Lite chart from a DataFrame.

    Bars on a nominal axis are sorted by value, largest first (`sort="-y"`, or
    `"-x"` for horizontal bars). Pass `sort=None` to keep the data's order, or any
    Vega-Lite sort for the category axis (`"x"`, `"-y"`, a list of values).
    Ordinal and temporal axes keep their own order.

    `x`, `y` and `color` name columns; append `:Q`, `:N`, `:O` or `:T` to force a type.
    `text=True` adds a layer that writes each value on the mark (the `color` field,
    e.g. counts on a `mark="rect"` heatmap); `text="col"` writes that column instead.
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
    mark_type = mark.get("type") if isinstance(mark, dict) else mark
    for channel, field in (("x", x), ("y", y), ("color", color)):
        if field is None:
            continue
        if isinstance(field, dict):
            enc[channel] = field
            continue
        name, _, t = str(field).partition(":")
        if name not in data.columns:
            cols = ", ".join(repr(c) for c in data.columns)
            raise KeyError(f"column {name!r} not in the DataFrame; columns are: {cols}")
        vl_type = types_.get(t.upper(), None) or _vl_type(data[name])
        if not t and channel in ("x", "y") and mark_type == "rect" and vl_type == "quantitative":
            # A heatmap's axes are categories: integer class labels would otherwise draw a
            # continuous 0..1 scale with one solid block (MLE-r5-01). `:Q` still forces it.
            vl_type = "ordinal"
        enc[channel] = {"field": name, "type": vl_type}
    for channel, value in encoding.items():
        enc[channel] = value
    # Bars from x to x2 with a quantitative y are a histogram from bin edges. Vega-Lite reads
    # x/x2 as a ranged horizontal bar and draws a 5 px dash at each y, on a scale without zero
    # (MLE-r5b-01). The second edge at zero makes them vertical bars from the zero line; the
    # same holds the other way round. (`bin: "binned"` also works in plain Vega-Lite, but it
    # stacks, and stacked bars with the app's rounded ends draw with no width.)
    if mark_type == "bar":
        for along, across in (("x", "y"), ("y", "x")):
            a_enc, c_enc = enc.get(along), enc.get(across)
            if (f"{along}2" in enc and f"{across}2" not in enc and isinstance(a_enc, dict)
                    and isinstance(c_enc, dict) and c_enc.get("type") == "quantitative"
                    and "bin" not in a_enc and "aggregate" not in c_enc):
                enc[f"{across}2"] = {"datum": 0}
    _apply_sort(enc, mark, sort, data)
    truncated = len(data) > CHART_MAX_ROWS
    values = json.loads(
        data.head(CHART_MAX_ROWS).to_json(orient="records", date_format="iso", double_precision=15, default_handler=str)
    )
    base_mark = mark if isinstance(mark, dict) else {"type": mark, "tooltip": True}
    spec = {
        "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
        "data": {"values": values},
        "usermeta": {"ekara": {"rows": len(data), "truncated": bool(truncated)}},
    }
    if text:
        if text is True:
            if "color" not in enc or "field" not in enc["color"]:
                raise ValueError("text=True writes the color field's values; pass color= or text='col'")
            text_field = enc["color"]["field"]
        else:
            text_field = str(text)
            if text_field not in data.columns:
                cols = ", ".join(repr(c) for c in data.columns)
                raise KeyError(f"column {text_field!r} not in the DataFrame; columns are: {cols}")
        text_enc = {"field": text_field, "type": _vl_type(data[text_field])}
        if text_enc["type"] == "quantitative" and not pd.api.types.is_integer_dtype(data[text_field]):
            text_enc["format"] = ".3~g"
        text_layer_enc = {"text": text_enc}
        color_enc = enc.get("color", {})
        color_field = color_enc.get("field")
        if color_field and pd.api.types.is_numeric_dtype(data[color_field]) and "scale" not in color_enc:
            # A fixed scheme in the spec (it wins over the theme), so the label colour
            # can be chosen per cell from the cell's own colour: black or white,
            # whichever contrasts more (T10, CV-r2-04).
            color_enc["scale"] = {"scheme": "viridis"}
            lo, hi = float(data[color_field].min()), float(data[color_field].max())
            for row in values:
                v = row.get(color_field)
                row[TEXT_COLOR_FIELD] = _label_color(v, lo, hi) if isinstance(v, (int, float)) else "black"
            text_layer_enc["color"] = {"field": TEXT_COLOR_FIELD, "type": "nominal",
                                       "scale": None, "legend": None}
        spec["encoding"] = {k: v for k, v in enc.items() if k in ("x", "y")}
        spec["layer"] = [
            {"mark": base_mark, "encoding": {k: v for k, v in enc.items() if k not in ("x", "y")}},
            {"mark": {"type": "text", "baseline": "middle"}, "encoding": text_layer_enc},
        ]
        if "color" in text_layer_enc:
            # The label colours are literal values (scale: null); a colour scale shared
            # with the marks would not compile (CV-r3-01).
            spec["resolve"] = {"scale": {"color": "independent"}}
    else:
        spec["mark"] = base_mark
        spec["encoding"] = enc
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
                q = vals.quantile([0.25, 0.5, 0.75])
                entry.update(p25=_num(q.iloc[0]), p50=_num(q.iloc[1]), p75=_num(q.iloc[2]))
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


def profile(candidates, column=None, expected=None):
    """Profile the first DataFrame among `candidates` (variable names); display JSON.
    `expected` maps a name to the shape its cell produced: a frame of another shape
    was reassigned since, so it is not the cell's output and is skipped."""
    from IPython.display import display

    ip = _state["ip"]
    expected = expected or {}
    for name in candidates:
        obj = ip.user_ns.get(name)
        if _is_frame(obj) and (name not in expected or list(obj.shape) == list(expected[name])):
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


# ---- the kernel's DataFrames, for the agent (CV-r5 M3, MLE-r5-04) -----------------------

FRAMES_MIME = "application/vnd.ekara.frames+json"


def frames(limit=50):
    """Every pandas DataFrame bound to a user variable, with its shape and columns.
    Names starting with "_" and IPython's own variables are left out."""
    from IPython.display import display

    ip = _state["ip"]
    hidden = getattr(ip, "user_ns_hidden", {})
    out = []
    for name, obj in list(ip.user_ns.items()):
        if name.startswith("_") or name in hidden or not _is_frame(obj):
            continue
        out.append({"name": name, "shape": [int(obj.shape[0]), int(obj.shape[1])],
                    "columns": [_flat(c) for c in list(obj.columns)[:50]]})
        if len(out) >= limit:
            break
    display({FRAMES_MIME: {"frames": out}, "text/plain": ""}, raw=True)


# ---- full-frame slices (data.slice) -----------------------------------------------------

SLICE_MIME = "application/vnd.ekara.slice+json"
FILTER_OPS = ("contains", "eq", "ne", "gt", "lt", "isnull", "notnull")


def flat_frame(df):
    """The frame as the grid sees it: a non-default index as leading columns, flat
    string column names (the same layout as `table_json`)."""
    import pandas as pd

    if not (isinstance(df.index, pd.RangeIndex) and df.index.start == 0 and df.index.step == 1):
        names = list(df.index.names)
        index_cols = [_flat(n) if n is not None else ("index" if len(names) == 1 else f"level_{i}")
                      for i, n in enumerate(names)]
        out = df.reset_index()
        out.columns = index_cols + [_flat(c) for c in df.columns]
        out.index = df.index  # keep the original labels (T3)
        return out, index_cols
    out = df.copy(deep=False)
    out.columns = [_flat(c) for c in df.columns]
    return out, []


def _index_name(index):
    names = [n for n in getattr(index, "names", [index.name]) if n is not None]
    if not names:
        return None
    return " / ".join(_flat(n) for n in names)


def _index_labels(index):
    import pandas as pd

    labels = [list(v) if isinstance(v, tuple) else v for v in index]
    return json.loads(pd.Series(labels, dtype=object).to_json(
        orient="values", date_format="iso", double_precision=15, default_handler=str))


def _coerce(series, value):
    import pandas as pd

    if pd.api.types.is_bool_dtype(series):
        return str(value).lower() in ("true", "1", "yes")
    if pd.api.types.is_numeric_dtype(series):
        return float(value)
    if pd.api.types.is_datetime64_any_dtype(series):
        return pd.Timestamp(value)
    return None  # compare as text


def slice_frame(frame, offset=0, limit=200, sort=None, filter=None, index_cols=(),
                index_name=None):
    """Filter, sort and page an already flat frame (see `flat_frame`). `index` holds
    the original index labels of the returned rows, so sorted or filtered rows keep
    their identity (T3)."""
    import pandas as pd

    mask = pd.Series(True, index=frame.index)
    for f in filter or []:
        col, op, value = f["col"], f["op"], f.get("value")
        if col not in frame.columns:
            raise KeyError(f"column {col!r} not found")
        if op not in FILTER_OPS:
            raise ValueError(f"unknown filter op {op!r}")
        s = frame[col]
        if op == "isnull":
            m = s.isna()
        elif op == "notnull":
            m = s.notna()
        elif op == "contains":
            m = s.notna() & s.astype(str).str.contains(str(value), case=False, regex=False)
        else:
            v = _coerce(s, value)
            left = s if v is not None else s.astype(str)
            v = v if v is not None else str(value)
            m = {"eq": left == v, "ne": left != v, "gt": left > v, "lt": left < v}[op]
        mask &= m.fillna(False).astype(bool)
    out = frame[mask]
    if sort:
        cols = [c["col"] for c in sort]
        for c in cols:
            if c not in out.columns:
                raise KeyError(f"column {c!r} not found")
        out = out.sort_values(cols, ascending=[not c.get("desc", False) for c in sort],
                              na_position="last", kind="mergesort")
    page = out.iloc[offset:offset + limit]
    columns = []
    for i, (col, dtype) in enumerate(zip(frame.columns, frame.dtypes, strict=False)):
        entry = {"name": col, "dtype": str(dtype)}
        if i < len(index_cols):
            entry["index"] = True
        columns.append(entry)
    return {"columns": columns, "rows": _json_rows(page), "total_rows": len(frame),
            "filtered_rows": len(out), "offset": int(offset),
            "index": _index_labels(page.index), "index_name": index_name}


def slice(name, expected_shape, offset, limit, sort, filter):
    """Kernel side of data.slice: display the page, or `{"stale": true}` when the
    variable is gone or no longer the frame the cell produced."""
    from IPython.display import display

    ip = _state["ip"]
    obj = ip.user_ns.get(name)
    if not _is_frame(obj) or (expected_shape and list(obj.shape) != list(expected_shape)):
        display({SLICE_MIME: {"stale": True}, "text/plain": ""}, raw=True)
        return
    frame, index_cols = flat_frame(obj)
    try:
        result = slice_frame(frame, offset, limit, sort, filter, index_cols, _index_name(obj.index))
    except (KeyError, ValueError, TypeError) as e:
        display({SLICE_MIME: {"error": str(e)}, "text/plain": ""}, raw=True)
        return
    result["name"] = name
    display({SLICE_MIME: result, "text/plain": ""}, raw=True)


# ---- install ---------------------------------------------------------------------------


MPL_INK = "#787b8a"  # Night-shift neutral: 4.2:1 on white, 4.45:1 on the #111217 panel
MPL_STYLE = {
    "figure.facecolor": "none",
    "axes.facecolor": "none",
    "savefig.facecolor": "none",
    "savefig.transparent": True,
    "figure.edgecolor": "none",
    "axes.edgecolor": MPL_INK,
    "axes.labelcolor": MPL_INK,
    "xtick.color": MPL_INK,
    "ytick.color": MPL_INK,
    "text.color": MPL_INK,
    "axes.titlecolor": MPL_INK,
    "legend.labelcolor": MPL_INK,
    "legend.frameon": False,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "axes.grid.axis": "y",
    "grid.color": MPL_INK,
    "grid.alpha": 0.25,
    "axes.titleweight": 600,
    "axes.titlelocation": "left",
    "axes.titlesize": 12,
    "axes.titlepad": 10,
    "axes.labelsize": 10,
    "xtick.labelsize": 9,
    "ytick.labelsize": 9,
    "legend.fontsize": 9,
    "font.size": 10,
    "figure.dpi": 110,
}
# The Night-shift chart palette (docs/design/visual): accent, info, ok, warn, error, then
# the other chart tokens and a neutral grey. Saturated enough to read on #111217 and on
# white, so one PNG works in both themes.
MPL_COLORS = ["#8b7bff", "#5ec8ff", "#3ddc97", "#f5b74f", "#ff6b7a", "#ff7ab6", "#4dd4c6",
              "#787b8a"]


class _QuietFontWeights:
    """A logging filter: drops matplotlib's note that it used the nearest font weight."""

    def filter(self, record):
        return "Failed to find font weight" not in record.getMessage()


def _apply_mpl_style():
    """A theme-neutral matplotlib style (DES-r1-04, DES-r3-07): transparent backgrounds,
    mid-grey ink that reads on light and dark, the Night-shift palette, and Geist (bundled
    with Ekara) at UI sizes. A matplotlibrc of the user's own (MATPLOTLIBRC, or one
    matplotlib finds) keeps every key it sets: Ekara's style only fills in the others.
    Opt out with EKARA_MPL_STYLE=off or `matplotlib.rcdefaults()` in a cell."""
    import os

    if os.environ.get("EKARA_MPL_STYLE", "").strip().lower() in ("0", "off", "false", "no"):
        return False
    try:
        import matplotlib
    except ImportError:
        return False
    try:
        from cycler import cycler

        user = {}
        bundled = os.path.join(matplotlib.get_data_path(), "matplotlibrc")
        fname = matplotlib.matplotlib_fname()
        if os.path.realpath(fname) != os.path.realpath(bundled):
            # Only the keys the user's file sets, not the defaults it falls back to.
            user = dict(matplotlib.rc_params_from_file(fname, fail_on_error=False,
                                                       use_default_template=False))
        fonts = globals().get("FONT_DIR")
        if fonts and os.path.isdir(fonts):
            from matplotlib import font_manager

            for name in sorted(os.listdir(fonts)):
                if name.endswith(".ttf"):
                    font_manager.fontManager.addfont(os.path.join(fonts, name))
        # A family list with a font that lacks the semi-bold title weight (DejaVu Sans, say) makes
        # matplotlib log "Failed to find font weight 600 ..., now using 700" into the cell's
        # output on every figure. The nearest weight is the right fallback; drop the note.
        import logging

        log = logging.getLogger("matplotlib.font_manager")
        if not any(isinstance(f, _QuietFontWeights) for f in log.filters):
            log.addFilter(_QuietFontWeights())
        style = dict(MPL_STYLE)
        style["axes.prop_cycle"] = cycler(color=MPL_COLORS)
        sans = [f for f in matplotlib.rcParams["font.sans-serif"] if f not in ("Geist", "Inter")]
        style["font.family"] = ["sans-serif"]
        style["font.sans-serif"] = ["Geist", "Inter", *sans]
        matplotlib.rcParams.update(style)
        if user:
            matplotlib.rcParams.update(user)
    except Exception as e:  # noqa: BLE001 - a style must never break the kernel
        _state["last_error"] = repr(e)
        return False
    _state["mpl_style"] = True
    return True


def _patch_os_exit():
    """`os._exit` kills the kernel before ipykernel's I/O thread has sent what was
    printed just before. Flush and give the sockets a moment first (T6)."""
    import os

    original = getattr(os._exit, "__wrapped__", os._exit)

    def _exit(code=0):
        try:
            sys.stdout.flush()
            sys.stderr.flush()
            import time

            time.sleep(0.2)
        finally:
            original(code)

    _exit.__wrapped__ = original
    os._exit = _exit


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
    _patch_os_exit()
    _apply_mpl_style()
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
