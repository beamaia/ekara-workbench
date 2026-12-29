# Design evaluation, round 1 (v1 release candidate)

Evaluator: design (aesthetics and visual professionalism). Build: `v1-app`, the committed `core/src/ekara_core/web` assets, served by `ekara serve` with the `mock` provider.

**Shots.** All screenshots are in `SHOTS = /tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/design-r1/shots/` (267 files).
- File names follow `<viewport>-<theme>-<surface>.png`.
- Viewports: 1440×900 and 1280×800 at deviceScaleFactor 2, and 1024×768.

**Seed project.** `…/design-r1/proj/churn_review.py`, built on a 4,800-row `data/orders.csv`. It contains:
- markdown with headings, a list, a blockquote, and inline and display KaTeX
- pandas load with a `UserWarning` on stderr, and the DataFrame grid
- a DuckDB SQL cell (`as=by_region`)
- `ekara.chart` bar, and a labelled `rect` heatmap with `text=True`
- a matplotlib histogram
- an 18-image PIL gallery
- a cell that writes files
- a `KeyError`, a stale cell and a never-run cell
- a 12 s streaming "training" cell (running state)
- an invalid Vega-Lite spec (chart error card) and `os._exit(1)` (kernel died)
- two mock agent turns: one accepted and cited (`⟦run:fa7c3eb0⟧`), one left pending

Both servers I started (PIDs 23167/23169/23172 and 1848/1850/1853) were stopped by PID.

## Scorecard

| # | Dimension | Score | Why |
|---|---|---|---|
| 1 | Visual hierarchy | **3** | At 1440 the notebook is the hero. The right column stacks a chat, a 300 px inspector with two rows of filters, and a composer, so the chat gets about 360 px. At 1280 and 1024 the side columns never give way, and the notebook shrinks to 340 px. |
| 2 | Typography | **4** | Inter plus JetBrains Mono, with a sensible 11/12/13/15/18 scale and good headings and KaTeX. Mono is overused for sentences ("Chart failed to render"), and `tnum` is switched **off** globally, so KPIs, durations and sizes use proportional digits. |
| 3 | Spacing & alignment | **4** | A consistent 4/8/12 rhythm, with aligned cell chrome and gutter. Some orphans and wraps: "show in notebook" on its own line, the turn footer wrapping, the gallery's "Show all" indented off the grid, and a file-preview header path broken over 5 lines. |
| 4 | Density | **3** | The grid and run log are dense and calm, which is right for data work. The profile drawer is 720 px wide for 7 numbers. The usage panel shows 14 empty bars, the proposal card repeats a 2-line explainer, and the run-log filters take two rows. |
| 5 | Colour | **4** | A restrained warm-grey and teal palette, with consistent state hues and an agent purple used only for the agent. Off-system: the solid red "kernel died" pill, the coral error toast in dark, and the black-filled active chips. |
| 6 | Dark theme quality | **4** | Designed rather than inverted: bg #0f1113 < surface #171a1d < surface-2/3, with softened status hues and a good code palette. Spoiled by the white matplotlib slab and the salmon error toast with dark text. |
| 7 | Data visualisation | **3** | The grid is good: sticky header, dtype, sparklines, null badges, right-aligned numbers. The Vega charts use default axes, with **90°-rotated** category labels even for "01"…"09" and alphabetical bars. Matplotlib is fully unstyled. The profile histogram has no axis or values. |
| 8 | Consistency | **3** | One button and pill system, but three "selected" styles (black chips, accent-soft segments, underline tabs). Native `<select>`s with OS arrows sit next to custom controls. "py" vs "python", five different left-edge rails for state, three time formats. |
| 9 | States | **4** | Every state is designed: stale ribbon, never run, running with streaming, error with traceback, chart-render error, kernel died, truncated, empty panels. Weak spots: the empty project, and kernel death announced in five places. |
| 10 | Polish | **3** | Focus rings, hovers and menus are good. Raw error codes in toasts (`(path_outside_root)`), state pills clipped mid-word at 1280 ("1 ne…"), a "⌄ 502% ⌃" zoom control, a ragged gallery edge, and full scratch paths in warnings. |
| 11 | Trust legibility | **4** | Citation chips (`✓ run fa7c3eb0`), actor avatars, the "agent-written" label, dashed purple ghost proposals and "1 number cited" read clearly. Noise competes with them: the "no reviewer available" box, JSON tool arguments, and the explainer copy. |

