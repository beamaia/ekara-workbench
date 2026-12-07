# 00 · Architecture

Status: initial design, 2026-12-07. Every feature design in this folder builds on the concepts defined here.

## Shape

```
┌────────────── ekara-app (Tauri 2 · React · TypeScript) ──────────────┐
│ views only: notebook · chat · run log · files · usage · grid · charts │
└────────────── JSON-RPC 2.0 over WebSocket (localhost) ───────────────┘
┌────────────── ekara-core (Python ≥ 3.11, pip-installable) ───────────┐
│ project service ── notebook runner ── kernel sessions (jupyter)      │
│ event bus ── run log ── output store ── file activity ── usage ledger│
│ agent loop ── providers (LiteLLM, Agent SDK) ── reviewers ── MCP     │
│ documents (Docling/GROBID) ── plugin host                            │
└──────────────────────────────────────────────────────────────────────┘
```

**The core does all the logic. The app only renders it.**
- Everything the app can do, a script can do with `import ekara_core`, or from the CLI.
- This is why M1 was headless. Each feature is tested in Python before it gets a UI.

**One core process per open project.**
- The app starts `ekara-core serve --project <dir>` as a Tauri sidecar. It is built with PyInstaller for releases and runs from the project venv in development.
- The sidecar prints `{"port": N, "token": "<random>"}` on stdout.
- The app connects to `ws://127.0.0.1:N/rpc?token=…`. No other process can talk to it without that per-launch token.

## The project folder is the database

```
my-project/
  analysis.py                 notebooks (percent format, docs/spec/notebook-format.md)
  .venv/                      managed Python env (uv)
  .ekara/
    runlog.jsonl              every cell run (exists, M1)
    outputs/<cell>/<hash>.json   cached outputs (exists, M1)
    runs/<run_id>/            per-run outputs + executed code (M4, for citations)
    events/files.jsonl        file activity log (FS)
    events/usage.jsonl        token / cost ledger (UC)
    turns/<turn_id>.json      agent turns: messages, tool calls, context sent (TR-05)
    reviews/<review_id>.json  cross-model reviews (TR-10)
    scratch/<session>/        agent and Claude Code temp files (FS-04, CC-04)
    trash/                    restorable deletions (FS-05)
    papers/                   parsed documents + vector index (DOC)
    memory.md                 project memory, user-editable (CX-04)
    settings.toml             project settings (models, reviewers, budgets)
```

The folder layout follows four rules:
- **Logs are append-only JSONL with a `v` field.** Readers ignore unknown keys. This is the M1 run-log rule, and it applies to every log here.
- **Blobs are content-addressed or keyed by id.** Writes are atomic: a temp file, then `os.replace`. Use `ekara_core._fsutil.atomic_write_text`.
- **Nothing leaves the folder** unless a provider call is made, and every provider call is logged as a turn with usage.
- **`.ekara/` is git-ignored by default.** `ekara export` bundles a reproducible snapshot when you want to share one.

## Identifiers and actors

| Id | Format | Meaning |
|---|---|---|
| `cell_id` | `c` + 6 hex (M1) | stable cell identity in the notebook file |
| `session_id` | uuid hex (M1) | one kernel lifetime; restart → new session |
| `run_id` | uuid hex (M1) | one execution of one cell |
| `turn_id` | `t-` + ulid | one agent turn (user message → final answer) |
| `tool_call_id` | provider's id | one tool call inside a turn |
| `review_id` | `r-` + ulid | one cross-model review |
| `file_event_id` | ulid | one file create/modify/move/delete |

**Actor.** Every run, file event, review and usage record carries an `actor`:
- `{"kind": "user"}`
- `{"kind": "agent", "provider": "anthropic", "model": "claude-opus-5-5"}`
- `{"kind": "claude-code", "model": …, "session": …}`
- `{"kind": "reviewer", …}`

This replaces M1's `author` string (see the M1 follow-ups) and satisfies NB-07.

## The event bus

The core publishes typed events. The app subscribes over JSON-RPC notifications, and the CLI prints them. Each event is a dataclass in `ekara_core.events` with a JSON schema exported for the TypeScript side.

| Event | Emitted by | Used for |
|---|---|---|
| `cell.started` / `cell.output` / `cell.finished` | runner (`on_result` hook from M1) | live notebook, run log |
| `cell.states` | runner after any change | stale badges |
| `file.changed` | file watcher, agent tools, Claude Code adapter | files panel |
| `agent.delta` / `agent.tool_call` / `agent.turn_finished` | agent loop, Claude Code adapter | chat, run log |
| `review.finished` | reviewer | review badges on proposals |
| `usage.recorded` | every provider adapter | usage meters |
| `kernel.status` | kernel session | busy / idle / dead indicator |

## Concurrency model

The M1 kernel session is not reentrant, so execution is serialized:
- Each `KernelSession` gets one executor thread with a job queue. `execute` calls are queued on it.
- `interrupt()` is the only call that is safe from any thread.
- The JSON-RPC server is asyncio. Blocking core calls run on the executor or a worker pool and report back through the event bus.
- Agent turns run as asyncio tasks. Their tool calls (run cell, read output) go through the same execution queue as a person clicking Run, so a person and an agent never race on one kernel.

## Wire protocol

The protocol is JSON-RPC 2.0. Method names are `area.verb`, for example `notebook.open`, `cell.run`, `cell.states`, `agent.send`, `files.list`, `usage.summary`. The method list and every payload schema live in `docs/spec/rpc.md`, which is versioned like the file format and needs an RFC to break. The TypeScript client types are generated from the Python dataclasses, so the two sides never drift.

## Cross-cutting rules (from the spec)

- **Licensing:** Apache-2.0 core, and no GPL or AGPL dependencies. The license check from M1 runs in CI. (NF-01)
- **Privacy:** offline with a local model. No account. No telemetry unless opted in. (NF-02, NF-03)
- **Themes:** exactly two, light and dark, from one token file. Plugins get the tokens. (UI-01–05)
- **Verifiability:** any number the agent states cites a run. Any file it writes is logged. Any code it writes can be reviewed by another model family. (TR, FS, CC)

## Design index

| Doc | Area |
|---|---|
| [01-notebook-and-execution](01-notebook-and-execution.md) | NB, APP-03 |
| [02-desktop-app-and-ui](02-desktop-app-and-ui.md) | APP, UI |
| [03-data-viewing](03-data-viewing.md) | DV, TR-06 |
| [04-agent-and-models](04-agent-and-models.md) | AG, CX |
| [05-trust-and-review](05-trust-and-review.md) | TR |
| [06-documents-and-papers](06-documents-and-papers.md) | DOC |
| [07-files-and-scratch](07-files-and-scratch.md) | FS |
| [08-claude-code](08-claude-code.md) | CC |
| [09-usage-and-cost](09-usage-and-cost.md) | UC |
| [10-plugins-and-integrations](10-plugins-and-integrations.md) | INT |
| [11-pack-data-analyst](11-pack-data-analyst.md) | DA |
| [12-pack-ml-engineer](12-pack-ml-engineer.md) | ML |
| [13-pack-computer-vision](13-pack-computer-vision.md) | CV |
| [14-open-source-and-quality](14-open-source-and-quality.md) | NF |
