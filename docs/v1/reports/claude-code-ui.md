# Claude Code driver: UI report

Author: UI developer. Branch `claude-code-driver` in the `/home/user/ekara-cc` worktree, on top of sections-and-plans.

- Specs (binding): `docs/design/08-claude-code.md` and `08b-claude-code-build.md`; 08b overrides 08.
- Contract: v0.8, built against the spec shapes and the backend's in-tree code (not committed while I worked).
- Staged: only `app/`, `core/src/ekara_core/web/` (the rebuilt assets) and this report.

## What was built

### Settings provider card, "Claude Code (your install)"

The card sits in its own "Your Claude Code" section of Settings (`cc-card`). It shows:
- **Status**, from `providers.list`: "installed · v2.1.4", "not installed", "not signed in", "v1.0.31 · needs 2.0.0+" or "not available".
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
- in an Usage KPI.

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

## Verified against the real core

I ran the in-tree core on a scratch project (port 8782, stopped by PID) with the container's own installed `claude` (2.1.358):
- `providers.list` returned the claude-code entry, and the card and menu showed "installed · v2.1.358" with the path `/opt/node22/bin/claude`.
- `usage.limits` returned `reported: false`.

I didn't run a real Claude Code turn. 08b allows a manual smoke test only with a CLI that is already signed in, and I chose not to spend the account's usage on one.

**Not yet verified with the real core:** the turn flow (permission events, steered writes, usage), because the backend's fake `claude` executable isn't in the tree yet (`core/tests/claude_code/` is empty). Checking it needs two things:
- `startServer` in `app/e2e/server.ts` must pass `EKARA_CLAUDE_CLI` (the variable the backend reads) through to the core.
- `e2e/cc.spec.ts` then needs a real-core variant of its turn test.

## Tests

- **vitest:** 312 passed (15 files). New: `store/claudeCode.test.ts` (8 tests):
  - detection wording for all four states, and the verbatim disclosure;
  - `providers.list` at boot;
  - the denied-write heuristic and MCP tool names;
  - API-equivalent sums, not-reported cost, and today's spend excluding API-equivalent;
  - the permission round trip: allow for session, then no second ask; deny sends `allow: false`; an interrupt expires the request and a late answer isn't sent;
  - the reducer: a request placed after its tool call, `by: timeout` read as expired, and restore from `permission_requests`.
- **Playwright, full suite:** 50 passed. That includes overlay isolation (r7) and the a11y spec. New `e2e/cc.spec.ts` (7 tests, built app with `?fake=1`):
  - the card: status, path, verbatim disclosure, no sign-in UI, and picking an alias;
  - the card and menu for signed-out, missing and old CLIs;
  - the model menu entry and its sub-choices;
  - in dark and in light, the permission prompt: alertdialog role, full path, focus on Deny, a Tab trap, notebook keys inert, A / Escape / S, the session rule; then the steered note, the proposal, the API-equivalent footer, the usage KPI and limits row, and Settings. Every scan found **axe zero** in both themes.
- **tsc:** clean. **Build:** assets committed. **Licences:** all allowed.

## Screenshots

All in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/claude-code/`, each as `-dark` and `-light`. I looked at both.

- `01-settings-ready`
- `02-model-menu`
- `03-permission-prompt`
- `04-turn`: the denied write, then the proposal, then the permission row and API-equivalent usage.
- `05-usage`
- `06-card-{signed_out,missing,old}`
- `07-model-menu-signed-out`
- `08-card-real-core-dark`: the in-tree core with the real CLI.
- From the e2e runs: `e2e-cc-*.png`.

## Deviations and choices

1. **Model ids are `claude-code/default|opus|sonnet`.** The spec names the sub-choices, not the id format. This matches the backend's `PROVIDER` and `MODELS`.
2. **The permission prompt is modal.** That was needed for "keyboard-first with overlay isolation". Escape denies, because the CLI is waiting and closing must answer. The turn keeps a row as the record.
3. **Plan mode / permission-mode selector (doc 08 §Permissions) is not built.** It isn't in 08b's list or this round's brief.
4. **Plan limits show "not reported"** whenever the core reports no windows. Nothing is estimated.

## Backend asks

1. `usage.summary` should keep `api_equivalent` cost out of `total_usd` and every `by_*` `usd`, as `ledger.py`'s docstring says. The UI's 14-day KPI and the by-model bars read those fields. The fake already does this.
2. Please put the fake `claude` executable where e2e can reach it, so `e2e/cc.spec.ts` can gain a real-core turn test.
3. Optional: `TurnSummary.permission_requests[].path`, so restored rows can show the path. The UI uses it when present.
