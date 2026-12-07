# 04 · Agent & models

Requirements: AG-01–08, CX-01–05. Related: TR (doc 05), CC (doc 08), UC (doc 09).

## Shape

Ekara's own agent loop runs inside the core. External agents such as Claude Code (doc 08) and the ACP agents are **drivers** behind the same interface. The chat panel, the run log and the usage ledger don't care which one is running.

```python
class AgentDriver(Protocol):
    def start_turn(self, turn: TurnRequest) -> AsyncIterator[AgentEvent]: ...
    def interrupt(self, turn_id: str) -> None: ...

# AgentEvent = Delta | ToolCall | ToolResult | Proposal | Usage | TurnFinished | Refusal
```

The drivers:

| Driver | Runs | Notes |
|---|---|---|
| `EkaraAgent` | Ekara's own loop over the provider layer | default |
| `ClaudeCodeDriver` | Claude Agent SDK, using the user's `claude` binary | doc 08 |
| `AcpDriver` | Codex CLI, Gemini CLI and others over ACP | AG-06, v1 |

## Provider layer (AG-01–04)

A `Provider` turns one model request into streamed events plus a normalized `Usage` record:

| Provider | Implementation | Why |
|---|---|---|
| Anthropic | official `anthropic` Python SDK | exact usage fields, prompt caching, refusal fallbacks, count_tokens |
| OpenAI, Google (incl. `gemini-4-neon`), DeepSeek, Mistral… | LiteLLM | one adapter for the long tail |
| OpenRouter | LiteLLM (`openrouter/...`) | one credit balance across providers |
| Local | Ollama / vLLM through LiteLLM | local-only mode |

Anthropic is the default provider, so it gets a first-class adapter instead of a shim. That way caching, `stop_reason == "refusal"` handling and the usage fields aren't lost in translation. Notes from the current API:
- `claude-opus-5-5` uses adaptive thinking, and thinking cannot be disabled; effort is the control, with `medium` as the default.
- Forced `tool_choice` returns a 400. Use `auto` with strict tools.
- Check `stop_reason` before reading content.
- Opt into server-side refusal fallbacks.
- Stream everything.

**Keys (AG-02).**
- Keys are stored in the OS keychain through `keyring`, under `ekara/<provider>`.
- They never go in `settings.toml`, never appear in logs, and are never sent to another provider.
- Settings show only "configured ✓".

**Local-only mode (AG-04).** A project or global switch that removes every remote provider from the registry, so a remote call is impossible rather than just forbidden. The title bar shows a lock.

**Read-only by default (AG-05).** Tools that write to an external system (warehouse DDL, MLflow model promotion, CVAT task creation) declare `effects="write"` and always require approval, whichever agent calls them.

**Routing (AG-07, v1).** `settings.toml` maps task kinds to models:

```toml
[routing]
chat     = "anthropic/claude-opus-5-5"
summarize_output = "anthropic/claude-haiku-5-5"
review   = "google/gemini-4-neon"      # different family on purpose (TR-10)
local_fallback = "ollama/qwen3-coder:14b"
```

## The agent loop

The loop is a manual tool loop with no Tool Runner, because the proposal and approval steps need full control:

1. **Assemble the context** (below) and send a streamed request with Ekara's tools.
2. **Handle tool calls.** Each is executed by the core and emitted as an event:
   - `notebook.read` and `cell.read_output`: read-only, auto-approved.
   - `cell.propose`: creates proposed cells (TR-04). Nothing runs until the user accepts, unless "auto-run accepted cells" is on.
   - `cell.run`: runs only cells the user accepted, through the normal execution queue.
   - `data.profile`, `data.sample`: read-only.
   - `files.write`: limited to the project folder, logged (FS).
   - `docs.search`, `docs.read_span`: documents (doc 06).
   - MCP tools: from servers configured in the project (INT-01), each labelled `effects=read|write`.
3. **Run results return to the model** as tool results. Large outputs are summarized first (CX-02).
4. **Finish the turn.** The final answer's numbers are checked for citations (TR-01, doc 05), and the turn is saved to `.ekara/turns/<turn_id>.json`.

## Context assembly (CX-01–03)

Context is built in a fixed order, so prompt caching hits:

```
system (frozen per project version)  → tools (sorted, stable)  → project memory (CX-04)
→ pinned items (@-mentions)  → conversation  → this turn's message
```

- **Pinned items.** `@c7a8b9c` puts in the cell's source. `@c7a8b9c.output` puts in an output digest. `@paper:attention.pdf#eq3` puts in a document span. `@run:<id>` puts in a run record.
- **Output digests (CX-02).**
  - A dataframe becomes its schema, shape, a profile and 20 sample rows.
  - A chart becomes its spec plus the aggregated data.
  - An error becomes the ename, evalue and the last traceback frame.
  - Each digest records the exact bytes sent, and the user can expand it to the full output.
- **The context inspector (TR-05)** shows every block above for a turn, with token counts per block. That is the "see what Claude saw" feature.
- **Pre-send estimate (CX-03).** Before sending, count tokens (Anthropic `messages.count_tokens`; otherwise the LiteLLM tokenizer, labelled as an estimate). Show the tokens and the estimated cost next to the send button (doc 09).

## Project memory (CX-04, v1)

`.ekara/memory.md` is a user-editable markdown file holding metric definitions, table notes and data quirks. The agent can propose edits to it as a diff, but it never writes the file silently. The file is loaded into every turn after the tools block, so it's cached.

## Threads (CX-05, v1)

Several named threads per notebook, each with its own conversation and the same project context. Thread storage is just a turn list.

## Open questions

- Run the loop on asyncio in-process, or in a separate worker process to isolate crashes? Start in-process.
- Should ACP agents' tool calls be mediated by Ekara (Ekara serves `fs/*` to them) or only observed? See doc 08 and FS-07.
