# Round 1 report: UI developer

Branch `v1-app`. Commits `1c0076b` … `05694a9` (plus this report). The UI is in `app/` (React 19, TypeScript, Vite 8, Zustand, CodeMirror 6, vega-embed, KaTeX, markdown-it, @tanstack/react-virtual). The build writes to `core/src/ekara_core/web/`, which is committed, and `ekara serve` serves it.

It runs against the real core: `uv run --project core ekara serve --project DIR --port 8766 --no-browser`, then open the printed link. `?fake=1` runs it against the in-memory fake backend instead, and a "fake backend" badge shows in the title bar.

## What's built

**Shell and theme (UI-01–07)**
- `app/src/theme/tokens.css` is the only file that holds colours. It has light (`:root`) and dark (`[data-theme="dark"]`) values: surfaces, text, a teal accent, cell states, actors, diff, code syntax, 16 ANSI colours, 8 chart colours, sparklines.
- Two tests enforce this:
  - `src/theme/contrast.test.ts` checks AA (4.5:1) for every text/surface pair, every state on its soft background, code tokens, ANSI, and charts at 3:1, in both themes.
  - `src/theme/no-colours.test.ts` fails on any hex/rgb/hsl colour outside `tokens.css`.
- The theme follows the OS by default and is applied before first paint. The title-bar button flips light/dark. "Follow system" is in Settings and in the palette. The choice is stored in localStorage and synced to `settings.theme`. The CodeMirror theme, Vega config and HTML-output iframes all read the token variables, so they follow the theme too.
- Typography is Inter and JetBrains Mono, both installed locally (no font download), with tabular numbers in data.
- Layout:
  - three resizable columns (notebooks + file activity, notebook, chat) and a resizable, collapsible bottom tab strip in the right column (run log, context, usage)
  - sizes persist per project; double-click a splitter to reset it, arrow keys nudge it
  - both side columns can collapse ("focus mode")
- Title bar:
  - project name and root
  - kernel status (idle, busy, starting, dead)
  - connection state (reconnecting, token rejected)
  - local-only lock
  - model selector: models named in the docs plus the current one; shows "needs key" or "local-only", and has a link to Settings
  - today's spend, amber at 80% of the daily budget; clicking it opens Usage
  - column toggles, theme toggle, settings
- Error boundaries wrap every column, every rich output and every drawer, so one bad payload can never blank the app.

**RPC client (`app/src/rpc/`)**
- One WebSocket. The token is read from `?token=`, kept in sessionStorage, and stripped from the address bar.
- Typed `call<M>()` over a `Methods` map copied from rpc.md v0.1; request/response promises; a typed notification bus plus a catch-all.
- Requests made while connecting or reconnecting are queued. In-flight requests reject with `DISCONNECTED` when the socket drops.
- Reconnect backs off 250 ms → 8 s. A reconnect re-runs `server.hello` and reopens the active notebook.
- Close code 4401 (bad token) stops retrying and shows "open the link `ekara serve` printed".
- `fake.ts` is an in-memory backend that implements the contract:
  - simulated execution with realistic events, tables, charts, row counts and errors
  - the mock agent per rpc.md: proposals, continuation, citations, reviews, estimate
  - files, scratch and usage history
  - it backs `?fake=1` and the vitest tests

**Notebook**
- Notebooks: the list sits at the top of the left column, where you can also create one. The last-open notebook is restored per project.
- Cells:
  - CodeMirror 6 editors: Python, SQL (PostgreSQL dialect for DuckDB) and markdown, with autocomplete and bracket matching
  - markdown cells render with KaTeX when not being edited; double-click or Enter edits them
  - kind switching through the tag menu or M/Y/S
- Running: run, run all, interrupt, and restart (with an in-app confirm dialog).
- Keyboard:
  - Shift+Enter runs and advances; Ctrl/Cmd+Enter runs in place; Alt+Enter runs and inserts below
  - Escape leaves edit mode; a visible completion popup takes the first Escape, as in JupyterLab
  - A/B insert, DD deletes, M/Y/S change kind, J/K or arrows move between cells, I I interrupts
  - Ctrl/Cmd+S saves; Cmd/Ctrl+K opens the command palette (commands and notebooks)
- Cell chrome:
  - state badges `ok`, `stale`, `error`, `never run`, `running` (live timer), `queued`
  - duration, and the actor avatar of the last run (you, agent or external); "agent-written" from `meta.actor`
  - copy citation, view last run, copy id, "ask agent about this cell"
  - move up/down, delete
- The toolbar shows "saving… / saved" and counts of stale, error and never-run cells.
- Edits autosave, debounced 400 ms, and are flushed before any run, agent send or save.

