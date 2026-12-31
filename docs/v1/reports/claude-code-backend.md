# Claude Code driver: backend report (contract v0.8)

Branch `claude-code-driver`, worktree `/home/user/ekara-cc`. Spec: docs/design/08-claude-code.md, plus 08b-claude-code-build.md, which takes precedence. Ekara drives the user's own installed `claude` CLI with that CLI's own sign-in. Ekara never reads, stores, proxies or refreshes Claude credentials, and has no Claude sign-in of its own.

## Deviations and decisions (read first)

1. **Driver: the stream-json subprocess fallback, not `claude-agent-sdk`.** The SDK's licence passes `scripts/check_licenses` (MIT, and so are its dependencies). However, its wheel (0.2.205) bundles a 313 MB Claude Code binary, which comes under Anthropic's own terms. Depending on the SDK would make every Ekara install ship and redistribute Claude Code, which goes against 08b's "your install" decision and its vendor-terms disclosure. So the driver runs the detected CLI directly with `--input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool=stdio`, and speaks the same control protocol the SDK speaks: `initialize`, `can_use_tool`, `hook_callback`, `mcp_message` and `interrupt`. The SDK was added to check its licence, then removed again; `pyproject.toml` and `uv.lock` are unchanged.
2. **The Ekara MCP server runs in-process.** It uses the CLI's SDK-MCP channel (`--mcp-config '{"mcpServers":{"ekara":{"type":"sdk","name":"ekara"}}}'`, served through `mcp_message` control requests), rather than `ekara-core mcp` over stdio. This means there is no second process and no `EKARA_RPC`: the server token never lands in the environment of Claude Code's Bash tool. `EKARA_PROJECT` and `EKARA_SCRATCH` are set.
3. **PreToolUse hook guard on top of `can_use_tool`.** `can_use_tool` is only consulted when the CLI itself would prompt. Without the hook, a user's own `allow` rules in `~/.claude/settings.json` (for example `Write(*)`) would skip the notebook denial. So the driver also registers a PreToolUse hook (matcher `Write|Edit|MultiEdit|NotebookEdit|Bash`) over the control protocol. Both use the same rule function. The hook denies, or returns `ask` so that calls needing the user still reach `can_use_tool`.
4. **Only two permission modes: `default` and `plan`** (`settings.claude_code.permission_mode`). `acceptEdits` and `bypassPermissions` would skip `can_use_tool`. `acceptEdits` would add nothing anyway, because Ekara's rules already allow writes inside the project. In plan mode, `ExitPlanMode` asks the user.
5. **The CLI path never comes from project settings.** The driver uses the `EKARA_CLAUDE_CLI` environment variable if it is set (and then nothing else), otherwise `claude` on PATH, then the usual install locations. This way, opening a project cannot make Ekara run a different program. The minimum version is 2.0.0, the same as the SDK's.
6. **Actor.** It is `{kind: "agent", provider: "claude-code", model: <alias>}`, not doc 00's `kind: "claude-code"`. This keeps the `Actor` enum and the proposal accept path (`agent:claude-code/<alias>` cell meta) unchanged. The real model id (for example `claude-sonnet-5-6`) is on the usage records and in `turn.cc.model`.
7. **Usage.** The cost is `{source: "api_equivalent", billed: false, label: "API-equivalent $X (not billed by Ekara)"}`. These records are left out of `total_usd`, the daily budget and the groups' `usd`, and are summed in a new `api_equivalent_usd` instead. `context.used` comes from the turn's last model call, because the CLI's totals add up the whole turn.
   - Plan limits come only from the CLI's `rate_limit_event`. There is no separate usage endpoint to poll from the CLI, so `usage.limits` reports `{reported: false, note: "not reported"}` until such an event arrives. This state is held in memory only.
8. **One CLI process per turn, resumed with `--resume <session_id>`.** The thread's session id is saved in the turn record, so resuming also works after the server restarts. There is no long-lived process.
9. **Additions beyond the spec:**
   - Writes into `.ekara/` are denied, except in `.ekara/scratch/`.
   - `ToolSearch` and the CLI's other read-only tools are allowed.
   - WebFetch, WebSearch and unknown tools ask the user. This follows the privacy rule.
   - "Remember for this session" lasts for the thread and covers: the same folder for writes outside the project, the same command for Bash, the same host for WebFetch, and the same tool otherwise.