**Average: 39 / 11 = 3.55.** No dimension is below 3.

## Verdict: **FAIL** against the release bar (needs an average ≥ 4.0)

This is close. The foundation is good, and no dimension is broken. The gap is about ten mostly-CSS changes. The nine `must` findings below target the five dimensions at 3. Fixing them should lift each of those to 4, which takes the average to about 4.0–4.1.

## Overall impression

Ekara already looks like a considered tool, not a prototype.
- **What works.** The token file is disciplined, and the warm-grey and teal identity is its own: neither Hex's blue nor Linear's violet. The light and dark themes are both truly designed. The notebook cell chrome is quiet and legible. The trust objects (citations, actor avatars, ghost proposals, the run drawer) are distinctive and readable at a glance.
- **What falls short.** It loses points where a best-in-class tool sweats the edges:
  - Charts look like stock Vega and stock matplotlib, not like Ekara.
  - Controls mix native and custom.
  - "Selected" means three different things.
  - The right column is overloaded.
  - The layout does not adapt below 1440.
- **What it will take.** None of this needs a redesign. It needs a pass of system tightening.

## Findings

Severity: `must` = needed to reach the bar; `should` = clearly visible, fix in v1 if possible; `nice` = v1.1. Owner is UI unless noted.

### Must

**DES-r1-01 · must · Layout at 1280 and 1024, both themes**
Shots: `SHOTS/1024-light-01-overview.png`, `SHOTS/1024-dark-02-grid-in-notebook.png`, `SHOTS/1280-light-03-sql-and-chart.png`.
- **Problem.** The side columns keep their 260/420 px defaults at every width (`App.tsx` `usePersistedSize(…, 260)` / `(…, 420)`).
  - At 1024 the notebook gets about 340 px: code wraps every line, the grid shows 2 columns, the toolbar clips "Restart", and the notebook name becomes "churn_…".
  - At 1280 the state pills are cut mid-word ("● 1 ne"), while the file name truncates first.
- **Fix.**
  1. Make the defaults depend on the viewport when nothing is persisted: left `clamp(200px, 18vw, 260px)`, right `clamp(340px, 28vw, 420px)`.
  2. Below 1180 px, start with the left column collapsed (`leftOpen=false`) unless the user opened it in this project. The existing title-bar toggle reopens it as an overlay.
  3. In `.nb-toolbar`, give `.nb-path` `flex: 1 1 auto; min-width: 120px`.
  4. Make `.nb-counts` `flex-wrap: wrap; height: 20px; overflow: hidden`, so a pill that doesn't fit is hidden whole, never cut.
  5. Add `container-type: inline-size` on `.nb-toolbar`. With `@container (max-width: 620px)`, hide the button labels of Run all / Interrupt / Restart (icon-only, keep `title`).
- **Expected.** At 1024, the notebook is ≥ 600 px and no pill or button is clipped.

**DES-r1-02 · must · Right-column hierarchy, both themes**
Shots: `SHOTS/1440-light-08-chat-column.png`, `SHOTS/1440-light-01-overview.png`.
- **Problem.** The inspector defaults to 300 px. Its filter bar wraps to two rows ("profiles" alone on line 2), and the chat keeps about 360 px of 900. The trust story (answer and citation) is squeezed by its own audit log.
- **Fix.**
  - Default `bottom` to `clamp(180px, 26vh, 240px)`.
  - In `.bp-tools`, keep the actor chips. Replace the four checkboxes (runs, tools, files, profiles) with one `btn ghost sm` "Show ▾" that opens a `.menu` of checkable items. That gives one 32 px row.
  - Make `.tl-item` rows 24 px (`padding: 2px 10px`).
- **Expected.** The chat gets at least 50% of the right column at 900 px height.

