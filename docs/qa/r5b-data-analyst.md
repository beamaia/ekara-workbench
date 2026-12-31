# Review round 5b: data analyst

**Verdict: DON'T SHIP.** Of my 11 round 5 findings, 10 are fixed and 1 is not. There is one new major: the Explore histogram, which replaces the old broken chart, draws as floating dashes instead of bars. The numbers are all right and the fix looks small.

Tested `sections-and-plans` at 6d4aae3, real core on port 8771, mock provider, same data as round 5 (5,012 orders, 800 customers), fresh project, 1440 and 1280. `MATPLOTLIBRC` was unset for the server.

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-data-analyst/shots/`, scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5b-data-analyst/scripts/`.

## Round 5 findings

| Finding | Status | Evidence |
|---|---|---|
| M1 delete section, Undo loses results | FIXED | Delete "By region" (11 to 6 cells), Undo: 11 cells, `churn.py` byte-identical, all section headers as before, tables and charts back. `01-undo.png` |
| M2 Explore chart meaningless | FIXED, but see N1 | It picks `amount`, not `order_id`, with 30 bins over 4,975 values. Counts match `np.histogram`. The "Report" chart no longer uses ID columns. `10-tpl.png` |
| M3 reload opens the oldest thread | FIXED | With two threads, reload shows the newest, with its pending plan in view. `03-reload.png` |
| 1 stopped run does not say what was skipped | FIXED | Card: "2 of 3 sections accepted · 1 not run", "accepted · error", "accepted · not run". The reply names Summarise as not run. `04-stopped.png` |
| 2 failed-run citation reads as a fault | FIXED | Neutral chip "run ... · error", "1 failed-run reference". `04-stopped.png` |
| 3 scientific notation breaks citations | FIXED | Checked by calling `verify` directly with output 1198386.5: "1.198e+06" and "1.2e+06" are valid with nothing uncited, "1.298e+06" is rejected. |
| 4 double gutter numbers | FIXED | Heading numbers line up with their headers. `04-stopped.png`, `22-md-pad.png` |
| 5 content shows through the toolbar | FIXED | Only a very faint trace remains, and the toolbar text reads clearly. `02-toolbar.png` |
| 6 Usage shows "es..." | FIXED | "$0.00 est." is complete in every row. `05-usage.png` |
| 7 template leaves the empty starter cell | **NOT FIXED** | Fixed from the "+ Section" dialog, but not from the "Start from a template" strip, which is what a new notebook shows. New notebook, click "Load data" in the strip: 4 cells, with an empty "not run" cell first, also in the saved file. `20-s_strip.png` |
| 8 plan edits lost on reload | FIXED | The unchecked section and the edited code both survived a reload. `03-reload.png` |

For 7, `TemplatePicker.tsx` removes the starter, but `TemplateStrip` in `NotebookPane.tsx` appears to insert without that step.

## New findings

### Major

**N1. The Explore histogram has no bars.**
- Steps: new notebook, "Load data" then "Explore (EDA)", Run all.
- Expected: bars from zero up to each count.
- Actual: a short dash floats at each bin's count, in dark and light. The x axis is titled "start, end".
- Likely cause: a `bar` with `x`/`x2` and a quantitative `y` is read as a horizontal bar, so it needs a vertical orientation or `y2` at zero. I did not confirm this. The fix test compiles the chart spec and checks its data, which would not catch how it looks.
- Screenshots: `10-tpl.png`, `21-hist-light.png`

### Minor

- **N2. "Train a model" ignores the cleaning step.** "Clean & validate" puts the 5,000 de-duplicated rows in `clean`, but Train, Explore and Report use `df` (5,012 rows). The 12 duplicates can land in both train and test.
- **N3. A selected level-2 section header with body text has no inner padding.** The text touches the selection ring. `20-s_strip.png`

## The new task

New notebook with Load data, Clean & validate, Explore, Train (`TARGET = "returned"`), Evaluate and Report, then a plan accepted and run on it. Everything ran. I recomputed these outside Ekara, and all matched:

- 12 duplicate rows and 37 null amounts (0.74%).
- Model accuracy 0.8285, baseline 0.8973.
- Confusion matrix 823, 77, 95, 8 over 1,003 test rows, and 172 misclassified rows.
- Mean amount 240.88, median 201.27.
- The plan's three cited figures (5012).

No page errors in the console.
