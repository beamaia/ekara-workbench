# Round 7 UI report: release blockers (CV-rc-01, DA-rc-01, DA-rc-03, MLE-rc-01)

Base: `v1-app` at e1df730, which includes the backend's round 8 (rpc.md v0.6: `.ipynb` is read-only, DA-rc-02 bar sort).
QA reports: `docs/qa/rc-cv-engineer.md`, `docs/qa/rc-data-analyst.md`, `docs/qa/rc-ml-engineer.md`.

## Checks

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `npm test` (vitest) | 291 / 291. New: the grid formatter (236473.74 under a text index; the describe() compact style), `columnFormat`, `isDescribeIndex`, and `formatStat` with full integer digits |
| Playwright, real core | 36 / 36. axe has zero violations in light and dark. New: `e2e/r7.spec.ts` ×13 |
| `npm run build` | ok; assets in `core/src/ekara_core/web/` |
| `npm run licenses` | all allowed (no new packages) |

**`e2e/r7.spec.ts`**
- **Setup.** A notebook with an image, a table and written files, plus a `legacy.ipynb` and a `legacy.py`.
- **One test per overlay type, ten in all:**
  - the lightbox, including a drag-pan on the image and then a working `1` key
  - the run drawer, the profile drawer and the file preview drawer
  - the Settings dialog and the command palette
  - the Restart dialog (with scratch cleanup) and the import-overwrite confirm
  - the cell menu
  - the files overlay below 1180 px
- **What each overlay test does:**
  1. Select a cell in command mode.
  2. Open the overlay and click inside it, and check that the click itself didn't close it.
  3. Press `d` `d` `a` `m` and then Esc.
  4. Assert that the overlay closed, the cell count is unchanged, and the `.py` bytes are identical after the autosave window.
- **Delete, then Undo.** The cell comes back with the same source at the same position. The file is identical apart from the new cell id.
- **MLE-rc-01.**
  - The `.ipynb` row carries an "ipynb" tag, and the banner shows. The editor is `contenteditable=false`.
  - Typing, `d d` and Ctrl+S change nothing and show the read-only message. There are no insert or delete controls.
  - Running a cell works, and the `.ipynb` bytes are unchanged afterwards.
  - "Import as legacy.py" goes straight to the overwrite confirm, because `legacy.py` exists, and then opens the `.py`.

**Screenshots.** `…/scratchpad/ui/r7/`: `e2e-r7-undo-toast.png` and `e2e-r7-readonly.png`.

## CV-rc-01 (blocker): fixed as a class of bug

**Cause.** As the tester found: portals bubble through the React tree. A `mousedown` in the lightbox reached the cell's `onMouseDown`, which focused the cell behind it. Esc and the viewer's keys then went to the notebook.

**Fix: one overlay stack.** A new file, `app/src/components/common/overlay.ts`, is used by every overlay:
- `DrawerShell` (run, profile, file, data and code drawers)
- `Dialog` (Settings, Import, overwrite confirm, Restart with scratch cleanup, Move, Delete)
- `Lightbox`, `CommandPalette`, `Menu`
- the files overlay below 1180 px

While an overlay is open:
- **Its events stay inside it.** `containEvents` and `contained()` stop React pointer and key events at the overlay root, so nothing bubbles to the component the overlay was rendered from.
- **Focus is trapped.** A click on a non-focusable spot, such as the image, focuses the overlay root (`tabIndex=-1`). Focus that escapes is pulled back, and Tab cycles inside. Toasts are exempt, so their Undo button stays usable. Menus don't trap (an outside click closes them), but they still get Escape and the inert notebook.
- **Escape closes only the topmost overlay.** It is handled once, on the window in the capture phase, so nothing behind sees it. The per-overlay Escape handlers are gone. A CodeMirror completion list inside an overlay still gets its own Escape first.
- **Notebook shortcuts are inert.** `useGlobalKeys` returns at once while `overlayOpen()` is true. That covers command mode, Ctrl+S, and Ctrl+K (unless the palette itself is open).
- **Focus returns on close** to where it was when the overlay opened. For the files overlay that is the title-bar toggle, and for a menu its button. Focus is never stolen from where the user has since gone.

Belt and braces: `Cell.tsx` now ignores a `mousedown` whose target is outside the cell's own DOM node.

**Behaviour changes to note:**
- Esc on the import-overwrite confirm means "Back" to the import dialog, and a second Esc closes that.
- While Settings is saving, its modal keeps focus. The smoke test now waits for it to close before typing in the composer; it used to race the save.

