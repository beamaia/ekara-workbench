# Visual direction: "Night shift" (chosen 2026-12-30)

**Background.** The user felt the v1.0.0 look was dated. They were shown three directions for the same screen: `alt-a-studio.png` (light, floating panels), `night-shift.png` and `alt-c-paper.png` (document-like). They chose **Night shift**: dark-first and dense, in the spirit of Raycast, Warp and Zed.

**Reference:** `night-shift.html` and `night-shift.png`. Match their feel. They are a mockup, not a pixel spec: where the real app has more (grids, drawers, lightbox, settings, files, usage), extend the same system.

**What must not change:**
- every feature and behaviour
- every test (vitest, Playwright, axe at zero violations in both themes)
- keyboard behaviour, including overlay focus isolation and undo
- the rule that colours live only in `app/src/theme/tokens.css`

## Themes
- **Dark is the default.** "System" still follows the OS. When the OS is light, the user gets the light variant.
- **The light variant is the same design by day, not a different design.** It keeps the same layout, density, type and accent role, with light surfaces.
- **Both themes must meet WCAG AA for all text.** The mockup's faintest grey (#555968 on #0a0b0e) fails for text, so use it only for borders and decoration, never for text you need to read.

## Tokens (starting values; tune for contrast)

| Role | Dark | Light |
|---|---|---|
| canvas | #0a0b0e | #f7f7f9 |
| panel (cards, sidebars) | #111217 | #ffffff |
| raised (controls, selected tab) | #171920 | #f0f1f4 |
| line | #1e2029 | #e4e5ea |
| ink | #e9eaf0 | #15161b |
| muted text | #8a8d9c (or brighter, for AA) | #5f6270 |
| accent (violet) | #8b7bff | #5b4ae0 |
| ok / running signal | #3ddc97 | #0f9d6b |
| info / SQL | #5ec8ff | #0a7fc2 |
| warn | #f5b74f | #b26b00 |
| error | #ff6b7a | #d12f45 |

- Soft tints are each signal colour at 12–14 % alpha.
- The selected cell gets an accent ring: 1px at 50 % alpha, plus a 4px halo at 8 %.

## Type
- **Geist** for the UI and **Geist Mono** for code, ids, numbers, timings, token counts and metadata. Bundle both locally: they are OFL, from the `geist` npm package. Don't load fonts from a CDN.
- **UI sizes:** body 13 px, small 12 px. Headings in markdown cells go from 24 px down, with letter-spacing −0.02em.
- **Mono sizes:** code 12.5 px with 1.65 line-height, metadata 11.5 px.
- Use tabular numerals everywhere numbers line up.

## Layout
- **Top bar (44 px):**
  - the logo
  - notebook tabs, one per open notebook, with the selected tab raised
  - a ⌘K search/run/ask field (opens the existing command palette)
  - status in mono: a kernel dot with a soft glow while idle or running, the model, and today's spend
- **Left icon rail (52 px):** Notebooks & files, Activity, Run log, Usage, Settings. Each opens a flyout panel (about 280 px) that reuses today's panels. It stays open while pinned and collapses on Escape or a click outside. It never covers the notebook below 1180 px without a scrim.
- **Notebook:**
  - a sticky toolbar, 40 px, translucent with a backdrop blur: breadcrumb, saved state, Restart, Interrupt, and a primary "Run all" in accent
  - a centred column, max 920 px
  - each cell is a card (radius 12, panel colour, 1px line). Its header strip is mono: kind tag, id, state dot, duration and actor.
  - grids use mono, with a darker header band
  - charts use the accent ramp, and heatmaps the existing theme-aware ramp
- **Right column (400 px):**
  - the agent chat: mono "who · time" labels, tool calls as thin rows with a left border, and a proposal card tinted with the accent
  - citations as mono green chips
  - the context meter as mono text in the chat header
  - the bottom tab strip: Run log, Context, Usage, Files
- **Radius and motion:**
  - radius: 12 for cards and panels, 7–8 for controls
  - motion: about 120 ms ease-out, and none under `prefers-reduced-motion`
- **Glass** (backdrop blur) only on sticky bars. Never use glass on content.

## Acceptance
The design evaluator re-scores the app, with this file and `night-shift.png` as the target.

**Release bar:**
- an average of at least 4.0, with no dimension below 3
- an added dimension, **"matches the chosen direction"**, which must score at least 4
