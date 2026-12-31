# Claude Code driver: UI report

Author: UI developer. Branch `claude-code-driver` in the `/home/user/ekara-cc` worktree, on top of sections-and-plans.

- Specs (binding): `docs/design/08-claude-code.md` and `08b-claude-code-build.md`; 08b overrides 08.
- Contract: v0.8. Round 1 was built against the spec shapes and the fake; round 2 switched to the committed backend (2be796b..a9ea240, rpc.md v0.8) and its fake `claude` executable.
- Staged: only `app/`, `core/src/ekara_core/web/` (the rebuilt assets) and this report.

## What was built

### Settings provider card, "Claude Code (your install)"

The card sits in its own "Your Claude Code" section of Settings (`cc-card`). It shows:
- **Status**, from `providers.list`: "installed · v2.1.0", "not installed", "not signed in", "v1.0.31 · needs 2.0.0+" or "not available".
- **The reason text** as the core words it. Backticks render as code, so the sign-in reason reads "Run `claude` once in a terminal and sign in".
- **The CLI path, the version and the minimum version.**
- **The 08b disclosure, verbatim:** "Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply."

The card has no sign-in button and no key field, on purpose. "Check again" calls `providers.list {refresh: true}`, and detection also re-runs whenever Settings opens.

A default / opus / sonnet selector fills the agent model field with `claude-code/<alias>`, and Save applies it. The selector is disabled while the CLI isn't usable or Local-only is on. When the CLI can't report its sign-in (`auth: "unknown"`), a note says what to do if a turn fails.

### Model menu

A "Claude Code (your install)" group heading carries the status as its hint, followed by the `default`, `opus` and `sonnet` sub-choices:
- The arrow keys skip the heading, a non-interactive item that `MenuItem` can now express.
- When the CLI isn't usable, the sub-choices are disabled and a "Set up Claude Code…" item opens Settings.
- Local-only blocks the group.
- The title bar shows `claude-code/<alias>` with a generic terminal icon.

### Permission prompt (`agent.permission_request`)

One prompt at a time (`role="alertdialog"`), oldest request first, with "+N waiting" when more are queued. It shows:
- the tool, the summary and the core's reason;
- the **full path** (selectable, never truncated), labelled "Outside the project" when it is;
- the agent and the turn's message.

Keyboard-first:
- Focus starts on **Deny**, so Enter is the safe answer.
- **A** allows once, **S** allows for this session, and **D** or **Escape** denies.
- "Allow for this session" is hidden when the core sends `can_remember: false`.

The prompt sits on the overlay stack. Focus is trapped, notebook command keys are inert behind it, and its events are contained.

The answer goes out as `agent.permission_respond {request_id, allow, remember_for_session?}`. `agent.permission_resolved` updates the record. A request whose turn ends, or that the core resolves with `by: interrupt | timeout`, reads as expired ("turn stopped" / "no answer in time"), not as the user's denial. An answer to an expired request isn't sent.

Each request also stays in the turn as a row after its tool call: allowed once, allowed for this session, denied, or expired. It is restored from `TurnSummary.permission_requests`.

### Claude Code turns

These reuse the existing tool rows, proposals, plans and citations:
- Ekara's MCP tools show without the `mcp__ekara__` prefix.
- Claude Code tools summarise `file_path`, `command` or `pattern`, with paths shown relative to the project.
- A tool call whose `permission.decision` is denied shows "denied", plus "by you", "(no answer)" or "(stopped)" when it applies.
- A denied direct notebook write (`Write`/`Edit`/`MultiEdit`/`NotebookEdit`, with `steered_to` set) gets the note **"Direct write to analysis.py denied → proposed instead"** ("(as a plan)" for a plan). Until the proposal arrives, the note says Ekara asks for one.
- The composer's "No key for …" warning no longer appears for Claude Code. If the CLI isn't ready, the composer shows its reason instead.

### Usage

Records with `cost.source: "api_equivalent"` are shown as **"API-equivalent $X (not billed by Ekara)"**:
- in the turn footer;
- in the records table ("API-eq.");
- in a Usage KPI, read from `usage.summary.api_equivalent_usd` (summed from the records for an older core).

They are kept out of today's spend and the billed totals. A Claude Code record whose cost wasn't reported (`billed: false`, unpriced) reads "cost not reported by Claude Code" and is never estimated.

The Usage panel has a "Claude Code plan limits" row: the windows from `usage.limits` (event, or the method at boot), or "not reported".

### Branding

