# Design evaluation, round 2 (v1 release candidate)

Evaluator: design (aesthetics and visual professionalism). Build: `v1-app` at a262422, which includes the UI round 5 (`590bfa3`) and backend round 5 (`762aebc`).

**Method.** Same as round 1 (`docs/qa/design-r1.md`):
- Same seed notebook and data, on a fresh project under `…/scratchpad/design-r2/proj`.
- Port 8780. The server was started with `env -u MATPLOTLIBRC`, which I checked in `/proc/<pid>/environ`, so the new matplotlib style is active.
- Surfaces: every surface at 1440×900 and 1280×800 (deviceScaleFactor 2) and 1024×768, in light and dark.
- Agent turns from the mock provider: one accepted and cited, one left pending.
- Then the chart-render error, kernel death, the Move dialog, and an empty project.
- Both servers (PIDs 21693/21696 and 26102/26105) were stopped by PID.

**Shots.** `SHOTS = /tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/design-r2/shots/` (260 files, named as in round 1).

## Scorecard

| # | Dimension | r1 | r2 | Why (r2) |
|---|---|---|---|---|
| 1 | Visual hierarchy | 3 | **4** | The notebook is the hero at every width: about 680 px at 1024, where it was 340. The chat now gets most of the right column, and the inspector is a single 32 px filter row over a 240 px panel. |
| 2 | Typography | 4 | **4** | Inter and JetBrains Mono are now bundled, tabular figures are where they belong, and error titles are sans. The grid is still all-mono (a choice I accepted), and the matplotlib title reads faint. |
| 3 | Spacing & alignment | 4 | **4** | The footer, gallery, file header and composer wraps are fixed. New small misses: the small select's chevron overlaps its text, and the 1024 files overlay is too narrow for its content. |
| 4 | Density | 3 | **4** | Profile drawer as 3×3 stat tiles in 480 px. One-line "No reviewer configured". One CSV action. The tokens chart instead of 14 empty bars. The context-tab note is still verbose. |
| 5 | Colour | 4 | **4** | Selection is one accent-soft language. The error toast and the dead pill are calm. Rails match the pills. Still heavy: dark error cards (`error-soft` blocks) where two render in a row. |
| 6 | Dark theme quality | 4 | **4** | The white matplotlib slab is gone (transparent, theme-neutral ink), as is the coral toast. One leftover: the disabled send button stays bright teal in dark. |
| 7 | Data visualisation | 3 | **4** | Horizontal band labels, bars sorted by value, a dashed y grid, rounded bars, heatmap tile gaps, styled matplotlib, and a histogram with median and range. The describe frame formats numbers inconsistently within a column (DES-r2-04). |
| 8 | Consistency | 3 | **4** | One "selected" style, custom selects everywhere, one state-rail system, "py" everywhere, unified time formats. Two regressions in the new pieces: the `.select.sm` padding and the grouping rule. |
| 9 | States | 4 | **5** | Every state is designed and calm: never run, stale, running (pulsing blue rail), error, interrupted, chart-render error, kernel died (one signal), empty project, empty chat, inline validation in Move. |
| 10 | Polish | 3 | **4** | The zoom bar, gallery, path shortening, raw codes and clipped pills are fixed. Left: the small-select overlap, Esc not closing the files overlay, `Cell In[8]` not rewritten, and the disabled send button. |
| 11 | Trust legibility | 4 | **5** | The proposal card leads with title, code and actions. Citation chip and run drawer both read "11f2f154". Tool rows are summaries ("1 python cell"). "agent-written" and actor avatars are consistent. The trust objects now read without noise. |

**Average: 3.55 → 4.18** (46 / 11). No dimension is below 4.

## Verdict: **PASS** against the release bar (needs an average ≥ 4.0 and no dimension below 3)

Ekara now holds up next to Linear, Observable and Hex on the surfaces that matter for v1:
- **Notebook:** calm cell chrome and coherent state rails.
- **Data:** grid, charts, profiles and lightbox share one language.
- **Trust:** proposal, citation and run drawer.

The remaining findings are polish. None is a release blocker. I recommend fixing DES-r2-01 to -04 before tagging: each is a few lines, and they are the only visible rough edges left.

## Round-1 findings

**Totals:** 22 fixed, 4 partly fixed, 2 not fixed (one deferred, one rejected; I accept both). Shots are r2 unless noted.

