# QA round 5b: ML engineer

**Verdict: DON'T SHIP**

Branch `sections-and-plans`, HEAD 6d4aae3, real core, mock provider, port 8772, Chromium at 1440 and 1280. Same churn data as round 5 (5,001 rows, 1,001 test rows).

The round 5 blocker and all three majors are fixed. One new major is in the way: the Explore template's histogram does not draw bars.

**Round 5 findings: 8 fixed, 1 not fixed (minor). New: 0 blocker, 1 major, 1 minor.**

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-ml-engineer/shots/`.

## Round 5 findings

| Finding | Result | Evidence |
|---|---|---|
| r5-01 (blocker) Evaluate confusion matrix | FIXED | Integer labels: the chart and its data read 354/199/239/209. My own scikit-learn run outside Ekara gives `[[354,199],[239,209]]`, and 438 misclassified matches. The values differ from round 5 because `customer_id` is now left out of the features. Three string labels: the 9 cells match `confusion_matrix`, and 655 misclassified = 1,001 minus the diagonal. A plain integer `rect` chart without `:O` also draws discrete tiles. `02-confusion.png`, `03-strings.png`, `04-intchart.png` |
| r5-02 (major) keys leak from the plan preview | FIXED | Typed `d d m y a b s x`, text and Enter after clicking the ghost code, the card title, a section row and the purpose text. Cell ids and the file were unchanged. Command mode from a cell still works (`b`, then `d d`). `07-preview-keys.png` |
| r5-03 (major) section Undo lost outputs | FIXED | Delete Evaluate, then Undo: the section's text, ids and outputs are identical, and the file's SHA-256 is unchanged. `10-undone.png` |
| r5-04 (major) plan would overwrite `df` | FIXED | `notebook_read` reports "12 cells, 8 DataFrames" and the plan starts with `df.info()`. `06-plan.png` |
| Minor 1: content shows through the toolbar | **NOT FIXED** | Much fainter, but code is still readable behind the bar (`05-toolbar.png`). The computed `backdrop-filter` is `none`: the built CSS in `web/assets/index-*.css` keeps only `-webkit-backdrop-filter`, so Chromium applies no blur. The source `app/src/theme/notebook.css` has both. |
| Minor 2: tabs at 1280 | FIXED | Ellipsis and the `ro` badge are kept (`12-tabs-1280.png`). |
| Minor 3: stale file sizes | FIXED | 3.1 KB shown for a 3,169 B `train.py`, 39 B for `kb.py` (`13-files.png`). |
| Minor 4: stopped run summary | FIXED | "1 not run", "Not run: Summarise (1 cell)…", "1 failed-run reference" (`08-plan-run.png`). |
| Minor 5: left-out section defines `df` | FIXED | Both kept sections warn that they use `df` from Load and check (`11-missing.png`). |

## New findings

### Major, MLE-r5b-01: the Explore histogram draws as floating dashes, not bars
- Steps: new notebook, insert Load data and Explore (EDA), set `PATH`, Run all.
- Expected: a 30-bar histogram of `tenure` rising from zero.
- Actual: 30 short horizontal dashes scattered at different heights, on a y axis that starts near 120 instead of 0. It reads as a scatter plot, and relative bar sizes are badly exaggerated. The counts under "Show data" are computed correctly.
- Cause: in `templates/30-explore.py`, `mark="bar"` with `x` and `x2` and a quantitative `y` makes Vega-Lite treat the bar as horizontal. I compiled the spec with the app's vega-lite: it gives a fixed `height: 5` mark and a y scale with `zero: false`. The same spec with `orient: "vertical"` gives normal bars from zero. It affects any `ekara.chart` call of this shape. The template test only checks that the spec compiles.
- Screenshot: `15-hist.png`.

### Minor, MLE-r5b-02: 30 bins over an integer column give a sawtooth
- `tenure` is an integer from 1 to 72, so each bin of width 2.37 holds two or three values and the counts alternate (204, 125, 202, 119…). This looks like structure in the data and is not. Use integer-width bins for integer columns.

## New task: Load, Clean & validate, Explore, Report and a plan
- Numbers checked against pandas and correct: 5,001 rows; 52 nulls in `monthly` (1.04%); 0 duplicates; the `describe` table; the correlations (-0.03, -0.22, 0.12); the Report summary.
- "Accept all & run" ran cleanly and all 3 cited figures were accepted.
- The `.ipynb` ran and kept the same SHA-256. No page or console errors.
