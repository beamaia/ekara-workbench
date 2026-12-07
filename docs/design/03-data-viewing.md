# 03 · Data viewing

Requirements: DV-01–05, TR-06, UI-04, NF-06.

## Principle

Data never travels as HTML. A dataframe output is sent as Apache Arrow, and the app renders it in a virtualized grid. The kernel stays the single source of the data, and the app asks for slices.

## Dataframe outputs (DV-01)

**1. A kernel-side display hook** (`ekara_kernel_ext`, loaded into every kernel) registers a formatter for pandas, polars and DuckDB relations.
- It emits `application/vnd.dataframe+arrow` metadata: shape, schema, and a handle id.
- It also emits the first 200 rows inline, so the output renders even after a restart.

**2. Slices are fetched over the Jupyter comm channel.**
- When the user scrolls, sorts or filters, the app sends `df.slice {handle, offset, limit, sort, filter}` over the comm.
- The kernel answers with Arrow IPC bytes.
- Sort and filter run kernel-side in DuckDB against the frame, so 10M rows never leave the kernel (NF-06: a 10M-row Parquet file opens in under 2 s, because only the schema and first page are needed).

**3. Persisted output.** The run stores the schema plus the first 200 rows as Parquet under `runs/<run_id>/`. Old outputs therefore stay viewable without the kernel, with a "live / snapshot" badge.

## Column profile (DV-02)

- Computed lazily per column, in the kernel, with DuckDB `SUMMARIZE`, plus a 30-bin histogram query.
- The profile shows type, null %, distinct count, min/max, mean/std, top values and the histogram.
- It is shown in each grid column header as a sparkline, and in a side drawer with the full profile.
- Every profile is itself a run, so the agent can cite it (TR-01).

## Charts (DV-03, UI-04)

- **Format:** charts are stored as Vega-Lite specs in a `chart` cell, or as an output of `ekara.chart(df, ...)`.
- **Show data / show code:**
  - "Show data" opens the exact rows the chart encodes, as a grid.
  - "Show code" opens the spec and the producing cell.
- **Palette:** comes from the theme tokens. Categorical is 8 colours, checked in both themes; sequential and diverging are perceptual ramps. A colour-blind simulation runs in CI.
- **Agent edits:** the agent edits specs, not pixels. The spec diff is reviewable like code.

## Transformation diff (TR-06)

Each cell whose code produces a dataframe from another dataframe gets a "rows before → after" strip:
1. Before execution, the kernel extension records shape and per-column null counts for frames named in the cell's `used_names` (graph.py already computes these).
2. After execution, it does the same for the frames in `defined_names`.
3. The strip shows: `orders 120,431 → monthly 36 rows · dropped 0 · new nulls: none`.
4. For a filter or join, clicking the strip opens a sample of the dropped rows. For a join, it shows the fan-out factor and warns above 1.0 on a supposed 1:1 join (feeds DA-02).

## Rows behind a statistic (DV-04, v1)

- An aggregate cell can be "expanded": the kernel rewrites the query with the group key fixed and returns the contributing rows.
- For pandas, a recorded lineage is used only when cheap (`groupby` → filter on keys). Otherwise the feature says "not available" rather than guessing.

## Dataframe diff (DV-05, v1)

`compare(a, b, key=...)` returns:
- the schema diff
- rows only in A or only in B
- changed cells per column

It is rendered as a three-tab grid, and DuckDB does the work.

## Open questions

- Polars and Spark frames: the slice protocol is engine-agnostic. Does each engine need its own adapter, or should every frame be converted through Arrow? Arrow-first is preferred.
- Charts beyond Vega-Lite, such as matplotlib images: they render as images with no show-data. That is acceptable, and labelled as such.
