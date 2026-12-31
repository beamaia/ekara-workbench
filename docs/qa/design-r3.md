# Design evaluation, round 3: "Night shift" redesign, sections and agent plans

**Verdict: FAIL.** The average is 3.83, below the 4.0 bar.
- No dimension is below 3. The lowest are hierarchy, spacing and polish, each at 3.
- The new dimension, "matches the chosen direction / feels modern and current", scores **4**, which meets its bar.
- There are no must-fix items for the direction itself. The app fails on a few systematic polish and structure defects that make it look less finished than the mockup.
- Three changes would pass it; see the end of this report. They are mostly CSS.

**What was evaluated**
- **Branch and target.** Branch `sections-and-plans` at a87e410, the real core on port 8774 with the mock provider. The target is `docs/design/visual/README.md` and `night-shift.png`.
- **Viewports and themes.** 1440×900 and 1280×800 at 2× and 1024×768 at 1×, each in dark and in light.
- **Seed project.** The round-1/2 churn notebook, rebuilt with five heading cells so it has sections: `#` Q3 churn review, then `##` Load and check, Regions, Distributions, `###` Defect crops, and `##` Outputs and checks.
- **Notebook state.** Run all, which stops at the error cell. One cell was run and then edited, so it is stale.
- **Agent turns.** One mock proposal was accepted and run, giving a cited answer. One mock plan was left pending, then partly accepted: Summarise was left out, Explore was edited so that it fails, and the plan was accepted with Accept & run.
- **Section operations.** Move, delete with Undo, collapse, the template picker, the empty notebook's template strip, and the Outline.

## Scorecard

Round 2 was scored against the old v1 direction, so the r2 column is for orientation only.

| # | Dimension | r2 | **r3** | Reason |
|---|---|---|---|---|
| 1 | Visual hierarchy | 4 | **3** | The top bar, glass toolbar, cards and agent column read clearly. The new **sections don't read as structure**: every `##` heading is its own bordered 48 px card, with the same weight as a code cell. Levels 2 and 3 differ only by font size, and a section's cells aren't visually grouped under it (DES-r3-04). |
| 2 | Typography | 4 | **4** | Geist and Geist Mono are applied well: mono metadata, tabular numbers, and 22/17/14.5 headings at −0.02em. Matplotlib figures still use the old sans in mid-grey (DES-r3-07). |
| 3 | Spacing & alignment | 4 | **3** | The gutter numbers are off by one slot on every section header and markdown cell (DES-r3-02). At 1024, "Run log" and the shortcut hint row wrap (DES-r3-06). The rest follows a good 8 px rhythm, the 920 px column and radius 12. |
| 4 | Density | 4 | **4** | It is as dense as the mockup. Each agent turn ends in three lines of footer (tokens, model chip, underlined "context"), which is the one busy spot (DES-r3-13). |
| 5 | Colour | 4 | **4** | The tokens follow the brief: violet accent, green, cyan, amber and red signals, soft tints and the selection halo. The viridis heatmap is the one off-palette surface; the brief allows it (DES-r3-12). |
| 6 | Dark / light | 4 | **4** | Dark is the default and polished. Light is the same design by day, as the brief asks. Two weaknesses: the toolbar's see-through is worse in light (DES-r3-01), and in dark the flyout's edge disappears into the canvas (DES-r3-09). |
| 7 | Data viz | 4 | **4** | The bar charts match the mockup: accent-to-fade gradient, 4 px corners, mono axes. Matplotlib output doesn't match it yet (DES-r3-07). |
| 8 | Consistency | 4 | **4** | Cards, pills, menus, dialogs and the template tiles are one system. Some wording drifts: "never run" in the cell strip and toolbar, "not run" in sections and the Outline, and "2 error" (DES-r3-08). The template text shows raw backticks (DES-r3-11). |
| 9 | States | 5 | **4** | Section summaries, collapsed "2 cells hidden", the plan's accepted/skipped/edited marks, the stop on error, "1 invalid" citations and the Undo toast are all excellent. One problem: the Outline drops section titles whenever a section has mixed states (DES-r3-03). |
| 10 | Polish | 4 | **3** | The sticky toolbar's glass leaves the content below readable, and it collides with the breadcrumb and buttons on almost every scrolled screen (DES-r3-01). The Outline titles vanish (DES-r3-03), and at 1024 the `#` title is cut to "Q3 churn \|" (DES-r3-05). |
| 11 | Trust legibility | 5 | **5** | Mono green citation chips, an amber `!run` chip for the cell that errored, "edited proposal" and "agent-written" actor tags, "No reviewer configured", and per-turn cost. The plan card says exactly what it will insert. |
| 12 | **Matches the chosen direction / feels modern** | – | **4** | This is close to `night-shift.png`: 44 px top bar with notebook tabs and a ⌘K field, mono kernel/model/spend status, 52 px icon rail with flyouts, glass toolbar with an accent Run all, cell cards with mono strips, an accent-gradient bar chart, an agent column with mono who·time labels and thin tool rows, and the bottom tab strip. It does read as Raycast/Warp/Zed, not v1. Three things keep it from a 5: the glass toolbar's see-through (a mockup-only effect done crudely), the stack of section cards, and the old-style matplotlib figure. |

