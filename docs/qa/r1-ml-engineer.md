# QA r1: ML engineer persona

Tester: ML engineer, port 8772, mock provider, round 1. Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r1/project`. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r1/shots/` (called `shots/` below). Browser: Chromium, 1440x900, scale 1.

## Verdict: not ready for v1 as-is (conditional yes after 3 fixes)

The core loop is solid. I trained two models, saved them, interrupted a long cell, crashed the kernel, edited the notebook from outside, and asked the agent a question. Nothing hung and nothing was lost. Two trust failures stand in the way of the "verify every number" promise: the data grid sorts only the 500 rows it shows, while the header says 200,000, and file attribution picks the wrong cell under Run all. A kernel crash is also nearly silent in the cell itself. Fix those three and I would use it.

## What worked

- **make_classification, LogisticRegression, RandomForest, accuracy and AUC:** all ran, with outputs and timings per cell (`shots/03-trained.png`).
- **Files panel attribution on a manual run:** `models/rf.joblib` and `models/rf100.joblib` landed under the writing cell with a size and a "just now". The right-click menu offers Preview, Copy absolute path, Move or rename, and Delete to trash. Move shows a toast and a "moved from" row. Delete shows a confirm dialog that says it goes to `.ekara/trash`. Restore works and the file is back on disk (`shots/07-moved.png`, `08-deleted.png`).
- **No ipykernel noise:** `.ekara/events/files.jsonl` only had my files and `.ekara/` bookkeeping. `tempfile.mkdtemp()` and `NamedTemporaryFile` land in `.ekara/scratch/<session>/` as promised (`shots/18-tempfile.png`), and there is a Scratch tab that explains this (`shots/34-scratch.png`).
- **Interrupt:** a 60-second sleep loop with progress prints, interrupted at about 4s. It kept the partial output, showed a `KeyboardInterrupt` block with "Ask agent to fix" and "Copy", went back to "kernel idle", and kept the kernel state (`shots/12-interrupted.png`). The run log says "interrupted".
- **Kernel crash (`os._exit(1)`):** the header goes to "kernel dead" (red). The next run starts a fresh kernel by itself. The Restart dialog is clear about what is lost (`shots/13-crash-3s.png`, `36-restarted.png`).
- **External edit:** I changed a cell and appended a cell with a Python script while the page was open. A toast said "analysis.py was changed outside Ekara and reloaded". The unchanged cell 1 kept its "ok" state and output. The edited cell and its dependents went stale. The new cell appeared. The Activity list showed "Outside Ekara: modified analysis.py" (`shots/21-after-ext.png`).
- **Large stdout:** 50,000 `print` lines took 1.1s to run, and the UI stayed responsive. It shows 400 lines with "Show N more lines". Expanding took about 1.9s and typing stayed instant. Output is capped at 1,000,000 bytes with a visible "[ekara] output truncated" notice (see MLE-r1-06).
- **200k-row DataFrame:** rendered instantly as a grid with sparkline histograms per column and a "rows × cols" header. A row-count strip appeared too.
- **Agent flow:** the proposal card has Accept & run, Accept, Edit and Reject. "no reviewer available" is shown honestly. After Accept & run the agent read the output and cited "run a2f349fb" with a chip. The run log lists each tool call, and the Usage tab shows tokens (`shots/30-accepted.png`, `32-usage.png`).
- **Dark theme works.** The earlier suspicion is not reproduced. The toggle sets `data-theme=dark`, page background `rgb(15,17,19)`, code text `rgb(231,233,235)`, and it persists across reloads (`shots/33-theme-0.png`, `36-restarted.png`). The button title toggles "dark / light"; the first click from "system" goes to dark. Readability is good in both themes.

## Findings

### MLE-r1-01: Data grid sort and filter act only on the 500-row preview (major, both)
Repro:
1. Run `df = pd.DataFrame(np.random.randn(200000, 12), ...); df`.
2. The header reads "200,000 rows × 13 cols · first 500 shown". Click the `f0` header to sort ascending.

Expected: either a sort over all 200,000 rows, or a clear "sorting the 500 shown rows" label.
Actual: the top value is -2.78. `df.describe()` in a later cell, run by the agent, shows the true min is -4.47. A user would read -2.78 as the minimum. Nothing in the UI says the sort is partial. This undermines "verify every number".
Screenshots: `shots/28-grid-sorted.png` vs `shots/30-accepted.png`.

### MLE-r1-02: File attribution picks the wrong cell under Run all (major, backend)
Repro:
1. Cell 3 writes `rf.joblib` and `rf100.joblib`. Cell 4 is an unrelated loop. Cell 5 writes tempfiles. Click Run all.
2. Look at the files panel.