**DES-r1-03 · must · Vega charts, both themes**
Shots: `SHOTS/1440-light-c-bar.png`, `SHOTS/1440-light-c-heatmap.png`, `SHOTS/1440-dark-03b-heatmap-mpl.png`.
- **Problem.** Category labels are rotated 90° ("Central", "01"…"09"). There are domain lines and ticks on every axis, and full-width default bars in alphabetical order. The heatmap cells have no separation. The result reads as stock Vega.
- **Fix in `vegaConfig()` (`app/src/components/outputs/VegaView.tsx`):**
  - `axisBand: { labelAngle: 0, labelLimit: 140, labelOverlap: "greedy", labelPadding: 6 }`
  - `axis: { …existing, domain: false, ticks: false, labelPadding: 6, titlePadding: 10, labelFontSize: 11.5 }`
  - `axisX: { grid: false }`
  - `axisY: { gridDash: [2, 3] }`
  - `bar: { cornerRadiusEnd: 3, discreteBandSize: { band: 0.72 } }`
  - `rect: { stroke: v("--ek-surface"), strokeWidth: 1.5 }`
  - `view: { continuousWidth: 560, continuousHeight: 240, stroke: "transparent" }`
  - `title: { …, offset: 10 }`
- **Fix in the backend (`ekara.chart`).** For `mark="bar"` with a nominal x and a quantitative y, default `x.sort = "-y"`, unless the caller passes `sort`.
- **Expected.** Horizontal labels, bars sorted by value, a softer grid, and a heatmap with tile gaps. The bar chart looks of a piece with the grid above it.

**DES-r1-04 · must · Matplotlib figures, dark in particular (backend + UI)**
Shots: `SHOTS/1440-dark-c-matplotlib.png`, `SHOTS/1440-light-c-matplotlib.png`, `SHOTS/1440-dark-07b-lightbox-figure.png`.
- **Problem.** Stock matplotlib: a white facecolor, a heavy black frame, tab:blue, DejaVu. In dark it is a full-width white slab, the brightest object on screen.
- **Fix (backend).** In `kernel_ext/ext.py` `install()`, apply a theme-neutral "ekara" rc style before the first cell, only where the user has not set one (`matplotlib.rcParams` untouched if `MPLRC` or `matplotlibrc` exists):
  - Background: `figure.facecolor/axes.facecolor/savefig.facecolor: "none"`, `savefig.transparent: True`.
  - Ink: `axes.edgecolor/xtick.color/ytick.color/axes.labelcolor/text.color: "#7d838a"`. This gives ≥ 3.9:1 on #ffffff and 4.4:1 on #171a1d, so it reads on both themes.
  - Frame: `axes.spines.top/right: False`.
  - Grid: `axes.grid: True`, `axes.grid.axis: "y"`, `grid.color: "#7d838a"`, `grid.alpha: 0.25`.
  - Colours: `axes.prop_cycle` = the 8 light `--ek-chart-*` values.
  - Type: `font.family: ["Inter", "DejaVu Sans"]`, `font.size: 10`, `axes.titleweight: 600`, `axes.titlelocation: "left"`.
  - Size: `figure.dpi: 110`.

  Hex values are allowed here because this is kernel code, not app CSS.
- **Fix (UI).** Leave the existing dark `box-shadow` edge only for opaque rasters (photos). Detect transparency via the PNG `IHDR` colour type, or skip the edge for `image/png` from matplotlib (`text/plain` starts with `<Figure`).
- **Expected.** A figure that sits on the cell surface in both themes, like the Vega charts.

**DES-r1-05 · must · Native selects, both themes**
Shots: `SHOTS/1440-light-11-files-column.png` ("by folder"), `SHOTS/1440-light-10b-usage-max.png` ("14 days"), `SHOTS/1440-light-10-tab-context.png`, `SHOTS/1440-light-12-settings.png` (Agent model, with a black ▼).
- **Problem.** The OS-drawn arrow and the OS focus treatment differ from every other control. In settings, the native ▼ glyph is heavier than the chevron icons.
- **Fix.**
  1. Set `.select { appearance: none; padding-right: 28px; }`.
  2. Wrap each select in `<span class="select-wrap">`, with `position: relative` and a `::after` chevron: `content: ""; position: absolute; right: 9px; top: 50%; width: 10px; height: 10px; margin-top: -5px; background: var(--ek-text-faint); mask: url(<chevron-down svg data-uri>) center/contain no-repeat; pointer-events: none`.
  3. Give `.select.sm` `padding-right: 24px`.
  4. In dark, set `color-scheme: dark` (already set) so the open list is dark.
