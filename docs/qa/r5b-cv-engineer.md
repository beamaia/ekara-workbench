# QA round 5b: computer vision engineer (re-check)

## Verdict: DON'T SHIP

The blocker is fixed and the confusion matrix is now right. One major is still open: the Explore template's histogram draws no bars. I tried a one-argument fix in a scratch notebook and it worked.

Not fixed: 1 of 8. New findings: 0 blocker, 0 major, 1 minor.

**Setup.** `sections-and-plans` at 6d4aae3, real core on port 8773, mock provider, Chromium 1440 dark. Fresh project with the same 60 images and `meta.csv` (byte-identical), plus `preds.csv` (500 rows, integer classes, imperfect model). Scripts and screenshots are under `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer`. Server stopped by PID. No code changed, nothing committed.

## Round 5 findings

| Finding | Status | Evidence |
|---|---|---|
| B1 confusion matrix wrong | **FIXED** | On the 60 images: 3, 4, 5 on the diagonal, total 12, agreeing with the report. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/cm.png` |
| M1 Explore distribution wrong | **NOT FIXED** | Binning is right now, but the bars are missing. See below. |
| M2 delete section + Undo loses outputs | **FIXED** | Deleted and restored "Load and check", "Explore" and "Train a model": same order, states and `.py` bytes. The model output was still there. |
| M3 mock plan replaces `df` | **FIXED** | Same steps: "2 cells, 1 DataFrame", and the first cell is `df.info()`. |
| m1 two gutter numbers | **FIXED** | One number, centred on the section bar. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/gutter.png` |
| m2 "edited" lost on reload | **FIXED** | The card still reads "1 cell · edited" after reload. |
| m3 thin summary after a stopped run | **FIXED** | "Not run: Summarise (1 cell), because the run stopped at the error in Explore." The failed run shows as a neutral reference. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/stopped.png` |
| m4 Files total wrong | **FIXED** | "2 files · 6.3 KB" against 6,495 bytes on disk. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/files.png` |

### M1 (major, still open): the histogram is a row of dashes
- **Steps.** Load data, then insert Explore (EDA) and run.
- **Expected.** 30 bars rising from zero.
- **Actual.** Each bin is a thin dash floating at its count, with dashes along zero for empty bins. On `brightness` and `score` the y axis also goes down to -5. It looks the same on the 500-row data. The counts and positions are right. Screenshots: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/hist.png`, `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/hist-score.png`, `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/n-hist.png`
- **Fix, tried in a notebook cell.** Add `y2={"datum": 0}` to the `ekara.chart` call in `core/src/ekara_core/templates/30-explore.py`. That draws normal bars. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/hist-y2.png`
- **Why tests passed.** By the fix report, they check the data and that the spec compiles, not what is drawn.

## New task
New notebook with Load data, Explore, Train, Evaluate and Report on `preds.csv`, then a plan with one section left out, then delete and Undo.

- **Numbers checked against my own scikit-learn run.** The matrix is exactly [[48,10,1],[16,9,6],[3,2,5]], 100 test rows, 38 misclassified, accuracy 0.6200. Class counts in the Report chart are 305, 146 and 49. `image_id` is left out of the features.
- **Plan.** "2 of 3 sections accepted". Both citations of 500 rows are correct.

### New minor: an internal column shows in "Show data"
On the confusion matrix, "Show data (9)" lists a `__ekara_text_color` column (black/white). It comes from `text=True`; I did not check whether earlier releases showed it. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-cv-engineer/shots/cm.png`

## Not covered
Light theme, 1280 width, lightbox, grid, `.ipynb` and kernel restart were not re-run in this pass. The plan-preview keystroke fix was not part of my findings and I did not test it.
