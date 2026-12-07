# 08 · Claude Code

Requirements: CC-01–08, UC-04, FS-07. Reference implementation: T3 Code (MIT), `apps/server/src/provider/` and `orchestration-v2/Adapters/ClaudeAdapterV2.ts`.

## Driver (CC-01)

`ClaudeCodeDriver` implements the `AgentDriver` interface (doc 04) on top of the **Claude Agent SDK for Python** (`claude-agent-sdk`). This is the Claude Code harness packaged as a library, and it runs the user's installed `claude` executable:

- **Sign-in.** The user's own sign-in (`claude auth login`) or `ANTHROPIC_API_KEY`. Ekara never reads or stores Claude credentials. It only checks that `claude` is installed and reports the auth status the CLI gives.
- **Working directory.** `cwd` is the project root.
- **Environment.** Set at spawn (CC-04):
  - `TMPDIR`, `TEMP`, `TMP` → `.ekara/scratch/<session>/`
  - `EKARA_PROJECT` and `EKARA_RPC` (for the MCP server, below)
- **Instructions.** A project-level instruction file, `.ekara/claude/EKARA.md`, is appended through the SDK's system-prompt option. It says:
  - use scratch for temp files
  - cite Ekara runs for figures
  - propose notebook changes through Ekara tools instead of rewriting `.py` notebooks
- **Version.** The driver checks the `claude` version against a minimum supported version and shows a maintenance notice when it is older, as T3 does.

## Events → Ekara (CC-02)

The SDK streams messages. The driver maps them to `AgentEvent`s:

| SDK message | Ekara |
|---|---|
| assistant text / thinking updates | `Delta` |
| `tool_use` (Write, Edit, NotebookEdit, Bash, Read…) | `ToolCall` → run log; Write/Edit/NotebookEdit → `file.changed` with `tool_call_id` |
| `tool_result` | `ToolResult` |
| result message (`usage`, `modelUsage`, cost when reported) | `Usage` (doc 09), `TurnFinished` |

Claude Code's own edits to files use the same diff and history machinery as doc 07.

## Permissions and the write boundary (CC-05)

The driver installs the SDK's `canUseTool` callback in every mode, as T3 does:
- **Read tools.** Allowed.
- **Write and Edit tools.** Allowed when `realpath(file_path)` is inside the project root. Otherwise the call raises an Ekara approval prompt with the full path, and the answer goes back to the SDK.
- **Bash.** Allowed by default inside the project. A command is matched against a deny list (`rm -rf /`, `git push --force`, and similar) and a "requires approval" list taken from the user's settings. Files it writes are caught by the watcher (CC-03).
- **Plan mode.** The Ekara UI exposes Claude Code's permission modes as a single selector.

## Review (CC-06)

When a Claude Code turn finishes with file edits, the changed files' diff is sent to cross-model review (doc 05 §6) with `author_family="anthropic"`. That means a non-Anthropic reviewer is preferred. Findings are attached to the turn.

## Ekara MCP server (CC-07)

`ekara-core mcp` serves an MCP server, over stdio or streamable HTTP. The driver adds it to the SDK's `mcp_servers`, and `ekara hooks install` adds it to `.claude/settings.json` for terminal use. Tools:

| Tool | Effect |
|---|---|
| `ekara_cell_states(notebook)` | read |
| `ekara_read_output(cell_id)` | read (digest, as CX-02) |
| `ekara_propose_cells(notebook, cells)` | creates a proposal (TR-04) |
| `ekara_run_cells(notebook, cell_ids)` | runs accepted cells; returns run ids |
| `ekara_cite(run_id)` | returns the citation marker for a run |

With these tools, Claude Code's figures come from Ekara runs, and its answers carry `⟦run:…⟧` markers that Ekara verifies (TR-01).

## Outside Ekara (CC-08)

`ekara hooks install` writes project hooks to `.claude/settings.json`:
- **`PostToolUse` for `Write|Edit|MultiEdit|NotebookEdit`.** It runs `ekara-core hook post-tool-use`, which reads the hook's JSON from stdin (tool name, tool input with `file_path`, session id, cwd) and appends a file event. If no Ekara process is running, the event goes into `.ekara/events/files.jsonl` directly. This needs no Ekara process running.
- **`SessionEnd`.** It records the session's usage, from the transcript summary if available (UC-08, v2).
- **Compatibility.** Existing user hooks are preserved, and the file is edited as JSON, not overwritten. `ekara hooks uninstall` removes only Ekara's entries.

## Subscription limits (UC-04)

The SDK's usage endpoint reports plan windows (5-hour session, weekly) and overage spend, which is how T3 reads them. The driver polls it after each turn and on demand, and publishes `usage.limits`. Ekara never estimates plan limits itself. If the SDK doesn't report them, it shows "not reported".

## Open questions

- **Vendor terms.** Running a user's subscription-backed Claude Code inside a third-party app follows T3's precedent, but Anthropic's current terms need confirming before release notes promise it.
- **Concurrent edits.** Claude Code edits notebook `.py` files directly when asked. Should the driver intercept `Write` and `Edit` on a notebook and turn them into a proposal instead? The current plan is to deny direct writes to open notebooks and steer the model to `ekara_propose_cells`.