**Outputs**
- Text:
  - streams with ANSI colours and carriage-return handling (progress bars); stderr is tinted
  - long text clips at 400 lines with "show all"
- Errors: name and value, a collapsible traceback, "Ask agent to fix" (pre-fills `@cell.output Fix this error.`) and copy.
- Images: PNG, JPEG and SVG (as data URLs), click to zoom.
- HTML: in an iframe with `sandbox="allow-same-origin"` and no scripts, so nothing executes but the height can be measured. Tokens are passed in.
- Markdown and LaTeX outputs.
- `application/vnd.ekara.table+json`:
  - a virtualized grid with a sticky header and row index
  - leading `index: true` columns are styled as the index
  - click a header to sort (asc / desc / off)
  - per-column filters: `>5`, `<=3`, `=EMEA`, `!=x`, `null`, `!null`, or a substring
  - header sparklines from `data.profile`: histogram, or a top-values bar; null %
  - a profile drawer with the full stats, histogram and top values
  - labels the profile source: core, stored sample (after a restart), or rows shown (client fallback)
- Vega-Lite via a lazy-loaded vega-embed. Colours, fonts and axes come from the tokens. The chart re-renders on theme change. "Show data" opens the exact `data.values` as a grid; "Show code" shows the spec with the producing cell id.
- The `rowcount` strip, e.g. `orders 5,000 → paid 3,319 rows · −1,681 (−33.6%) · new nulls: none`, with a fan-out warning when a single input grows.

**Chat**
- Turns stream through `agent.delta` and are built in event order. `agent.turn_started` picks up continuation turns. Events that arrive before `agent.send` returns are merged into the turn.
- Tool calls are compact rows (status icon, name, input summary, result) that expand to show the JSON.
- Proposals appear in two places: as a card in the chat and as a ghost cell inline in the notebook at its `after` anchor (or at the end).
  - Each shows an all-added diff, the rationale and the insertion point.
  - Actions: Accept & run, Accept, Edit (editable CodeMirror with "Accept edited"), Reject.
  - The primary button follows `auto_run_accepted`.
  - "Show in notebook" scrolls to the ghost cell and flashes it.
  - `proposal.updated` syncs status across tabs.
- Cross-model review badge on each proposal:
  - shows review pending, no reviewer available, review failed, or the verdict with its findings
  - labelled "independent review · model" or "same-family review · not independent" (amber)
  - "details" opens the full record from `review.get`
  - accepted cards keep a compact verdict
- Citations:
  - `⟦run:id⟧` renders as a chip: green when valid, amber with the reason when invalid or unverified
  - figures listed in `uncited` are highlighted amber ("estimate")
  - a chip opens the run drawer: status, cell (with "go to cell"), actor, time, duration, the source, the code that actually ran when it differs (SQL), the outputs, and copy citation
  - the drawer flags "cell edited since" when the cell's current source differs from what ran
- @-mentions: autocomplete for `@cid` and `@cid.output`, plus `@run:id`. Pins are extracted and sent in `pins`, and shown on the message.
- Turn footer:
  - citation summary
  - tokens in · cached · out, and $ labelled `estimated` (computed), `reported`, `local`, `mixed` or `unpriced`
  - the model, and a "context" link that opens the inspector on that turn
- "Continue with the results" appears when cells were accepted without running.
- Stop button while a turn streams. Turn errors are shown inline, and `agent.send` error kinds (`no_key`, `local_only`, `budget`, `busy`, `bad_model`) get plain-language messages.
- Pre-send estimate next to send, from `agent.estimate` (debounced): "≈ 2.4k tokens · $0.00 est.", with the per-block breakdown in a tooltip.
- Threads: a picker per notebook, plus "new thread". History is restored from `agent.threads`, including tool calls, proposals and reviews.
- Settings dialog:
  - agent model and review model (with suggestions)
  - write-only key fields per provider, showing configured / not set
  - Ollama URL
  - local-only and "run accepted cells by default"
  - per-turn and daily budgets
  - theme

**Bottom tabs**
- Run log: one timeline of cell runs, agent tool calls and file events (optional), with profile runs hidden by default. It has an actor filter (all, you, agent, external) and kind toggles. Clicking a run opens its drawer; clicking a file opens its preview.
- Context inspector: choose a turn. Each block (label, kind, token bar, count) expands to its exact text with copy. The exact request payload is collapsible. The total is compared with the reported input tokens.
- Usage:
  - today, range total and token KPIs
  - spend by day (bars, with "no spend in this range" when all bars are zero)
  - bars by model and by feature, with token and call counts in tooltips
  - a records table with an `estimated` / `reported` / `unpriced` / `local` source tag
  - "Export CSV" (server `usage.export_csv`, which then shows in Files) and a browser download

