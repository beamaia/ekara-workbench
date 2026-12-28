# Round 2: backend report

Author: backend developer. Branch `v1-app`, commits `da2750e..345cf88`, plus this report. `docs/v1/round2-triage.md` was binding.

## Contract deviations and additions beyond the triage (read first)

Every shape in the triage is implemented as written. No shape was changed.

These additions go beyond the triage. All are additive and written into `docs/v1/rpc.md` v0.2.

1. **RowCount** (`application/vnd.ekara.rowcount+json`). Triage item "row-count strip correctness" needed fields that v0.1 lacked:
   - Each `outputs[]` entry gains `from: string[]`: the inputs it derives from. `[]` means a new frame, for example `read_csv`.
   - Each entry also gains `change?: number`: rows minus its primary input, which is the left input of a merge.
   - The strip gains an optional `fanout`: `{output, left, factor, key?, duplicated_keys?, example?}`. It appears **only** for a join or merge that grew.
   - **The UI should stop computing the delta as Σoutputs − Σinputs, and stop deriving fan-out itself.** It should use `change` and `fanout`.
2. **DataSlice** fields beyond the triage list:
   - `offset`, `name`.
   - For `output_sample` only: `reason` ("kernel restarted", "kernel busy", "variable reassigned or gone", "variable not available"), `sample_rows`, and `complete: true` when the stored output holds every row.
   - When the source is `output_sample`, `total_rows` is the real frame size, and `filtered_rows` counts within the sample.
3. **Profile `source` adds `"output"`.** It is used when the stored output holds every row (for example an 8-row `describe()`), so it is not called a sample (DA-r1-07). `run_id` appears only with `record: true`.
4. **Edited proposals:**
   - Accepted edited cells get `meta = {actor: "user (edited agent proposal)", agent: "<provider>/<model>"}`.
   - Their runs carry `Actor {kind: "user", via: "edited agent proposal", provider, model}`.
   - The proposal stores `edits: [{index, cell_id, agent_source, user_source}]`.
   - `Actor.kind` may also be `"reviewer"` (review usage records).
5. **The truncation marker** is the last *non-error* output. Error outputs are always kept after it, because a dropped traceback would hide the reason a cell failed.
6. **`Settings.providers.<name>.vision?: boolean`** overrides whether an OpenAI-compatible model is sent images. The default is yes, except `deepseek` and `ollama`.
7. **`turn.get`** adds `note`, which explains estimate versus reported tokens. Context gains `tool_result` and `image` blocks.
8. **Logged request payloads** replace base64 image data with `<base64 image, N bytes, sha256 …>`. The text stays exact. Without this, every image would be repeated in every later request of the turn file.
9. **The review `reason`** for an unavailable reviewer is now the cause only, for example "no review_model is configured". The UI already prints "no reviewer available", so it was shown twice (DA-r1-13).

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
211 passed in 70.62s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

**New tests** (190 → 211 tests):

| File | Covers |
|---|---|
| `test_round2_outputs.py` | 3 MB PNG then a print, budget truncation, kernel death, interrupt, uses-before-definition |
| `test_rowcount.py` | join fan-out on first run and re-run, reshape, filter, SQL, heatmap text |
| `test_files_round2.py` | Run all over 3 writer cells, repeated writes, collapse, export event, preview shape |
| `test_data_round2.py` | `data.slice`, profile record/cache, `cell.update` meta, accept with edits |
| `agent/test_images.py` | vision images, mock count-only, OpenAI wiring |
| `test_units.py` (extended) | the small-count citation rule |

**Changed M1 tests:**
- `test_collector`, `test_kernel` (truncation marker wording, error kept after the marker).
- `test_cli` (a dead kernel now prints `KernelDied: …` instead of `kernel died`).

**Manual smoke test** on a real `ekara serve` with a websockets client:
- A 1024×1024 image became an image-ref.
- `GET /media/…?token=` returned the 3.1 MB PNG.
- `data.slice` sorted descending over 3,000 rows from the kernel.
- The server and kernels were stopped by PID afterwards.

## Findings

### The blocker

| ID | Status | What changed |
|---|---|---|
| **CV-r1-01** | fixed (backend). UI renders the ref | See below. |