- **Expected.** Every dropdown matches the `btn` and `model-btn` look.

**DES-r1-06 · must · One "selected" language, both themes**
Shots: `SHOTS/1440-light-11-files-column.png`, `SHOTS/1440-light-10-tab-runlog.png`, `SHOTS/1440-dark-01-overview.png`.
- **Problem.** "Selected" has three styles:
  - `.chip.on` is filled `--ek-text` (black in light, near-white in dark). It is the heaviest element in the left and right columns.
  - `.seg-btn.on` is accent-soft.
  - `.tab` uses an accent underline.
- **Fix.**
  - `.chip.on { background: var(--ek-accent-soft); color: var(--ek-accent-text); border-color: color-mix(in srgb, var(--ek-accent) 40%, var(--ek-border)); font-weight: 600; }`.
  - Leave `.seg-btn.on` as is, and add `box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ek-accent) 40%, transparent)` so a segment and a chip read the same.
  - Tabs stay underlined: navigation, not filters.
- **Expected.** Filters read as filters. Nothing in a side column outweighs the notebook.

**DES-r1-07 · must · Cell state rails, both themes**
Shots: `SHOTS/1440-dark-c-error-traceback.png` (teal selection bar next to the red error edge), `SHOTS/1440-light-c-error.png`, `SHOTS/1440-light-c-stale.png`, `SHOTS/1440-light-c-kernel-died.png`, `SHOTS/1440-light-04-running.png`.
- **Problem.** Five edge treatments mean five different things:
  - selected: a 3 px accent `::before`
  - error: a 1 px red `border-left` that fades into the rounded corner
  - stale: a 4 px inset amber on outputs only
  - dead: a 4 px red border on the card
  - running: none (it shows the teal selection bar)

  Selection and state collide: a selected error cell shows teal and red side by side.
- **Fix.**
  1. Give `.cell-main::before` (3 px, full height, `border-radius: 10px 0 0 10px`) the **state** colour: `.st-error` and `.st-dead` → `--ek-error`; `.st-stale` → `--ek-stale`; `.st-running` → `--ek-running` with `animation: ek-pulse 1.2s infinite`; `.st-interrupted` → `--ek-stale`. `ok` and `never_run` get no rail.
  2. Show selection with the border and gutter instead: `.cell.selected .cell-main { border-color: color-mix(in srgb, var(--ek-accent) 55%, var(--ek-border)); box-shadow: var(--ek-shadow); }` and `.cell.selected .cell-num { color: var(--ek-accent-text); font-weight: 650; }`.
  3. Remove `.cell.st-error .cell-main { border-left-color }`, the stale inset `box-shadow` on `.outputs` (the ribbon stays), and `.err-out.dead`'s 4 px left border.
- **Expected.** One rail vocabulary that matches the state pills. Selection never hides state.

**DES-r1-08 · must · Error colour on toasts and the dead pill, especially dark**
Shots: `SHOTS/1440-dark-20-kernel-died.png`, `SHOTS/1440-light-23-error-toast.png`.
- **Problem.**
  - `.toast.error { background: var(--ek-error) }` becomes a coral slab with dark text in dark, and a saturated red bar in light.
  - `.pill.s-dead` is solid red.
  - These are the only full-saturation fills in the app, so they read as alarm rather than information.
- **Fix.**
  - `.toast.error { background: var(--ek-surface); color: var(--ek-text); border: 1px solid color-mix(in srgb, var(--ek-error) 45%, var(--ek-border)); box-shadow: inset 3px 0 0 var(--ek-error), var(--ek-shadow-pop); }`, with the icon in `--ek-error`.
  - `.pill.s-dead { background: var(--ek-error-soft); color: var(--ek-error); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ek-error) 50%, transparent); }`, with `.dot { border-radius: 1px }` (square, as for interrupted).
- **Expected.** Errors stay prominent without being the loudest pixels on screen.

