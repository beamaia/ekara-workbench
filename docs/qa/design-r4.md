# Design evaluation, round 4: Night shift after the design-r3 fixes

**Verdict: PASS.**
- **Average:** 4.25 (51/12). In round 3 it was 3.83.
- **Lowest dimension:** 4. Nine dimensions score 4, and none is below 4.
- **"Matches the chosen direction / feels modern and current":** 5. In round 3 it was 4.
- **Fixes:** all eleven DES-r3 fixes (01–11) are in. No new finding is must or should.

**What was evaluated**
- **Build.** `/home/user/ekara-workbench` at HEAD 6d4aae3 (`sections-and-plans`). The real core ran on port 8774 with the mock provider. It was started with `env -u MATPLOTLIBRC`, so the container's own matplotlibrc did not override the app's style.
- **Seed.** A fresh copy of the round-3 project: the same churn notebook with `#`, `##` and `###` sections, the same 4,800-row `orders.csv`, and `legacy.ipynb`.
- **Same steps as round 3:**
  - Run all, which stops at the error cell. One stale cell.
  - One proposal accepted with Accept & run, giving a cited answer.
  - A pending plan, then the partial-accept flow: Summarise left out, Explore edited so it fails, Accept 2 of 3 & run.
  - Move a section, delete a section and Undo, collapse, the template picker and the empty-notebook strip, every flyout and bottom tab, palette, settings, model menu, lightbox, and the read-only `.ipynb`.
