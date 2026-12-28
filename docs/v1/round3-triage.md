# Round 3 triage

**Inputs:** `docs/qa/r2-data-analyst.md`, `r2-ml-engineer.md` and `r2-cv-engineer.md`, plus the open asks in `docs/v1/reports/round2-ui.md`.

**Round-1 verification:**

| Persona | Fixed | Partly fixed | Not fixed |
|---|---|---|---|
| DA | 10 | 3 | 0 |
| MLE | 6 | 3 | 1 (MLE-r1-10, false stale) |
| CV | 9 | 2 | 0 |

**New in round 2:** 2 blockers (both CV) and 7 majors.

**Verdicts:**
- DA: "one more small round".
- MLE: "close".
- CV: "acceptable once 2 blockers are fixed".

The goal of this round is a v1 that all three personas accept.

**Rule for unlisted findings:** same as round 2. Every other r2 finding and partly-fixed r1 item goes to the role named in its component field. Fix all blockers and majors. Fix the minors where cheap. List anything skipped, with a reason.

## Themes, owners, contract (rpc.md → v0.3)

### T1. False staleness and false "defined below" (blocker CV-r2, MLE-r2-02, MLE-r1-10). Backend.

**Root cause.** `graph.used_names` counts every Load name as a use, including:
- names bound inside comprehensions, lambdas and function bodies
- names the cell itself binds before reading them, such as loop variables, `with … as f`, and `x = 1; print(x)`

So the reuse of `i` or `f` across cells creates false edges, and false "defined below" warnings, and the "upstream ran later" rule then keeps cells stale after Run all.

**Fix: use the cell's free variables.**
- A name counts as a use only if it is read at module level in the cell before the cell binds it, or read in a nested scope without being bound there.
- Comprehension targets, lambda and function parameters and locals, and names bound earlier in the same cell are not uses.

**Tests.** Each case gets one: loops, `with`, comprehensions, lambdas, function bodies, try/except, and the CV tester's 2-cell repro. After Run all, every cell must be `ok`.

### T2. Images never cost text, and galleries are complete (blocker CV-r2, CV-r1-01 partial). Backend, plus UI.

**Backend.**
- Every image output over 64 KB is stored as a media file (`image-ref`, as in v0.2), and only the reference counts against the output budget.
- Images get their own cap: 500 images or 200 MB per run. Beyond it, one visible marker says how many images were not kept.
- Text and error outputs are never dropped because of images.
- Test: 200 photos at 256×256 plus a final print. All 200 refs and the print must survive.

**UI.**
- A cell whose run was truncated shows an `ok · truncated` badge, not plain `ok`.
- Stale outputs are dimmed with a label, not by greying the images, so colours stay true (CV-r2).

### T3. Grid index after sort and filter (MLE-r2-01, DA-r2-03, UI ask 7). Backend, plus UI.

**Backend.** The `data.slice` result adds `index: any[]` (the original index labels of the returned rows) and `index_name`.

**UI.** The grid always shows the original index, never row positions.

### T4. Honest profiles (DA-r2-01, DA-r1-07 partial). Backend, plus UI.

**Backend.**
- `data.profile` uses the live kernel variable whenever it exists, and falls back to the stored output only when the variable is gone.
- The profile cache is keyed by (run_id, column) and invalidated on every run of that cell.
- `source` is always present.

**UI.** The profile drawer and the header sparklines show "sample of N rows" whenever `source` is not `kernel` or a complete `output`.

### T5. One file event per write (CV-r2 major, CV-r1-04 partial, UI asks 2 and 3). Backend.

- The watcher merges all events for one path within one run window into a single event, carrying `count` (raw events), `first_op` and the final `size` and `sha256`.
- `files.list collapse` carries `first_op`.
- The live `file.changed` event for a merged write is re-sent with the final size when the window closes (`final: true`).

### T6. Pre-crash output (UI ask 1, MLE-r2). Backend.

- When a kernel dies, drain the iopub channel for up to 1 s before closing the `died` run, so prints flushed before `os._exit` survive.
- Test: `print("before"); sys.stdout.flush(); os._exit(1)` must keep "before".

### T7. Open files (MLE-r1-05 partial, UI ask 4). Backend, plus UI.

**Backend.**
- `GET /raw/<project-relative path>?token=…` serves project files (no `..`, no symlinks out of the project).
- It sends `Content-Disposition: inline` for images, PDF and text, and attachment for everything else.

**UI.** The preview gets "Open in new tab" and "Download". "Reveal in Finder" stays deferred to the desktop shell.

### T8. Proposal state (MLE-r2-03). UI.

The notebook ghost cell and the chat card are views of one proposal. An edit made on either one is what "Accept & run" sends, through `proposal.accept edits`.

### T9. Run log duplicates (DA-r2-02). UI first; backend checks.

- **UI:** each tool call appears once, keyed by `tool_call_id`, merging the history load with live events, in timestamp order.
- **Backend:** confirm that `agent.threads` and `runs.list` don't return duplicates.

### T10. Smaller items

| Item | Owner | Fix |
|---|---|---|
| Dark heatmap labels unreadable (CV-r2 major) | backend | `ekara.chart` text layer picks black or white per cell by luminance |
| UI asks 5, 6 | backend | `context: {used, window}` on usage records; `ekara.chart` errors list the available columns |
| Scratch directories pile up (MLE-r1-08) | backend | Remove empty scratch session dirs on kernel shutdown. `files.scratch` lists non-empty sessions only |
| Scratch cleanup prompt (FS-06) | UI | Prompt at kernel restart when scratch has files: keep, move to project, or trash |
| Cost and output columns behind scroll (DA-r1-10), thread title truncation (DA-r1-13) | UI | Fit the usage table without horizontal scroll at 1440 px. Show the thread title in full on hover and in the selector |
| Confusing counts and truncated scratch paths (MLE-r1-07) | UI | Count files, not events. Use middle-ellipsis for paths, with the full path on hover |

## Done when

- Both blockers and all majors are fixed, with tests.
- The CV tester's repros pass in your own tests.
- Each role's report lists every r2 finding, and every r1 item that was partly or not fixed, as fixed, deferred with a reason, or not reproducible.
- All checks pass, and the built assets are committed.
