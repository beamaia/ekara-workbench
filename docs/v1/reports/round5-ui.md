# Round 5 UI report: design fixes (DES-r1)

Base: `v1-app` at bb8ddc9 (design report `docs/qa/design-r1.md`), with backend round 5 (762aebc…1a5bc3c) underneath.
Scope: all nine `must` findings, the top 10 in order, every `should`, and the cheap `nice` items.

## Checks

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `npm test` (vitest) | 282 / 282 (12 files). New: `histQuantile`, `formatGridValue` / `formatStat` / `formatDateTime`, `movePathProblem`, `shortenKernelPaths`, `toolSummary`, `pngHasAlpha`, and two contrast pairs (`text-muted` and `text` on `surface-3`) |
| Playwright | 20 / 20. axe zero violations in light and dark; smoke ×2, r2 ×4, r3 ×6, r4 ×3, and new **r5 ×3** (`e2e/r5.spec.ts`) |
| `npm run build` | ok; assets in `core/src/ekara_core/web/` |
| `npm run licenses` | all allowed. Two recorded OFL-1.1 exceptions for the bundled fonts (DES-r1-23) |

**r5 spec.**
- At 1024 the files column starts closed and the notebook is at least 600 px wide. No toolbar pill is cut. The column opens over the notebook and the scrim closes it.
- The proposal card shows code (not a diff), the "py" tag, one "No reviewer configured" line, and no explainer.
- The run-log filter row is at most 34 px. The "Show" menu toggles items with `aria-checked` and stays open.
- A selected error cell keeps its red rail, and ok cells have none.
- Kernel death raises no banner, no toolbar pill, and no toast while the cell is on screen; the kernel status says it.
- Scratch paths render as `cell:N`.

**Screenshots.** In `…/scratchpad/ui/r5/before/` (bb8ddc9) and `…/scratchpad/ui/r5/after/`, 1440 / 1280 / 1024 × light / dark, on a copy of the evaluator's `churn_review.py` project. File names are `<w>-<theme>-<nn>-<surface>.png`. 01 overview, 02 bar, 03 heatmap, 04 matplotlib, 05 files column, 06 right column, 07 proposal card / 07b ghost, 08 selected error / 08b stale, 09 toolbar, 10 usage max / 10b run log max, 11 profile drawer, 12 settings, 13 move dialog / 13b error toast, 14 kernel died / 14b cell.
- 05 and 13 are absent at 1024 *after*: the files column now starts closed there (DES-r1-01).
- The capture server runs with `MATPLOTLIBRC` unset. This container sets it, and the backend then rightly leaves matplotlib alone; see the backend round 5 report.

## Top 10, in order

1. **Vega config** (DES-r1-03): fixed, `vegaConfig()`.
   - No domain lines and no ticks.
   - A dashed y grid, and no x grid.
   - Band labels are horizontal (`labelAngle 0`, greedy overlap, 140 px limit).
   - Bars use `cornerRadiusEnd 3` and band 0.72.
   - Heatmap tiles get a 1.5 px `--ek-surface` stroke.
   - `continuousWidth 560`, `continuousHeight 240`, and a title offset of 10.
   - The bar sort comes from the backend.
2. **One "selected" style and styled selects** (DES-r1-06, -05): fixed.
   - `.chip.on` is accent-soft with an accent-tinted border. `.seg-btn.on` gets the matching inset ring. Tabs stay underlined.
   - Every native `<select>` goes through a new `Select` wrapper: `appearance: none` and a token-coloured chevron drawn as a `::after` mask. The settings model fields (input + datalist) get the same chevron.
3. **Proposal card** (DES-r1-09): fixed.
   - A `none` review is one faint line ("ⓘ No reviewer configured", with the reason in `title`).
   - New cells render in read-only CodeMirror on `--ek-code-bg`; the diff view is kept for edits.
   - The kind tag is "py" and sits in the header.
   - The explainer is gone; it lives in the button `title`s (and in Settings).
   - "show in notebook" is an `icon-btn` in the header.
4. **Responsive columns and toolbar** (DES-r1-01): fixed.
   - The defaults follow the window until the user drags: left `clamp(200, 18vw, 260)`, right `clamp(340, 28vw, 420)`.
   - Below 1180 px the left column starts closed unless the user opened it. It then opens as an overlay with a scrim and doesn't squeeze the notebook.
   - `.nb-path` uses `flex: 1 1 auto; min-width: 120px`.
   - `.nb-counts` wraps into a hidden second line, so a pill is never cut.
   - Under a 620 px container query the toolbar buttons become icon-only (aria-label and title are kept).
   - The notebook is now about 680 px at 1024 and about 690 px at 1280 (it was about 340 px at 1024). The r5 spec asserts at least 600 px at 1024.