The provider is labelled "Claude Code (your install)" everywhere. It uses Ekara's Night-shift tokens and a generic terminal icon: no logos, no ASCII art, no vendor colours.

### Fake backend

`app/src/rpc/fake.ts`:
- `providers.list` with detection scenarios. In the browser, `?fake=1&cc=missing|old|signed_out` selects one; the default is ready.
- `usage.limits` and `agent.permission_respond`.
- A scripted Claude Code turn: Read, then a denied notebook Edit steered to `ekara_propose_cells`, then a proposal, then a write outside the project that asks the user, ending with API-equivalent usage.
- Allow-for-session is remembered across turns, and an interrupt expires an open request.
- API-equivalent cost is left out of the summary totals.

### Also fixed

The streaming "working" dots had `aria-label` on a span with no role, which axe flags as aria-prohibited-attr. They now have `role="status"`. axe caught it while a Claude Code turn waited on the prompt.

## Round 2: switched to the real core

The backend's deviations, and what the UI does with each:

| Backend (claude-code-backend.md) | UI |
|---|---|
| Permission modes are `default` and `plan` only | New **Permissions** selector on the card: "Ask when needed" / "Plan first". It writes `settings.claude_code.permission_mode` right away and is hidden for a core without `claude_code` settings. |
| API-equivalent cost is its own `api_equivalent_usd`, out of `total_usd`, the budget and group `usd` | The Usage KPI and the by-model tooltip read `api_equivalent_usd`. Today's spend reads $0.00 after Claude Code turns. |
| Actor stays `agent`, with `provider: "claude-code"` | Files and proposals label the writer "Claude Code · <alias>", with the title "Agent · Claude Code (your install) · <alias>". Before, it was the bare alias ("default"). |
| Writes to `.ekara/` are denied (only `.ekara/scratch/` is open) | Rendered as a policy denial; the core's reason is the tooltip on "denied". |
| WebFetch, WebSearch, ExitPlanMode and unknown tools ask | Fixes to the prompt: <ul><li>The summary keeps line breaks (ExitPlanMode carries the whole plan) and scrolls past 40% of the viewport.</li><li>The reason is hidden when the summary already says it.</li><li>A new line says what "Allow for this session" covers, following rpc.md: "writes in <folder>", "this exact command", "fetches from <host>" or "every <tool> call". The button's tooltip says the same.</li></ul> Tool rows summarise `url` (WebFetch) and the plan's first line (ExitPlanMode). |
| `review.finished` with `kind: "files"`, `turn_id` and `paths` | Before, the UI dropped it. Now it attaches to its turn as `fileReview`, restored from `TurnSummary.file_review`. The turn shows "N files changed by this turn" with the paths and the usual review badge: verdict, independence and findings, and findings now show their `path`. It is a second opinion, not a gate: the edits are already on disk and the Files panel can restore them. |

Fixed while running against the real core:
- **Event order.** The core can send `agent.permission_request` before the `agent.tool_call` it is about (ExitPlanMode does this). The permission row landed above its tool row. A late tool call now goes in before its request.
- **Truncation.** In a denied tool row, the long input path truncated the "denied by you" label. The label no longer shrinks.
- **Unreadable hint.** The A shortcut hint on a primary button was nearly invisible. It now takes the button's text colour.
- **Agent label.** Turns driven by Claude Code show "via Claude Code (your install)" next to "agent", with the generic terminal icon.

## Verified against the real core

`e2e/cc.spec.ts` now runs the built app against the real core. The core drives the backend's fake CLI, `core/tests/server/fake_claude.py`, which speaks the stream-json protocol and replays scripted turns.

The wiring:
- `e2e/fakeClaude.ts` writes a wrapper script, which is what `EKARA_CLAUDE_CLI` points to, plus the script of turns.
- A mode file sets `FAKE_CLAUDE_VERSION` and `FAKE_CLAUDE_AUTH` per run, so detection states change without restarting the core. Making the wrapper non-executable reads as not installed.
- `startServer` in `e2e/server.ts` gained `{env, files}`.
- Every other spec now gets `EKARA_CLAUDE_CLI` set to a path that doesn't exist. No e2e test runs the real CLI, even for detection.

No real-CLI turn was run (per the brief).

The fake-mode e2e tests are gone: every flow they covered now runs against the real core. The fake backend's Claude Code scenarios (`?fake=1&cc=…`) stay, for the demo and the unit tests.

Limits of the real-core coverage:
- The permission prompt is modal, so Stop can't be clicked while it is open. Deny does the same job. I checked interrupt with a slow turn, and the core's `by: "interrupt"` expiry with unit tests.
- The fake can't run WebFetch or ExitPlanMode, so those prompts are tested with Deny. Allow once and Allow for this session are tested on writes outside the project.

