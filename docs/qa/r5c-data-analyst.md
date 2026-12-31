# Review round 5c: data analyst

**Verdict: SHIP.** All my round 5b findings are fixed, and every number I recomputed outside Ekara matched. Two new minors, neither a wrong figure.

Tested `sections-and-plans` at 48e99e1, real core on port 8761, mock provider, `MATPLOTLIBRC` unset, fresh project with the round 5b data. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-data-analyst/shots/`, scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-data-analyst/scripts/`.

## Round 5b findings

| Finding | Status | Evidence |
|---|---|---|
| Template strip leaves the empty starter cell (round 5 minor 7) | FIXED | New notebook, "Load data" from the strip: 3 cells, the file starts with the heading. `01-strip.png`, `02-selected.png` |
| N1 Explore histogram has no bars | FIXED | Bars rise from zero with 30 bins for `amount`, x axis titled with the column. Also correct in light theme. `03-hist.png`, `07-hist-light.png` |
| N2 Train ignores the cleaning step | FIXED | "12 duplicate rows dropped: df has 5,000 rows (was 5,012)". Explore, Train, Evaluate and Report use 5,000 rows. |
| N3 no padding in a selected level-2 header | FIXED | The body text has room inside the selection ring. `02-selected.png` |

The confusion matrix's "Show data" lists only actual, predicted and count (`04-cm.png`).

## New task and numbers

Six templates on the orders data, then six on a new subscriptions file (3,025 rows, 25 duplicates, integer `tenure`), then a plan accepted and run. All of these matched an independent pandas and scikit-learn run:

| | Orders | Subscriptions |
|---|---|---|
| Rows after cleaning | 5,000 | 3,000 |
| Model and baseline accuracy | 0.8340, 0.9070 | 0.6967, 0.6900 |
| Misclassified | 166 | 182 |

- The orders confusion matrix was 825, 82, 84, 9.
- The `tenure` histogram had 24 bins of 3, and the eight bin counts I compared matched.
- The "Report" means and medians matched, and the plan's three citations (3000) were right.
- There were no page errors in the console.

## New findings

### Minor

1. **Running "Clean & validate" a second time reports "0 duplicate rows dropped".** The cell now changes `df` itself, so a second run prints "df has 5,000 rows (was 5,000)" and replaces the "12" in the output. Explore, Train, Evaluate and Report then turn stale although the data did not change. Run all from a fresh load is right. The earlier run still holds the "12". Keeping the loaded frame untouched (for example a `raw` copy) would avoid it.
2. **A plan card forgets that its sections ran.** After I restarted the server, all three sections read "accepted · not run", while the reply below cites their successful runs with green ticks. The card seems to read the cells' current state. "ran in an earlier session", or the plan's own run result, would be accurate. `07-hist-light.png`