5. **Right-column room** (DES-r1-02): fixed.
   - The bottom panel defaults to `clamp(180, 26vh, 240)`.
   - The four run-log checkboxes become one "Show ▾" menu of `menuitemcheckbox` items, which stays open while toggling. The filter row is now one 32 px line.
   - `.tl-item` rows are 24 px.
6. **Cell state rails** (DES-r1-07): fixed.
   - One 3 px `::before` rail in the state colour: error / dead → error, stale / interrupted → stale, running → running (pulsing), queued → queued. ok and never-run have none.
   - Selection is the accent-tinted border, a shadow and an accent, bold gutter number.
   - The 1 px error `border-left`, the stale inset on outputs and the dead card's 4 px border are removed.
7. **Calmer errors and one death signal** (DES-r1-08, -12): fixed.
   - Toasts are surface cards: error toasts get a 3 px error rail and an error icon.
   - `.pill.s-dead` is error-soft with a ring and a square dot.
   - Kernel death shows in one standing place, the title-bar kernel status. After the automatic restart it reads "kernel restarted · variables lost" until dismissed.
   - The amber title-bar banner and the toolbar "kernel died" pill are gone.
   - The toast fires only when the dying cell is off screen or in another notebook.
   - The in-cell card is one line plus "Run all to rebuild state."; the flush and never-run notes are in its `title`.
8. **matplotlib** (DES-r1-04): fixed (backend style, UI edge).
   - Transparent figures no longer get the dark-theme card edge. Detection is a matplotlib `text/plain` repr, or a PNG IHDR colour type with alpha (`pngHasAlpha`).
   - Opaque rasters keep the edge.
   - Checked in both themes (`after/*-04-matplotlib.png`).
9. **Numerals, error titles, formats** (DES-r1-11, -22): fixed.
   - `"tnum" 0` is removed from `body`. `tabular-nums` is set on the listed classes, plus grid cells, pills, the row-count strip and stat tiles.
   - New `.err-title` (sans, 650) for "Kernel died" and "Chart failed to render"; exception names stay mono.
   - Times: lists use `HH:mm` (other days "Dec 28 HH:mm"). Detail views (run drawer, file events, usage `title`) use `YYYY-MM-DD HH:mm:ss`. Relative time is used only in the files panel, with the absolute time in `title`.
   - Grid integers of 10,000 or more are grouped (`useGrouping: "min2"`); `*_id` columns stay raw.
   - Describe-style frames (string index) show 4 significant figures; the full value is in `title`.
10. **Profile drawer as stat tiles** (DES-r1-10): fixed.
    - The drawer is `min(480px, 92vw)`.
    - 3×3 tiles: label 11 px uppercase faint, value 15/600 tabular.
    - Nulls, distinct, min, p25, median, p75, max, mean and std, at 4 significant figures.
    - The histogram is drawn in `--ek-chart-1` with `rx 1`. Each bar's `title` is "range · count". There is a min / max axis, and a median tick labelled on its own line so it can't collide.
    - Top values use 8 px `--ek-spark` bars with values in `--ek-text`.
    - **Quantiles are estimated from the histogram and marked "≈"** until the core sends them (backend ask 1). The UI reads `p25` / `p50` / `p75` when present.

## Every finding

