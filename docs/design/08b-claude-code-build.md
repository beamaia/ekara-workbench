# 08b · Claude Code driver: build notes (2026-12-31)

The user asked for the T3 Code approach: Ekara drives the user's own installed `claude` CLI, which is signed in with their own Claude account or plan. This doc is binding for the build. Doc 08 remains the base design, and this doc settles its open questions.

## Decisions
- **Approach.** The Claude Code driver ships in this build, covering CC-01, CC-02, CC-04, CC-05, CC-06 and CC-07. CC-08, `ekara hooks install`, is in scope only if time allows.
- **Vendor terms are disclosed, not hidden.** Ekara never reads, stores, proxies or refreshes Claude credentials, and never offers its own Claude sign-in. Sign-in stays entirely inside the user's `claude` CLI. The provider card in Settings and the README say:
  > Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.
- **Branding.** Label it "Claude Code (your install)". The Ekara UI must never look like Claude Code itself, and must not use Claude Code ASCII art or logos.
- **Notebook writes.** Direct `Write`/`Edit`/`MultiEdit`/`NotebookEdit` calls on an Ekara notebook (`*.py` with the `# %%` header, or `.ipynb`) are **denied** through `can_use_tool`. The denial message steers the model to `ekara_propose_cells` or `ekara_propose_plan`. Proposals, reviews and citations then work exactly as with the built-in agent.

## Implementation
- **SDK.** Use `claude-agent-sdk` (Python), with `cli_path` set to the detected `claude`. If its licence doesn't pass `scripts/check_licenses`, or the SDK can't do what's needed, fall back to `claude -p --output-format stream-json --input-format stream-json --verbose` as a subprocess. Record the choice in the report.
- **Detection.** `providers.list` gains `{id: "claude-code", available, version, cli_path, reason?}`.
  - `available` requires `claude --version` to be at least the minimum supported version.
  - If the CLI reports that it isn't signed in, `reason` is "Run `claude` once in a terminal and sign in", with no other auth handling.
  - The model menu shows "Claude Code (your install)", and its sub-choice is the CLI's default model or the aliases `opus` and `sonnet`.
- **Ekara MCP server.** It runs in-process through the SDK's MCP support, or `ekara-core mcp` over stdio for the subprocess fallback. It exposes:
  - the doc 08 tools
  - `ekara_propose_plan`, for multi-section plans as in doc 15
  - `ekara_notebook_read`
  - `ekara_data_slice`
  The tools reuse the existing manager code paths, so proposals, plans, runs and citations are identical to the built-in agent.
- **Tools.**
  - Allowed: Read, Grep, Glob and Ekara MCP tools.
  - Through `can_use_tool`, following doc 08 §Permissions: Bash, Write, Edit and the rest.
  - An approval Ekara must ask the user about raises `agent.permission_request {turn_id, request_id, tool, summary, path?}`. The UI answers with `agent.permission_respond {request_id, allow, remember_for_session?}`.
  - Every file touched is attributed to the turn (FS-01 to FS-03).
  - `TMPDIR` points to scratch (CC-04).
- **Sessions.** Each Ekara thread stores its Claude Code `session_id`, and follow-up turns resume that session. Interrupt maps to the SDK's interrupt.
- **Usage.** Tokens come from the result message.
  - The cost the SDK reports is shown as "API-equivalent $X (not billed by Ekara)".
  - When the CLI reports plan limit windows, `usage.limits` publishes them. Otherwise it shows "not reported".
  - Never estimate.
- **Review.** Proposals and edited files get cross-model review with `author_family="anthropic"`.

## Tests
CI has no real sign-in, so tests use a **fake `claude` executable**: a script that speaks the stream-json protocol the driver uses and replays scripted turns.

The tests cover:
- detection, including a missing CLI, an old version, and a CLI that isn't signed in
- a turn with text and a cited figure through `ekara_run_cells`
- `ekara_propose_plan`, then a partial accept
- a direct notebook `Write` that is denied and steered to a proposal
- a write outside the project, which raises a permission request; both deny and allow, round-tripped
- Bash writing a file, attributed to the turn
- resume across two turns
- interrupt
- usage labelled as API-equivalent

UI tests cover:
- the provider card with its disclosure text and status
- the model menu entry
- the permission prompt, which is keyboard-accessible and has zero axe violations in both themes

In this container, a manual smoke test with the real CLI is allowed only if it is already signed in. Never sign in on the user's behalf.
