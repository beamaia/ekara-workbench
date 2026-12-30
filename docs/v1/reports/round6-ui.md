# Round 6 UI report: pre-tag polish (DES-r2)

Base: `v1-app` at f80c6ae. That includes the design evaluation round 2 (4.18, pass) and backend round 6 (`notebook.import` and profile quartiles, RPC v0.5).

## Checks

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `npm test` (vitest) | 288 / 288. New tests: per-column grouping (`columnGroups`, `formatGridValue` with `group`), `joinCellRefs` on IPython's real ANSI shape |
| Playwright | 23 / 23. axe has zero violations in light and dark. New: `e2e/r6.spec.ts` ×3 |
| `npm run build` | ok; assets in `core/src/ekara_core/web/` |
| `npm run licenses` | all allowed (no new packages) |

**r6 spec, three tests:**
1. **Import.** A cell writes `legacy.ipynb`. Import is disabled for a non-`.ipynb` path, and "Save as" defaults to `legacy.py`. After import, `legacy.py` opens with its code and the stored `42` output. Importing again shows the overwrite confirm; overwriting replaces the file.
2. **Overlay at 1024.** The files overlay is a named dialog at least 290 px wide. The small select keeps at least 24 px of right padding. Escape closes the overlay and focus returns to the title-bar toggle.
3. **Formats and tracebacks.** In a `describe()` frame, the `order_id` column has no raw five-digit value and at least five grouped ones. A full-frame profile shows "Median 50.5" with no "≈". A traceback shows `cell c… (#3), line 1` and no `In[`.

**Screenshots.** `…/scratchpad/ui/r6/shots/`, 42 files at 1440 and 1024, light and dark. File names are `<w>-<theme>-<nn>-<surface>.png`:
- 00 empty project, 00b import dialog (empty project), 00c import dialog, 00d imported notebook
- 01 describe grouping, 02 traceback with the cell reference, 03 usage select and chart, 04 context note
- 05 profile with exact quartiles
- 06 files column at 1440; 06 overlay and 06b after Escape at 1024

The "before" set is the evaluator's `…/scratchpad/design-r2/shots/`.

## Items

| Item | Status | What changed |
|---|---|---|
| **DES-r2-01** small select chevron | fixed | `.input.sm` and `.select.sm` are separate rules. `.select.sm` is `padding: 0 24px 0 6px`, so no later shorthand can reset its right padding. |
| **DES-r2-02** overlay width | fixed | Below 1180 px the files column is `min(300px, 85vw)`, with the pop shadow and a right border. The docked width stays at the clamp. |
| **DES-r2-03** Escape on the overlay | fixed | The overlay is `role="dialog"`, `aria-modal`, named "Notebooks and files". The notebook and the right column are `inert` while it is open, and focus moves into it. Escape closes it and returns focus to the toggle. A dialog or menu opened from inside the overlay handles its own Escape first. |
| **DES-r2-04** grouping mixed in a column (also closes **DES-r1-22**) | fixed | The format is decided once per column (see the next section). |
| **DES-r1-21 / DES-r2-05** `Cell In[N]` | fixed | See the next section. |
| **DES-r1-19** Import a .ipynb | fixed | See the next section. |
| **Exact quartiles** (v0.5 `p25/p50/p75`) | done | The drawer shows the core's quartiles without "≈" whenever they are present. They are absent for `output_sample` profiles, so those keep the histogram estimate, marked "≈". |
| **DES-r2-06** disabled send button | fixed | `.send-btn:disabled` uses `surface-3` with faint ink at full opacity, so it no longer reads as a dimmed accent in dark. |
| **DES-r2-07** context-tab note | fixed | The four-line note is now an ⓘ next to "N tokens in M blocks". The text is in its `title`/`aria-label`, and it is focusable with `role="note"`. |
| **DES-r2-08** usage chart title | fixed | The card label reads "TOKENS BY DAY". The sentence "No spend: local or free models." sits under the chart in sentence case. |
| **DES-r2-09** matplotlib title weight | not mine | Backend (kernel rc style). |

### DES-r2-04 and DES-r1-22: one number format per column

- **Summary frames** (string index, such as `describe()`):
  - Integers are shown in full and other values to 4 significant figures.
  - The `*_id` exemption does not apply here: the mean of ids is not an id.
- **Regular frames:**
  - Identifier columns stay raw.
  - Any other column is grouped as a whole, or not at all.
- **When a column is grouped:** as soon as any value reaches 10,000.
  - This is judged from the rows in hand and from the column profile's min and max.
  - The profile matters because a sorted or filtered slice can show rows beyond the head. The round-2 sort test (`99,990`) depends on this.

### DES-r1-21 and DES-r2-05: `Cell In[N]` in tracebacks

- **Cause.** IPython colours `Cell` and ` In[8], line 1` as separate ANSI runs, so the per-span rewrite never saw the whole phrase.
- **Fix.** `joinCellRefs` drops the escape codes inside that phrase before parsing, and the colour set before it still applies.
- **Result.** The tag reads `cell cerr001 (#9), line 1`: the id and the cell's position in the notebook. Its `title` holds the raw text, and Copy still copies the raw traceback.

### DES-r1-19: Import a .ipynb

**Entry points.** The import dialog opens from:
- "Import a .ipynb…" next to "Create analysis.py" in the empty project
- a ⤓ button in the Notebooks header
- a command-palette entry

**The dialog:**
- **Fields.** The source path has suggestions: every `.ipynb` the core lists, plus those seen in file events. It is prefilled when the active notebook is an `.ipynb`. "Save as" is optional and defaults to `<name>.py`.
- **Validation as you type.** The source must be `.ipynb` inside the project. "Save as" must be `.py` inside the project.
- **`exists` errors** open a "Replace the existing notebook?" confirm, and the request is retried with `overwrite: true`.
- **Other errors** are shown inline, without codes.
- **On success** the imported notebook opens in read mode, with its stored outputs, and a toast names the new file.

**Empty-state copy.** The core lists every `.ipynb` in the project as a notebook, so an empty project has none to import. The dialog therefore says to put the file in the project folder first.

**Fake backend.** It gets a matching `notebook.import`.

## Backend notes (no asks)

- **Port fallback.** It still happens: one capture run lost its server URL when port 8766 was busy. This is the same observation the evaluator made, and the UI tooling copes by parsing the printed port.
- **DES-r2-09** (matplotlib title size and weight) is open on the backend side.