**Files panel (FS-01–06)**
- Activity:
  - grouped by turn/cell (default), by folder, or by time
  - actor filter chips (all, agent, cells, you, external) and a path filter
  - op symbols for created, modified, moved, deleted and restored
  - per row: actor avatar, size, relative time, and the overlap flag when attribution windows overlapped
  - inline unified diff when the event has one
- File actions: preview (text, image, or CSV/Parquet in the grid), copy absolute path, move or rename (dialog), delete to trash (confirm dialog that explains `.ekara/trash`), and restore from trash.
- Scratch tab (`files.scratch`): explains TMPDIR and lists files per session with preview, move into project, delete to trash and copy path.

## Tests

| What | Command | Result |
|---|---|---|
| Typecheck | `cd app && npx tsc --noEmit -p .` | clean |
| Unit (vitest, jsdom) | `cd app && npm test` | `Test Files 7 passed (7)`, `Tests 248 passed (248)` |
| Playwright smoke vs real core | `cd app && npx playwright test --trace off` (`EKARA_E2E_TMP` sets where the temp project goes; `EKARA_SHOTS` sets where screenshots go) | `2 passed (8.5s)`; repeated 3× with no flakes |
| Build | `cd app && npm run build` | built in ~0.5 s |
| npm licences | `cd app && npm run licenses` | `checked 207 packages · all licences allowed (MIT/BSD/ISC/Apache family)` |

Unit tests cover:
- the RPC client: queueing, error mapping, notifications, unsubscribe, reconnect after a drop, in-flight rejection, close(), 4401, malformed frames, and token handling
- citation parsing and chip rendering, including HTML escaping and KaTeX
- reducers: cell lifecycle, stream merging, `notebook.changed`, turns built before `agent.send` returns, `agent.turn_started`, `proposal.updated`, `review.finished`, thread restore, files
- ANSI, diff, mentions, usage sums and CSV, and formatting
- grid filters, and a grid rendered without `shape`
- contrast AA in both themes, and the no-colours lint

`app/e2e/smoke.spec.ts` starts `uv run --project core ekara serve --project <tmp> --port 8766 --no-browser`, parses the printed port and token, and stops the server by PID.

**Test 1** (5.1 s):
1. Check the token is stripped from the URL.
2. Create `smoke.py` and run a pandas cell. See `rows 3` and the grid.
3. Set the review model to `mock/ekara-mock` in Settings.
4. Type a question and see the pre-send estimate. Send it.
5. See the proposal and its review badge settle. Click Accept & run.
6. See the valid citation chip and "1 figure cited".
7. Open the run drawer from the chip.
8. Check the context and usage tabs.
9. Toggle the theme to dark and back. Take light and dark screenshots.
10. Assert no page errors.

**Test 2** (1.9 s):
1. In command mode, press B, M and DD.
2. Run the cell with Shift+Enter. The cell writes `out.txt`.
3. See the file row, attributed to the cell run. Preview it.
4. Move it, delete it to trash, then restore it.
5. Open the command palette with Ctrl+K and run "usage".

## Screenshots

