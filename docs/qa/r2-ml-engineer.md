# QA r2: ML engineer persona

Tester: ML engineer, port 8772, mock provider, round 2. Build: `v1-app` at 9c53776 (backend 127452c). Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r2/project`. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r2/shots/` (`shots/` below). Chromium, 1440x900, scale 1.

## Verdict: not ready yet, but close

The round-1 majors are fixed. Full-frame sort and filter give correct numbers, attribution held up under repeated Run all, and a kernel crash is now impossible to miss. I found three new majors that an ML engineer would hit in an ordinary session: a sorted grid loses row identity, a comprehension variable can leave cells permanently "stale", and an edited proposal can be silently thrown away. With those fixed I would call v1 ready for me.

## Round-1 findings

| ID | Status | Evidence | Screenshot |
|---|---|---|---|
| MLE-r1-01 grid sorts only 500 rows (major) | **Fixed** | 200k rows: ascending gives -4.726169 and descending 4.837283, both equal to `df.f0.min()`/`max()`. Filter `f0 >3` with `split` `val` gives "104 match", equal to pandas. After a restart and reload the badge reads "sample only (kernel restarted): 500 of 200,000 rows". See also r2-01 and r2-09 | `23-sorted-asc.png`, `26-filtered.png`, `29-sample-sort.png` |
| MLE-r1-02 wrong cell under Run all (major) | **Fixed** | Four or more Run alls with two joblib dumps, three checkpoints, a tempfile and a report: every event in `files.jsonl` carries the writing cell's run. Checkpoints written during a live loop were credited correctly. Threads that outlive their cell are a separate case (r2-06) | `01-runall.png`, `02-bycell.png` |
| MLE-r1-03 silent kernel death (major) | **Fixed** | Error card, red "kernel died" badge, toast and "variables lost" chip. The card survives a reload. See r2-04 and r2-08 | `18-crash.png`, `19-crash-reload.png` |
| MLE-r1-04 interrupt shown as error | **Fixed** | Amber "interrupted" badge and card: "Variables keep the values they had". Partial output kept | `16-interrupted.png` |
| MLE-r1-05 no open or reveal | **Partly** | The drawer now has Copy path, Move and Delete. There is still no Open or Reveal; the drawer says it comes with the desktop app | `03-preview-binary.png` |
| MLE-r1-06 truncation notice hidden | **Fixed** | The marker is visible on the collapsed output, with the byte count lost. It still gives no original line count | `42-truncated.png` |
| MLE-r1-07 stale rows and clipping | **Partly** | Moved and deleted files now show struck through ("moved away", "deleted"). Counts are confusing (r2-05) and Scratch paths still truncate the distinguishing part | `13-bulk-deleted.png`, `14-scratch.png` |
| MLE-r1-08 scratch noise and dirs | **Partly** | "hide scratch" is on by default, so the main list is clean. Each kernel still leaves a new `.ekara/scratch/<session>/` directory (4 after this session) | `01-runall.png`, `14-scratch.png` |
| MLE-r1-09 false "uncited figure" | **Fixed** | The mock now says "I proposed one cell" and nothing is flagged. I could not exercise the detector with a digit, because the mock's text is fixed | `34-accepted.png` |
| MLE-r1-10 freshly run cell shows stale | **Not fixed** | Reproduced, with a cause (r2-02) | `47-df-warning.png` |

Totals: 6 fixed, 3 partly, 1 not fixed.

Also checked and working: the external edit reload, the dark theme (`43-dark.png`), a 50,000-line output, bulk delete to trash, restore, move, edited-proposal provenance (`actor='user (edited agent proposal)'` in the notebook file, and the agent cited 0.9408 from that run), the context inspector with per-block estimates and an explanation of estimate versus reported tokens, and Usage with CSV export (`35-context.png`, `36-usage.png`).

## New findings

### MLE-r2-01: Sorting or filtering a grid replaces the DataFrame index with row positions (major, both)
Repro:
1. Show a 200,000-row DataFrame with the default `RangeIndex`.
2. Sort `f0` ascending.
3. In another cell run `print(df.f0.idxmin(), df.f0.iloc[0])`.

Expected: the first row is labelled 103961.
Actual: it is labelled 0, and the rows read 0, 1, 2 and so on. `idxmin` is 103961, and real row 0 has f0 = 0.3456. An engineer hunting outliers or misclassified samples would look up the wrong rows. A named string index is preserved. Round 1 showed the original labels (437, 256, ...), so this looks like a regression from `data.slice`. The sample-only sort after a restart numbers rows the same way.
Screenshots: `shots/23-sorted-asc.png`, `shots/29-sample-sort.png`.

