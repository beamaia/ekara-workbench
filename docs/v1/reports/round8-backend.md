# Round 8: backend report (release fixes)

Author: backend developer. Branch `v1-app`. Commits `5f1a347` (DA-rc-02) and `0df5210` (MLE-rc-01), plus this report. Nothing in `app/` was touched.

Inputs: `docs/qa/rc-data-analyst.md` (DA-rc-02) and `docs/qa/rc-ml-engineer.md` (MLE-rc-01).

## Contract changes

`docs/v1/rpc.md` is now **v0.6**.
- `NotebookView` gains `read_only: boolean` and `import_hint: string | null`.
- The new error kind `read_only` carries `data.import_hint`.
- A `file.changed` event with `trash_path` and `reason` is logged when an external version is kept in trash.
- `files.restore` now accepts any event with a `trash_path`.
- Bar sort: `sort: null` (the data order) for ordered-looking categories. `sort=None` now emits `sort: null`.

## MLE-rc-01 (blocker): editing an `.ipynb` destroyed its outputs and metadata

**Cause.** An `.ipynb` was a normal editable `NotebookDocument`. Any edit autosaved it with Ekara's `.ipynb` writer, which writes its own kernelspec, drops notebook metadata and execution counts, and wrote outputs only for cells that had run in Ekara. There was also a second bug: the doc loaded the file twice, and cells without ids got different random ids each time. So the saved outputs never matched, and the view showed none.

**Fix, in the core.** No client can trigger it now.

1. **`.ipynb` is read-only.**
   - `NotebookDocument.read_only` is true for `.ipynb`.
   - `cell.insert`, `cell.update` (including `meta`), `cell.delete`, `cell.move` and `notebook.save` raise `read_only`. The message says the file is never rewritten and points to `notebook.import`; `data.import_hint` is `"<x>.py"`.
   - `proposal.accept` into an `.ipynb` fails the same way and leaves the proposal `pending`. The agent's `propose_cells` refuses too.
   - `doc.save()` and `save_document()` return without writing for a read-only doc, so autosave and server shutdown never write it.
   - `NotebookView` has `read_only: true` and `import_hint`.
   - Running cells stays allowed. Outputs go only to `.ekara/runs/`, never into the file.
   - The doc parses the file once (`nbformat` → `ipynb_to_notebook`), so ids and saved outputs match, and the saved outputs are shown on open.
   - An external change to the `.ipynb` reloads it whole, since there are no local edits to keep.
2. **Defence in depth for every notebook write.**
   - `save_document` checks whether the file on disk differs from what the core last loaded or wrote. That happens when an external edit hasn't been merged, for example with the watcher off or before it caught up.
   - If it differs, the version on disk is copied to `.ekara/trash/<file_event_id>/<name>` first, and a file event `{op: "modify", trash_path, reason: "changed outside Ekara; overwritten by Ekara's save"}` is logged.
   - `notebook.import {overwrite: true}` keeps the replaced `.py` the same way.
   - `files.restore` restores any event with a `trash_path`. It refuses with `exists` while a file is at the path, so the user moves the current one aside first.

**Tests** (`core/tests/server/test_round8.py`):
- `test_ipynb_is_read_only`. The tester's notebook: a format-4.4 file with no cell ids, saved stdout and PNG outputs, cell tags, a custom metadata key and kernelspec `myenv`.
  - Open shows `read_only`, `import_hint` and both saved outputs.
  - All six mutations are refused with `read_only`, the import hint and a message naming `notebook.import`.
  - Running a cell works. An agent turn makes no proposal.
  - After the autosave delay, and again after the service closes, the file's **bytes are identical**, and no file event was logged for it.
- `test_accepting_into_an_ipynb_is_refused`: `proposal.accept` refuses, the proposal stays pending, and the bytes are unchanged.
- `test_conflicting_external_version_goes_to_trash`:
  - With the watcher off, an external edit is followed by an Ekara save. The external version is in trash with a file event, and only the first save keeps a copy.
  - `files.restore` brings the external version back.
- `test_import_overwrite_keeps_the_old_py`.
- The round-1 test that asserted `.ipynb` editing preserved outputs is removed, because editing an `.ipynb` is no longer possible.

## DA-rc-02 (major): bars re-ordered month strings by value

**Cause.** The round-5 default (`sort: "-y"` on every nominal bar axis) applied to categories that already had an order.

**Fix.** `ekara.chart` keeps the data order (`sort: null`) unless the category column is plainly unordered. It keeps the data order when the categories are:
- strings that look like dates or periods: `2026-01`, `2026-01-15`, `2026-Q1`, `Q1 2026`, `2026H2`, `2026-W05`, `15/01/2026`, datetimes, `FY26`;
- month or weekday names or their abbreviations, optionally with a year (`Jan`, `March`, `Jan 2026`, `Mon`, `Friday`);
- numeric strings (`1`, `10`, `2.5`);
- a pandas ordered Categorical;
- already in order in the frame (monotonic), or the frame is already sorted by the value column;
- two or fewer, or of mixed types that can't be compared. When in doubt, the data order is kept.

Plain categories, including an unordered Categorical, are still sorted by value, largest first.

`sort=` overrides in both directions. `sort=None` now emits `sort: null`, which is the data order. Before, it emitted nothing, which in Vega-Lite means alphabetical. That happened to look right for `2024-01…` in the tester's check.

**Tests** (`core/tests/test_chart_compiles.py`):
- 14 parametrised cases that keep the data order: ISO months in and out of order, quarters, ISO dates, ISO weeks, month names, abbreviations and "Jan 2026", weekdays, numeric strings, an already sorted column, and two categories.
- An ordered Categorical and a frame pre-sorted by value keep the order. An unordered Categorical and plain regions are sorted. Horizontal bars sort on y.
- An explicit `sort` wins both ways.
- Non-bar marks, ordinal and temporal axes get no sort.
- The cross-boundary test compiles every emitted spec, now including `sort: null` and sorted or unsorted labelled bars, with the app's vega-lite 6.5.0. All compile.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
283 passed in 115.13s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

## Notes for the UI

- Show a read-only banner when `NotebookView.read_only` is true, with "Import as .py" calling `notebook.import {path}`. The new view's path is the hint.
- Don't offer editing on read-only notebooks. The core refuses anyway, with error kind `read_only`.
- A `file.changed` event with `trash_path` and `reason` on a notebook path means an external version was kept. "Restore" is `files.restore`.