| ID | Status | Evidence / note |
|---|---|---|
| DES-r1-01 · must | **fixed** | The notebook is about 680 px at 1024 (`1024-light-01-overview.png`) and 690 px at 1280 (`1280-dark-01-overview.png`). No pill is cut, and the files column starts closed at 1024. The overlay itself is too narrow: new DES-r2-02 and -03. |
| DES-r1-02 · must | **fixed** | The filter row is one line with "Show ▾", and the inspector is 240 px. The chat gets most of the column (`1440-light-01-overview.png`, `1440-dark-08-chat-column.png`). |
| DES-r1-03 · must | **fixed** | Bars sorted by value, horizontal labels, dashed y grid, no domain lines or ticks, rounded ends (`1440-light-c-bar.png`). The heatmap has horizontal month labels and tile gaps (`1440-dark-c-heatmap.png`). |
| DES-r1-04 · must | **fixed** | Transparent figures, mid-grey ink, no top or right spines, the app blue, Inter. They sit on the cell in both themes (`1440-dark-c-matplotlib.png`, `1440-light-c-matplotlib.png`). A small follow-up on the title weight is in DES-r2-09. |
| DES-r1-05 · must | **partly** | Every select uses the custom chevron (`1440-dark-12-settings.png`, "by folder"). On `.select.sm` the chevron overlaps the text ("14 days", `1440-light-10b-usage-max.png`): DES-r2-01. |
| DES-r1-06 · must | **fixed** | Chips are accent-soft with a tinted border, and segments use the same ring (`1440-light-01-overview.png`). |
| DES-r1-07 · must | **fixed** | One 3 px rail in the state colour: error (`1440-light-c-error.png`), stale (`1440-dark-c-stale.png`), running (`1440-dark-04-running.png`), dead (`1440-light-c-kernel-died.png`). Selection is the tinted border and the accent gutter number. A selected error cell keeps its red rail (`1440-light-c-error-traceback.png`). |
| DES-r1-08 · must | **fixed** | Toasts are surface cards (`1440-dark-15-toast.png`). The dead pill is soft, with a ring and a square dot. |
| DES-r1-09 · must | **fixed** | "No reviewer configured" is one faint line. Code renders as code, the tag is "py", the explainer is gone, and "show in notebook" is an icon (`1440-light-17-proposal-pending.png`, `1440-dark-c-proposal-card.png`). |
| DES-r1-10 · should | **fixed** | 480 px drawer, 3×3 tiles, 4-sig-fig values, a histogram with a median tick and range (`1440-light-06-profile-drawer-numeric.png`). Top values use 8 px spark bars (`1440-dark-06b-profile-drawer-categorical.png`). |
| DES-r1-11 · should | **fixed** | Tabular figures in KPIs, tokens and durations. "Chart failed to render" and "Kernel died" are sans 650 (`1440-dark-20-kernel-died.png`). |
| DES-r1-12 · should | **fixed** | Kernel death is announced once, in the title-bar kernel status (red). There is no banner, no toolbar pill and no toast while the cell is visible, and the card is one line plus a hint (`1440-dark-20-kernel-died.png`). |
| DES-r1-13 · should | **fixed** | Tiles fill the row flush. "Show all 18" is a `btn sm` with a chevron, aligned to the grid (`1440-light-c-gallery.png`). |
| DES-r1-14 · should | **fixed** | `[Fit \| 1:1] − 502% +`. The title reads "Image 3 of 18" with "160 × 160 px" (`1440-dark-07-lightbox-gallery.png`). |
| DES-r1-15 · should | **fixed** | The footer is a 2-row grid with "context" always top right. Tool rows read "1 python cell". The superseded mock text stays, which is right: it is the model's text. |
| DES-r1-16 · should | **fixed** | The hints give way to the estimate while typing. One line at 1024 (`1024-dark-16-mention.png`). |
| DES-r1-17 · should | **fixed** | The path is one line with a start ellipsis. Two buttons plus "…" (`1440-light-11c-file-preview-csv.png`). |
| DES-r1-18 · should | **fixed** | "Tokens by day" when spend is $0, one CSV button, and an "in · cache · out" sub-label (`1440-light-10b-usage-max.png`). The title casing is in DES-r2-08. |
| DES-r1-19 · should | **partly** | The empty project is designed: tile, heading, copy, primary action. Empty filters are hidden, and the chat says "Create a notebook to start asking about your data." (`1440-light-00-empty-project.png`, `1024-dark-00-empty-project.png`). "Import a .ipynb…" is deferred until a core RPC exists; I accept that, since a button with no backend would be worse. |
| DES-r1-20 · should | **fixed** | The Move dialog validates as you type, with a red hint and a disabled primary button (`1440-dark-22-move-dialog.png`). No raw codes in toasts. |
| DES-r1-21 · should | **partly** | `cell:5` and `site-packages/` tags work in stderr and tracebacks (`1440-light-01-overview.png`, `1440-light-c-error-traceback.png`). `Cell In[8], line 1` is **not** rewritten in the traceback: DES-r2-05. |
| DES-r1-22 · should | **partly** | Times are unified: `HH:mm` in lists, `2026-12-30 01:30:27` in the run drawer. Number grouping is inconsistent inside summary frames (`102,400` next to `100001` in the same column): DES-r2-04. |
| DES-r1-23 · should | **fixed** | `web/fonts/` ships the woff2 files and the OFL texts. 23 `@font-face` rules are in the built CSS. |
| DES-r1-24 · nice | **fixed** | "Run 11f2f154". The full id is in a "Run id" row with a copy button (`1440-light-09-run-drawer.png`). |
| DES-r1-25 · nice | **fixed** | Run-log cell runs use the `code` glyph (`1440-light-10c-runlog-max.png`). |
| DES-r1-26 · nice | **fixed** | "13% null". No sparklines in summary frames (`1440-light-09-run-drawer.png`). |
| DES-r1-27 · nice | **not fixed (deferred)** | See the next section. |
| DES-r1-28 · nice | **not fixed (rejected)** | See the next section. |