**Average: 46 / 12 = 3.83.** Without the new dimension it is 42 / 11 = 3.82.

## Annotated screenshots

The annotated copies are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-design/annotated/`:

| File | Shows |
|---|---|
| `a01-toolbar-bleed-dark.png` | DES-r3-01: describe-frame numbers readable through the toolbar, behind "saved", "1 stale", Interrupt |
| `a01b-toolbar-bleed-light-1024.png` | DES-r3-01 in light at 1024: "Load and check 1 cell" behind the breadcrumb |
| `a02-gutter-misaligned.png` | DES-r3-02: the Regions header is cell 4, but its "4" sits beside the SQL card; "5" sits under the run button |
| `a03-outline-titles-lost.png` | DES-r3-03: "Q3 churn review" shows as "Q..", and "Outputs and checks" has no title at all |
| `a04-section-cards.png` | DES-r3-04: an `##` header is an empty card with the same weight as a cell |
| `a05-1024-truncation-wrap.png` | DES-r3-05 "Q3 churn \|" and DES-r3-06 "Run log" wrapping at 1024 |

All raw screenshots (about 240) are in `…/qa/r5-design/shots/`, named `<width>-<theme>-<nn>-<surface>.png`. Key ones:
- **Overview:** `01-top`, `02-grid`, `03-sql-bar`, `04-heat-mpl`, `06-gallery`, `07-error-stale`
- **Plan:** `08-ghost` and `08b-ghost-crop` (plan ghost), `09-agent` and `09b-plan-card` (plan card)
- **Sections:** `10-collapsed`, `11-section-menu`, `12-template-picker`, `12a-addbar`
- **Flyouts:** `13-fly-{files,outline,activity,runlog,usage}`
- **Bottom tabs:** `14-tab-{runlog,context,usage,files}`
- **Other surfaces:** `15-palette`, `16-settings`, `17-model-menu`, `18-lightbox`, `19-ipynb`
- **Flow shots (1440 only):**
  - `1440-dark-20-plan-selected*` and `1440-dark-21*-plan-accepted*`
  - `1440-{dark,light}-22-plan-sections-error`
  - `1440-dark-23-moved`, `1440-{dark,light}-24-deleted-toast`, `1440-dark-25-restart-dialog`
  - `1440-{dark,light}-26-empty-template-strip`, `1440-{dark,light}-27-template-inserted`, `1440-dark-28-outline-blank`
- **Contact sheets:** `sheet-*.png`

## Prioritised fix list

"Must" means it is needed to pass the bar. "Should" means fix it before calling the redesign done. "Nice" is headroom.

### Must

**DES-r3-01 · The glass toolbar shows the content under it (polish, dark/light, direction).**
- **Problem.** `.nb-toolbar` uses `color-mix(in srgb, var(--ek-bg) 85%, transparent)` with `blur(8px)` (`app/src/theme/notebook.css:7`). Mono numbers, headings and code stay legible behind "proj / churn_review.py", the state pills and the buttons. It is worst over grids and describe frames, and in light.
- **Fix:**
  - Raise the mix to 92–94 %, and use `backdrop-filter: blur(16px) saturate(140%)`.
  - Optionally add a short fade under the bar: `mask-image` on `.nb-scroll` content, or a `::after` gradient from `--ek-bg` to transparent, 12 px high.
  - The aim is a hint of motion behind the bar, with no readable text.
- **Shots:** `a01-*`, `1440-dark-08-ghost`, `1024-light-08-ghost`.