**DES-r1-09 · must · Proposal card (trust legibility and density), both themes**
Shots: `SHOTS/1440-light-17-proposal-pending.png`, `SHOTS/1440-dark-c-proposal-card.png`, `SHOTS/1440-light-c-proposal-ghost.png`.
- **Problem.** The single most important trust object is noisy:
  - A bordered "no reviewer available · no review_model is configured" box takes as much space as the code.
  - The code is shown as a green `+` diff line, not as code.
  - The kind tag says "python" where cells say "py".
  - A two-line explainer of "Accept & run" vs "Accept" repeats on every card.
  - "show in notebook" sits alone on a right-aligned line.
- **Fix.**
  1. When the review status is `none`, render one muted line instead of `.review`: `ⓘ No reviewer configured`, in `font-size: var(--ek-fs-xs); color: var(--ek-text-faint)`. Keep the bordered `.review` for ok, concerns and reject.
  2. For new cells, render the source with the same read-only CodeMirror theme as `.cell-src` (`background: var(--ek-code-bg); border: 1px solid var(--ek-border); border-radius: var(--ek-radius)`). Keep the diff view for edits to existing cells.
  3. Use `.tag.k-python` with the text "py".
  4. Delete the explainer sentence. Put it in `title` on both buttons, and once in Settings (already there).
  5. Move "show in notebook" into `.proposal-head` as `icon-btn sm` (arrow-up-right) with `margin-left: auto`.
- **Expected.** The card is about 40% shorter. The eye goes from title, to code, to actions.

### Should

**DES-r1-10 · should · Profile drawer, both themes**
Shots: `SHOTS/1440-light-06-profile-drawer-numeric.png`, `SHOTS/1440-light-06b-profile-drawer-categorical.png`, `SHOTS/1440-dark-06-profile-drawer-numeric.png`.
- **Problem.**
  - A 720 px drawer holds a 7-row key/value list, a histogram with only min and max labels, and about 60% empty space.
  - Numbers are unformatted ("85.28106", "66.178583") next to formatted ones ("4,105").
  - Top-value bars are full-saturation teal at 10 px.
- **Fix.**
  - Profile drawer width `min(480px, 92vw)`.
  - Stats as a `grid-template-columns: repeat(3, 1fr)` of tiles. Label: 11 px `--ek-text-faint`, uppercase, 0.04em. Value: 15 px / 600, `tabular-nums`.
  - Add p25, p50 and p75 tiles.
  - Format to 4 significant figures with grouping via `lib/format.ts`.
  - Histogram: add a 3-tick x axis (min, median, max) and hover `title` = "bin range · count". Bars `fill: var(--ek-chart-1)`, `rx: 1`.
  - Top values: bar 8 px, `background: var(--ek-spark)` and the value text in `--ek-text`.

**DES-r1-11 · should · Typography: numerals and mono use, both themes**
Shots: `SHOTS/1440-light-10b-usage-max.png`, `SHOTS/1440-light-c-chart-error.png`, `SHOTS/1440-light-c-kernel-died.png`.
- **Numerals.** `body { font-feature-settings: "cv11", "ss01", "tnum" 0 }` turns tabular figures off for Inter everywhere. Add `font-variant-numeric: tabular-nums` to `.kpi-v, .kv dd, .tl-time, .cell-dur, .ctx-tokens, .hbar-v, .rec-table td, .fg-count, .file-meta, .spend strong, .zoom-pct, .tv-n`.
- **Mono for prose.** `.err-name` (mono, 700) is used for prose titles ("Chart failed to render", "Kernel died"). Add `.err-title { font-family: var(--ek-font-sans); font-weight: 650; font-size: var(--ek-fs-md) }` for non-exception titles. Keep mono for real exception names (`KeyError`).

**DES-r1-12 · should · Kernel death is announced five times, both themes**
Shot: `SHOTS/1440-dark-20-kernel-died.png`.
- **Problem.** It appears as:
  - the title bar "● kernel died"
  - an amber `.conn-banner` "kernel died · variables lost"
  - a toolbar pill "1 kernel died"
  - a toast
  - the in-cell card, with 4 lines of copy
- **Fix.**
  - Drop the title-bar banner (the kernel status already says it).
  - Show the toast only when the dying cell is off-screen.
  - Trim the card to one line ("The kernel stopped. All variables are lost; the next run starts a fresh kernel.") plus one hint line ("Run all to rebuild state."), and put the flush note in a `title`.

