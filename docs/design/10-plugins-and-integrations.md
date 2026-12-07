# 10 · Plugins & integrations

Requirements: INT-01–04. The persona packs (docs 11–13) are built on this.

## MCP client (INT-01)

Projects list MCP servers in `settings.toml`:

```toml
[[mcp]]
name = "warehouse"
command = ["uvx", "mcp-server-postgres", "--dsn-env", "PG_DSN"]
effects = { default = "read", write_tools = ["execute_ddl"] }
```

- **Transport.** The core connects over stdio or streamable HTTP with the `mcp` Python SDK (MIT).
- **Tool exposure.** Every MCP server's tools are exposed to Ekara's own agent, and to Claude Code through its own MCP config.
- **Effects.** A server's effects declaration decides which tools need approval (AG-05).
- **Logging.** Tool calls and results go to the run log like any other tool.

## Plugin API (INT-02)

A plugin is a Python package, plus an optional web bundle, registered by an entry point:

```toml
[project.entry-points."ekara.plugins"]
mlflow = "ekara_mlflow:plugin"
```

```python
plugin = Plugin(
    id="mlflow", version="0.1.0", license="Apache-2.0",
    cell_kinds=[CellKind("mlflow-run", ...)],        # needs format RFC (F5) before v1 ships
    renderers=[Renderer("application/vnd.mlflow.run+json", web="dist/run.js")],
    tools=[Tool("mlflow_compare_runs", effects="read", fn=compare_runs)],
    secrets=[Secret("MLFLOW_TRACKING_TOKEN", help="...")],
    settings_schema={...},
)
```

- **Isolation.** Python parts run in the core process. Web parts load in a sandboxed iframe that receives the theme tokens (UI-03) and a narrow `postMessage` API: request data, open a citation, propose cells.
- **Secrets (INT-03).** Stored in the OS keychain under `ekara/<project-hash>/<plugin>/<name>`. Plugins read them through `ctx.secret(name)`, never from settings files.
- **Licence check.** A plugin's declared licence is shown before install. The core refuses plugins whose dependency tree has GPL or AGPL packages, using the NF-01 check, unless the user overrides.
- **Cell kinds.** New kinds need the format RFC (F5). Until then, plugins add renderers and tools, and store their data in Python cells, for example `mlflow_run("abc")`, which displays a custom MIME type.

## Persona packs (INT-04)

A pack is a meta-package that installs plugins, templates (notebooks under `templates/`) and agent skills (prompt snippets loaded into the system prompt when the pack is on):

| Pack | Plugins |
|---|---|
| `ekara-pack-analyst` | warehouse connectors, semantic layer, report export |
| `ekara-pack-mle` | mlflow, wandb, leakage checks, serving templates |
| `ekara-pack-cv` | media grid, cvat, label-studio, fiftyone |

## Official integration list

| Integration | Pack | Kind | Notes |
|---|---|---|---|
| Postgres, BigQuery, Snowflake, Databricks | analyst | SQL engine + MCP | DA-01, cost estimate via EXPLAIN / dry-run |
| dbt | analyst | context loader | DA-10 (v2) |
| MLflow, W&B | mle | renderer + tools | ML-01, ML-02 |
| Ray, SkyPilot, Slurm | mle | job launcher | ML-12 (v2) |
| Evidently | mle | renderer | ML-15 (v2) |
| CVAT, Label Studio | cv | tools (write = approval) | CV-04 |
| FiftyOne | cv | dataset interop | CV-05 |
| DVC | mle, cv | tools | CV-07 (v2) |
| Zotero | core | importer | DOC-05 |

## Open questions

- Should plugins be able to run in a separate process, for crash isolation and licence separation? Yes for v2. The v1 API is designed so that `ctx` calls could later be RPC.
