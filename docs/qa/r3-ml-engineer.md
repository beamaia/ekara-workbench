# QA r3: ML engineer persona (release decision)

Tester: ML engineer, port 8772, mock provider, round 3. Build: `v1-app` at 0c9f8c3. Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r3/project`. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-r3/shots/` (`shots/` below). Chromium, 1440x900, scale 1.

## Release verdict: do not ship this build. Ship once MLE-r3-01 is fixed.

There is one must-fix. A heatmap with cell labels (`ekara.chart(..., color="n:Q", mark="rect", text=True)`), which is how I draw a confusion matrix, always fails to render. It is a small, contained bug. I found nothing else that should hold v1.

Everything that made me distrust the tool in rounds 1 and 2 is now right in my tests. Cell states after Run all are correct, a sorted grid keeps real row labels, the code that runs is the code I edited, and kernel death and file writes are reported honestly.

## The end-to-end session

I loaded an 8,000-row churn CSV, engineered features with loops and comprehensions, trained LogisticRegression and RandomForest, built an eval table, drew a confusion matrix, saved models and metrics, inspected the worst predictions, ran a checkpointing loop and interrupted it, crashed the kernel on purpose, restarted, edited the notebook from outside, asked the agent twice with edited proposals, and checked usage.

- **Good:** Run all left every cell "ok" with no false warnings. The row-count strip showed the train/test split at a glance. The worst row by `idxmax` (5878) was the top row of the sorted grid. Checkpoints appeared live and under the right cell. The interrupt kept partial output and state. The agent's number carried a run citation from my edited code. The models and checkpoints were easy to open, move and delete.
- **Bad:** the confusion matrix was the one output I could not see.
- **Not judged:** the mock provider only proposes `df.describe()` and quotes "the first value in the output", so I judged the agent's trust flow, not its usefulness. No real provider, GPU framework or multi-hour session was tried.

## Verification

| ID | Status | Evidence | Screenshot |
|---|---|---|---|
| MLE-r2-01 index lost on sort | **Fixed** | Sorting `err` descending puts label 5878 first, equal to `preds.err.idxmax()`. See r3-03 | `10-sorted-index.png` |
| MLE-r2-02 false "defined below" and stale | **Fixed** | A 7-cell notebook reusing `i` and `f` across loops, comprehensions, `with`, lambdas, a function, `try/except` and a walrus: Run all twice gave all "ok" and no warnings. Re-running a cell made only true dependents stale | `11-scope.png` |
| MLE-r2-03 edit discarded by the other card | **Fixed** | Edited on the notebook card and accepted on the chat card, then the reverse. My code ran both times (`rf_auc 0.6839`, `lr_acc 0.799`), labelled "Accepted with your edits", with `actor='user (edited agent proposal)'` in the file | `18-after-nb-accept.png` |
| MLE-r2-04 other cells "ok" after death | **Fixed** | They read "never run" at once | `12-crash-plain.png` |
| MLE-r2-05 event counts | **Fixed** | No "×N"; headers read "5 files · 7.8 KB · 2 removed" and match disk | `23-moved-deleted.png` |
| MLE-r2-06 thread writes credited as external | **Not fixed** (deferred by backend) | `ckpt/async_best.pt` from a background thread has actor "external" | `23-moved-deleted.png` |
| MLE-r2-07 invalid filter silent | **Fixed** | Red field and "not applied"; rows are not emptied. See r3-03 | `07-badfilter.png` |
| MLE-r2-08 pre-crash output | **Fixed** | Unflushed stdout and stderr survive `os._exit`, including a 2,000-line loop. A segfault still loses unflushed output, and the card says output may be missing | `12-crash-plain.png`, `12-crash-segv.png` |
| MLE-r2-09 stale grid badge after restart | **Fixed** | Reads "sample only (kernel restarted)" right away | `09-after-restart.png` |
| MLE-r1-05 open a file | **Fixed**, Reveal deferred | "Open in new tab" and "Download" in the drawer; `/raw/models/metrics.json` returned 200 | `21-preview.png` |
| MLE-r1-07 stale rows, clipping | **Fixed** | File counts; the middle ellipsis keeps the file name | `23-moved-deleted.png`, `25-restart-scratch.png` |
| MLE-r1-08 scratch noise and dirs | **Fixed** | Hidden by default. A restart prompts keep, move or trash. Empty session dirs were gone after the next server start (they remain right after I stop the server) | `25-restart-scratch.png` |
| MLE-r1-10 fresh cell shows stale | **Fixed** | Same test as r2-02 | `11-scope.png` |

12 of 13 fixed, 1 not fixed (deferred).

Spot checks that still hold: the external edit marked only downstream cells stale, and Run all cleared them; a 50,000-line output is badged "ok · truncated" with a banner; attribution of models, metrics and checkpoints was correct in every event except the background thread.

## New findings

### MLE-r3-01: Labelled heatmaps never render (major, must fix; backend spec or UI renderer)
Repro:
```python
import pandas as pd, ekara
d = pd.DataFrame({"a":["x","y","x","y"], "b":["u","u","v","v"], "n":[1,2,3,4]})
ekara.chart(d, x="a:N", y="b:N", color="n:Q", mark="rect", text=True)
```
Expected: a heatmap with the count in each square.
Actual: "Chart failed to render: Cannot read properties of null (reading 'type')". The cell still reads "ok". It fails in light and dark. The same call without `text=True` renders, as do a bar chart with `text=True` and a heatmap with a nominal colour. So the trigger is a numeric colour with labels. The round-3 backend report says this path now adds a text colour field with `scale: null`, which is where I would look first.
Screenshots: `shots/04-charts.png`, `shots/03-heatmap.png`, `shots/28-dark-charts.png`.

### MLE-r3-02: Row-count strip reports a loss for a confusion matrix table (minor, backend)
Building `cmdf`, a 4-row table of counts, shows "Xte 2,000 → cmdf 4 rows (−1,996, −99.8%)". `cmdf` is a summary made from a matrix, not a filtered `Xte`. It reads like data loss.
Screenshot: `shots/02-train.png`.

### MLE-r3-03: Row labels scroll out of view in a wide grid (minor, UI)
The index is now an ordinary first column named "index". Scroll right to see `score` or `err` and the row labels are gone, so I cannot tell which row I am looking at without scrolling back. The "filter not applied" line scrolls away the same way and shows as "ot applied.". Freeze the index column.
Screenshots: `shots/05-sorted-err-desc.png`, `shots/07-badfilter.png`.

### MLE-r3-04: Preview header squeezes the absolute path (polish, UI)
The five buttons leave the path about 200px, so it wraps onto five lines.
Screenshot: `shots/21-preview.png`.

Totals: 0 blocker, 1 major, 2 minor, 1 polish.

## Before shipping

1. **MLE-r3-01:** make labelled heatmaps render, with a browser test that asserts a chart is drawn, not only that the spec is correct.

## Can wait for v1.1

- MLE-r3-03: freeze the index column.
- MLE-r3-02: no row delta for summaries.
- MLE-r2-06: credit writes from kernel threads. Async checkpoint savers are common, so I would put this high in v1.1.
- MLE-r3-04: preview header layout.
- "Reveal in file manager" (needs the desktop shell) and an original line count on truncated output.
