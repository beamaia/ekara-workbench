# Redesign UI report: "Night shift"

Branch `redesign-night-shift`, from a7cf50c (the direction, mockup and token spec).
Brief: `docs/design/visual/README.md`, `night-shift.png` and `night-shift.html`.
The redesign is dark-first and dense, in the spirit of Raycast, Warp and Zed. Every feature, behaviour and test stays.

## Checks

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `npm test` (vitest) | 292 / 292, including contrast (AA for every text pair in both themes) and colours-only-in-tokens.css |
| Playwright, real core | 36 / 36. axe has zero violations in dark and light, and now also scans the rail flyouts (Activity, Run log, Usage) and the new Files bottom tab. Overlay isolation (CV-rc-01 ×10), undo, read-only `.ipynb`, import, layout at 1024 and the rest all pass. |
| `npm run build` | ok. Assets rebuilt into `core/src/ekara_core/web/`. Inter and JetBrains Mono are gone; Geist and Geist Mono are added. |
| `npm run licenses` | all allowed. `geist` (OFL-1.1, font files only) is recorded as a reviewed exception, replacing the two `@fontsource` packages. |

## Screenshots

**Location.** `/tmp/claude-0/s/185212676817/scratchpad/ui/night/final/`, named `<w>-<theme>-<nn>-<surface>.png`.
- **Viewports and themes.** 1440×900, 1280×800 and 1024×768, each in dark and light.
- **Seed.** The evaluator's `churn_review.py` seed, rebuilt, with a 4,800-row `orders.csv` and a `legacy.ipynb`. Two mock agent turns: one accepted and cited, one pending.

**Surfaces:**
- 00 empty project, 00b import dialog
- 01 overview, 02 grid, 03 SQL + bar
- `c-*` cell crops: markdown, bar, heatmap, matplotlib, gallery, error with traceback, proposal card, ghost
- 04 agent column
- 05 the rail flyouts: files, activity, run log, usage, and pinned (05b)
- 06 bottom tabs: run log, context, usage, files
- 07 profile drawer, 08 run drawer, 09 file preview, 10 lightbox
- 11 settings, 12 command palette, 13 model menu
- 14 move dialog, 14b error toast
- 15 kernel died, 16 undo toast, 17 read-only `.ipynb`

**Side by side.** `…/ui/night/compare-1440-dark.png` puts `night-shift.png` next to the same screen in the app.

## What changed, by surface

**Tokens (`app/src/theme/tokens.css`).**
- **Theme blocks.** Dark is `:root` (the default); light overrides under `[data-theme="light"]`. The variable names are unchanged, so every component picked up the new values.
- **Values.** They follow the brief's table: canvas #0a0b0e, panel #111217, raised #171920, line #1e2029, violet accent #8b7bff / #5b4ae0, and the ok, info, warn and error signals. Soft tints are the signal at about 13 % over the panel, stored as hex so the AA test can check them.
- **Contrast.** Muted text is #a3a6b4 and faint text #8c8fa0, so both pass AA. The mockup's #555968 is kept only as `--ek-decor`, for decoration.
- **New tokens:** ring, halo and tint for the selection and proposals; ok and running glows for the kernel dot; the top-bar gradient; the chat background; the bar fade; motion (`--ek-dur` 120 ms, `--ek-ease`); radius 7, 8 and 12.

**Theme default.**
- Dark is the default. "System" is now a stored choice, and it follows the OS as before; light is chosen explicitly. The pre-paint script in `index.html` applies the same rule.
- Every choice, including "system", is written to `ekara.theme`.

**Type.**
- Geist (UI) and Geist Mono (code, ids, numbers, timings, token counts, metadata) are bundled from the `geist` package as variable woff2, with `font-display: swap` and no CDN.
- Body is 13 px; mono metadata is 11.5 px; code is 12.5 px with a 1.65 line height. Markdown headings run 24, 18 and 15 px at −0.02em.

**Top bar (44 px).**
- From left: the "e" logo tile, the project name, and **notebook tabs** (one per open notebook).
  - The selected tab is raised.
  - Each tab has a close ×, a busy or dead dot, and an `ro` mark for `.ipynb`. Tabs persist per project.
  - "+" makes a new notebook (`new-notebook` lives here now).
- Then the **⌘K field** ("Search, run, ask…"), which opens the command palette.
- Then the mono status: the kernel dot with a soft glow, the model menu, and today's spend.
- Last: the compact theme switch and the agent-column toggle.

**Left icon rail (52 px) and flyouts.**
- Rail items: Notebooks & files, Activity, Run log, Usage, then Settings at the bottom.
- Each item opens a flyout that reuses today's panels:
  - Notebooks & files is the notebooks list and file activity.
  - Activity is the run log with every kind: runs, agent tool calls, file events and profiles.
  - Run log shows cell runs only.
  - Usage is the usage panel.
- Unpinned, a flyout floats beside the rail (300 px, 380 px for timelines and usage). It closes on Escape or a click outside, is on the overlay stack, and makes notebook shortcuts inert.
- Pinned (📌 in its header, remembered), it docks beside the notebook and can be resized.
- Below 1180 px it is always a modal panel with a scrim (focus trapped, Escape closes, focus returns to the rail button), as the files overlay was.