| Finding | Status | Notes |
|---|---|---|
| DES-r1-01 · must | fixed | Top-10 #4. |
| DES-r1-02 · must | fixed | Top-10 #5. |
| DES-r1-03 · must | fixed | Top-10 #1 (backend sort in 762aebc). |
| DES-r1-04 · must | fixed | Top-10 #8 (backend style in 762aebc; UI edge only for opaque rasters). |
| DES-r1-05 · must | fixed | Top-10 #2. |
| DES-r1-06 · must | fixed | Top-10 #2. |
| DES-r1-07 · must | fixed | Top-10 #6. |
| DES-r1-08 · must | fixed | Top-10 #7. |
| DES-r1-09 · must | fixed | Top-10 #3. |
| DES-r1-10 · should | fixed | Top-10 #10. Quantiles are estimated until backend ask 1. |
| DES-r1-11 · should | fixed | Top-10 #9. |
| DES-r1-12 · should | fixed | Top-10 #7. The death is announced from the one `kernel.status: "dead"` event, and per-cell notices fold into it. |
| DES-r1-13 · should | fixed | Gallery columns are `minmax(96px, 1fr)`. The measured tile size keeps tiles square, the collapsed view exactly two rows and the edge flush. "Show all" is a `btn sm` with a chevron, aligned to the grid. A hover caption reads `#3 · 160×160`. |
| DES-r1-14 · should | fixed | Zoom controls are `[Fit \| 1:1]`, `−`, a 56 px tabular `%` and `+`. The title reads "Image 3 of 18", with "160 × 160 px" as meta. The hint fades after 3 s (it stays with reduced motion). |
| DES-r1-15 · should | fixed | The turn footer is a 2-row grid: citations, tokens and cost, with "context" always at the top right; the model is a `.tag` on row 2. Tool rows show a human summary ("1 python cell", the cell id or path); raw JSON appears only when expanded. The superseded mock copy is not changed (mock text). |
| DES-r1-16 · should | fixed | The key hints show only while the composer is empty, and the estimate takes their place. Segments are `nowrap`, and the hints give way first when space is short, so the context meter stays whole at 1024. |
| DES-r1-17 · should | fixed | The subtitle is the absolute path on one line with an RTL ellipsis (the file name stays visible) and a full `title`. Open in new tab and Download stay as buttons. Copy path, Move and Delete move into an `icon-btn` "…" menu. |
| DES-r1-18 · should | fixed | With no spend, the chart shows "Tokens by day (no spend: local or free models)". The empty-bar skeleton is replaced by a baseline. There is one "CSV" button in the KPI row: it writes the project CSV and downloads the rows. The tokens header carries an "in · cache · out" sub-label. |
| DES-r1-19 · should | fixed, partly | A 48 px accent tile, an 18/650 heading, one line of copy and "Create analysis.py". The files filters and run-log tools are hidden while their lists are empty. With no notebook, the chat replaces its suggestions with "Create a notebook to start asking about your data." **Deferred: "Import a .ipynb…"**, because the core has no import RPC (backend ask 2). |
| DES-r1-20 · should | fixed | `errorText` drops the `(code)` suffix; the code is logged with `console.warn`. Both Move dialogs validate as you type (absolute path, or above the root): the hint turns red (`role=alert`, `aria-invalid`) and Move is disabled. |
| DES-r1-21 · should | fixed | A display-only rewrite in the ANSI renderer. `…/.ekara/scratch/…/ipykernel_N/M.py:L` becomes a `cell:L` tag. `Cell In[25], line 1` becomes "cell cerr001, line 1". `…/site-packages/` prefixes become a `site-packages/` tag. Every tag carries the raw path in `title`; Copy keeps the raw text. |
| DES-r1-22 · should | fixed | Top-10 #9. |
| DES-r1-23 · should | fixed | Inter (variable, latin, 49 KB) and JetBrains Mono (latin 400/600, 41 KB) are self-hosted from `@fontsource*` woff2 with `font-display: swap`. The OFL texts ship in `web/fonts/`. OFL-1.1 is recorded as an exception for these two font packages in `scripts/check-licenses.mjs` (bundling is permitted). |
| DES-r1-24 · nice | fixed | The run drawer title is "Run fa7c3eb0" (8 characters, like the chip). A "Run id" row holds the full id in mono with a copy `icon-btn`. |
| DES-r1-25 · nice | fixed | The run-log kind glyph for cell runs is the `code` icon, not `▶`. |
| DES-r1-26 · nice | fixed | The null badge reads "5.3% null". Sparklines are hidden in summary frames (string index). |
| DES-r1-27 · nice | deferred | A hanging indent through `text-indent` on `.cm-line` risks cursor and selection placement in CodeMirror's wrapped lines. v1.1, with a proper wrap-indent extension. |
| DES-r1-28 · nice | rejected | The report calls mono-everywhere defensible. Mono keeps columns aligned and matches the code cells; numbers are already tabular. |

## Also fixed on the way

- **Dialog focus restore.** On close, a dialog returned focus to the element that opened it, even if the user had already moved on. In the smoke flow, Settings → Save → typing in the composer → Enter landed on the Settings button and reopened the dialog. Focus now goes back only if it is still in the dialog or was lost.
- **Kernel-death toast lookup.** The dying cell is the running one, or the dead one if `cell.finished` arrives before `kernel.status`. Without this, the toast showed while the cell was in view.
- **Persisted sizes.** `usePersistedSize` follows its (window-based) default until the user drags. Double-click resets to the current default.

## Backend asks

1. **Quantiles in `data.profile`** (DES-r1-10). Add `p25`, `p50` and `p75` to numeric `ColumnProfile`s, computed on the same rows as min and max. The UI already reads them and drops the "≈" estimate when they're present.
2. **Notebook import** (DES-r1-19). A `notebook.import {path: "x.ipynb"} → {path: "x.py"}` RPC, so the empty project can offer "Import a .ipynb…". Until then the button is left out.
