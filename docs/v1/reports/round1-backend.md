# Round 1: backend report

Author: backend developer. Branch `v1-app`. All of steps 1–7 are done and tested, plus the stretch goal (cross-model review) and two small extras (`agent.estimate`, `.ipynb` output preservation).

## How to run it

```bash
uv sync --project core
uv run --project core ekara serve --project path/to/project [--port 8765] [--no-browser] [--token TOKEN]
```

- The server prints `{"port": N, "token": "…"}` on the first line, then `http://127.0.0.1:N/?token=…`, and opens the browser unless you pass `--no-browser`.
- If the port is taken, it falls back to a free port. It binds to 127.0.0.1 only.
- `--token` fixes the token, which helps Playwright. Without it the token is random for each launch.
- It serves `ekara_core/web/` when `index.html` exists there, otherwise a placeholder page. `/healthz` returns `{"ok": true}`.
- WebSocket: `ws://127.0.0.1:N/rpc?token=…`. A wrong token closes with code 4401. A non-local `Origin` is rejected too.
- Agent demos need no key. The default model is `mock/ekara-mock`.
- Keys go to `~/.config/ekara/keys.toml` (mode 0600), or the OS keychain if `keyring` has a working backend. `$EKARA_CONFIG_DIR` overrides the folder, and the tests use that. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY` and `GEMINI_API_KEY` are read as a fallback.
- The server stops on Ctrl-C or SIGTERM. Shutdown saves dirty notebooks and shuts down every kernel.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
190 passed in 52.66s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

- The suite went from 140 tests to 190. The new tests are in `core/tests/server/` (RPC over a real WebSocket with real kernels) and `core/tests/agent/` (providers against stubbed HTTP, citations, keys, settings, prices, review).
- `test_contract.py::test_methods_match_rpc_md` fails if a method in `docs/v1/rpc.md` and the server's method table ever disagree.
- I also ran a manual smoke test: `ekara serve` plus a `websockets` client went through run cell → `agent.send` → proposal → review → accept (auto-run) → continuation turn with a valid citation → `usage.summary`.

## What works, method by method

Every method below has at least one test that calls it over the WebSocket.

| Method | Status / notes |
|---|---|
| `server.hello` | Returns version, project root and name, notebooks and settings. |
| `project.notebooks` | Lists `.ipynb` files and `.py` files containing a `# %%` line. Skips hidden dirs, `.venv` and `node_modules`. |
| `notebook.create` | Creates a `.py` or `.ipynb` with one empty Python cell. Fails with `exists` if the file exists, and -32602 for other suffixes. |
| `notebook.open` | Returns a NotebookView with the states (including `queued`/`running`), the latest outputs per cell (from per-run storage, so they survive restarts), `last_runs` and `kernel` status. Starts the notebook's kernel in the background. |
| `cell.insert/update/delete/move` | Validated and bump `revision`. Each schedules an autosave (debounced 0.5 s, atomic) and publishes `cell.states`. |
| `notebook.save` | Saves immediately (atomic). Skips the write when nothing changed. |
| `cell.run` / `notebook.run_all` | Queued on the kernel's executor thread and stop on the first error. Emit `cell.queued`, `cell.started` (with `run_id`), streamed `cell.output`, `cell.finished` (authoritative), `cell.states` and `kernel.status`. |
| `kernel.interrupt` | Stops the running cell and drops queued cell jobs. An interrupt that arrives before the kernel reports busy is remembered, so it is not lost (see decisions). |
| `kernel.restart` | Uses a new kernel session, so every state becomes `never_run`. Outputs stay visible. The kernel extension is reloaded. |
| `runs.list` / `run.get` | Read from `.ekara/runs/index.jsonl` and `.ekara/runs/<run_id>/{code.py,outputs.json,meta.json}`. `run.get` returns the executed `code` (DuckDB Python for SQL) and the cell `source`. |
| `data.profile` | Computed in the kernel with pandas: dtype, nulls, null %, distinct, min/max/mean/std, top 5 values and a 30-bin histogram. After a restart it falls back to the stored output sample (`source: "output_sample"`). Each profile is stored as a citable `profile` run. |
| `settings.get` / `settings.update` | Persisted to `.ekara/settings.toml` and validated. `providers.*.configured` comes from the key store. |
| `agent.set_key` | Stores the key outside the project and never returns it. A test checks the key does not appear in turn records or error messages. |
| `agent.send` | Fails up front with `no_key`, `local_only`, `budget`, `busy` or `bad_model`. Otherwise it starts the turn on its own thread. |
| `agent.estimate` (new) | Pre-send token and input-cost estimate (CX-03). |
| `agent.interrupt` | Stops the stream and, if the turn is waiting on `run_cells`, interrupts the kernel. |
| `agent.threads` | Threads per notebook, with turn summaries (proposals with their review, citations, usage, $). |
| `proposal.accept` | Inserts the cells after `after` (default: end) with `meta.actor = "agent:<provider>/<model>"` and emits `notebook.changed` (reason `agent`) and `proposal.updated`. When `run` (default `auto_run_accepted`) is set, it runs the cells as the agent actor and continues the turn automatically. |
| `proposal.reject` | Marks the proposal rejected. Accepting it afterwards is a `conflict`. |
| `turn.get` | Returns the context blocks (system, tools, memory, earlier turns, pins, accepted cells, message) with token estimates, the last request payload, every request, and usage. |
| `files.list` | `.ekara/events/files.jsonl`, newest first. |
| `files.preview` | Text (≤ 256 KB), image (data URL ≤ 5 MB), table (CSV/TSV/Parquet, first 100 rows), or binary. |
| `files.move` / `files.delete` / `files.restore` | Delete moves the file to `.ekara/trash/<event_id>/`. Restore refuses with `exists` if the path is taken. Paths outside the root are rejected (`path_outside_root`), and so is Ekara's own state (`forbidden`, except `.ekara/scratch/`). |
| `files.scratch` (new) | Lists the files in `.ekara/scratch/<session>/` (FS-06). |
| `review.get` (new) | Full review record. |
| `usage.summary` / `usage.export_csv` | Totals by day, model, feature and notebook, plus cost sources and price-table date. CSV goes to `.ekara/exports/`. |