**DES-r1-13 · should · Image gallery, both themes**
Shot: `SHOTS/1440-light-c-gallery.png`.
- **Problem.** The fixed `repeat(auto-fill, 104px)` leaves a ragged right gap (about 40 px), and "Show all 18" is a ghost button indented 16 px from the grid edge.
- **Fix.**
  - `.gallery { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); grid-auto-rows: auto; }`
  - `.thumb { width: 100%; height: auto; aspect-ratio: 1; }`
  - Make the max-height two rows via JS from the measured width, or `max-height: calc(2 * (var(--thumb) + 6px))`.
  - Make "Show all" `btn sm` with a chevron, `margin-left: 0`.
  - Add a hover caption (`#3 · 160×160`) as a bottom overlay: `background: color-mix(in srgb, var(--ek-surface) 85%, transparent)`, 10.5 px.

**DES-r1-14 · should · Lightbox controls, both themes**
Shots: `SHOTS/1440-light-07-lightbox-gallery.png`, `SHOTS/1440-dark-07b-lightbox-figure.png`.
- **Problem.** The zoom control reads "Fit | 100% | ⌄ 502% ⌃": chevrons used as −/+, and the readout floats between them. The title "Output 3 · 3 of 18" is redundant.
- **Fix.**
  - Use `.seg.seg-sm` [Fit | 1:1], then `icon-btn` "−", a `zoom-pct` (56 px, tabular), and `icon-btn` "+".
  - Title: "Image 3 of 18" plus `zoom-meta` "160 × 160 px".
  - Put the hint line in a `?` tooltip, or fade it out after 3 s.

**DES-r1-15 · should · Chat turn footer and tool rows, both themes**
Shot: `SHOTS/1440-light-08-chat-column.png`.
- **Problem.**
  - The footer wraps unpredictably. The model id falls to its own line. "context" is left-aligned in one turn and right-aligned in the next.
  - Tool rows print raw JSON arguments (`cells=[{"kind":"python","sour…`).
  - The first turn still says "I proposed one cell. Accept it to run." after it was accepted. This is mock copy, but the UI could mark a superseded instruction.
- **Fix.**
  - `.turn-foot { display: grid; grid-template-columns: 1fr auto; row-gap: 2px; }`. Row 1: the cited badge, then tokens · cost. Row 2: the model as a `.tag`. "context" is a `link-btn` in column 2, row 1, always.
  - Tool-row summary: a human label from the tool schema (`propose_cells` → "1 python cell"), with the raw JSON only in the expanded detail.

**DES-r1-16 · should · Composer footer wraps at 420 px, both themes**
Shot: `SHOTS/1440-light-16-mention.png` (hints + "100 / 200k tokens" + "≈ 1.1k tokens · $0.00 est." on two lines).
- **Fix.** While the input has text, hide the `↵ send · ⇧↵ newline · @ pin` hints (they are in the placeholder already) and show the estimate in their place. Give each segment `white-space: nowrap`.

**DES-r1-17 · should · File preview header, both themes**
Shot: `SHOTS/1440-light-11c-file-preview-csv.png`.
- **Problem.** The absolute path wraps over 5 lines beside 5 buttons.
- **Fix.**
  - Title = project path (as now). Subtitle = absolute path on one line: `white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: rtl; text-align: left`, with a `title` tooltip.
  - Actions: keep "Open in new tab" and "Download" as `btn sm`. Put Copy path, Move and Delete behind an `icon-btn` "…" menu.

**DES-r1-18 · should · Usage panel, both themes**
Shots: `SHOTS/1440-light-10b-usage-max.png`, `SHOTS/1440-dark-10-tab-usage.png`.
- **Problem.**
  - With $0 spend, "Spend by day" is 14 empty grey bars that look like a loading skeleton.
  - There are three CSV actions ("CSV", "Export CSV", and a plain-text "Download").
  - The record tokens "100 · 0 · 20" have no legend.