## Deferred and rejected items: are the reasons acceptable?

**DES-r1-27 (hanging indent on wrapped code), deferred to v1.1: accepted.**
- A `text-indent` hack on `.cm-line` is known to throw off CodeMirror's cursor and selection placement on wrapped lines. Trading correct editing for a cosmetic indent would be the wrong trade.
- Wrapped lines are rare at the widths the notebook now gets.
- For v1.1: a wrap-indent decoration (a measured `padding-left` per line via a `ViewPlugin`), not CSS.

**DES-r1-28 (sans for string cells in the grid), rejected: accepted.**
- My own round-1 text called mono-everywhere defensible.
- With tabular figures and right-aligned numerics, the grid reads cleanly, and mono keeps it of a piece with the code cells and the describe frames.
- Revisit only if testers report reading fatigue on wide text columns.

**DES-r1-19's "Import a .ipynb…", deferred: accepted.** It depends on a core RPC (backend ask 2), and a dead button would be worse than none.

## New findings

Severity as in round 1. **There are no new `must` findings.**

**DES-r2-01 · should · Small selects, both themes**
Shot: `SHOTS/1440-light-10b-usage-max.png` (the "14 days" select).
- **Problem.** The chevron sits on top of the "s".
- **Cause.** `app/src/theme/base.css` line 94, `.input.sm, .select.sm { … padding: 0 6px; }`, comes after line 78, `.select.sm { padding-right: 24px; }`, so it resets the right padding.
- **Fix.** Split the rule: `.input.sm { height: 24px; font-size: var(--ek-fs-sm); padding: 0 6px; }` and `.select.sm { height: 24px; font-size: var(--ek-fs-sm); padding: 0 24px 0 6px; }`. Or move line 78 below line 94.
- **Expected.** At least 6 px between the text and the chevron.

**DES-r2-02 · should · Files overlay below 1180 px, both themes**
Shot: `SHOTS/1024-light-11e-left-overlay.png`.
- **Problem.** The overlay opens at the docked default `clamp(200px, 18vw, 260px)`, which is 200 px at 1024. The content is clipped: "Scratc", the "ext" chip cut off, "outpu…", "creat…", "region_summary…", and the chevron over "by folder".
- **Why it can be wider.** It floats over the notebook, so it doesn't need to be narrow.
- **Fix.** Give it its own width when it is an overlay: `width: min(300px, 85vw)`, with `box-shadow: var(--ek-shadow-pop)` and `border-right: 1px solid var(--ek-border)`. Keep the docked clamp for the docked state.
- **Expected.** The files row, chips and select fit without clipping.

**DES-r2-03 · should · The files overlay ignores Escape (keyboard and accessibility)**
Shot: `SHOTS/1024-light-11f-after-esc.png`.
- **Problem.** With the overlay open, Escape leaves it open. Only a click on the scrim closes it. Every other overlay in the app (drawers, dialogs, palette, lightbox, menus) closes on Escape.
- **Fix.** While the overlay is open, add a `keydown` listener that closes it on `Escape` and returns focus to the title-bar toggle. Add `role="dialog"` and `aria-modal="true"` to the overlay container, or `inert` on the content behind it.