### Other features

**Kernel extension** (`kernel_ext/ext.py`):
- It is sent to each kernel as source, so it also works in a kernel env without `ekara_core`.
- DataFrames display as `application/vnd.ekara.table+json` and their HTML is suppressed. `name` is set when the frame was the last expression and a plain name. SQL cells get `name` too.
- `ekara.chart(df, mark=, x=, y=, color=, title=, **encoding)` returns Vega-Lite with inline data (≤ 5,000 rows, `usermeta.ekara.truncated`). Types are inferred, and `x="col:N"` overrides them.
- TR-06 row counts: before each cell the core sends the graph's used and defined names. Frame → frame cells get `application/vnd.ekara.rowcount+json`, including `new_nulls`.

**Agent** (`agent/`):
- Providers:
  - `mock`: exactly as rpc.md describes, no network.
  - `anthropic`: official SDK, `claude-opus-5-5`, adaptive thinking, effort `medium`, `tool_choice: auto`, streaming, system prompt cached, `stop_reason` checked including `refusal` (turn status `refused`, `stop_details` kept), thinking blocks passed back unchanged.
  - `openai-compatible`: `openai` SDK with a base_url, for OpenAI, OpenRouter, Ollama, DeepSeek, Gemini, or any provider given `providers.<name>.base_url`.
- The manual tool loop has five tools: `notebook_read`, `cell_read_output` (CX-02 digests), `propose_cells`, `run_cells` (accepted cells only) and `data_profile`.
- Citations are verified in code and listed as uncited.
- Turns are stored in `.ekara/turns/`, proposals in `.ekara/proposals/`.
- Actor is recorded on runs, file events, usage, turns and proposals.
- `local_only` makes remote providers impossible to build. Ollama or a localhost base_url still works.

**Usage** (`usage/`):
- `.ekara/events/usage.jsonl` holds one record per model call (chat and review).
- Cost source is `reported` (OpenRouter `usage.cost`), `computed` (`prices.toml`, user override in `~/.config/ekara/prices.toml`), `local` or `unpriced`.
- The `usage.recorded` event is emitted per record.
- Budgets: `per_day_usd` blocks new turns. `per_turn_usd` stops a turn once it has spent that much.

