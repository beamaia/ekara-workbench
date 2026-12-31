# "Connect a model": first-run screen (UI + core, contract v0.8.1)

Branch `claude-code-driver`, worktree `/home/user/ekara-cc`. This report covers the work that follows 489ddaa.

## Why

Users said setting up a model was "not easy". Settings listed providers and key fields. Nothing said what each option needs or costs, or whether a key actually works.

## What ships

**One calm screen** (`app/src/components/shell/ConnectModel.tsx`, `app/src/theme/connect.css`). It uses the Night shift style, colours come from tokens only, and it works in both themes. Each option is a card that shows **Needs**, **Costs**, a status pill, and one primary action:

| Card | Status | Action |
|---|---|---|
| **Claude Code (your install)**: placed first when the CLI is found | uses the detection states we already had (not installed / not signed in / update / installed · version) with their fix text, plus the disclosure line verbatim | **Use Claude Code**: runs `providers.test` (detection only, no turn), then sets `claude-code/default`. **Check again** re-detects. Ekara offers no sign-in of its own. |
| **Claude API** | key saved / no key | Password field (autocomplete off, cleared once stored, never filled from the core) plus an editable model field. **Save and test** (Enter): `agent.set_key`, then `providers.test`. Includes a link to the Claude Console. |
| **Other providers**: Gemini, OpenAI, OpenRouter, DeepSeek | per row | A compact disclosure list (`aria-expanded`) that runs the same key-and-test form. |
| **Local model (Ollama)**, tagged *free · private · weaker* | running · N models / no models / not running | Detected automatically through `providers.ollama`. Shows a radio group of installed models with their size, and **Use \<model\>** tests them. When Ollama is absent the card shows the reason, an **Install Ollama** link and **Check again**. |
| **Demo agent** | — | A small dashed row with **Try the demo agent**. |

**Test results** are shown in plain words:
- **Success:** ✓ "Connected to \<model\> · answered in N ms".
- **Failure:** an alert box (`role="alert"`, `data-kind`) with a title and a fix for each kind (auth, network, model, quota, other), followed by the provider's own message. Anything in that message that looks like a key is cut down by the core.

**After success**, the agent model is set, and an optional **"Also pick a reviewer model"** step follows (TR-10):
- Choices come from connected providers and local Ollama models of a *different* family. The recommended choice comes first, hosted before local. The demo reviewer is always last.
- Before it is saved, the chosen reviewer is tested too.
- **Connect another provider** opens the screen in reviewer mode. That mode hides Claude Code and the demo, and a success there sets `review_model`.
- **Skip** closes the step.

**Where it opens:**
- **On its own:** the first time a project opens while the agent is still a `mock/` model. Closing it marks that project as seen (localStorage `ekara.connect.seen.<root>`). `?onboarding=0` turns it off for the tab, and the e2e suite and demos use that.
- **From Settings:** "Change model…".
- **From the model menu:** "Connect a model…".

**Accessibility:**
- Modal dialog using the shared overlay: focus trap, Escape, background made inert, focus restored on close.
- Focus starts on the first enabled primary action or input, and moves to "Use as reviewer" on the reviewer step.
- Model pickers are real radio groups, so arrow keys work.

## Core (v0.8.1, documented in `docs/v1/rpc.md`)

- `providers.test {provider, model?} -> {ok, model, latency_ms, version?, error?: {kind, message}}` (`core/src/ekara_core/agent/connect.py`):
  - **API providers:** makes one real 1-token call through the SDK, with no retries and a 20 s timeout. OpenAI-compatible endpoints that reject `max_tokens` are retried with `max_completion_tokens`.
  - **Claude Code:** detection only.
  - **Mock:** always ok.
  - **Blocked or missing:** with Local-only on, a remote provider raises `local_only`. A provider with no key returns `auth` without making a call.
  - **Errors:** classified from status codes and provider error codes into auth, network, model, quota and other, and cleaned of anything that looks like a key.
  - **Usage:** a successful test is recorded in the usage ledger as feature `connection_test`, so its cost shows in Usage.
  - **Keys:** never returned.
- `providers.ollama -> {running, base_url, version?, models[], reason?}`:
  - Calls `GET /api/tags` and `/api/version` on the configured or default `localhost:11434`, with a 2 s timeout.
  - Only probes local URLs.
  - When it can't be used, `reason` says why in plain words.

## Tests

- **pytest:** `core/tests/agent/test_connect.py` has 19 tests, all against a mocked HTTP transport with no real calls. They cover every error kind for the Anthropic and OpenAI-compatible APIs, the network error, the max_completion_tokens retry, endpoint overrides, no key, local_only, mock, Claude Code detection, and Ollama present, absent, empty, configured URL and remote URL. The contract test passes with the new methods. **The whole core suite passes (324).** ruff is clean on the changed files.
- **vitest:** `app/src/lib/connect.test.ts` adds 14 tests: the first-run rule, families, reviewer ordering, error words, store open/close/seen, and the fake `providers.test` and `providers.ollama`. **Total 330/330.**
- **Playwright** (`app/e2e/connect.spec.ts`, 5 tests) runs against the real core. A mock HTTP provider in the spec stands in for every provider's `base_url`, and the fake Claude CLI stands in for Claude Code. The tests cover:
  - the first-run trigger, Not now, reload, and opening from the menu and Settings;
  - each error kind (auth, quota, network, model, other), then ✓, plus checks that the key never appears in the page or in `settings.toml`;
  - a reviewer when none of another family is connected, then adding Gemini in reviewer mode;
  - Ollama absent, then Check again, then present, with a model picked by keyboard;
  - Claude Code signed out (cannot be chosen), then signed in, Check again, and use;
  - a keyboard-only run: menu, Tab to the key, Enter, the reviewer step gets focus, Escape.

  **Axe: zero violations in dark and light.**

  `e2e/server.ts` changes:
  - It now isolates keys: `EKARA_CONFIG_DIR` points to a temp folder, `EKARA_NO_KEYRING=1` is set, and provider key environment variables are removed.
  - It adds `&onboarding=0` by default.

  **Full suite: 54/54.** The r2 "files" test failed once on its known watcher-timing flake and passed on rerun.
- tsc and `npm run build` are clean (assets committed), and `npm run licenses` passes.

## Screenshots

In `scratchpad/ui/connect/`:
- `connect-dark.png` and `connect-light.png`: first run, Claude Code not signed in
- `connect-error-dark.png`: quota error in plain words
- `connect-reviewer-none-dark.png`: reviewer step with no other family connected
- `connect-ollama-light.png`
- `connect-reviewer-light.png`: agent on Ollama, recommended reviewer
- `connect-cc-ready-dark.png`

## Notes and limits

- No real provider was called. The controller has no keys here, so every success and error path was tested with mocked HTTP. Real provider error texts may differ, but the classification falls back on status codes.
- The connection test for Claude Code only checks detection (installed, version, signed in). It does not run a turn, so it uses none of the user's Claude plan.
- The default models on the cards are suggestions the user can edit (`claude-opus-5-5`, `gpt-5.1`, `gemini-4-neon`, `google/gemini-4-neon` on OpenRouter, `deepseek-chat`). Ollama uses whatever models are installed.
- Ollama is only probed at a local URL. A remote `providers.ollama.base_url` is reported as "not on this computer" and is not called.