**DES-r2-04 · should · Number grouping in summary frames, both themes**
Shots: `SHOTS/1440-light-09-run-drawer.png`, `SHOTS/1440-dark-04-running.png` (`orders.describe()`).
- **Problem.** In the `order_id` column, mean, 25%, 50% and 75% read `102,400`, `101,200`, `102,400`, `103,600` (grouped, 4 significant figures), while min and max read `100001` and `104800` (raw). The same mixing happens in `customer_id` (`2707` vs `401.4`). The rule is applied per value, not per column.
- **Fix in `formatGridValue`.** Decide the format once per column:
  - For a summary frame (string index), format every numeric cell in the column with `formatStat` (4 significant figures, grouping at ≥ 10,000), including integral values. So min reads `100,001` and max `104,800`.
  - For regular frames, keep the `*_id` exemption for the whole column, and never mix grouped and raw values in one column.
- **Expected.** Each column reads with one convention.

**DES-r2-05 · nice · `Cell In[N]` in tracebacks**
Shot: `SHOTS/1440-light-c-error-traceback.png`.
- **Problem.** The traceback still shows `Cell In[8], line 1`. The `site-packages/` and `cell:N` rewrites work, so the `SCRATCH` pattern in `app/src/lib/ansi.ts` most likely misses because IPython colours "Cell" and "In[8], line 1" as separate ANSI spans.
- **Fix.** Apply the rewrite to the ANSI-stripped text and map it back onto the spans, or let the pattern skip escape codes: `Cell(?:\x1b\[[\d;]*m)*\s+(?:\x1b\[[\d;]*m)*In\[\d+\], line (\d+)`.
- **Expected.** "cell cerr001, line 1".

**DES-r2-06 · nice · Disabled send button in dark**
Shot: `SHOTS/1024-dark-00-empty-project.png`.
- **Problem.** With no notebook ("Open a notebook to chat"), the send button is still a saturated teal square. In dark, `opacity: 0.5` on `#4cc3b6` still reads as enabled.
- **Fix.** `.send-btn:disabled { background: var(--ek-surface-3); border-color: transparent; color: var(--ek-text-faint); opacity: 1; }`.

**DES-r2-07 · nice · Context-tab note, both themes**
Shot: `SHOTS/1440-light-10-tab-context.png`.
- **Problem.** At the new 240 px panel height, the 4-line "Block token counts are estimates…" note leaves room for only two blocks.
- **Fix.** Collapse the note into an `icon-btn sm` ⓘ next to "1.3k tokens in 7 blocks", with the text in a popover or `title`. Or show it once and remember that it was dismissed.

**DES-r2-08 · nice · Usage chart title casing**
Shot: `SHOTS/1440-light-10b-usage-max.png`.
- **Problem.** "TOKENS BY DAY (NO SPEND: LOCAL OR FREE MODELS)" sets a sentence in the uppercase card-label style.
- **Fix.** Keep the label as "TOKENS BY DAY". Put "No spend: local or free models." under the chart as `.hint` (sentence case, `--ek-text-faint`), where "no spend in this range" used to sit.

**DES-r2-09 · nice · matplotlib title weight (backend)**
Shots: `SHOTS/1440-light-c-matplotlib.png`, `SHOTS/1440-dark-c-matplotlib.png`.
- **Problem.** The title uses the same mid-grey ink as the tick labels, so it reads washed out next to the Vega chart titles, which are in `--ek-text`.
- **Why weight, not colour.** The ink has to stay theme-neutral, so the fix is size and weight.
- **Fix.** `axes.titlesize: 12`, `axes.titleweight: 700`, `axes.titlepad: 8`.

## If the bar had failed

Not needed: the build passes. If the team wants headroom before tagging, these are the four cheapest changes. Each is a few lines and removes the last visible rough edges in consistency and polish:
- DES-r2-01: a CSS rule order.
- DES-r2-02 and -03: overlay width, plus an Escape handler.
- DES-r2-04: a per-column number format.

## Other observations (not design)

On the second `ekara serve --port 8780`, a few seconds after the first server stopped, the core quietly bound a random port (47449) and printed that URL. The likely cause is 8780 still being in TIME_WAIT.
- Tests and scripts that assume the requested port can then miss the server.
- Suggestion for the backend: either retry the requested port briefly, or say "port 8780 busy, using 47449" on stderr.