**Notebook.**
- **Toolbar.** Sticky and translucent (`color-mix` over the canvas with an 8 px backdrop blur), 40 px. It holds the breadcrumb "project / path · saved" (green), the state counts, Restart, Interrupt, and a primary **Run all** in the accent.
- **Column.** Centred, 920 px at most.
- **Cell cards.** Radius 12, panel colour, 1 px line. The header strip is mono: kind tag, id, state dot, duration, actor.
- **Markdown cells** are plain cards. Their strip floats over the top-right corner on hover or selection and never takes layout space.
- **Selection** is the brief's ring: 1 px accent at 50 % plus a 4 px halo at 8 %.
- **State rails** (DES-r1-07) are kept.
- **Gutter.** The run button and cell number sit outside the card, so the cards stay centred.

**Outputs.**
- **Grids** are mono with a darker header band, no vertical rules, and faint row lines.
- **Row-count strip, stderr, traceback, error and kernel-died cards** use the new surfaces, with the error card as a soft gradient.
- **Gallery** thumbnails use radius 8 and an accent hover ring.
- **Lightbox.** A gradient head and a glass nav, plus mono zoom and meta. Glass is used on these sticky controls only, never on content.

**Charts (`vegaConfig`).**
- Single-colour bars use the **accent ramp**: a linear gradient from the accent down to `--ek-chart-fade`, with 4 px corners.
- The categorical palette starts with the accent. Heatmaps keep the theme-aware ramp. Axis labels and legends are mono 11 px on the new grid colour.
- Everything is read from tokens at render time, as before.

**Agent column (400 px).**
- **Header.** "✦ Agent", the thread picker, and the **context meter as mono text** ("ctx 1% · ekara-mock").
- **Messages.** Mono "who · time" labels. The user's message is a raised bubble.
- **Tool calls** are thin mono rows with a 2 px left border.
- **Proposals** are tinted with the accent: a ring plus a top gradient. The in-notebook ghost stays dashed.
- **Citations** are mono green chips with a soft ring.
- **Composer** is a card at the foot with an accent focus ring.
- **Bottom tab strip:** Run log, Context, Usage, and **Files** (new: the file activity panel). The tabs are raised pills. The panel starts collapsed to the strip, as in the mockup, and a tab opens it.

**Other surfaces.**
- **Dialogs** (settings, import, overwrite, restart and scratch cleanup, move, delete): radius 12, a 48 px head, a footer band, and mono section labels. Segments read as raised (selected = raised everywhere).
- **Command palette** is wider, with raised active rows.
- **Drawers** (run, profile, file preview): mono `kv` labels and mono section heads.
- **Profile tiles:** mono values and an accent histogram.
- **Menus:** radius 10, with a fade-in.
- **Toasts** are raised cards, and the undo action is in the accent.
- **Usage** has mono KPIs, gradient bars and a flyout-friendly layout through a container query.
- **Files and run log** rows are mono.
- **The read-only `.ipynb` banner** is a warn card in the column, and its tab and list entry carry an `ro` or `ipynb` mark.
- **Empty states** use the accent tile with a halo. The empty project's heading is 24 px at −0.02em.

**Motion.** About 120 ms ease-out on hovers, menus, dialogs and the flyout, and none under `prefers-reduced-motion` (unchanged rule).

## A bug found by the screenshots

**What happened.** Selecting a code cell made the previously selected markdown cell hide its header strip. That moved every cell below 32 px up between mousedown and mouseup, so the click on the run button missed.

**Fix.** The markdown strip now floats over the card and never changes layout.

## Tests changed (behaviour the brief asked for, not removed coverage)

- **`e2e/server.ts` `pinFiles(page)`.** Opens and pins the files flyout, which the old docked column was by default. It is used where a test works with file rows, the notebooks list or the import button: a11y, r2, r3, r6, r7 and smoke.
- **a11y.** Picks the theme under test with the theme switch, because dark is now the default. It also scans the Activity, Run log and Usage flyouts and the Files tab.
- **smoke.** Expects dark by default, then light, dark, light and System following the OS.
- The `new-notebook` and `new-notebook-input` test ids moved to the top bar's "+". The list's own "+" is `new-notebook-list`.

## Deviations from the brief, with reasons

1. **Rail "Activity" and "Run log" are two filters of one panel.** The app has a single timeline. Activity shows everything (runs, agent tool calls, file events, profiles) and Run log shows cell runs only. I chose this over inventing a new panel.
2. **The flyout starts closed, as in the mockup, and can be pinned.** Pinned, it docks, which is how the e2e tests use it.
3. **The composer sits above the bottom tab strip, not below it as in the mockup.** The composer belongs to the chat, and the strip opens into a resizable inspector, so keeping the inspector last avoids a panel opening between the chat and its input.
4. **The project name stays in the top bar** next to the logo, small and muted (the boot check and tests rely on `project-name`). The breadcrumb in the notebook toolbar repeats it.
5. **Running cells use the info cyan (`--ek-running`) for their state rail and pill.** "running" must stay distinguishable from "ok" in the cell states. The kernel dot uses the brief's green glow for both idle and busy.
6. **Matplotlib figures still use the backend's style:** the earlier palette, starting with blue, and the title in mid-grey ink. That style lives in the kernel extension, which is backend Python.

## Backend asks

1. In `kernel_ext/ext.py`, set the matplotlib style's `axes.prop_cycle` to the new light `--ek-chart-*` values, starting with violet `#5b4ae0`. It also needs `axes.titlesize: 12` and `axes.titleweight: 700` (DES-r2-09).
2. *(nice)* `ekara.chart` could leave bar colour unset when there is no colour encoding, as it does today. The UI's accent ramp relies on that.

## Restored after the container move

The session moved to a new container, so I recreated the screenshot tooling and the evaluator's seed project in the new scratchpad. I also installed matplotlib and scikit-learn into this container's `core/.venv` for the screenshots; that is not a repo change. Nothing in the repository was missing: round 7 was already pushed.
