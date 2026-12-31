# QA round 5c: computer vision engineer (final re-check)

## Verdict: SHIP

Both round 5b findings are fixed. The short new task found no new problems, and the numbers I checked match my own scikit-learn run.

Not fixed: 0 of 2. New findings: none.

**Setup.** `sections-and-plans` at 48e99e1, real core on port 8767, mock provider, Chromium 1440. Same `meta.csv`, images and `preds.csv` as round 5b, plus a new `dets.csv`. Scripts and screenshots are under `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer`. Server stopped by PID. No code changed, nothing committed.

## Round 5b findings

| Finding | Status | Evidence |
|---|---|---|
| M1 (major): histogram drawn as floating dashes | **FIXED** | Bars rise from zero on `brightness` (60 rows) and `sharpness` (500 rows). `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/hist-meta.png`, `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/hist-preds.png` |
| Minor: `__ekara_text_color` in "Show data" | **FIXED** | The confusion matrix data has 9 rows and 3 columns: actual, predicted, count. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/d-cm.png`, `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/cm-preds.png` |

## New task
`dets.csv`: 400 detection rows plus 40 exact duplicates, with an integer `n_boxes` column. All six templates, then a plan with one section left out.

- **Clean & validate.** "40 duplicate rows dropped: df has 400 rows (was 440)". The later sections use the 400 rows.
- **Explore.** "one bar per value" for `n_boxes`: 27, 77, 110, 81, 47, 29, 17, 11, 0, 1, as in my own count. Drawn correctly in dark and light. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/d-hist.png`, `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-cv-engineer/shots/d-hist-light.png`
- **Train and Evaluate.** Matrix [[26,12,6],[7,6,3],[7,4,9]], 80 test rows, 39 misclassified, accuracy 0.5125, all matching.
- **Report.** 400 rows; means 2.65 (`n_boxes`) and 0.58 (`iou`).
- **Plan.** "2 of 3 sections accepted", and both citations of 400 rows are correct.
- The template strip left no empty starter cell. No page errors.

## Not covered
Only the two findings and the task above. Lightbox, grid, files, kernel restart and `.ipynb` were not re-run.
