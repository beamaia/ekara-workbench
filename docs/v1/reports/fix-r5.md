# Review round 5: fix report

Author: fix developer. Branch `sections-and-plans`. Inputs: `docs/qa/r5-cv-engineer.md` (CV), `docs/qa/r5-data-analyst.md` (DA), `docs/qa/r5-ml-engineer.md` (MLE) and `docs/qa/design-r3.md` (DES-r3). The contract is now **v0.7.1** (`docs/v1/rpc.md`, "Changes in v0.7.1"). Every change is additive.

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/fix-r5/` (called `fix-r5/` below). They come from `app/e2e/fix-r5.spec.ts` against the real core, in dark and light. I looked at every one of them.

Each correctness fix has a test that failed before the fix and passes after it.
- I ran the core tests against the old code.
- I ran three e2e tests against the previous build's committed assets, and all three failed: the keystroke leak, the newest thread after a reload, and Undo (the old build gives "1 not run" after Undo).
- The UI unit tests target behaviour the old code did not have:
  - new ids after Undo;
  - command mode acting when focus was in a plan;
  - the oldest thread opening first;
  - no `run_status`.

## Blocker

### CV B1, MLE-r5-01: Evaluate showed a wrong confusion matrix

**Causes.** There were two:
- `pd.crosstab` aligned on the test split's shuffled index, so its counts did not match `y_test`.
- With integer labels, the `rect` heatmap got quantitative axes and drew one solid block.

**Fix.**
- `templates/50-evaluate.py` builds the matrix with `sklearn.metrics.confusion_matrix` over the union of labels. It asserts that the total equals the number of test rows, and draws `x="predicted:O"`, `y="actual:O"` under a title that gives the row count.
- In the core, `ekara.chart(..., mark="rect")` makes a numeric `x` or `y` with no explicit type ordinal; `:Q` still forces quantitative.
- I reviewed every template:
  - Train leaves ID-like columns out of the features and says which ones.
  - Report leaves IDs and constants out of its summary and charts rows per `TARGET`.
  - The errors cell uses the arrays, not the shuffled index.

**Tests.**
- `core/tests/server/test_templates_run.py::test_every_template_runs_and_shows_the_right_numbers` inserts all six templates into one notebook and runs them in a real kernel. The data has 300 rows with a monotonic `id`, a constant column, 0–1 scores and a label. It runs twice, with integer and with string labels. It checks:
  - the matrix total equals the test rows and equals scikit-learn's result, on ordinal or nominal axes;
  - the misclassified count;
  - the histogram has 20–40 bins, sums to N and spans the min and max of the right column;
  - the report leaves out `id` and the constant column;
  - every chart spec compiles with the app's vega-lite.

  It failed before the fix (11 of 60 checks).
- `core/tests/test_chart_compiles.py::test_heatmap_with_integer_labels_uses_discrete_axes` (failed before).
- scikit-learn and matplotlib are now dev dependencies, so CI runs these tests.

## Majors

### CV M1, DA M2, MLE-r5-04 (template part): the Explore chart was meaningless

**Fix.** `templates/30-explore.py` picks the first informative numeric column. It skips constant columns, columns named `id`/`*_id`, and columns that are unique and monotonic. A comment explains how to choose another column (`col = "your_column"`). It draws a real 30-bin histogram (`np.histogram`, `bar` with `x`/`x2`) titled with the column and the number of values. The correlation covers informative columns only.

**Test.** The template-correctness test above (failed before: one bar per rounded value, `id` chosen).

**Shot.** `fix-r5/template-picker-dark.png`, `-light.png`.

### CV M2, DA M1, MLE-r5-03: Delete section then Undo lost outputs and run state

**Fix.**
- **Core.** The new `cells.restore {path, after, cells}` puts the deleted cells back with their own ids, kind, source and meta in one revision. Because state comes from the run log by cell id and input hash, outputs, states and the section summary all come back. The `.py` file gets the same bytes. An id already in the notebook gives `conflict` and nothing is inserted.
- **UI.** The Undo toast for a section calls `cells.restore`. Single-cell Undo does too, and keeps a copy-insert fallback for an older core or a conflict.
- Documented in rpc.md v0.7.1. The fake backend implements it.

**Tests.**
- `core/tests/server/test_sections_plans.py::test_delete_then_restore_is_exact` checks ids, outputs, states and file bytes (failed before).
- `app/src/store/fix-r5.test.ts`: "section delete then Undo brings back the same ids and run states" and "single-cell Undo keeps the cell's id and state too".
- e2e `fix-r5.spec.ts` "delete a section, Undo: same ids, outputs, states and file bytes".

**Shot.** `fix-r5/section-undo-dark.png`.

### CV M3, MLE-r5-04: the mock plan could replace a loaded `df` with a toy

**Fix.**
- `notebook_read` now asks the notebook's kernel for its DataFrames: name, shape, columns, and the defining `cell_id`, marked `in_kernel: true`. Table outputs the kernel no longer holds follow, marked `in_kernel: false`.
- The query never starts a kernel and never waits behind a busy one. In that case the result says so in `kernel` and `note`.
- The mock plans on a frame the kernel holds (`df` first). It creates a toy `df` only when the kernel holds none.

**Tests.**
- `test_sections_plans.py::test_plan_reuses_the_loaded_dataframe` and `::test_notebook_read_lists_kernel_frames` (both failed before).
- The e2e plan tests run on a kernel with `df` loaded: "6 cells, 1 DataFrame".

**Shot.** `fix-r5/reload-newest-thread-dark.png` shows `notebook_read → 6 cells, 1 DataFrame`.

### MLE-r5-02: typing after a click on the plan preview edited the notebook

**Cause.** The read-only preview leaves focus on `<body>`, and command mode treated `<body>` as "the notebook".

**Fix.** `components/notebook/keys.ts`:
- A capture-phase pointer tracker records whether the last press was in the notebook proper.
- `commandModeAllowed()` refuses command mode when focus, or the last press with focus on `<body>`, is in an isolated region: the chat column, plan cards and ghosts, proposals, flyouts, dialogs, menus, toasts, the title bar or the rail.
- Focus moving back into a cell restores command mode.

**Tests.**
- e2e "typing after a click on a plan preview never edits the notebook": it clicks the card's preview and then the ghost's preview, types `d d`, `m`, `y`, `a`, `b`, `s` and `df.head()`, then does the same with a plan button focused. It asserts that cell ids, kinds and file bytes are unchanged.
- Unit: "command mode never acts with focus in the chat column or a plan card".

**Shot.** `fix-r5/plan-preview-keys-dark.png`.

### DA M3, DES-r3-10: after a reload the chat showed the oldest thread

**Fix.**
- `loadThreads` picks the thread whose last turn is newest, whatever order the core lists them in.
- `ChatPanel` scrolls to the end when a thread first renders and when the thread changes. A pending plan card is brought into view.

**Test.** e2e "a reload opens the most recent thread with its pending plan in view" (`toBeInViewport`).

**Shot.** `fix-r5/reload-newest-thread-dark.png`.

## Persona minors

| Finding | Fix | Test | Shot |
|---|---|---|---|
| CV minor 3, DA minor 1, MLE minor 4: a stopped run doesn't say what didn't run | The continuation lists, per accepted section, "k of n cells ran" or "not run (n cells; the run stopped at the error in X)" and asks the agent to say so. The mock appends "Not run: Summarise (1 cell), because …". The card shows "accepted · not run" or "accepted · error" from the cells' states, and the status reads "… · 1 not run". | `test_plan_partial_accept_edits_and_stop_on_error` (asserts the not-run line, the mock text and `accepted_section_cells`); unit "an accepted section the run never reached reads as not run"; e2e "a stopped plan run names what did not run" | `plan-stopped-dark.png`, `-light.png` |
| DA minor 2, CV minor 3, MLE minor 4: a citation to a failed run read as a fault | A marker with no figure before it, citing a run that isn't ok, is a valid reference carrying `run_status`. The chip is neutral ("↗ run … · error") and the footer says "1 failed-run reference", not "invalid". A figure claimed from a failed run is still invalid. | `test_units.py::test_reference_to_a_failed_run_without_a_figure_is_neutral` (failed before); unit "a reference to a failed run is a neutral chip"; e2e (same as above) | `plan-stopped-*.png` |
| DA minor 3: scientific notation broke citations | `1.198e+06` is one figure, matched at its own precision. The mock never writes scientific notation. | `test_units.py::test_scientific_notation_is_one_figure` (failed before) | n/a (text) |
| CV minor 2: the plan card forgot "edited" after a reload | The plan state keeps `edited` from the core's record (`plans[].edits`) and `accepted_section_cells`. | unit "keeps 'edited' … across a reload"; e2e (stopped-run test, after reload) | `plan-stopped-dark.png` |
| DA minor 8: edits to an unaccepted plan were lost on reload | Edits, left-out sections and deselected cells of a pending plan are kept in localStorage per plan, and cleared on accept or reject. | unit "choices on a pending plan survive a reload"; e2e "edits and choices on an unaccepted plan survive a reload" | n/a |
| MLE minor 5: no warning when a left-out section defines `df` | Plan sections carry `defines` and `uses`. The card and the ghost warn on each kept section: "Uses `df` from Load and check, which is left out: it will fail unless the kernel already has it." | `test_plan_partial_accept…` (asserts `defines`/`uses`); unit "warns when a kept section uses a name only a left-out section defines"; e2e "leaving out the section that defines df warns" | `plan-missing-dark.png`, `-light.png` |
| CV minor 1, DA minor 4: gutter double numbers | DES-r3-02, below. | e2e screenshots | `design-top-*.png` |
| CV minor 4, DA (Files), MLE minor 3: Files sizes were the sizes at creation | `files.list {collapse:true}` adds `current_size`. The Files view fetches the index again when it opens and, debounced, after notebook saves. | `test_files_round2.py::test_collapsed_listing_has_current_sizes` (failed before); unit "the collapsed index shows a file's current size"; e2e "the Files panel shows sizes as they are now" | `files-sizes-dark.png`, `section-undo-dark.png` (713 B) |
| MLE minor 2: at 1280 tabs were cut with no ellipsis, and `ro` was lost | Tab names have their own ellipsis span. The `ro` badge never shrinks. Inactive tabs shrink to 64 px. The open tab keeps its name. An inactive tab's close button takes no room until hover. The strip scrolls (with no scrollbar), fades at its ends and keeps the open tab in view. | e2e "at 1280 tabs end in an ellipsis and keep the ro badge" | `tabs-1280-dark.png`, `-light.png` |
| DA minor 6, DES-r3-15: Usage showed "es…" | The cost column is wider. In the flyout, tokens show as one total (the breakdown is in the title), so "$0.00 est." is never cut. | e2e (same test: no cost cell overflows) | `usage-1280-dark.png`, `-light.png` |
| DA minor 7: a template left the empty starter cell | When the notebook's only cell is the empty, never-run starter, the inserted section replaces it. | e2e "a template on a new notebook leaves no empty starter" | `template-picker-*.png` |
| DA minor 5, MLE minor 1: content showed through the toolbar | DES-r3-01, below. | n/a | `design-toolbar-scrolled-*.png` |

## Design round 3

| Finding | Fix | Shot |
|---|---|---|
| DES-r3-01 (Must) toolbar shows through | Background mixed at 96%, `blur(16px) saturate(140%)`, and a 12 px fade under the bar. | `design-toolbar-scrolled-dark.png`, `-light.png` |
| DES-r3-02 (Must) gutter off by one slot | `.run-btn:disabled { display: none }`. A section header's gutter is 46 px and centred on its bar; markdown has its own top padding. | `design-top-*.png`, `design-1024-*.png` |
| DES-r3-03 (Must) Outline loses titles | Rows are `10px minmax(10ch, 1fr) auto auto`. The Outline shows the compact summary ("1 err", "1 not run") with the full one in the title. | `design-outline-dark.png`, `-light.png` |
| DES-r3-04 (Must) headers are cards, not structure | Level 1 stays a card. Levels 2 and 3 are borderless rows with a hairline below and an accent ring when selected. Run and menu show on hover, selection or focus. Level 3 is indented 16 px, and its cells carry a left rule. There is 16 px of space above level 2/3 sections. | `design-top-*.png`, `design-outline-*.png` |
| DES-r3-05 title truncates before its summary | The title has `min-width: 8ch` and shrinks first (shrink weight 100). The summary can shorten too and switches to the compact form below a 700 px container. | `design-figure-dark.png`, `design-1024-*.png` |
| DES-r3-06 wrapping at 1024 | `.tab` is nowrap. The key-hint row is hidden below 700 px. The turn footer keeps "$0.00 est." on one line. | `design-1024-*.png`, `plan-stopped-*.png` |
| DES-r3-07 matplotlib v1 style | Title 12 at weight 600, labels 10, ticks and legend 9. The bundled Geist (OFL, `kernel_ext/fonts/`) is registered. A matplotlibrc of the user's own now wins key by key instead of switching the whole style off. matplotlib's "Failed to find font weight 600" note is filtered out of cell output. | `design-figure-*.png` |
| DES-r3-08 one concept, three words | "not run" everywhere: cell strip, toolbar, restart dialog, errors and sections. Counts are pluralised ("2 errors"). | `design-top-*.png` |
| DES-r3-09 the dark flyout has no edge | `--ek-flyout-bg` (raised in dark), the strong border, and an inner 1 px edge highlight token. | `design-outline-dark.png` |
| DES-r3-10 chat opens at the oldest turn | See DA M3 above. | `reload-newest-thread-dark.png` |
| DES-r3-11 raw backticks | `InlineCode` renders `` `x` `` as code in the picker and on the empty-notebook strip. | `template-picker-*.png` |

The matplotlib tests:
- `test_mpl_style.py::test_night_shift_type` (12.0, 600, 9.0, 10.0, Geist);
- `::test_user_configuration_wins_key_by_key`;
- `::test_no_font_weight_notes_in_the_output`.

All three failed before. The review container's `MATPLOTLIBRC=/etc/matplotlib` (font family, hinting, dpi) used to turn off Ekara's whole style.

## Checks

- `uv run --project core pytest core/tests scripts/tests -q`: 303 passed.
- `ruff check`: clean.
- `scripts/check_licenses.py`: ok. Geist is OFL; its licence ships beside the fonts.
- `app/`:
  - `npx tsc --noEmit`: clean.
  - `npm test`: 312 passed.
  - `npm run build`: assets committed.
  - The full Playwright suite against the real core (port 8788) passed all 53 tests, including the 10 in `fix-r5.spec.ts`. That includes `a11y.spec.ts`: axe at zero violations in dark and light, for every panel and for sections and plans.
- Every server I started was stopped.

## Not done

- DES-r3-12 to DES-r3-14 are "Nice" items and are left for later.
- DES-r3-15's thread-title "·" is also left. Its Usage half is fixed above.

## Round 5b

These come from `docs/qa/r5b-data-analyst.md`, `r5b-ml-engineer.md`, `r5b-cv-engineer.md` and `design-r4.md`, plus three CI items from the controller. Screenshots are in the scratchpad's `fix-r5/` folder, named `r5b-*.png`.

| Finding | Fix | Test (each failed before the fix) | Screenshot |
|---|---|---|---|
| MLE-r5b-01 / CV M1 (major): the Explore histogram draws as floating dashes | Vega-Lite reads bars from `x` to `x2` with a quantitative `y` as horizontal ranged bars: a 5 px dash at each count, on a y scale without zero. The template now passes `y2={"datum": 0}`. `ekara.chart` also adds it to any bar with `x`/`x2` (or `y`/`y2`) and a quantitative measure. `bin: "binned"` was tried first and rejected: it stacks, and stacked bars with the app's `cornerRadiusEnd` draw with no width. | `test_chart_compiles.py::test_histogram_from_bin_edges_draws_bars_from_zero`. `test_templates_run.py` now collects every bar spec the templates draw and runs it through `assert_bars_from_zero`, which compiles with the app's bar config and then renders with Vega. Every bar must end on 0, or on a scale with `zero: true`. It must not have a fixed pixel thickness, must be drawn with a width, and must have its base on the zero line. This check failed on the old Explore spec ("bar not from zero … height 5") and also on the `binned` variant ("no thickness"). The e2e check: every bar shares one baseline, the tallest is over 60 px, and all have width. | `r5b-explore-dark.png`, `r5b-explore-light.png` |
| MLE-r5b-02: 30 bins over an integer column give a sawtooth | Whole-number columns (integer dtype, or floats that are all whole) get bins of a whole width centred on the values: one bar per value up to 30 values, otherwise bins of ⌈range/30⌉. The title says which ("bins of 3"). Float columns keep 30 bins. | `test_template_explore_bins.py`, 4 tests: tenure 1–72 gives 24 equal bins of 3; few values give one bar each, with a gap bar at zero; floats keep 30 bins; whole-valued floats count as integers. The e2e test also expects 24 bars. | same |
| MLE minor 1 (not fixed in r5): the toolbar has no blur in Chromium | The esbuild minifier dropped the standard `backdrop-filter` when it came before `-webkit-backdrop-filter`. The `-webkit-` form now comes first, and the built CSS keeps both. | e2e `r5b (MLE minor 1)`: the computed `backdrop-filter` of `.nb-toolbar` contains `blur(16px)` and `saturate`. It was `none` on the old assets. | — |
| DA minor 7 (not fixed in r5): the "Start from a template" strip leaves the empty starter cell | New store action `insertSection(after, cells)`, used by both the strip and the "+ Section" picker. It inserts the cells, then removes the single starter cell if that cell is code, empty, has never run and has no outputs. | e2e `r5b: the template strip replaces the starter…`: the first cell is the template's header, and the file has no empty cell. | — |
| CV-r5b minor: the confusion matrix's Show data lists `__ekara_text_color` | `specToTable` drops `__ekara*` fields from both the grid and its shape. | `VegaView.test.tsx` "Show data (CV-r5b minor)": the columns are actual, predicted and count. The e2e test reads the grid headers. | `r5b-evaluate-dark.png`, `r5b-evaluate-light.png` |
| DA-r5b N2: "Train a model" ignores the cleaning step | Clean & validate now drops exact duplicates from `df` itself, resets its index, and prints "N duplicate rows dropped: df has … rows (was …)". Explore, Train and Report therefore all see the cleaned rows. | `test_template_clean.py`: 6 rows with 2 duplicates give a `df` of 4 rows with no duplicates and index 0..3. The template run test still sees "0 duplicate rows". | — |
| DA-r5b N3: a selected level-2 header's body text touches the selection ring | For level-2 and level-3 headers, the ring is drawn by a `::after` set 10 px outside the row, so the text has room on both sides. | e2e: the gap between the ring and the text is at least 8 px. | `r5b-section-selected-dark.png` |
| DES-r4-01: short section titles leave a gap before their summary | The title's floor is `min(8ch, var(--title-min))`. `--title-min` is set inline from the title's length, so a short title is no wider than its words. | e2e: for every section title, the box width minus the text's width is under 2 px. | — |
| DES-r4-02: a faint ghost under the light toolbar at 2× | In light, the toolbar mixes at 98 %. | — (visual) | — |
| DES-r3-15 remainder: "What do… ·" in the agent header | `.thread-btn` no longer grows (`flex: 0 1 auto`), and its chevron is `flex: none`. The title gets the room it needs, and the chevron no longer shrinks to a dot. | e2e `r5b (DES-r3-15)`: the chevron is at least 10 px wide. | `r5b-agent-head-dark.png` |

### CI

- **Checkout.** `.github/workflows/ci.yml` now uses the plain-git SHA-256 checkout step from `bd2ad83` (on `desktop-app`). The text is identical, so the merge will be clean.
- **matplotlib.** matplotlib and scikit-learn were already in core's dev group and in `uv.lock`, since the round 5 commit `54e1bbd`. `uv lock --check` is clean. A fresh `uv sync --project core --locked` into an empty venv, followed by the whole suite, passed. A second cause would give the same error on a runner, so it is fixed too. jupyter_client looks for a `python3` kernelspec in the user's Jupyter directory before the environment's own, and ipykernel's spec runs bare `python` from PATH. Either way the kernel could be a different interpreter that lacks the project's packages. `KernelSession` now always starts the `python3` kernel with Ekara's own interpreter (`_OwnPythonSpecs`). Test: `test_kernel_interpreter.py` plants a `python3` spec that points nowhere. It failed before the fix and now passes.
- **Flaky tests.** Three are fixed at the cause, not with longer timeouts.
  - `test_own_saves_do_not_reload` and `test_ipynb_is_read_only` got an `op: create`. Each test writes its notebook just before the watcher starts. On macOS (FSEvents) and slow runners, that write is reported seconds later, as a create. The watcher now snapshots the size and mtime of the files present when it starts. It ignores a later report for a file that is unchanged since then and older than the start. A known file whose event still carries FSEvents' sticky "created" flag is a modify.
  - The 10-run loop found a fourth flake: `test_kernel_tmpdir_is_scratch`, a `KeyError: 'run_id'`. tempfile's probe file in the kernel's TMPDIR was created and deleted between two looks, and was logged as a delete with no run. The watcher now does not log a delete of a file it never saw exist.
  - Tests for the watcher, in `test_file_watch_late.py`: the late report is ignored, a real later write is a modify, a new file is a create, a file that is deleted and made again is a create, and the probe file is not logged. They feed `_handle` the slow runner's order by hand, so the order is the same on every run. The late-report and probe tests failed before the fix.
  - `test_cross_model_review` got "a turn is already running in this thread". The test sent its second message as soon as the first review finished, but a review can finish before its turn does. The test now waits for `agent.turn_finished`. It also slows `_finish_turn` by 0.5 s, so the slow runner's order happens every time. Without the wait it fails every time.

### Checks

- `uv run --project core pytest core/tests scripts/tests -q`: 313 passed, 10 runs in a row with 0 failures, after the fixes. Two earlier loops each had one failure, the `test_kernel_tmpdir_is_scratch` flake fixed above.
- `ruff check`: clean.
- `scripts/check_licenses.py`: ok.
- `app/`:
  - `npx tsc --noEmit`: clean.
  - `npm test`: 313 passed.
  - `npm run build`: assets committed.
  - The full Playwright suite, port 8782: 56 passed, including axe in dark and light and the 3 new round 5b tests.
- Every server I started was stopped.

## Fix round 6

This round is on `sections-and-plans`, the same as `main` (from `9ffe9c2`). It fixes the citation bug from `r6-data-analyst.md` (M1) and `r6-ml-engineer.md` (MLE-r6-02), the `r6-cv-engineer.md` minor 4, and the two minors in `r5c-data-analyst.md`. Each test below failed before its fix. Screenshot: the scratchpad's `fix-r6/cites-one-run-dark.png`.

| Finding | Fix | Tests |
|---|---|---|
| DA-r6 M1 / MLE-r6-02 (major): a wrong number gets the green "Verified" chip of another number | `segmentAnswer` looked a marker up with `citations.find(x => x.marker === m[0])`. Every marker to one run is the same string, so every chip took the first citation's verdict. Now it matches by occurrence, as the core lists them: the n-th `⟦run:x⟧` in the answer is the n-th citation with that marker (`CiteCursor`). `renderAnswer` passes one cursor through every markdown piece in order. It also counts the markers in code spans and code blocks, which the core counts but the UI draws as text, so later chips keep their place. A marker with no citation of its own is "not verified", never another marker's verdict: the fallback to "any citation of this run" is gone. The UI's marker pattern is now the core's. | `citations.test.ts`: a right then a wrong figure, the other order, across bold/list/paragraph pieces, a marker in code, a missing citation, and one cursor across calls. Contract test `core/tests/test_citations_contract.py`: the core's `verify` checks four answers, including the DA's five-cites-to-one-run answer and the MLE's 1001/999 in both orders. The app's own `markdown.ts`, run by node, then draws each one. Every chip's state (`is-valid` / `is-invalid` / `is-ref`) and tooltip must equal its own citation's verdict. Playwright `fix-r6.spec.ts`: the mock cites one run twice, once for a figure the output lacks. The test expects one green chip, one invalid chip whose tooltip says "Not verified: figure not found", and the amber mark on 987,654.32, and the same again after a reload. |
| Audit of other places citations are matched | The footer counts (`citationSummary`) and the reload path (`agent.threads`) use the core's list as it comes: they were right. The tooltip comes from the chip's own citation, so it is fixed with the chip. The uncited highlight also matched by string: a figure that a valid chip verifies got the amber mark whenever the same string was uncited elsewhere in the answer, so the screen contradicted itself. That figure is no longer marked. | `citations.test.ts` "a figure a valid chip verifies is not marked uncited…". The changed old test: a figure with a valid chip after it is not highlighted; with an invalid chip it still is. |
| CV-r6 minor 4: class ids count as uncited numbers | Core `is_identifier`: a plain whole number up to 1000 right after `class`, `label`, `id`, `cell`, `step`, `epoch`, `fold`, `row` or `column` (optionally `#`) is not listed as uncited. Decimals, signs, separators, %, numbers over 1000, words after the number ("3 classes"), plurals ("classes 8"), "subclass" and "class:" are still flagged. | `test_units.py::test_class_ids_are_not_uncited_figures` (the CV's "class 0 and class 2" next to 93.5%) and `::test_the_identifier_rule_stays_narrow`. |
| DA-r5c minor 1: running Clean & validate twice says "0 duplicate rows dropped" | Load data reads into `raw`, which it keeps as loaded, and sets `df = raw`. Clean & validate checks `raw` and makes `df = raw.drop_duplicates().reset_index(drop=True)`, so a second run prints the same "12 duplicate rows dropped: df has 5,000 rows (raw has 5,012)" and gives the same `df`. Explore, Train, Evaluate and Report still read `df`, and they work without Clean. | `test_template_clean.py`: Clean twice gives the same output and frame, and `raw` is untouched. A second test checks that no other template reads `raw`. The template run test still sees "0 duplicate rows" on clean data. |
| DA-r5c minor 2: a plan card forgets that its sections ran after a restart | `sectionRun` also reads the notebook's stored `last_runs`. A cell this kernel has not run, but whose last stored run was ok, reads "accepted · ran in an earlier session". If that stored run failed, it reads "error in an earlier session". A cell with no stored run is still "not run". | `app/src/store/fix-r6.test.ts` (4 tests). |

`docs/v1/rpc.md` gains "Round 6 notes": citations are per marker and in order, with clients matching by occurrence; the identifier rule; and the mock's "twice". There are no shape changes, so the contract is still v0.7.1.

### Checks

- `uv run --project core pytest core/tests scripts/tests -q`: 317 passed.
- `ruff check`: clean.
- `scripts/check_licenses.py`: ok.
- `app/`:
  - `npx tsc --noEmit`: clean.
  - `npm test`: 324 passed.
  - `npm run build`: assets committed.
  - The full Playwright suite, port 8782: 57 passed, including axe in dark and light and the new `fix-r6.spec.ts`.
- Every server I started was stopped.

### Not fully fixed

- DA-r5c minor 1, the second half: after a rerun of Clean & validate, the sections after it still turn stale. Staleness follows run order (an upstream cell ran after this one), not data content, so any rerun of a cell that defines `df` marks its readers stale. The rerun is now idempotent, so their results are still right. Rerunning them clears the mark.
