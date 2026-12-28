# Round 2 triage

**Inputs:** the QA reports `docs/qa/r1-data-analyst.md`, `r1-ml-engineer.md` and `r1-cv-engineer.md` (34 findings: 1 blocker, 12 major, 16 minor, 5 polish), plus the UI developer's "Backend asks" in `docs/v1/reports/round1-ui.md`.

**Verdicts:**
- DA: close.
- MLE: conditional yes, after 3 fixes.
- CV: fine as a data/ML notebook, not yet as a CV tool.

The dark theme works. All three testers confirmed it.

**Rule for findings not listed below:** every other finding in those reports belongs to the role named in its "component" field. If the field says "both", the backend lands first and the UI follows. Fix all blockers and majors. Fix minors and polish where cheap, and list any you skip, with the reason, in your report.

## Contract additions (rpc.md → v0.2). The backend implements them; the UI builds against them now.

1. **Full-frame grid operations.** These fix MLE-r1-01 and DA-r1-04.
   - `data.slice {path, cell_id, name?, offset, limit, sort?: [{col, desc}], filter?: [{col, op: "contains"|"eq"|"ne"|"gt"|"lt"|"isnull"|"notnull", value?}]}` → `{columns, rows, total_rows, filtered_rows, source: "kernel"|"output_sample"}`.
   - It runs in the kernel against the live variable.
   - If the variable is gone (restart, or reassigned), it falls back to the stored sample with `source: "output_sample"`, and the UI says so.
2. **Profiles don't flood the run log** (UI ask 1). `data.profile` gains `record?: boolean`, default `false`: no run record unless asked for. Results are cached per (cell run, column).
3. **Cell metadata from the UI** (DA-r1-06, so the SQL result name can be set). `cell.update` gains `meta?: {[key]: string | null}`, where `null` deletes a key. It is validated with the notebook format's F4 rules.
4. **Uses before definition** (DA-r1-03).
   - `NotebookView` and the `cell.states` event gain `warnings: {[cell_id]: string[]}`.
   - Example: `"uses 'customers', which is defined below in cell c7a8b9c (cell 5)"`.
   - Such a cell's state becomes `stale` when the defining cell ran after it.
   - Run all stays in notebook order. The warning is the fix.
5. **Large images** (CV-r1-01, blocker).
   - An image output over 1 MB is stored as `.ekara/runs/<run_id>/media/<n>.<ext>` and replaced by `{"output_type":"display_data","data":{"application/vnd.ekara.image-ref+json":{"url":"/media/<run_id>/<n>.<ext>","mime":"image/png","width":W,"height":H,"bytes":B}}}`.
   - `GET /media/...` is served with the same token check (query `?token=`).
   - The output budget then counts the reference, not the image.
   - **Nothing may ever be dropped silently.** When the budget truncates, the run gets `truncated: true` in `RunSummary`, and a visible marker output stays last.
6. **Legible interruption and kernel death** (MLE-r1-03).
   - A run with status `died` or `interrupted` always carries a final error output: ename `KernelDied`, with the message "The kernel stopped (exit or crash). All variables are lost; the next run starts a fresh kernel.", or ename `Interrupted`.
   - `kernel.status` publishes `dead`, then `starting` when it restarts automatically.
   - `CellState` gains `"interrupted"` and `"dead"`, for the last run of that cell.
7. **Collapsed file activity** (CV-r1-04).
   - `files.list` gains `collapse?: boolean`. When it's true, the result is one entry per path: the latest event, plus `count` (the number of events) and `first_ts`.
   - Repeated modifications of one path within one run are stored as a single event with `count`.
8. **Proposals** (UI asks 4 and 5).
   - `proposal.accept` gains `edits?: [{index, source}]`. The record keeps both the agent's text and the user's, and the actor is `user (edited agent proposal)`.
   - `agent.threads` proposals gain `accepted_cell_ids`.
9. **Previews** (UI ask 2). `files.preview` tables gain `shape`.
10. **Type definitions** (UI ask 6). TurnSummary, Review and the new shapes are written as TypeScript interfaces in rpc.md.

## Backend: findings to fix

| ID | Fix |
|---|---|
| CV-r1-01 | Contract 5. This is the blocker: it needs a test with a 3 MB PNG followed by a print, where both the image (as a reference) and the print survive |
| MLE-r1-02 | File attribution under Run all: credit each event to the run that was executing at the event's mtime, and flush pending watcher events before closing a run window. Test with Run all over 3 writer cells |
| MLE-r1-03 | Contract 6 |
| DA-r1-01, DA-r1-02, CV-r1-05 | Row-count strip correctness: compare each output to its real input. Ignore the previous value of reassigned names. Raise a fan-out flag only for a join or merge whose output has more rows than its left input. Name the duplicated key when it can be detected. A reshape is not a fan-out. Tests for each case |
| DA-r1-03 | Contract 4 |
| MLE-r1-01, DA-r1-04 | Contract 1 |
| CV-r1-06 | The agent reads image outputs. For providers that support vision (Anthropic, OpenAI-compatible with images), `cell_read_output` returns image blocks, downscaled to at most 1568 px on the long side. Each one is counted in the context inspector |
| DA-r1-05, CV-r1-10 | Citation detection: don't flag small integers that count UI objects ("1 cell", "2 proposals", "3 files"). Reword the mock's text to "I proposed one cell". Tests |
| CV-r1-07 | `ekara.chart(..., mark="rect", text=True)` adds a value text layer to heatmaps |
| UI asks 1, 2, 4–6 | Contracts 2, 8, 9 and 10 |

## UI: findings to fix

| ID | Fix |
|---|---|
| MLE-r1-01, DA-r1-04 | The grid sorts and filters through `data.slice` and pages rows as you scroll. A badge shows "sorted over 200,000 rows" or "sample only (kernel restarted)" |
| CV-r1-02, CV-r1-08 | An image lightbox: fit or 100%, zoom with the wheel, pan by dragging, download, and open in the files panel. The preview drawer gets the same viewer and its actions |
| CV-r1-03 | An output with more than 4 images renders as a thumbnail grid, collapsed after 2 rows ("show all 60") |
| CV-r1-01 | Render `image-ref` outputs, and show the "output truncated" marker clearly |
| MLE-r1-03 | Distinct `interrupted` and `dead` badges, the KernelDied error card, and a toast plus kernel-status chip "Kernel restarted, variables lost" |
| CV-r1-04 | The files panel groups by folder and by cell, counting files instead of events (`collapse: true`). It adds multi-select, delete-selected, delete-folder (to trash) and "hide .ekara/scratch" |
| CV-r1-09 | Theme selector with system, light and dark (system can be reselected). matplotlib and PIL figures get a subtle card border in dark mode, with no inversion |
| DA-r1-03 | Show the uses-before-definition warning on the cell header, with a link to the defining cell |
| DA-r1-06 | A SQL cell header field for the result name (`as=`), through `cell.update meta` |
| CV-r1-11 | Empty-state layout. The never-run counter ignores empty cells |
| UI round 1 "not done" | Run an axe-core pass over every panel in both themes in Playwright, and fix violations. Add the context meter ring (UC-06) |

## Done when
- Every blocker and major above is fixed, with a test.
- Each role's report lists every finding ID from the three QA reports in its area, as fixed, deferred (with a reason) or not reproducible.
- Backend: pytest, ruff and the license check are green. UI: typecheck, vitest, Playwright, build and the licence check are green, and the built assets are committed.