- **Fix.**
  - When `sum(cost) == 0`, chart tokens per day instead and title it "Tokens by day (no spend: local or free models)".
  - Keep one `btn sm` "CSV" in the KPI row.
  - Header `th` "tokens", with an 10 px faint sub-label "in · cache · out".

**DES-r1-19 · should · Empty project, both themes**
Shots: `SHOTS/1440-light-00-empty-project.png`, `SHOTS/1440-dark-00-empty-project.png`, `SHOTS/1024-light-00-empty-project.png`.
- **Problem.**
  - A 24 px outline icon and one button float in a large empty canvas.
  - The chat offers "Why did this cell fail?" with no notebook.
  - Files and run-log filter bars show with nothing to filter.
- **Fix.**
  - Center: a 48 px tile (`background: var(--ek-accent-soft); color: var(--ek-accent-text); border-radius: 12px`), a heading at 18 px / 650, one line of copy, then a primary "Create analysis.py" and a secondary "Import a .ipynb…".
  - Hide `.files-filters` and `.bp-tools` when their lists are empty.
  - In the chat, replace the suggestions with "Create a notebook to start asking about your data."

**DES-r1-20 · should · Micro-copy in errors, both themes**
Shots: `SHOTS/1440-light-23-error-toast.png`, `SHOTS/1440-light-22-move-dialog.png`.
- **Problem.**
  - The toast shows "Move failed: path escapes the project root: ../outside.png (path_outside_root)". The code is developer-facing.
  - The dialog already knew the path was invalid ("Paths outside the project are refused") but enabled Move anyway.
- **Fix.**
  - Strip `(code)` suffixes from toasts (keep them in the console).
  - In the Move dialog, validate as the user types: when the path starts with `/` or resolves above the root, show the hint in `--ek-error` and disable the primary button.

**DES-r1-21 · should · Scratch paths in stderr and tracebacks, both themes**
Shot: `SHOTS/1440-light-02-grid-in-notebook.png`.
- **Problem.** The warning line shows `/tmp/…/proj/.ekara/scratch/083959944667/ipykernel_24056/1129119459.py:5: UserWarning:`, about 140 characters of noise before the message.
- **Fix.** In the ANSI renderer, rewrite `<project>/.ekara/scratch/**/ipykernel_*/<n>.py:<line>` to `cell:<line>`, rendered as a faint `.tag`, and keep the raw text for copy. Apply the same to `In[25]` in tracebacks: "cell cerr001, line 1".

**DES-r1-22 · should · Time and number formats, both themes**
Shots: `SHOTS/1440-light-09-run-drawer.png` ("12/29/2026, 8:20:44 PM"), `SHOTS/1440-light-10-tab-runlog.png` ("20:20"), `SHOTS/1440-light-10b-usage-max.png` ("2m ago"), `SHOTS/1440-light-c-sql.png` ("1142"; the drawer shows "1,142").
- **Times.** Use `HH:mm` in lists, `YYYY-MM-DD HH:mm:ss` in detail views (run drawer, file drawer), and relative time only in the files panel, with the absolute time in `title`.
- **Numbers.** Use digit grouping for integers ≥ 10,000 in the grid as well as the drawer (`Intl.NumberFormat`, `useGrouping: "min2"`). For describe-style frames, keep the precision per column (4 significant figures by default, the full value in `title`).

**DES-r1-23 · should · Bundle the UI fonts (UI + licence check)**
- **Problem.** `--ek-font-sans` names Inter and `--ek-font-mono` names JetBrains Mono, but there is no `@font-face` (`grep font-face app/src` finds nothing). This container happens to have Inter installed. A typical user's machine falls back to system-ui and DejaVu Sans Mono, which changes metrics and the whole feel.
- **Fix.** Self-host Inter (variable, latin) and JetBrains Mono (400/600) as woff2 in `app/public/fonts`, with `font-display: swap`. Both are SIL OFL 1.1. Add OFL to the allowed list in `scripts/check-licenses.mjs`, or record the exception: OFL is permissive for bundling.

### Nice

**DES-r1-24 · nice · Run drawer title** (`SHOTS/1440-light-09-run-drawer.png`)
Use "Run fa7c3eb0" (the same 8 characters as the citation chip) plus a copy `icon-btn`. Move the full 40-character id to a "Run id" row in the kv list, in mono and faint.