What changed for CV-r1-01:
- In the collector, an image over 1 MB is written to `.ekara/runs/<run_id>/media/<n>.<ext>` and replaced by `image-ref+json`, with width and height read via Pillow.
- The streamed `cell.output` carries the reference, never the image.
- `GET /media/<run_id>/<name>?token=` checks the token and the file name pattern, and serves with `Content-Security-Policy: …; sandbox` and `nosniff`, because an SVG could carry script.
- When the budget truncates, the run gets `truncated: true` and the marker states how many bytes and outputs were not kept.
- Test: a 3 MB PNG, then a print, then a small image. All three survive, and the 3 MB image is served.

### Majors (backend or "both")

| ID | Status | What changed |
|---|---|---|
| MLE-r1-02 | fixed | The cause was the 50 ms pre-start slack plus "latest start wins". A write at the end of cell 3 matched cell 4's window. Now a write is credited to the window that *contains* its mtime, and the 0.5 s grace only applies when no window does. Test: Run all over three writer cells, with no overlap flags. |
| MLE-r1-03 | fixed (backend). UI badges and toast | Died runs end with a `KernelDied` error output (exact text from the triage). Interrupted runs end with `Interrupted`, replacing the KeyboardInterrupt block. Output printed before a crash is drained from iopub and kept. `kernel.status` goes dead → starting → idle on auto-restart. States gain `interrupted` and `dead`. The crashing cell stays `dead` until it reruns or the user restarts the kernel. |
| DA-r1-01 | fixed | Each output is compared with its primary input (the left input of a merge). Frames created in the cell (`customers = read_csv`) are reported with `from: []` and no change. Fan-out is flagged with key `customer_id`, 1 duplicated key, example `[7]`. |
| DA-r1-02 | fixed | Inputs are the names the cell *reads before writing*, computed by the new `graph.reads_before_writes` (statement order). So a re-run no longer counts the old `joined` or `customers`. |
| CV-r1-05 | fixed | Fan-out is raised only for `.merge` / `.join` / `pd.merge` whose output has more rows than the left input. `stack().reset_index()` reports `cm 3 → cmlong 9 (+6)` and no warning. |
| DA-r1-03 | fixed (backend). UI shows the warning | `warnings` lists `uses 'X', which is defined below in cell C (cell N)` in `NotebookView` and `cell.states`. The cell turns `stale` once the defining cell ran after it. Run all stays in notebook order. |
| MLE-r1-01 / DA-r1-04 | fixed (backend). UI grid uses it | `data.slice` runs in the kernel on the live frame: sort, filter (7 ops), paging. If the kernel restarted, is busy running cells, or the variable was reassigned (shape check), it falls back to the stored sample with `source: "output_sample"` and a `reason`. Test: the min at row 5 and the max at row 1999 are found by kernel sorting. |
| CV-r1-06 | fixed | `cell_read_output` sends vision providers up to 4 images per call: inline PNG/JPEG/GIF/WebP and image-ref media, downscaled to ≤ 1568 px on the long side. Each is an `image` context block with tokens ≈ w·h/750. Anthropic gets image blocks inside the tool result. OpenAI-compatible providers get a user message with `image_url` parts after the tool messages, since Chat Completions does not allow images in tool messages. Non-vision models get the image count and sizes, and a note that they cannot see them. |
| CV-r1-04 | backend part fixed. UI grouping, multi-select and delete-folder | Repeated modifications of a path within one run are one event with `count` and `first_ts`. The log stays append-only: the event is re-appended with the same id, and readers keep the last line per id. `files.list {collapse: true}` returns one entry per path with summed `count`. |
| CV-r1-02, CV-r1-03 | UI | Not in the backend's area. |

### Minors and polish in the backend's area