10. **Not built: CC-08** (`ekara hooks install`, a terminal `ekara-core mcp`). 08b marks it as only if time allows.

## What was built

- **`agent/claude_code/__init__.py`: detection.**
  - Runs `claude --version`, then `claude auth status --json`, and reads only `loggedIn`.
  - A signed-out CLI gives exactly "Run `claude` once in a terminal and sign in". It also covers a missing CLI, an old version, and a CLI that has no `auth` command (`auth: "unknown"`).
  - Results are cached for 60 s.
  - The CLI's environment is the user's own, minus `EKARA_*` internals.
- **`agent/claude_code/policy.py`: the rules.**
  - Read tools: allowed.
  - Write tools on an Ekara notebook: denied. An Ekara notebook is a `.ipynb`, a `.py` with `# %%` headers (including a Write whose new content has them), or any notebook open in Ekara. The model is steered to `ekara_propose_cells` / `ekara_propose_plan`.
  - Other writes: allowed inside the project, asked about outside it.
  - Bash: a deny list (`rm -rf /` or `~`, `sudo`, `git push --force`/`-f`, `mkfs`, `dd of=/dev/…`, fork bomb, `shutdown`), then ask rules: a download piped into a shell, plus `claude_code.bash_approval` globs. Everything else is allowed.
- **`agent/claude_code/tools.py`: the Ekara MCP tools.** `ekara_notebook_read`, `ekara_cell_states`, `ekara_read_output`, `ekara_propose_cells`, `ekara_propose_plan`, `ekara_run_cells`, `ekara_cite` and `ekara_data_slice`. Each takes an optional `notebook` and calls the built-in agent's `_tool_*` code, so proposals, plans, reviews, runs and citations are the same objects.
- **`agent/claude_code/driver.py`: the turn.**
  - The process has a reader thread, and each control request is handled on its own thread.
  - Partial text deltas become `agent.delta`. `tool_use` and `tool_result` become `agent.tool_call` events with a `permission` field.
  - `rate_limit_event` becomes `usage.limits`. The result message becomes usage records.
  - Interrupt sends the CLI's `interrupt`, and the process is killed after 15 s if needed.
  - TMPDIR, TEMP and TMP point to `.ekara/scratch/cc-<thread>/`.
  - `.ekara/claude/EKARA.md` is written once (the user can edit it) and appended with `--append-system-prompt`, together with the path of the open notebook.
- **`agent/manager.py`.**
  - `claude-code/<alias>` models are routed to the driver.
  - New methods: `ask_permission`, `permission_respond`, `agent.permission_resolved`, and the per-thread session rules.
  - `cc_session_of` handles resume; `set_limits` and `limits` handle plan limits.
  - The TurnSummary gains `driver`, `session_id` and `file_review`.
  - Continuations after accepted cells ran go through the same driver and resume the thread's session.
- **`project/files.py`: per-tool-call attribution windows.**
  - A window opens at hook time, before the tool can run. A denied call gets no window.
  - Write and Edit windows claim only their target file.
  - A 50 ms allowance covers the coarse mtime clock.
  - Events carry `tool_call_id`. Approved writes outside the project are recorded with `outside_project: true`.
- **`project/service.py`.** New RPCs `providers.list`, `agent.permission_respond` and `usage.limits`. After a Claude Code turn, the files it changed in the project (not scratch) are sent to cross-model review as diffs. `review.finished` then carries `kind: "files"`, `turn_id` and `paths`, and the review is attached to the turn.
- **Other files.**
  - `agent/review.py`: `claude-code` belongs to the family `anthropic` (so a non-Anthropic reviewer counts as independent), file diffs are now reviewable, and mock findings carry `path`.
  - `usage/ledger.py`: the `api_equivalent` cost source.
  - `project/settings.py`: the `claude_code` settings.
  - `make_provider` refuses `claude-code`, since it can't be a reviewer.