**Files** (`project/files.py`):
- A watchfiles watcher with attribution windows (run start to finish + 0.5 s, matched on file mtime). Overlapping windows are flagged.
- Unified diffs for text files ≤ 1 MB, move detection by sha256, and `file.changed` events.
- Kernels start with `TMPDIR`, `TEMP` and `TMP` (plus `EKARA_SCRATCH`) pointing at `.ekara/scratch/<session>/`.

**External edits**: `notebook.changed` (reason `external`) after a three-way merge. Unchanged cells keep their state, since states come from input hashes.

**Cross-model review (stretch)**:
- Every proposal gets a review.
- With `review_model` set, that model reviews in the background. The review records reviewer family, author family, `independent`, and verdict and findings parsed from strict JSON. Usage is recorded with feature `review`.
- Without a reviewer, the review is `unavailable` with "no reviewer available: …".
- The mock reviewer is deterministic: it flags drops, unseeded samples and filters.

## What's missing

- **Data viewing at scale (DV-01 design):** no Arrow handles and no kernel-side slice, sort or filter over the comm channel. The UI gets the first 500 rows inline. Sort and filter in v1 are client-side over those rows. The `truncated` flag says when that is incomplete.
- **Profiles use pandas, not DuckDB SUMMARIZE.** The brief allows either. pandas keeps the extension dependency-free beyond pandas and numpy.
- **Files:**
  - `.gitignore` patterns are not applied. Only `.git`, `.venv`, `venv`, `node_modules`, caches, `__pycache__` and `.ekara/` (except scratch) are ignored.
  - Text shadows for diffs are kept in memory (2,000 files), not in `.ekara/events/shadow/`. The first modification after a server start has no diff.
  - No `send2trash` option. No approval flow for agent writes outside the project, because the agent has no file-write tool in v1.
- **The conflict banner (doc 01)** is only data: `notebook.changed.conflicts` lists the ids. The external version wins.
- **Reactive mode, check cells, the TR-07 verifier, snapshots, environment panel (APP-03):** not started.
- **Token counting for the estimate** is ≈ 4 characters per token, labelled `estimate`. It does not call `messages.count_tokens`, which would need a key and a network call.
- **No interrupt test while the agent waits on `run_cells`.** The code path exists (`AgentManager.interrupt` → `executor.interrupt`), but only stream interruption is tested.
- **Refusal fallbacks**: Anthropic's server-side `fallbacks` parameter is not sent (see decisions).

## Contract changes (all additive; listed in `docs/v1/rpc.md` § "Changes in v0.1")

- New methods: `files.scratch`, `review.get`, `agent.estimate`.
- New events: `agent.turn_started`, `proposal.updated`, `review.finished`.
- `notebook.changed.conflicts`; `NotebookView.kernel`; `RunSummary.kind`/`notebook`; `run.get.source`.
- `data.profile` adds `rows`, `name?`, `run_id` and `source`, plus `sample_rows`/`total_rows` for the fallback.
- Table columns may carry `index: true`.
- `cell.insert` defaults: `after: null`, `source: ""`.
- `proposal.accept.run` defaults to `auto_run_accepted`.
- `turn.get` adds `requests` and more `turn` fields. `request_payload` is the last request.
- `agent.turn_finished` adds `thread_id` and `error?`. `agent.proposal` adds `path`.
- `usage.summary` adds `by_notebook`, `sources` and `price_table`.
- Extra `FileEvent` fields: `src`, `trash_path`, `sha256`, `overlap`, `restored_from`. `files.list` defaults to 500.
- `Settings.providers.mock`/`ollama` are always `configured: true`.
- A list of `error.data.kind` values, and a cross-model review section with `ReviewSummary`.

## Decisions

1. **Continuation rule.** The agent continues automatically whenever the accepted cells run as part of `proposal.accept`: `run: true`, or `run` omitted while `auto_run_accepted` is on. Accepting with `run: false` and later typing "continue" also works, because every turn's context lists the thread's accepted cells and their latest runs. The new turn id is announced by the new `agent.turn_started` event.
2. **Runs of accepted agent cells carry the agent actor**, even when the user clicked accept. The code is the agent's, and the run log should say so.
3. **Per-run index.** The M1 run log (`runlog.jsonl`) still drives states, unchanged. A separate append-only `.ekara/runs/index.jsonl` drives `runs.list`, `run.get`, outputs and citations. Profile runs are in the index only, so they never change a cell's state.
4. **M1 changes, kept small:**
   - `NotebookRunner` gained `on_start`, `actor`, `should_stop`, `run_cells()` and `last_record`.
   - `RunRecord` gained `actor`.
   - `RunLog.records()` caches parsed records by file size and mtime, which fixes the O(cells × log) re-read on every state query.
   - `KernelSession` gained `env`, `on_output`, `silent`/`store_history`, and a robust `interrupt()`.
   - An invalid display output from user code no longer crashes execution; it becomes an `[ekara] dropped an invalid … output` note. Before, it raised inside the collector.