| ID | Status | What changed |
|---|---|---|
| DA-r1-05, CV-r1-10, MLE-r1-09 | fixed | Small whole numbers (≤ 100) that count app objects ("1 cell", "2 proposals", "3 new files", tools, runs, threads…) are not uncited. The mock now says "I proposed one cell. Accept it to run." Tests. |
| CV-r1-07 | fixed (backend). "Show code" and palette are UI | `ekara.chart(..., mark="rect", text=True)` layers the colour field's values, or `text="col"` for another column. Labels are white on the dark half of the scale and black elsewhere. Non-integer values use the `.3~g` format. |
| DA-r1-06 | backend fixed. The UI field is pending | `cell.update {meta}`. `as` is validated as an identifier, and `id` is refused. Test renames a SQL result and runs it. |
| DA-r1-11 | fixed | Every tool result (including `notebook_read`, which is the notebook the agent saw) is a context block with its token estimate. `turn.get.note` explains estimate versus reported tokens, and that the mock reports a fixed 100. |
| DA-r1-12 | fixed | `usage.export_csv` logs a `create` file event for the export. |
| DA-r1-13 | backend parts fixed | Chart `KeyError` now lists the available columns. The review reason is no longer duplicated. The other items (spec placeholder, chips wrapping, trailing empty cell, thread title, empty state, autocomplete) are UI. |
| DA-r1-07 | backend part fixed. Labels are UI | Profiles of a stored output that holds every row say `source: "output"`, not a sample. A cached full-frame profile stays valid after a reload or restart, because the cache is per (cell run, column). |
| MLE-r1-06 | backend part fixed. The collapsed-view notice is UI | The marker now carries the dropped byte and output count, and the run has `truncated: true`. A line count would need counting text the collector never keeps. |
| MLE-r1-08 | backend part fixed. Hiding scratch is UI | Empty scratch folders are removed when a kernel stops or restarts. Folders with files are never removed (FS-06). ipykernel's own `ipykernel_*` code files are no longer logged (UI ask 7). |
| MLE-r1-10 | not reproducible (backend) | I reproduced the setup: import cell, external edit of another cell, a new independent `df = …` cell run after the reload. The new cell is `ok`, and the edited cell and its dependents are `stale`. The states logic is unchanged. If it recurs, the UI should check that it applies the latest `cell.states` after a `notebook.changed`. |

### UI-only findings (listed for completeness, not touched)

DA-r1-08, DA-r1-09, DA-r1-10, MLE-r1-04 (the backend now sends `interrupted`), MLE-r1-05, MLE-r1-07, CV-r1-08, CV-r1-09, CV-r1-11.

### UI backend asks (round1-ui.md)

| Ask | Status |
|---|---|
| 1. Profiles flood the run log | fixed: `record` defaults to false, with a cache per (cell run, column) |
| 2. Preview `shape` | fixed. Counted with DuckDB for CSV/TSV/Parquet; `null` if it cannot be counted |
| 3. Mock "1 cell" | fixed (new text, and the count rule) |
| 4. Accept with edits | fixed, with the triage shape `[{index, source}]`, not `string[]` |
| 5. Accepted cell ids | already present as `accepted_cell_ids`; now asserted in a test |
| 6. TS interfaces | done in rpc.md: TurnSummary, Proposal, Review, Citation, ContextBlock, RowCount, DataSlice, Profile, FileEvent, ImageRef |
| 7. ipykernel temp files | fixed |

## Decisions

1. **Image threshold.** The image's encoded string must exceed 1 MB. Only one image MIME per bundle becomes a reference; any other image MIMEs in that bundle are dropped as duplicates. `text/plain` is kept, so other clients still see something. Media files are not counted against the 1 MB budget.
2. **Busy kernel.** `data.slice` and `data.profile` read the kernel only when it is not running or queuing cells, and when the cell's last run belongs to the current kernel session. Otherwise they use the stored output at once, so a grid never waits behind a long training cell.
3. **Lineage.** Row-count lineage is statement-level AST analysis inside the kernel. Intermediate names are followed through the cell. For SQL cells every output derives from the query's inputs, and SQL joins are not checked for fan-out because the left input is unknown. In-place mutations without assignment (`df.dropna(inplace=True)`) produce no strip.
4. **Repeated writes.** Only modifications within the same run are merged. External edits (an editor saving repeatedly) stay separate events.
5. **Died cells.** `dead` survives an automatic restart, so the cell that crashed stays marked. A manual restart clears it, as the contract says all states become `never_run`.
6. **Pillow** is now a declared core dependency (HPND license, passes the check). It reads image sizes and downscales images for vision models. I added it with `uv add --no-sync`, so packages the testers installed into the core venv were not removed.
7. **A kernel-death test caveat.** Under pytest's fd capture, ipykernel sometimes does not publish a print made in the same instant as `os._exit`. The test cell sleeps 0.3 s before exiting. Without pytest capture, the print survives with no sleep (verified with a script).

## How to run

As in round 1: `uv run --project core ekara serve --project DIR [--port 8765] [--no-browser] [--token T]`. Media is at `/media/<run_id>/<n>.<ext>?token=T`.