- **`docs/v1/rpc.md` → v0.8:** three methods, three events, the `permission` field on tool calls, FileEvent, UsageRecord, Settings and TurnSummary additions, plus a "Changes in v0.8" section.

## Tests

The fake CLI, `core/tests/server/fake_claude.py`, is a Python script behind a shell wrapper. It speaks stream-json and the control protocol (initialize, the MCP handshake, `hook_callback`, `can_use_tool`, interrupt) and replays scripted turns, using `{{templates}}` to refer to earlier tool results. `conftest.py` points `EKARA_CLAUDE_CLI` at a missing path, so no test can reach the real CLI.

| Spec item | Test |
|---|---|
| Detection: missing, old, not signed in (plus no `auth`, and local-only) | `test_detection` |
| Text turn, resume across two turns, usage labelled API-equivalent, plan limits | `test_text_turn_resume_usage_and_limits` |
| A cited figure through `ekara_run_cells` (with `ekara_cite`), and the proposal reviewed with author family anthropic | `test_cited_figure_through_run_cells` (needs a kernel) |
| `ekara_propose_plan`, then partial accept | `test_plan_then_partial_accept` |
| A direct notebook Write/Edit denied and steered to a proposal | `test_notebook_write_denied_and_steered` |
| A write outside the project: deny and allow round-tripped, and remember-for-session | `test_outside_write_asks_the_user` |
| Bash writing a file attributed to the turn and tool call; scratch; Write attributed; deny list; file-edit review | `test_bash_and_write_attributed_and_reviewed` (watcher on) |
| Interrupt | `test_interrupt` |
| CLI failure (sign-in hint) | `test_cli_errors_end_the_turn` |
| Settings | `test_settings_claude_code` |
| Policy rules | `core/tests/agent/test_claude_code_policy.py` (4 tests) |

The Claude Code file ran 15 times in a row with no failures, after the attribution races below were fixed.

Results:
- `uv run --project core pytest core/tests scripts/tests -q`: **306 passed**.
- `ruff check`: clean.
- `check_licenses`: 0.

## Real-CLI smoke test

The `claude` CLI here (2.1.358) was already signed in. Only `loggedIn: true` was read from `claude auth status`. Two minimal turns ran on alias `sonnet`, which resolved to `claude-sonnet-5-6`:
1. A plain reply: status ok, answer "OK", the session id was recorded, the `ekara` MCP server was `connected`, and the cost read "API-equivalent $0.1493 (not billed by Ekara)".
2. A turn that called `ekara_notebook_read` through the in-process MCP server: status ok, answer "1" (correct for the one-cell notebook), and the tool summary read "1 cells, 0 DataFrames".

These turns used the account the CLI in this container is signed in to. No sign-in was done and no credentials were touched.

## Notes and risks

- **Workspace trust.** In stream-json mode, Claude Code shows no workspace-trust prompt, so a project's own `.claude/settings.json` hooks run. That is Claude Code's own model, but worth a line in the release notes.
- **Bash outside the project.** Bash can still write outside the project. The watcher sees only the project, so those files are not attributed. The deny list is a guard, not a sandbox.
- **Attribution.** An edit the user makes in the project while a Claude Code tool is running is credited to that tool call. This is the same trade-off as the run windows for cells. Two races were fixed:
  - **Coarse mtime clock:** a file's mtime can read a few ms before the window opens, so windows start 50 ms early.
  - **Windows opened late:** a window could open after its tool had already run. Windows are now opened at hook time, and Write/Edit windows claim only their own path.
- **Environment.** My `uv sync` removed `matplotlib` from this worktree's venv. matplotlib is not declared on this branch (`ekara-workbench` has it as an uncommitted dev dependency). I reinstalled it into the venv with `uv pip install`, and no project file changed. Whoever merges should make sure the dev dependency gets committed.
- **Earlier work.** The usage-limit pause interrupted this round. All of the earlier uncommitted work was intact afterwards, and nothing was redone.
