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
