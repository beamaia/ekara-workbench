# 01 · Notebook & execution

Requirements: NB-01–12, APP-03. M1 built NB-01–09 and NB-11 headless; this doc records that design and the next steps.

## What exists (M1)

| Module | Role |
|---|---|
| `notebook/model.py` | `Cell`, `Notebook` (with `generated_ids`) |
| `notebook/percent.py` | percent-format parser/serializer, v0.1 (escape rule, Jupytext grammar, injection guard) |
| `notebook/ipynb.py`, `io.py` | `.ipynb` round-trip; atomic save |
| `graph.py` | name-based dependency graph, IPython-aware; `input_hashes` |
| `sql.py` | SQL cell → DuckDB Python |
| `kernel.py` | `KernelSession`: execute, interrupt, timeout, death detection, output budget |
| `store.py` | `OutputStore`, `RunLog` (forward-compatible records) |
| `runner.py` | `NotebookRunner`: run all/above/below, `cell_states`, `on_result` |
| `cli.py` | `ekara run`, `ekara convert` |

## Next: what M2 needs from the engine

**1. Executor thread per kernel** (architecture doc).
- `NotebookRunner` gains `submit(cell_ids, *, actor, timeout) -> JobId`, which is non-blocking and reports through events.
- The blocking `run_*` methods stay, for the CLI and tests.

**2. Notebook mutations as an API.**
- The app and the agent edit notebooks through `NotebookDocument`, which works with the in-memory model:
  - `insert_cell(after, kind, source)`
  - `update_cell(id, source)`
  - `move_cell(id, index)`
  - `delete_cell(id)`
  - `set_meta(id, key, value)`
- Every mutation validates ids and meta (F4 rules) and bumps a `revision`.
- Saving is debounced, atomic, and skipped when nothing changed.
- External edits are detected by mtime plus content hash, then merged: unchanged cells keep their state, changed cells go stale. If the same cell changed on both sides, the user gets a conflict banner.

**3. Run index.** `cell_states` reads the log once and keeps an in-memory index of the latest record per (notebook, session, cell), updated on append. This fixes the O(cells × log) scan flagged in M1.

**4. Per-run outputs** (needed for citations, TR-02).
- Each run writes `.ekara/runs/<run_id>/{code.py, outputs.json, meta.json}`.
- `OutputStore` (cell, input_hash) becomes a cache that points at the latest run with that hash.
- A citation resolves to `run_id`, so it survives later edits.

## Managed environments (APP-03)

- Opening a folder with no env offers "Create environment". This runs `uv venv .venv` and `uv pip install ekara-kernel-deps` (ipykernel, pandas, duckdb, pyarrow), plus anything from `requirements.txt` or `pyproject.toml` if found.
- Ekara registers a project-local kernelspec, `ekara-<project-hash>`, that points at `.venv/bin/python`. `KernelSession(kernel_name=...)` already accepts that name.
- The env panel shows the Python version and installed packages, with add and remove (`uv pip`). Every change is written to the run log as an `env.changed` event, so results stay reproducible (TR-08).
- uv is bundled with the app (MIT/Apache) and is never fetched at runtime.

## Reactive mode (NB-10, v1)

- **Default:** staleness is shown, never acted on (M1 behaviour).
- **Reactive toggle:** after a cell finishes `ok`, the runner queues its stale downstream cells in notebook order. Queued cells cancel if the user edits them.
- **Safety valve:** a cell marked `meta: reactive=off` is never auto-run. Use it for expensive training cells.

## Remote kernels (NB-12, v1)

`KernelSession` gets a `KernelProvider` strategy with three implementations:
- **Local:** the current behaviour.
- **SSH:** port-forward a kernel started remotely with `ekara-core kernel --connection-file`.
- **Ray or Kubernetes:** launch through a plugin.

Output, interrupt and death detection stay identical, because they only depend on the jupyter_client channels.

## Open questions

- Should the in-memory notebook be a CRDT, for future real-time collaboration and agent co-editing? Not before v1. Revision numbers are enough for one user plus one agent.
- Cell magics (`%%time`) still hide names from the graph. Should Ekara parse the bodies of common magics specially?
