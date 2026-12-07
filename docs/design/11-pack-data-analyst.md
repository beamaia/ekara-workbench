# 11 · Pack: data analyst

Requirements: DA-01–10. Persona: you, answering questions from data, when every number has to reconcile with the source and the dashboard.

## Warehouse SQL cells (DA-01)

A SQL cell gets a `meta: engine=<connection>`, for example `engine=pg_prod`. Without it, the cell runs on DuckDB, as in M1.

- **Connections.** Connections live in `settings.toml` and their secrets in the keychain (INT-03). Drivers:
  - Postgres: psycopg, LGPL. The LGPL is allowed by NF-01.
  - BigQuery: google-cloud-bigquery.
  - Snowflake: snowflake-connector-python.
  - Databricks: databricks-sql-connector.
- **Running.** The kernel runs the query through the connector and returns an Arrow table, which feeds the grid (doc 03). The result name rule is the same as for DuckDB SQL cells (`as=` or `df_<id>`).
- **Cost estimate before running:**
  - BigQuery: a dry run gives `totalBytesProcessed`, shown as "scans 4.2 GB ≈ $0.03".
  - Postgres: `EXPLAIN` shows estimated rows and cost.
  - Snowflake: `EXPLAIN` gives partitions scanned.
  - Databricks: `EXPLAIN COST`.
- **Confirmation.** Above a threshold, the run button turns into "Run (4.2 GB)" and asks before running.
- **Read-only connections (AG-05).** By default, writes are rejected by a statement classifier (sqlglot, MIT) and by a read-only role where the database supports one.

## Join explosion and row-count warnings (DA-02)

This builds on TR-06 (doc 03):
- **Join explosion.** sqlglot parses SQL joins. Before running, Ekara compares `count(*)` on the join result with the left table's row count, using a sampled `EXPLAIN` or a cheap count where possible. If the output has more rows than the left input on a join the user declared 1:1 (`meta: expect=1:1`), the cell gets a red badge: "fan-out 3.2× on customer_id".
- **Unexpected row counts.** Filters that drop more than 50% of rows, and nulls introduced by left joins, show as amber notes.

## Statistical guardrails (DA-03)

Helpers in `ekara.stats` are used by the agent and the templates, and are available to you directly:
- `mean_ci`, `prop_ci` (Wilson) and `diff_ci` return estimates with intervals. Any figure the agent reports from a sample carries its interval.
- **Small-sample warning** when n < 30 or a cell has fewer than 5 expected counts.
- **Multiple comparisons.** When one turn reports more than 5 tests, Ekara suggests a correction (Holm or Benjamini–Hochberg) and shows the corrected p-values.

## Metric definitions (DA-04)

A `metrics.yaml` file in the project defines each metric, for example `active_user: {sql: ..., grain: day, owner: ..., notes: ...}`. It can also be imported from dbt semantic models (DA-10) or from Cube or LookML later.

- The agent must compute metrics through `ekara.metric("active_user", by="month")`, which renders the defined SQL.
- Answers state "using active_user (metrics.yaml, rev 3)".
- If the agent writes its own SQL for a defined metric, the review checklist flags it.

## Templates (DA-05, DA-06)

Templates are notebooks with parameters (`meta: param=true` cells):

| Template | Contents |
|---|---|
| Cohort retention | cohort table, retention curve chart, CI bands |
| Funnel | step conversion, drop-off with CIs |
| A/B test | sample-ratio-mismatch check (χ²), power calculation, effect with CI, guardrail metrics, decision summary |

## Reports (DA-07, DA-08)

- **Shareable report:** `ekara report analysis.py` writes a static HTML file containing the markdown cells, chosen outputs and charts. Each figure keeps its citation, which opens the code and data snapshot embedded in the report. This is read-only and works offline.
- **Exports:**
  - PNG or SVG for charts (vl-convert, BSD-3)
  - CSV or Parquet for tables
  - Google Sheets through the Sheets API (opt-in, OAuth)
  - slides: a `.pptx` from a chosen set of outputs (python-pptx, MIT)

## v2 (DA-09, DA-10)

- **Scheduled reruns:** `ekara run` combined with a scheduler (cron or launchd). Each run produces a dated report.
- **dbt:** read `manifest.json` and `semantic_manifest.json` as context and as metric definitions.

## Open questions

- Checking a join's fan-out before running costs a query. Options: run it only on a sample, only when the user asks, or only on the first run. Default to the first run only, with a sample limit.