All in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/`:
- Smoke run (real core):
  - `smoke-light.png` and `smoke-dark.png`: cited answer, light and dark
  - `smoke-review.png`: proposal with review badge, inline and in chat
  - `smoke-run-drawer.png`
  - `smoke-files.png`: move, trash and restore
- Richer real session:
  - `rich-top.png`, `rich-mid.png`, `rich-bottom.png`: SQL, chart, row-count strips, index columns, stderr, error
  - `real-1.png`
- Dark surfaces: `surf-profile.png`, `surf-file.png`, `surf-proposal.png`, `surf-context.png`, `surf-usage.png`, `surf-settings.png`, `surf-palette.png`, `surf-mention.png`, `surf-scratch.png`
- Fake mode: `fake-light.png`, `fake-dark-agent*.png`, `fake-collapsed.png` (focus mode)

Fixed after looking at the screenshots:
- the chat column overflowed horizontally
- timeline times wrapped (now 24 h)
- ID columns showed thousands separators (now raw values)
- null % showed 4 decimals
- "0 figures cited" appeared with no citations
- the autocomplete popup lingered after Shift+Enter
- the proposal header wrapped badly
- a drawer screenshot was taken mid-animation
- a crash blanked the app (now behind error boundaries)

## What's missing

- **axe-core** accessibility run in Playwright (UI-05 calls for it). There is token-level AA checking plus labelled controls and keyboard paths, but no axe pass yet.
- **Context meter ring (UC-06)** and **subscription plan bars (UC-04)**.
- **Proposals that edit existing cells:** the contract only proposes inserts, so the diff is all-added.
- **HTML "trust output"** toggle for scripts.
- **Reveal in file manager / open in OS app:** these need the desktop shell.
- **Project file tree:** there is no RPC for it; the left column shows notebooks and activity.
- **Cell drag-and-drop:** cells move with buttons and the menu only.
- **Small screens:** columns collapse by hand, not automatically.

## Backend asks

1. **`data.profile` records a new run on every call.** Every grid mount profiles its table, and the backend logs each call as a `profile` run, which floods `runs.list`. The UI now caches per (cell, run) and hides profile runs in the run log by default. Please dedupe per (cell run, column), or add `record: false` for header sparklines and record only when the agent or the drawer asks.
2. **`files.preview` tables have no `shape`,** so a truncated preview can't say how many rows the file has. Please add `shape` (or `total_rows`). The UI falls back to the rows sent.
3. **The mock's "I proposed 1 cell." is flagged uncited (`1`),** so an amber mark appears on every mock turn. This is a known false positive in the backend report. Suggest the mock text avoid the digit ("I proposed a cell"), so demos and tests show the rule only where it matters.
4. **`proposal.accept` with edits:** accept `edits: string[]`, one source per proposed cell. Today "Accept edited" is `proposal.accept {run:false}` → `cell.update` → `cell.run`, so the record doesn't say the user changed the agent's code.
5. **Accepted cell ids in `agent.threads` proposals** (`cell_ids`), so "Show cell" works after a reload. The UI reads `accepted_cell_ids` or `cell_ids` if present.
6. **TurnSummary and Review as TS interfaces** in the shared shapes of rpc.md. Today the fields are described in prose. The UI's version is in `app/src/rpc/types.ts`.
7. **Noise from ipykernel temp files:** each run creates and deletes `.ekara/scratch/<s>/ipykernel_*/…py`, which shows up as cell-attributed events. Consider ignoring ipykernel's own code files in the watcher.

No contract changes are proposed beyond these additive asks. I did not edit rpc.md or any backend code.

## Decisions

1. **Licences.** Two packages fall outside MIT/BSD/ISC/Apache, and neither is shipped in the bundle:
   - `argparse` (PSF-2.0, permissive) is used only by markdown-it's CLI; I verified it is not bundled.
   - `lightningcss` and its platform binaries (MPL-2.0) are Vite's build-time CSS tool.

   Both are listed with reasons in `app/scripts/check-licenses.mjs`.
2. **Token.** It is read once, stored in sessionStorage, and removed from the URL with `replaceState`, so it doesn't sit in history or screenshots.
3. **Theme control.** The title-bar button flips light/dark; "Follow system" lives in Settings and the palette. A three-state cycle on one button was judged confusing.
4. **Grid values are raw** (no thousands separators), so ids and exact figures stay verifiable. Strips, KPIs and headers use separators.
5. **Row-count strip** shows the change and its % rather than "dropped". An aggregate is not a drop. It warns on fan-out when one input grows.
6. **Edited proposals** use accept + update + run (see backend ask 4).
7. **Finished turns** replace their streamed text with the final `answer`, rendered with chips. Tool rows and proposals stay in event order.
8. **Proposals show in both places:** inline as ghost cells (doc 05) and as chat cards (the brief).
9. **Left column** holds notebooks (top) and file activity / scratch (below). There is no file tree in v1.
10. **Profiles are fetched once per cell run** and cached client-side (see backend ask 1).
11. **Keyboard additions:** S switches a cell to SQL, beyond M/Y. I I interrupts, J/K move, and Alt+Enter runs and inserts. Escape gives way to a visible completion popup first.
12. **"Run accepted cells by default"** (`auto_run_accepted`) picks which of the two Accept buttons is primary. Both buttons pass `run` explicitly.
13. **The fake backend ships in the build** behind `?fake=1` (about 25 KB), for demos and design work. It is always badged.
14. **Today's spend** is `usage.summary {days:1}` at boot plus the live `usage.recorded` records.
15. **HTML outputs** run without scripts. `allow-same-origin` only lets the parent measure the height.
16. **Usage CSV** offers both the server export (an auditable file in `.ekara/exports`, which appears in Files) and a browser download.
17. **Restart and delete** confirm in in-app dialogs, never `window.confirm`.
18. **Model suggestions** list only models named in the docs plus the current one. Any `provider/model` can be typed in Settings.
19. **Bundle.** vega (867 KB, 298 KB gzip) is a separate chunk loaded only when a chart renders. CodeMirror and KaTeX are separate chunks. The main chunk is 542 KB (178 KB gzip).
20. **Ports.** The UI used 8766 for its own servers (Playwright starts and stops its own by PID) and 5180 for `vite preview` during development.