**Undo for destructive deletes.**
- **When it applies.** Deleting a cell by `d d`, the trash icon, the cell menu or the palette shows "Cell deleted · Undo" for 8 s.
- **The snapshot.** The store keeps the cell's kind, source (including any unsaved edit) and meta, plus the id of the cell above it and its index.
- **What Undo does.** It calls `cell.insert` with the original kind and source after that cell: the cell above if it still exists, otherwise whatever now sits at the original position. If there was meta (for example SQL `as`), it follows with `cell.update {meta}`.
- **Cell id.** The restored cell gets a **new id**. The core assigns ids and `cell.update` cannot set one (rpc.md), so keeping the old id would need a core change. Citations to the deleted cell's runs stay valid, because runs are stored per run. The restored cell starts as "never run".

Toasts can now carry one action button, and identical toasts are not stacked.

## DA-rc-01 (blocker): no rounded number is shown as the value

**Cause.** `summary = cols.some((c) => c.index && !isNumeric(c.dtype))` applied the describe() formatting, 4 significant figures, to every string-indexed frame. That covered `groupby`, `pivot_table` and `set_index` results.

**Fix.** `gridFormatter` in `TableGrid.tsx`, with `columnFormat` and `formatGridValue` in `lib/format.ts`.
- **Natural precision per column, like pandas.** Every value in a column gets the same number of decimals: the most any value needs, up to 6, the same precision pandas prints. So `0.1, 0.05, 0` read `0.10, 0.05, 0.00`, and `236473.74` reads `236,473.74`.
- **Grouping** is per column, as in DES-r2-04.
- **Scientific notation** is used only where formatNumber already needed it.
- **Identifier columns** stay raw.
- **The compact style applies only to a real `describe()` frame.** The index labels must be drawn from `count, mean, std, min, max, unique, top, freq` and percentiles, and include `count`. The style may shorten decimals (4 significant figures where that keeps every integer digit) but **never drops integer digits**: `102400.5` reads `102,401`, never `102,400`. The full value stays in each cell's `title`.
- **Vitest.** `TableGrid.test.tsx` checks that `236473.74`, `258146.84` and `1234567.89` under a `country` index read `236,473.74`, `258,146.84` and `1,234,567.89`, and covers the describe() case.

**DA-rc-05, profile tiles: fixed on the way.** `formatStat` keeps every integer digit (`1,234,567.89`), with at least 2 decimals and up to 4 significant figures for smaller values.

## DA-rc-03: the run log names each run's own notebook

The cell-label map was keyed by cell id alone. An imported `.py` shares cell ids with its `.ipynb`, so the later notebook won the label. The map is now keyed by notebook and cell id, using the run's own `notebook` field. In `e2e-r7-readonly.png`, the `.ipynb` run reads "legacy.ipynb · cell 1" and the others "ov.py".

## MLE-rc-01: `.ipynb` is read-only in Ekara (with core v0.6)

- **Opening.** `NotebookView.read_only` and `import_hint` are read from the real core. If an older core omits them, an `.ipynb` is still treated as read-only. The fake backend mirrors v0.6.
- **What's disabled.**
  - The editors are read-only (CodeMirror `readOnly` and `editable=false`), and markdown stays rendered.
  - The add bar, move up/down, delete, insert and the kind menu are hidden or removed.
  - Shift+Enter on the last cell doesn't insert, and Enter doesn't open a markdown editor.
  - `editSource` never queues an autosave into an `.ipynb`.
- **Banner.** "**Jupyter notebook, read-only in Ekara.** Import as .py to edit; you can still run its cells." The button reads "Import as \<import_hint\>". It calls `notebook.import`, then opens the new `.py`. If the `.py` exists, it goes straight to the overwrite confirm.
- **Notebook list.** `.ipynb` entries carry an "ipynb" tag. The toolbar says "read-only" instead of "saved".
- **Running** is still allowed.
- **Never a silent failure.**
  - Every store mutation (insert, delete, move, kind, meta) checks read-only first and shows "\<file\> is a Jupyter notebook, read-only in Ekara. Import it as .py to edit." with an "Import as .py" action.
  - A refusal that still comes back from the core with kind `read_only` is shown as its message. That covers proposal accept (whose card keeps the error and stays pending) and autosave.
  - Ctrl+S used to swallow errors; it now reports them.

## Files

- **New:** `app/src/components/common/overlay.ts` and `app/e2e/r7.spec.ts`.
- **Changed:**
  - common: `bits.tsx`
  - outputs: `ImageViewer.tsx`, `TableGrid.tsx` (and its test)
  - notebook: `CommandPalette.tsx`, `keys.ts`, `Cell.tsx`, `NotebookPane.tsx`
  - shell: `Toasts.tsx`, `LeftColumn.tsx`, `ImportDialog.tsx`
  - `App.tsx`, `bottom/BottomPanel.tsx`
  - `lib/format.ts` (and `lib.test.ts`)
  - `store/app.ts`, `store/reducers.ts`, `rpc/types.ts`, `rpc/fake.ts`
  - themes
  - `e2e/smoke.spec.ts` (waits for the modal to close)
