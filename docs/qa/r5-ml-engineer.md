# QA round 5: ML engineer

**Verdict: DON'T SHIP**

Tested branch `sections-and-plans` (HEAD a87e410 per the brief), real core, mock provider, port 8772, Chromium 1440x900 and 1280x800, dark and light. Task: churn data (5,001 rows), templates Load data, Train a model and Evaluate, an agent plan, then section operations.

Counts: **1 blocker, 3 major, 5 minor.**

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-ml-engineer/shots/`.

## Blocker

### MLE-r5-01: the bundled Evaluate template shows a wrong confusion matrix
- Steps: new notebook, insert Load data, Train a model and Evaluate. Set `PATH` and `TARGET`, then Run all.
- Cause: `pd.crosstab(pd.Series(y_test, ...), pd.Series(pred, ...))` in `core/src/ekara_core/templates/50-evaluate.py`. `y_test` keeps its shuffled index and `pd.Series(pred)` is indexed 0..n-1, so crosstab aligns on the index and counts only the rows that happen to overlap.
- Expected: `[[378, 175], [249, 199]]`, 1,001 rows. This matches the classification report above it (support 553 and 448) and the 424 misclassified rows below it.
- Actual: 62, 46, 71, 37, which is 216 of 1,001 rows. There is no warning and the cells are green. `cm.values.sum()` printed 216 against `len(y_test)` 1001.
- Second fault in the same cell: with integer class labels, the `ekara.chart(mark="rect")` heatmap draws continuous 0.0 to 1.0 axes and one solid block, with the counts clipped in the corners. The same data with string labels draws correctly.
- Screenshots: `07-confusion.png`, `08-confusion-data.png`, and the correct string-label version in `40-light-heat.png`.

## Major

### MLE-r5-02: typing after clicking the plan's code preview edits and deletes notebook cells
- Steps: ask for a plan. In the ghost, click inside a proposed cell's code without pressing Edit. It looks like an editor and shows bracket matching. Type `df.head()`.
- Expected: nothing happens, or the preview becomes editable.
- Actual: focus is on `body`, so the keys run as notebook command-mode shortcuts on the selected cell. A cell was deleted ("Cell deleted"). On `train.py`, typing `raise ValueError("boom")` this way inserted empty cells and turned the confusion-matrix code cell into markdown, which autosaved. Only the delete offers Undo.
- Screenshots: `14-kb-preview.png`, `13-after.png`.

### MLE-r5-03: deleting a section and pressing Undo loses its outputs and run history
- Steps: run all, then Evaluate header menu, Delete section, Undo.
- Expected: the section comes back as it was.
- Actual: the source comes back, but every cell has a new id, shows "never run" and has no output (`c7ae3f6` became `ce41935`). For a training section, Undo does not get the results back without retraining, and the saved file's cell ids change.
- Screenshot: `24-undone.png`.

### MLE-r5-04: the agent does not see the real `df`, and the plan would overwrite it
- Steps: in the notebook with a 5,001-row `df` loaded (`df.head()` shown), ask "Make a plan to check this churn data step by step".
- Expected: the plan works on that `df`.
- Actual: `notebook_read` reports "0 DataFrames". The plan's first cell is `df = pd.DataFrame({"x": [1, 2, 3], ...})`, titled "A first pass over df". "Accept all & run" would replace the real data with 3 toy rows. The fabrication is the mock's fallback, and the mock is the default model. `notebook_read` only lists frames from table outputs that carry a variable name, so a real model gets the same empty list.
- Screenshot: `09-plan.png`.

## Minor
1. The sticky breadcrumb and toolbar bar is see-through: cell text shows behind "proj / train.py" and "saved" while scrolling (`42-dark-1280.png`, `40-light-heat.png`).
2. At 1280 with five notebooks open, tab names are cut without an ellipsis ("train.p", "eval.p") and the `ro` badge is gone (`41-light-1280.png`).
3. The Files panel keeps a notebook's size at creation: `train.py` shows "16 B" but is 2,417 B, and `kb.py` shows "16 B" but is 318 B (`35-files.png`).
4. After a plan run stops, the agent's summary does not say Summarise never ran. It marks the citation of the failed run "1 invalid" without saying why (`12-run.png`, `31-partial-run.png`).
5. Leaving out "Load and check", the section that defines `df`, gives no warning. "Accept 2 of 3 & run" then fails with `NameError` (`31-partial-run.png`).

## What worked well
- Sections: templates insert as whole blocks. Collapse survives reload. The outline shows state and jumps to a section. Move up moves the whole block in the file, marks cells stale and warns "defined below".
- Plans: per-section checkboxes, the button label follows ("Accept 2 of 3 & run"), edits are kept and labelled "edited proposal", and the run stops at the first error.
- Earlier flows after the redesign:
  - Sort over 5,001 rows keeps the index. The filter `pro` with monthly `>100` gave 307, which matches the CSV.
  - The lightbox works, and a kernel death is explained with earlier outputs labelled.
  - Restart asks for confirmation.
  - A citation chip opens the exact source and output.
  - Usage and the run log are complete.
  - The `.ipynb` is read-only, runs, and has the same SHA-256 afterwards.
- No page or console errors in the browser session.

Not tested: Run section by Shift+Enter, "Collapse others", images from the agent, and the Report template beyond running it.