- **Viewports and themes.** 1440×900 and 1280×800 at 2×, and 1024×768 at 1×, each in dark and light.
- **Screenshots** are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r6-design/shots/`. They use round 3's names, `<w>-<theme>-<nn>-<surface>.png`, plus `sheet-*.png` contact sheets and `crop-toolbar-{dark,light}.png`.

## Scorecard

| # | Dimension | r3 | **r4** | Reason |
|---|---|---|---|---|
| 1 | Visual hierarchy | 3 | **4** | Sections now read as structure. Level 1 is the title card. Levels 2 and 3 are borderless rows with a hairline, 16 px of space above, and the accent ring when selected. Level 3 is indented, with a left rule down its cells (`1440-dark-06-gallery`). The stack-of-boxes look is gone. |
| 2 | Typography | 4 | **4** | Geist and Geist Mono are used throughout. Matplotlib now uses the bundled Geist, with a 12/600 title and 10/9 labels, so it sits next to Vega without looking pasted in (`1440-dark-c-mpl`). |
| 3 | Spacing & alignment | 3 | **4** | Gutter numbers line up with their section rows and cells (`1440-dark-01-top`). Nothing wraps at 1024: "Run log" stays on one line, the key-hint row is hidden, and the turn footer keeps "$0.00 est." whole (`1024-dark-01-top`). One small gap is left (DES-r4-01). |
| 4 | Density | 4 | **4** | As dense as the mockup. The per-turn footer (tokens, model chip, "context" link) is still the busiest spot. |
| 5 | Colour | 4 | **4** | The tokens are unchanged and correct. The viridis heatmap is still the one off-palette surface, which the brief allows. |
| 6 | Dark / light | 4 | **4** | The floating flyout now has an edge in dark: a raised background, strong border and inner highlight (`1440-dark-13-fly-*`). Light is still the same design by day. A faint ghost remains under the light toolbar when viewed at 2× (DES-r4-02). |
| 7 | Data viz | 4 | **4** | The accent-ramp bars match the mockup. Matplotlib now matches the Night-shift type. The heatmap is still viridis. |
| 8 | Consistency | 4 | **4** | "not run" is used everywhere, and counts are pluralised ("2 errors"). The templates render `df` as inline code. Number grouping is still decided per value in `describe()` frames (DES-r3-14). |
| 9 | States | 4 | **5** | The Outline shows every title, with a compact "1 err" or "3 ok" (`1440-*-13-fly-outline`, `1024-*-13-fly-outline`). The plan card now reads "accepted · error". The failed run is shown as a neutral "↗ run … · error" chip with a "1 failed-run reference" footer rather than "invalid". Other states are clear too: "2 cells hidden" when collapsed, the Undo toast, read-only, and stop-on-error. |
| 10 | Polish | 3 | **4** | The toolbar no longer shows the content under it at normal viewing (`crop-toolbar-dark.png`). Section titles keep their room, so "Q3 churn review" is whole at 1024. The chat opens at the newest turn, with the pending plan in view. |
| 11 | Trust legibility | 5 | **5** | Citation chips are unchanged. "edited proposal" and "agent-written" tags are shown, and the failed-run reference is honest without reading as a fault. |
| 12 | **Matches the chosen direction / feels modern** | 4 | **5** | Round 3 named three things that kept this from a 5: the crude glass toolbar, the boxy section cards, and the v1 matplotlib figure. All three are fixed. Side by side with `night-shift.png`, the shell, the cards, the chat and the plan surfaces are the same product, and nothing reads as v1. |

**Average: 51 / 12 = 4.25.**

## DES-r3 status

| Item | Status | Evidence |
|---|---|---|
| DES-r3-01 (must) the toolbar shows content through it | **Fixed** | Mixed at 96 % with `blur(16px) saturate(140%)` and a fade underneath. At 1× nothing behind it is readable. At 2× a very faint ghost is still visible, mostly in light (DES-r4-02, nice). `crop-toolbar-{dark,light}.png`, `1440-*-08-ghost` |
| DES-r3-02 (must) gutter off by one slot | **Fixed** | Header numbers sit on their rows, and markdown cells have no phantom button slot. `1440-dark-01-top`, `1440-dark-03-sql-bar`, `1440-dark-10-collapsed` |
| DES-r3-03 (must) the Outline loses titles | **Fixed** | "Q3 churn review · 1 err" and "Outputs and checks · 1 err" both show in full. `1440-dark-13-fly-outline`, `1024-light-13-fly-outline` |
| DES-r3-04 (must) section headers are cards | **Fixed** | Level 1 is a card; levels 2 and 3 are rows with a hairline; level 3 is indented with a rule. Run and the menu show on hover, selection or focus. `1440-dark-01-top`, `1440-dark-06-gallery` |
| DES-r3-05 the title truncates before its summary | **Fixed** | At 1024, "Q3 churn review · 1 err". `1024-dark-01-top` |
| DES-r3-06 wrapping at 1024 | **Fixed** | Tabs are nowrap, and the hint row is hidden below 700 px. `1024-*-01-top`, `1024-dark-09-agent` |
| DES-r3-07 matplotlib in the v1 style | **Fixed** | Geist, 12/600 title, 10/9 labels, theme ink. `1440-{dark,light}-c-mpl`, `*-05-mpl` |
| DES-r3-08 three words for one concept | **Fixed** | "not run" in the toolbar, cell strip, sections and Outline, and "2 errors". `1440-dark-21-plan-accepted` |
| DES-r3-09 the dark flyout has no edge | **Fixed** | `1440-dark-13-fly-*` |
| DES-r3-10 the chat opens at the oldest turn | **Fixed** | Every `*-01-top` opens at the newest turn, with the plan card in view. |
| DES-r3-11 raw backticks | **Fixed** | `df` and `model` render as code. `1440-*-12-template-picker`, `1440-light-26-empty-template-strip` |
| DES-r3-12 (nice) heatmap ramp | Not fixed | Deferred, and the brief allows viridis. |
| DES-r3-13 (nice) per-turn footer | Not fixed | Deferred. |
| DES-r3-14 (nice) number grouping per value | Not fixed | Deferred. "104,800" still sits next to "3399" in the describe frame. |
| DES-r3-15 (nice) truncation | Partly fixed | Usage now shows "120 · $0.00 · est." whole. The agent header still reads "What do… ·". |
| DES-r3-16 (nice) barcode sparkline | Not fixed | Deferred. The `by_region` headers still show thin barcodes. |

## New findings (all nice)

- **DES-r4-01 · Short section titles leave a gap before their summary.** "Explore" is followed by about 30 px before "● 1 error", because `.section-title { min-width: 8ch }` is wider than the word itself. Seen in `1440-*-22-plan-sections-error`.
  - **Fix:** apply the floor only when the title has to shrink. Either use `min-width: min(8ch, max-content)`, or keep `min-width: 0` and give the summary a larger `flex-shrink`.
- **DES-r4-02 · A faint ghost remains under the toolbar in light at 2×.** You can just make out "Load and check" behind the breadcrumb (`crop-toolbar-light.png`). It can't be read at 1× and doesn't block anything.
  - **Fix, optional:** use 98 % in the light theme only.

## Release verdict

**PASS.** The average is 4.25, every dimension is at 4 or above, and the direction scores 5. The open items are deferred niceties (DES-r3-12 to 16) plus the two cosmetic notes above. None affects the bar.