**DES-r1-25 · nice · Run-log kind glyph** (`SHOTS/1440-light-10-tab-runlog.png`)
The `▶` before "ran" looks like a play button. Use the cell-kind `.tag` ("py" / "sql") or a 12 px `terminal` icon in `--ek-text-faint`.

**DES-r1-26 · nice · Describe-frame header** (`SHOTS/1440-light-c-agent.png`)
- Hide sparklines when the index is a non-Range string index (a summary table: the sparks are meaningless).
- Render the null badge as "13% null", not "13%ø".

**DES-r1-27 · nice · Wrapped code lines** (`SHOTS/1440-light-c-gallery.png`)
A wrapped continuation (`3)))`) starts at column 0. Add a hanging indent in the CodeMirror theme: `.cm-line { padding-left: 2ch; text-indent: -2ch; }` when `lineWrapping` is on.

**DES-r1-28 · nice · Grid body font**
All cells are mono. Strings read better in sans: `.gc:not(.numc):not(.idx) { font-family: var(--ek-font-sans); font-size: 12.5px; }`, with numbers kept in mono or in sans with `tabular-nums`. This is optional: mono-everywhere is a defensible choice.

## What is already at the bar

These need no change:
- **Tokens.** Light and dark surface layering, and the code palette.
- **Cell chrome.** Header, gutter and selected or hover states; focus rings (`SHOTS/1440-light-z-focus.png`).
- **Markdown and KaTeX** (`SHOTS/1440-light-c-markdown.png`).
- **Grid header.** dtype, sparklines and the sticky header (`SHOTS/1440-light-c-ok-grid.png`).
- **Row-count strip.**
- **Stale ribbon** (`SHOTS/1440-dark-c-stale.png`).
- **Chart-render error card** (`SHOTS/1440-light-c-chart-error.png`). The round-4 heatmap fix renders correctly.
- **Command palette** (`SHOTS/1440-light-13b-palette-filtered.png`).
- **Cell menu** (`SHOTS/1440-dark-05-cell-menu.png`).
- **Dialogs** (`SHOTS/1440-light-21-restart-dialog.png`).
- **Mention popover** (`SHOTS/1440-light-16-mention.png`).
- **Citation chip and run drawer** as trust objects.
- **Running state with streaming output** (`SHOTS/1440-light-04-running.png`).

## Top 10: changes that most raise the score, by impact per effort

1. **Vega config pass** (DES-r1-03): about 15 lines in `vegaConfig()`, plus `sort: "-y"` in `ekara.chart`. Data viz goes 3 → 4.
2. **One "selected" style, and styled selects** (DES-r1-06, -05): CSS only. Consistency +1, and quieter side columns.
3. **Proposal card cleanup** (DES-r1-09): inline "no reviewer", code rendered as code, "py", no explainer, an icon for "show in notebook". Trust, density and consistency all improve.
4. **Responsive columns and toolbar overflow** (DES-r1-01): viewport-based defaults, auto-collapse of the left column below 1180, whole-pill overflow, container-query icon buttons. Hierarchy and polish at 1280 and 1024.
5. **Right column breathing room** (DES-r1-02): inspector default about 220 px, and the filters in one row behind a "Show ▾" menu. Hierarchy +1.
6. **Cell state rails** (DES-r1-07): one 3 px `::before` rail in the state colour, with selection moved to the border and gutter. Consistency and states.
7. **Calmer error treatment** (DES-r1-08, -12): surface toast with an error rail, soft dead pill, and one signal for kernel death instead of five. Colour and dark theme.
8. **Matplotlib "ekara" rc style** (DES-r1-04): transparent, theme-neutral ink, no top or right spines, the app palette. Removes the white slab in dark. Data viz and dark theme.
9. **Tabular numerals and sans error titles** (DES-r1-11), plus **unified time and number formats** (DES-r1-22). Typography and polish.
10. **Profile drawer as stat tiles** (DES-r1-10), with formatted numbers and quantiles. Density and data viz.

Items 1–6 alone are mostly CSS and token-level work. They should take hierarchy, density, data viz, consistency and polish from 3 to 4, which brings the average to about 4.0. Items 7–10 add margin above the bar.