### MLE-r2-02: A comprehension variable raises a false "defined below" warning and can pin cells at "stale" (major, backend)
Minimal repro:
1. Cell 1: `cols = [f"f{i}" for i in range(3)]`. Cell 2: `for i in range(3): print(i)`.
2. Run all, or run cell 2.

Expected: no warning. `i` is local to the comprehension.
Actual: cell 1 shows "uses 'i', which is defined below in cell cbbbbbb (cell 2)" and can turn stale when cell 2 runs. In the two-cell notebook, re-running cell 1 cleared "stale" but not the warning. In my ML notebook the DataFrame cell (`columns=[f"f{i}" for i in range(6)]`) stayed **stale right after successful runs**, with "Output is out of date: this cell or an input changed since it ran (just now)". The cells downstream of `df` showed stale too. Comprehensions with `i` next to a training loop with `i` are everywhere in ML code.
Screenshots: `shots/45-false-stale.png`, `shots/47-df-warning.png`.

### MLE-r2-03: "Accept & run" on the chat card ignores an edit made on the notebook card (major, UI)
Repro:
1. Ask the agent a question, so that a proposal shows both in the chat panel and in the notebook.
2. Press Edit and change the code on the notebook card. Its buttons become "Accept edited & run".
3. Press "Accept & run" on the chat card, which still offers the original.

Expected: the two cards share the draft, or the other card is disabled while one is being edited.
Actual: the agent's original `df.describe()` ran and the edit was discarded without warning. Code I had decided not to run was executed. Editing and accepting on the same card works.
Screenshots: `shots/33-edited.png`, `shots/34-accepted.png`.

### MLE-r2-04: After kernel death, other cells stay green "ok" although the card says "never run" (minor, both)
Repro: run some cells, then run `os._exit(1)`.
Actual: the header says "kernel died" and the card says "Other cells now show never run", but they still show "ok" until the next run starts a new kernel. Their variables are already gone.
Screenshot: `shots/16-interrupted.png` shows the badges before the crash; after it the script read "ok" on cells 1, 2, 4, 5 and 6.

### MLE-r2-05: Files panel counts are misleading (minor, UI)
Rows read "deleted ×4" for a file deleted once, "moved away ×5" and "created ×3". The number counts all events on the path. The folder header also counts deleted and moved-away files: "models/ 5 files" when 2 existed.
Screenshots: `shots/09-move-dialog.png`, `shots/13-bulk-deleted.png`.

### MLE-r2-06: A checkpoint written by a background thread is credited as external (minor, backend)
Repro: start a thread that sleeps 1.5s and then writes `models/async_ckpt.txt`, and let the cell finish.
Expected: the notebook's kernel, or at least the cell that started it.
Actual: `run_id` is null and the row shows the anonymous "external" marker, as if another program wrote it. Async checkpoint savers work this way.
Screenshot: `shots/22-grid.png`, `shots/23-sorted-asc.png`.

### MLE-r2-07: An invalid numeric filter silently matches nothing (minor, UI)
Type `abc` in the `f0` filter. The badge says "0 match". Expected: "not a number" or a syntax hint.
Screenshot: `shots/27-bad-filter.png`.

### MLE-r2-08: Unflushed output printed just before a crash is lost without a note (minor, both)
`print("x"); import os; os._exit(1)` keeps nothing. With `flush=True` or a short sleep first, the line survives, including before a segfault. The loss is normal for Python buffering, but the Kernel died card should say that the last output may be missing.
Screenshot: `shots/20-crash-plain.png`.

### MLE-r2-09: After a restart an open grid still claims "sorted over 200,000 rows" (polish, UI)
The badge greys out but keeps the claim until the next interaction or a reload, which then correctly says "sample only".
Screenshot: `shots/28-after-restart-sort.png`.

Totals: 0 blocker, 3 major, 5 minor, 1 polish.

## Top 3 fixes

1. **Keep the real index through sort and filter (MLE-r2-01).**
2. **Make the dependency analysis scope-aware (MLE-r2-02):** comprehension, generator and lambda variables are local. A cell that has just run successfully should not read "stale" on the strength of them.
3. **One draft per proposal (MLE-r2-03):** share the edit between both cards, or disable the other card's accept buttons while editing.
