# Round 6: backend report

Author: backend developer. Branch `v1-app`. Commit `a878b64`, plus this report.

Inputs: the two backend asks in `docs/v1/reports/round5-ui.md`. Nothing in `app/` was touched.

## Contract changes

`docs/v1/rpc.md` is now **v0.5**. All changes are additive.

1. **New method `notebook.import {path: "<x>.ipynb", dst?: "<x>.py", overwrite?: boolean}`** → `NotebookView` of the new `.py`.
   - `dst` defaults to the same path with `.py`.
   - An existing `dst` is refused with `exists` unless `overwrite: true`.
   - A `path` that is not `.ipynb`, or a `dst` that is not `.py`, is `-32602`. An unreadable notebook is `format_error`. Paths outside the project are `path_outside_root`.
   - It logs a file event, `create` or `modify`, with `imported_from`.
2. **`data.profile` numeric columns gain `p25`, `p50` and `p75`.** They are computed from the full data (`source: "kernel"`, or `"output"` when the stored output holds every row) and left out for `"output_sample"`. Non-numeric columns never have them.
3. **`NotebookView.outputs` also shows output-store outputs** for cells that have no run in this project, as long as the cell's input hash is unchanged. That is how imported (or `ekara convert`ed) outputs appear.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
259 passed in 92.02s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

`core/tests/server/test_round6.py` is new; the suite went from 257 tests to 259.

**`test_notebook_import`:**
- Import keeps the ids, kinds and sources.
- The view shows the `.ipynb` output (`42`), and the notebook appears in `project.notebooks`.
- The file event is `create` with `imported_from`.
- A second import is refused with `exists`; `overwrite: true` replaces the file, and an explicit `dst` works.
- The error cases: a bad `.ipynb`, a non-`.ipynb` path, a missing file, a `dst` that is not `.py`, and a path outside the project.
- Once the cell's code changes, the imported output is no longer shown.

**`test_profile_quantiles`:**
- A live 1,001-row frame gives exactly 250, 500 and 750.
- A string column has no quantiles.
- After a restart, the 500-row sample has none.
- A complete 4-row stored output gives `p50` 2.5.

The `test_contract.py` drift check confirms that `notebook.import` is in both rpc.md and the server.

## Items

| Ask | Status | What changed |
|---|---|---|
| `data.profile` quartiles | done | See below. |
| `notebook.import` | done | See below. |

**`data.profile` quartiles.**
- `profile_frame` adds `vals.quantile([.25, .5, .75])` (pandas' default linear interpolation) for numeric, non-boolean columns. This runs in the kernel on the full frame, so the UI can drop its histogram estimate and the "≈".
- When the profile comes from an incomplete stored sample, the core removes the three keys rather than guessing. The UI should show "—" or hide the row.

**`notebook.import`.**
- It is built on the existing conversion: `nbformat` → `ipynb_to_notebook` → `save_notebook`.
- Outputs are stored under the input hashes of the file as written, exactly as `ekara convert` does. To make them visible, the view reads the output store for cells with no run.
- An open document at `dst` is closed and reopened, so an overwrite shows the new file.
- The write is announced as Ekara's own: there is no duplicate watcher event, and the user event carries `imported_from`.

## Decisions

1. **Imported outputs show only while a cell's inputs are unchanged.** An output that no longer matches its code would mislead. They come from the same store and use the same rule as `ekara convert` export.
2. **The `.ipynb` is left in place.** Import creates a `.py` beside it; deleting or moving the original is the user's choice, through the files panel.
3. **Overwrite reports `op: "modify"`**, so the files panel reads "modified" instead of "created" for a file that already existed.