**DES-r3-02 · The gutter numbers are off by one slot (spacing).**
- **Problem.** `.cell-gutter` has `padding-top: 34px` (`notebook.css:28`). The run button is `visibility: hidden` on markdown cells (`.run-btn:disabled`), so it still takes 26 px. A section header's number therefore lands about 64 px down, below its 46 px bar and next to the following card. Each code cell then seems to carry two numbers.
- **Fix:**
  - Use `.run-btn:disabled { display: none; }`.
  - Add `.cell.section-head .cell-gutter { padding-top: 0; height: 46px; justify-content: center; }`. Alternatively, drop numbers on section headers and keep them for code cells only.
  - Code cells could also centre the number on the 32 px header strip rather than under the button.
- **Shots:** `a02-*`, `1440-dark-01-top`, `1440-dark-10-collapsed` (the "4" floats in the gap under a collapsed header).

**DES-r3-03 · The Outline loses section titles (states, polish).**
- **Problem.** `.outline-row` is `grid-template-columns: 10px minmax(0, 1fr) auto auto` (`app/src/theme/panels.css:173`). The full mono summary (`1 error · 1 stale · 8 ok · 1 not run`) is `auto` and wins, so the title column collapses:
  - the `#` title shows as "Q..";
  - "Outputs and checks" disappears completely.
- **Why it matters.** An outline whose only job is titles can't hide them.
- **Fix:**
  - Use `grid-template-columns: 10px minmax(10ch, 1fr) auto`.
  - In `components/shell/Outline.tsx:33`, render a compact summary: the worst state and its count, such as "1 err" or "1 stale", or plain "3 ok". Keep the full text in the row's `title`, as now.
- **Shots:** `a03-*`, `1440-*-13-fly-outline`, `1024-*-13-fly-outline`.

**DES-r3-04 · Section headers are cards, not structure (hierarchy, direction).**
- **Problem.** Every heading cell renders as a full `.cell-main` card with a raised gradient (`notebook.css:196–203`). The notebook therefore reads as a flat stack of same-weight boxes, as in v1, rather than an outline with content under it. `###` differs from `##` only by 2.5 px of font. The `#` card holds the intro body and looks like the mockup's "Churn study" card, which is right.
- **Fix:**
  - Keep the card for level 1.
  - Render levels 2 and 3 as **borderless section rows**:
    - no card background or border, just a hairline `border-bottom: 1px solid var(--ek-border)` under the row;
    - the title at its size;
    - the summary in mono;
    - Run section and ⋯ shown on hover or selection, always shown when collapsed.
  - Tighten the gap from header to first cell (about 6 px) and widen the gap before the next header (about 28 px), so cells visibly belong to their header.
  - Give level 3 a 16 px indent, or a 2 px `--ek-border-strong` left rule that runs down its cells.
  - A selected header still gets the accent ring.
- **Shots:** `a04-*`, `1440-dark-01-top`, `1440-dark-06-gallery`.

### Should

**DES-r3-05 · Section titles truncate before their summary.** `.section-title` can shrink to 0, but `.section-sum` is `flex: none` (`notebook.css:206, 210`). At 1024 the `#` title reads "Q3 churn \|". Fix:
- Use `.section-title { flex: 0 1 auto; min-width: 8ch }` and `.section-sum { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis }`.
- In the existing `.nb-scroll` container query, show the compact summary below about 700 px.

Shot: `a05-*`, `1024-*-01-top`.

**DES-r3-06 · Wrapping at 1024.**
- The bottom tab "Run log" breaks over two lines. Add `white-space: nowrap` to `.tab` (`app/src/theme/layout.css:128`).
- The shortcut hint row under the add bar also wraps to two lines. Hide it below a container width of about 700 px.
- In the 360 px agent column, the turn footer wraps "$0.00 / estimated".

Shot: `a05-*`, `1024-dark-09-agent`.