## Tests

- **vitest:** 316 passed (15 files). `store/claudeCode.test.ts` has 12 tests, 4 of them new:
  - a tool call placed before a request that arrived first;
  - the files review attached to its turn, live and from history; not mistaken for a proposal; ignored for an unknown turn;
  - the "Allow for this session" scope wording;
  - window names, Claude Code actor labels, and WebFetch/ExitPlanMode summaries.
- **Playwright, full suite:** 49 passed (3.0 min, port 8793). After the last change (CSS only: the shortcut hint on primary buttons), `cc` + `a11y` passed again: 10 of 10. `e2e/cc.spec.ts` has 6 real-core tests, in serial mode with one core:
  1. **Detection.** "installed · v2.1.0", the fake's path, the verbatim disclosure, and no sign-in UI. The permission mode is saved to `settings.toml` and back. Then, after each "Check again": no `auth` (with its note), signed out, too old (1.0.3) and not installed, each with the card reason and a disabled menu with "Set up…". Back to ready, then pick an alias.
  2. **The dark turn.**
     - The Read row, and the denied notebook Edit steered to the proposal. The notebook file is unchanged.
     - The prompt for a write outside the project: full path, "Outside the project", the scope line, focus on Deny, the Tab trap, notebook keys inert.
     - A writes the file. Escape denies and leaves the file unchanged. S allows for the session. The next write to the same folder doesn't ask.
     - The footer shows "API-equivalent $0.012 (not billed by Ekara)".
     - Usage: today $0.00, API-equivalent $0.049, the "5-hour 42%" window from the fake's rate-limit event.
     - axe on the prompt, the turn, Usage and Settings.
  3. **The light turn.**
     - Write `clean.py` (allowed), `.ekara/notes.txt` (denied, with the `.ekara/` reason) and `sudo rm -rf build` (denied: "runs as root").
     - The files review from the mock reviewer: "1 file changed by this turn", concerns, independent, the finding shows `clean.py`.
     - The WebFetch prompt (summary, reason, "fetches from example.com", no path), then the ExitPlanMode prompt with the plan line by line. Both are denied and both rows read denied.
     - axe on the review, the prompt, the turn, Usage and Settings.
  4. **A cited figure.** Run all, then `ekara_read_output` → `ekara_cite` → a verified chip in the answer.
  5. **A plan from Claude Code, accepted in part.** One section left out; status `partially_accepted`; the file has `## Explore` and not `df.info()`.
  6. **Stop.** The turn ends `interrupted`, and the text after the sleep never appears.

  **axe zero** in both themes. `cc.spec.ts` passed 3 runs in a row before the event-order and prompt fixes, and every run after them. One full-suite run had a timing failure in `r2` "files: one row per file" (the folder count was still rising, at 10 of 13 files when the 20 s wait ran out). It passed twice alone and in the next full run. It is unrelated to this change: the file watcher under load.
- **tsc:** clean. **Build:** assets committed. **Licences:** all allowed.

## Screenshots

All in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/claude-code/`. I looked at each.
- From round 2, the real core with the fake CLI:
  - `e2e-cc-model-menu`
  - `e2e-cc-prompt-dark`, `e2e-cc-prompt-light` (WebFetch)
  - `e2e-cc-plan-exit-light` (ExitPlanMode with the plan)
  - `e2e-cc-turn-dark`
  - `e2e-cc-file-review-light`
  - `e2e-cc-usage-dark`
- From round 1, the fake backend: `01`–`07`, and `08-card-real-core-dark`, the real installed CLI's detection.

## Deviations and choices

1. **Model ids are `claude-code/default|opus|sonnet`.** This matches the backend.
2. **The permission prompt is modal.** Escape denies, because the CLI is waiting and closing must answer. The turn keeps a row as the record. As a result, Stop isn't reachable while a prompt is open; Deny is.
3. **The permission mode is applied right away** rather than on Save, like Local-only and auto-run. It is a project setting, not a draft field.
4. **Plan limits show "not reported"** whenever the core reports no windows. Nothing is estimated.
5. **The files review sits under the turn** as a second opinion. Claude Code's file edits are already on disk, so it doesn't gate anything.

## Backend asks

All three asks from round 1 are resolved in 2be796b:
1. API-equivalent cost is out of the totals.
2. The fake CLI is reachable from e2e.
3. `permission_requests[].path` is stored.

No new asks.