5. **Interrupt semantics.** An idle ipykernel ignores SIGINT. That made "interrupt right after `cell.started`" lose the interrupt about 1 time in 4, and the cell then ran to the end. The interrupt request is now remembered: the signal is sent once the kernel reports busy, and an execution not yet sent returns `interrupted` without running. Interrupt also drops queued cell jobs, as Jupyter does.
6. **Notebook autosaves are not logged as file events.** They would flood the files panel. Ekara's own writes are suppressed by expected-write tracking, and a write whose hash differs from what Ekara saved is still treated as external.
7. **Three-way merge for external edits.** An unsaved local edit survives when the file did not touch that cell. When both sides changed a cell, the file wins and the id is reported in `conflicts`.
8. **Citation matching.** The figure is the closest number within 24 characters before the marker.
   - A whole-number figure must equal an output value rounded to a whole number.
   - A figure with d decimals matches when the output rounds to it at d decimals, or agrees to 4 significant digits.
   - A percentage also matches the fraction.
   - Numbers inside identifiers (`c000001`) and inside markers are ignored. Numbers that appear in the user's message are not counted as uncited.
   - A marker without a figure is valid if the run is `ok`.
   - **Known false positive:** the mandated mock text "I proposed 1 cell" lists `1` as uncited. I kept the rule strict and simple, as doc 05 asks.
9. **Missing prices.** Where `prices.toml` gives no cache price, cache reads are priced at 0.1 × input and cache writes at 1.25 × input. The `anthropic/claude-opus-5-5` row is the brief's $4 / $20 / $0.40, with cache write $5.00 (1.25 × input). I added rows for `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5` from the current price list.
10. **No server-side refusal fallbacks.** Anthropic's `fallbacks` parameter would silently answer with a different model. That conflicts with recording the exact model, actor and price per call. A refusal ends the turn as `refused`, with the stop details kept. It can become a setting later.
11. **Anthropic tools use `eager_input_streaming`.** The loop validates every tool input itself. Tool calls run only on a `tool_use` stop, never after `refusal` or `max_tokens`.
12. **The Anthropic SDK (2.25) sends the API key as `Authorization: Bearer`.** That is the SDK's own choice. Both SDKs use `httpx2`, so the stub transports in the tests use `httpx2.MockTransport`.
13. **One agent turn per thread at a time** (`busy`). A continuation waits for the proposing turn to finish, on its own thread, never on the kernel's executor thread.
14. **Keys:**
    - `keyring` is used only when a real backend exists. This container has only the `fail` backend, so keys go to the 0600 file.
    - `EKARA_NO_KEYRING=1` forces the file.
    - Env-var keys are a fallback, so they count as "configured".
15. **Ports and tokens.** Default port 8765 with fallback to a free port. `--token` exists for Playwright and testers.
16. **Thread safety at start-up.** `ProjectService` pre-imports the IPython transformer and the kernel extension on the main thread. Concurrent first imports from RPC worker threads tripped importlib's deadlock detector in a manual test.

## Findings for other roles

- **UI:**
  - Listen for `agent.turn_started` to pick up continuation turns, and `review.finished` for the review badge.
  - `notebook.open` now also returns `kernel`.
  - Table outputs can have leading `index: true` columns, for example `describe()`.
- **UI / testers:** My manual smoke test cleaned up with `pkill -f "ekara serve --project /tmp/claude-0"`. That pattern also matches the UI developer's Playwright servers (`…/scratchpad/ekara-e2e-*`), so one e2e run around 01:17 UTC may have lost its server. If a Playwright run failed then, rerun it. After that I only stopped processes by PID.
- **Testers:**
  - Use `--token` for a stable URL.
  - Set `review_model = "mock/ekara-mock"` to see review records with no keys.
  - `files.scratch` shows what kernels wrote through `tempfile`.