Expected: `rf100.joblib` under cell 3, and the tempfiles under cell 5.
Actual: `rf100.joblib` appears under cell c7976a1 (cell 4, the loop), while `rf.joblib`, written 8 ms earlier, is correctly under cell 3. Tempfiles written by cell 5 appear under cell 6 (`cce0dd4`). `events/files.jsonl` stores the wrong run_id. The only hint is a "⚑ 3 runs" chip whose meaning needs a hover ("Written while 3 runs overlapped"). A manual one-cell-at-a-time run attributed correctly, and my three tiny checkpoint cells (`ckpt_a/b/c`) came out right, so this looks like a boundary race. It is exactly the case of a checkpoint written at the end of a cell. Wrong attribution in a feature sold as "know who wrote it" is a trust problem.
Screenshots: `shots/18-tempfile.png`, `shots/19-ckpt-attrib.png`.

### MLE-r1-03: Kernel crash gives no explanation in the cell (major, both)
Repro: run a cell with `print("about to die"); os._exit(1)`.
Expected: a "kernel died" message on that cell with next steps, and ideally a banner or toast.
Actual: the cell shows an `error` badge with no error block and no output. The header says only "kernel dead". The run log says "died". There is no cell-level text. The next unrelated run silently starts a fresh kernel, and all other cells flip to "never run". Cell 4's old output stays under a "never run" badge. The "never run" badge on cells that did run before the crash (cells 1 to 5) is not explained anywhere. The print before the crash was also lost, with no hint that stdout was dropped.
Screenshots: `shots/13-crash-3s.png`, `14-crash-9s.png`, `16-after-crash-run.png`.

### MLE-r1-04: Interrupted cell shows "error" while the run log says "interrupted" (minor, UI)
Repro: interrupt a long cell. The cell badge says `error` in red, the header counts "1 error", and the sidebar badge shows a red "1". The run log says "interrupted" in amber.
Expected: a distinct "interrupted" state, not an error count. I deliberately stopped it.
Screenshot: `shots/12-interrupted.png`.

### MLE-r1-05: Files panel has no way to open or reveal a file (minor, UI)
Repro: right-click or open "..." on `models/rf.joblib`. The preview drawer for a binary says "No preview for this type. Copy the path to open it elsewhere." The menu has no "Open" or "Reveal in file manager". The backlog item asked for "know where, open it, move it, remove it", and 3 of the 4 work. Also, the drawer has no Move or Delete actions, only Copy path.
Screenshots: `shots/04-preview-click.png`, `shots/05-filemenu.png`.

### MLE-r1-06: stdout truncated at about 26k of 50k lines; the notice appears only after expanding (minor, UI)
Repro: print 50,000 lines of `step i loss x`. The collapsed view says "Show 26,072 more lines", implying a total of 26,472. Expanding shows "[ekara] output truncated after 1000000 bytes" at the very end, and the last line is cut mid-number (`3.777576307`).
Expected: the truncation notice, with the original line count, on the collapsed view.
Screenshots: `shots/24-50k-end.png`, `shots/25-50k-expanded.png`.

### MLE-r1-07: Moved and deleted files leave stale "created" rows; long rows clip (polish, UI)
After moving `rf100.joblib`, the old "created models/rf100.joblib" row stays under the cell. The "moved from `rf100.joblib` 5.2 …" row clips on the right in a monospace font and in a different size from its siblings. Path truncation (`.ekara/scra…`, `9e8e28d510f…`) in the Scratch list hides the distinguishing part of the path.
Screenshots: `shots/07-moved.png`, `shots/34-scratch.png`.

### MLE-r1-08: Scratch files also appear in the main Activity list, and each kernel gets a new scratch dir (minor, UI)
`.ekara/scratch/...` entries show up in Activity under "all" with a "⚑ 3 runs" flag, next to real outputs. The Scratch tab already lists them. Every kernel start creates a new `.ekara/scratch/<session>/` directory (I saw two), and nothing cleans them up.
Screenshot: `shots/18-tempfile.png`.

### MLE-r1-09: "uncited figure" false positive on "I proposed 1 cell" (polish, UI)
The agent's own count ("1" cell) is flagged as "1 uncited figure" with an underlined digit, even though it is not a data figure. It will train users to ignore the flag.
Screenshot: `shots/30-accepted.png`.

### MLE-r1-10: A freshly run independent cell shows "stale" (minor, UI)
After an external edit, cell 11 (`df = ...`, which only uses imports from the unchanged cell 1) ran OK in 0.12s but its badge read `stale`. It depends on nothing that changed. It is probably over-approximate propagation. Worth checking against the dependency rules.
Screenshot: `shots/26-df200k.png`.

## Top 3 fixes

1. **Make the grid honest (MLE-r1-01):** sort and filter over the full frame on the kernel side, or label it "sorting 500 of 200,000 rows" and disable full-claim wording.
2. **Fix attribution timing under Run all (MLE-r1-02):** assign a write to the run that was executing when the process wrote, and flush the watcher at run end before the next run starts.
3. **Make kernel death legible (MLE-r1-03, 04):** put "Kernel died (exit 1), variables lost" on the cell and a toast, restart the kernel visibly, and show "interrupted" as its own state.
