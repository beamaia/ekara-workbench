# Round 4: backend report (release candidate)

Author: backend developer. Branch `v1-app`. Commit `fffe918`, plus this report. `docs/v1/round4-triage.md` was binding.

## Contract changes (read first)

`docs/v1/rpc.md` is now **v0.4**. Every change is additive.

1. **Labelled charts** (`text=True` with a numeric colour) now carry `"resolve": {"scale": {"color": "independent"}}`.
2. **RowCount outputs** gain `base: string`: the input that `change` is measured against. For `a.merge(b)` / `a.join(b)` / `pd.merge(a, b)` that is the left frame; otherwise it is the first input read. `from` now lists `base` first and the other inputs in source order. Before, it was in `ast.walk` order, which put `customers` before `orders`.
3. **`agent.tool_call`** (status `done`) and `TurnSummary.tool_calls[]` gain `images?: {count, seen, note?}`. For a model without vision, `seen` is `false` and `note` is "This model can't see images; it got their size and type only." The `result_summary` also ends with "N image(s) not visible to this model".
4. **SQL inputs** (behaviour change, no shape change): a SQL cell's inputs, and its dependency edges, are the tables DuckDB's parser finds in the query. Column aliases are no longer inputs.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
250 passed in 115.35s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

The suite went from 244 tests to 250.

| New tests | Covers |
|---|---|
| `test_chart_compiles.py` | The cross-boundary chart test (details below). Also asserts the heatmap spec carries the independent colour resolve and the per-cell label colours. |
| `test_rowcount.py` | Both frames exist before the join cell: `from == ["orders", "customers"]`, `base == "orders"`, change +2, fan-out left `orders`. A SQL `count(*) AS cm`, where `cm` is a frame, lists only `orders`. |
| `test_freevars.py` | SQL tables, not aliases. Also covers a CTE, and the fallback for unparsable SQL. |
| `agent/test_images.py` | A non-vision tool call's `done` event carries `images {count: 2, seen: false, note}` and the summary text. A vision call carries `seen: true`. |

**How `test_chart_compiles.py` works:**
- It builds 112 specs: every mark (bar, line, point, area, rect, tick, circle, square, text), with no colour or a numeric, fractional or nominal colour, without text, with `text=True` and with `text="col"`. It adds time series, a titled heatmap, typed shorthands and a Series input.
- It compiles all of them with `app/node_modules/vega-lite` (6.5.0) through `node`. It skips when node or the app's modules are missing.
- I checked that it catches the bug: with the fix reverted, it fails with "Cannot read properties of null (reading 'type')" on every labelled numeric-colour spec.

## Rows

| ID | Status | What changed |
|---|---|---|
| **CV-r3-01 / MLE-r3-01** (blocker) | fixed | See below. |
| **DA-r3-01** (major) | fixed (backend) | Two causes. The kernel extension listed the names an expression reads in `ast.walk` (breadth-first) order, so `orders.merge(customers)` gave `["customers", "orders"]`. The UI took the first entry as the base. Names are now in source order, the base comes first, and it is named in `base`. The core's own `change` was already correct (+28, measured against the merge's left frame); only the order of `from` was wrong. |
| **DA-r3-03** | fixed | `graph.used_names` for SQL uses `duckdb.get_table_names(query)`, so `count(*) AS invoices` doesn't read the frame `invoices`. A CTE resolves to its source table, and unparsable SQL falls back to the old identifier match. This also removes false dependency edges, not only the strip entry. |
| **CV-r2-06** (backend part) | fixed (backend). UI shows it | See below. |

**CV-r3-01 / MLE-r3-01.** The round-3 text layer encodes its label colour with `scale: null`. Vega-lite shares one colour scale between layers by default, and that fails to compile with "Cannot read properties of null (reading 'type')". The labelled spec now resolves colour scales independently, as the tester tested. The cross-boundary test above checks every spec the helper can emit.

**CV-r2-06.** The tester found the cause: the UI looked for "image" in `result_summary`, and the core only wrote that in the vision case. Now:
- The non-vision case adds "N image(s) not visible to this model" to the summary.
- Both cases carry a structured `images {count, seen, note}` on the `done` event and on the tool call in `agent.threads`. The UI can rely on that field instead of matching text.

## Not done in this round (for the v1.1 list)

- **CV-r3-03** (minor, both): file rows read "modified" live but "created" after a reload. In round 3, a second run's merged event kept `op: "create"` only within one run. The likely cause is the UI folding the latest event per path over the boot list. The backend keeps one event per path per run, each with its own `op` and `first_op`.
- **CV-r3-04** backend part: media captions are UI. The banner wording "Later output was not kept" when a later image is kept is UI text; rpc.md v0.3 says later images are kept.
- **MLE-r2-06** (background-thread writes credited as external): deferred, as in round 3.

## Decisions

1. **The resolve is added only when the text layer has a colour encoding** (a numeric colour field). Other specs are unchanged.
2. **`base` is a new field, and `from` is reordered too.** A UI that still takes `from[0]` gets the right base without a change.
3. **SQL table names are compared without schema prefixes** (`main.t` → `t`), and only names that are frames in the notebook count, as before.

## How to run

Same as before: `uv run --project core ekara serve --project DIR [--port 8765] [--no-browser] [--token T]`.
