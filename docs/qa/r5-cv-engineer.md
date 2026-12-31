# QA round 5: computer vision engineer (Night shift, sections and agent plans)

## Verdict: DON'T SHIP

One blocker: the bundled Evaluate template draws a wrong confusion matrix. The fix is one line. Sections, plans and the redesign otherwise held up in what I tried.

Counts: 1 blocker, 3 major, 4 minor.

**Setup.** Branch `sections-and-plans`, HEAD a87e410, real core on port 8773, mock provider, Chromium at 1440 (dark and light runs) and 1280 (light). Project: 60 PNGs in three classes plus `meta.csv`. Project, scripts and screenshots are under `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer`. Server stopped by PID. No code changed, nothing committed.

## Blocker

### B1. Evaluate template: the confusion matrix shows the wrong counts
- **Steps.** New notebook. Insert Load data (set `PATH = "meta.csv"`), Clean, Explore, Train a model (set `TARGET = "label"`), Evaluate and Report. Run all.
- **Expected.** The matrix totals the 12 test rows and agrees with the classification report above it (100% accuracy: bird 3, cat 4, dog 5).
- **Actual.** The chart has two cells, each 1: actual cat predicted bird, and actual cat predicted cat. That is 2 of 12 samples, and it shows an error that does not exist. Every cell reads "ok" and nothing warns.
- **Cause.** `core/src/ekara_core/templates/50-evaluate.py`: `pd.crosstab(pd.Series(y_test, name="actual"), pd.Series(pred, name="predicted"))`. `y_test` keeps the shuffled row index and `pred` gets 0..n-1, so pandas pairs rows by index and drops the rest. I reproduced it outside the app: total 2 of 12 (`scripts/verify.py`).
- **Fix (not tested).** `pd.Series(pred, index=y_test.index, name="predicted")`. Add a test that the matrix sums to `len(y_test)`.
- Screenshot: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/tpl-1.png`

## Major

### M1. Explore template: the "distribution" is wrong for values between 0 and 1
- **Steps.** With a column `score = brightness / 255`, run the template's chart code (`bin=d[col].round()`, then count per bin).
- **Expected.** A histogram showing the three brightness clusters (about 0.23, 0.51 and 0.78).
- **Actual.** Two bars, at 0 and 1, of 30 each. Scores, IoU, confidences and normalised pixel statistics all live in this range. By reading the code, a wide-range column would get one bar per integer.
- The template also picks the first numeric column, which here is the constant `width` (one bar).
- **Fix.** Use real bins, for example `pd.cut(d[col], 30)` or `np.histogram`.
- Screenshot: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/hist-score.png` (top of the chart)

### M2. Delete section, then Undo, loses every output and run state
- **Steps.** Run a section, delete it from its menu, press Undo.
- **Expected.** "Undoable" restores the section as it was.
- **Actual.** The source and order come back, but the cells have new ids, read "never run" and have no outputs. For a training or plotting section that means running it again. I rated the single-cell form of this minor last release; a whole section costs much more.
- Screenshot: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/undo-explore.png`

### M3. Mock plan can replace a loaded `df` with a three-row toy
- **Steps.** Cell 1: `df = pd.read_csv("meta.csv")` then `df.head(20)`. Run it. Ask "plan: load, explore and report on this dataset".
- **Expected.** The plan uses the existing 60-row `df`.
- **Actual.** `notebook_read` says "0 DataFrames", and the first proposed cell is `df = pd.DataFrame({"x": [1, 2, 3], ...})`. I edited it before accepting. By reading the code, Accept all & run would overwrite `df` and then cite 3 as the row count.
- Only a displayed, named DataFrame is detected. This hits the default no-key setup; a real model reads the sources and is less likely to do it (not tested).
- Screenshot: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/plan.png` (shows "0 DataFrames"; the proposed code is further down, in the dashed block)

## Minor
1. **Gutter shows two numbers per cell under a section bar.** The heading's number sits below the bar, beside the next card, so it reads "3" above the run button and "4" below it. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/gutter.png`
2. **The plan card forgets "edited" after a reload.** It reads "1 cell · edited" before and "1 cell" after. The cells keep their "edited proposal" badge. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/outline.png`
3. **The summary after a stopped run is thin.** It says "Explore finished (error)" with an invalid-citation mark and does not say that Summarise never ran. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/after-run.png`
4. **Files total is wrong.** It reads "5 files · 1.5 KB" and lists notebooks at 16 B, while the files on disk total about 6 KB. The sizes are those at creation. I did not check whether v1.0.0 did the same. `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-cv-engineer/shots/rail-files.png`

## What worked
- **Plans.** Editing cells before accepting, skipping a section ("2 of 3 sections accepted"), Accept all & run, stop on first error, and citations on the two good sections. Edited cells are marked in the notebook.
- **Sections.** Run section, state summaries, collapse kept across reload, Move up, Delete, Outline, `[`, `]` and Shift+Enter, and all six template inserts, which ran in order.
- **Read-only `.ipynb`.** Sections derive, Run section works, and move, add and delete are disabled.
- **Grid.** Sort both ways on `brightness` (values ordered correctly).
- **Images.** Nine-image gallery and lightbox. Arrows step, and after clicking the image, `d d a b m [` and Shift+Enter left the notebook unchanged. Esc closed it.
- **Also.** Citation opens the right run, usage adds up (10 records, 1.2k tokens), activity and run log fill, kernel restart marks cells "never run" and labels old outputs. No page errors in any script.

## Not covered
Grid filter, `.ipynb` import to `.py`, Reject plan, a real provider or reviewer, and dark mode at 1280.