**DES-r3-07 · Matplotlib figures are still the v1 style.** This is the outstanding backend ask in `docs/v1/reports/redesign-ui.md` and DES-r2-09.
- The title is mid-grey at normal weight, and the axis text is dim grey in a non-Geist sans.
- Next to the vega chart in the same notebook it looks like a pasted image.
- **Fix** (in `kernel_ext/ext.py` style):
  - `axes.titleweight: 600`, `axes.titlesize: 12`;
  - title and label colour at the muted-text token (#a3a6b4 dark, #5f6270 light), with a tick label size of 9;
  - `font.family` set to a bundled Geist TTF if present, otherwise `DejaVu Sans`, at a smaller size so it reads as UI text.

Shot: `1440-dark-c-mpl`, `1440-light-05-mpl`.

**DES-r3-08 · One concept, three words.**
- The cell strip and toolbar say "never run", while section summaries and the Outline say "not run" (`app/src/lib/sections.ts:97`). Pick one; "not run" is shorter.
- The toolbar pill reads "2 error" (`components/notebook/NotebookPane.tsx:191`). Pluralise it: "2 errors".

**DES-r3-09 · In dark, the floating flyout has no edge.**
- **Problem.** `.flyout.floating` (`layout.css:95`) uses `--ek-surface` with a 1 px `--ek-border` (#1e2029) and a shadow that can't show on #0a0b0e. The notebook appears cut off rather than covered. In light it reads fine.
- **Fix:** use `--ek-surface-2`/raised for the floating flyout background, `border-right-color: var(--ek-border-strong)`, and an inner 1 px highlight (`box-shadow: inset -1px 0 0 rgba(255,255,255,.04), var(--ek-shadow-pop)`).
- **Shot:** `1440-dark-13-fly-*`.

**DES-r3-10 · The chat opens at the oldest turn after a reload.**
- **Problem.** The pending plan card is half below the fold at every viewport (`*-01-top`). `ChatPanel.tsx:321` only sticks to the bottom when already near it, so a restored thread starts with `scrollTop` at 0.
- **Fix:** scroll to the bottom once when a thread's history first renders, and whenever the thread changes.

**DES-r3-11 · Template descriptions show raw backticks.** The picker and the empty-notebook strip print "`df`" literally. Render inline code there (the same `code` style as markdown), or strip the backticks.

### Nice

- **DES-r3-12.** A violet-to-cyan sequential ramp built from tokens would put the heatmap in the Night-shift family. Viridis is allowed by the brief and is fine for accuracy.
- **DES-r3-13.** Per-turn footer:
  - show the model as plain mono text, not a chip, and hide it when it matches the header model;
  - make "context" a ghost icon button rather than an underlined link.

  This removes one line per turn.
- **DES-r3-14.** Number grouping in `describe()` frames is still per value: "104,800" in one column, "3399" and "4800" in the next. This is a carry-over from DES-r2-04. Group by column dtype, not by value.
- **DES-r3-15.** The agent header truncates the thread title to "What do…" with a dangling "·". The Usage flyout's cost column truncates to "es…".
- **DES-r3-16.** The bar-chart sparkline in grid headers draws as a barcode when there are only five values (`by_region`). Hide it below about 8 distinct values.

## Carried over from round 2
- **Fixed:**
  - DES-r2-02: the flyout is 300 px at 1024, modal with a scrim.
  - DES-r2-03: Escape closed every flyout at 1440, 1280 and 1024 in both themes.
  - DES-r2-08: the usage chart title is "tokens by day".
- **Not fixed:** DES-r2-04, now DES-r3-14, and DES-r2-09, now DES-r3-07.
- **Not re-checked:** DES-r2-01 (small-select chevron).

## What works well
- **The direction is clearly met at shell level.** The top bar with notebook tabs, the ⌘K field, and the mono "● kernel idle · model · $ today" status all match. So do the icon rail with five flyouts plus Settings, the accent Run all, and the bottom tab strip. Side by side with `night-shift.png` it is the same product.
- **Cell cards.** The mono strip (kind tag, id, state dot, duration, actor), radius 12, the selection ring plus halo, and the 3 px state rail all look current and stay readable.
- **The plan card and ghost are the best new surfaces.** Each section is a checkbox row with purpose text and ghost code. After accepting, rows are green-tinted with "accepted", "skipped" or "edited". The status reads "2 of 3 sections accepted", and the cell that errored is cited with an amber `!run` chip and "1 invalid". The dashed ghost in the notebook mirrors the card exactly.
- **The template picker and empty-notebook strip.** Calm tiles with a title, one-line purpose and a mono cell count. This is the right density and the right voice.
- **Section headers carry useful state.** The mono summary with a worst-state dot, "2 cells hidden" when collapsed, and a menu with "Delete section · undoable". The "Section deleted · 2 cells · Undo" toast works.
- **The light theme is the same design by day,** as the brief asks.
- **The bar chart is now the mockup's chart.**

## Smallest set of changes that would pass
1. **DES-r3-01** (toolbar opacity and blur, one rule). Polish goes from 3 to 4.
2. **DES-r3-02 and DES-r3-06** (gutter alignment; `nowrap` on tabs and the hint row). Spacing goes from 3 to 4.
3. **DES-r3-03 and DES-r3-04** (Outline grid and compact summary; borderless level-2 and level-3 section rows with grouping). Hierarchy goes from 3 to 4.

That makes 49 / 12 = **4.08**, with every dimension at 4 or above, including the direction at 4. DES-r3-04 and DES-r3-07 are also what would take the direction score towards 5.
