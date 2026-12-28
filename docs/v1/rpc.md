# Ekara v1 RPC contract (v0)

**Transport.** JSON-RPC 2.0 over WebSocket at `ws://127.0.0.1:<port>/rpc?token=<token>`.
- The server prints and opens `http://127.0.0.1:<port>/?token=<token>`. The page reads the token from the URL and keeps it in `sessionStorage`.
- Requests carry `id`. Notifications are server→client messages with no `id`, of the form `{"jsonrpc":"2.0","method":"<event>","params":{…}}`.
- Errors use JSON-RPC error objects: `-32602` for invalid params, `-32000` for an app error (`data.kind` says which).
- Paths are relative to the project root, in POSIX form. Any path that escapes the root is rejected.

## Shared shapes

```ts
type CellKind = "python" | "markdown" | "sql"
type CellState = "ok" | "stale" | "error" | "never_run" | "running" | "queued"
interface Cell { id: string; kind: CellKind; source: string; meta: Record<string,string> }
interface Output   // nbformat v4 output dict; extra MIME types below
interface Actor { kind: "user" | "agent" | "external"; provider?: string; model?: string }
interface RunSummary { run_id: string; cell_id: string; status: "ok"|"error"|"interrupted"|"died";
                       started_at: string; duration_s: number; actor: Actor; error_name?: string }
```

Extra output MIME types, produced by the kernel extension:
- `application/vnd.ekara.table+json`, for pandas DataFrames:
  `{name?: string, shape: [rows, cols], columns: [{name, dtype}], rows: any[][] (first ≤ 500), truncated: bool}`
- `application/vnd.vegalite.v5+json`: a Vega-Lite spec with inline `data.values`.
- `application/vnd.ekara.rowcount+json`: `{inputs: [{name, rows}], outputs: [{name, rows}], new_nulls: {col: n}}` (TR-06).

## Methods

| Method | Params | Result |
|---|---|---|
| `server.hello` | – | `{version, project: {root, name}, notebooks: string[], settings: Settings}` |
| `project.notebooks` | – | `string[]` |
| `notebook.create` | `{path}` | `NotebookView` |
| `notebook.open` | `{path}` | `NotebookView = {path, revision, cells: Cell[], states: {[id]: CellState}, outputs: {[id]: Output[]}, last_runs: {[id]: RunSummary}}` |
| `cell.insert` | `{path, after: string\|null, kind, source}` | `{cell: Cell, revision}` |
| `cell.update` | `{path, id, source?, kind?}` | `{revision}` |
| `cell.delete` | `{path, id}` | `{revision}` |
| `cell.move` | `{path, id, index}` | `{revision}` |
| `notebook.save` | `{path}` | `{revision}` (edits also autosave, debounced ≤ 1 s) |
| `cell.run` | `{path, ids: string[]}` | `{job_id}` (queued; progress via events) |
| `notebook.run_all` | `{path}` | `{job_id}` |
| `kernel.interrupt` | `{path}` | `{}` |
| `kernel.restart` | `{path}` | `{}` (all states → `never_run`) |
| `runs.list` | `{path?, cell_id?, limit?}` | `RunSummary[]` (newest first) |
| `run.get` | `{run_id}` | `{run: RunSummary, code: string, outputs: Output[]}` (citations open this) |
| `data.profile` | `{path, cell_id, column?}` | `{columns: [{name, dtype, nulls, null_pct, distinct, min?, max?, mean?, std?, top?: [[value, count]], histogram?: {bins: number[], counts: number[]}}]}` |
| `settings.get` | – | `Settings` |
| `settings.update` | `Partial<Settings>` | `Settings` |
| `agent.set_key` | `{provider, key}` | `{configured: true}` (stored outside project; never returned) |
| `agent.send` | `{path, message, pins?: string[], thread_id?}` | `{turn_id, thread_id}` |
| `agent.interrupt` | `{turn_id}` | `{}` |
| `agent.threads` | `{path}` | `[{thread_id, title, turns: TurnSummary[]}]` |
| `proposal.accept` | `{proposal_id, run?: boolean}` | `{cells: Cell[], revision, job_id?}` |
| `proposal.reject` | `{proposal_id}` | `{}` |
| `turn.get` | `{turn_id}` | `{turn, context: [{label, kind, tokens, text}], request_payload, usage}` (context inspector) |
| `files.list` | `{limit?}` | `FileEvent[]` (newest first) |
| `files.preview` | `{path}` | `{kind: "text"\|"image"\|"table"\|"binary", text?, data_url?, table?, size}` |
| `files.move` | `{src, dst}` | `{event: FileEvent}` |
| `files.delete` | `{path}` | `{event: FileEvent}` (to `.ekara/trash`) |
| `files.restore` | `{file_event_id}` | `{event: FileEvent}` |
| `usage.summary` | `{days?: number}` | `{total_usd, by_day: [...], by_model: [...], by_feature: [...], records: UsageRecord[]}` |
| `usage.export_csv` | – | `{path}` (written to `.ekara/exports/`) |

```ts
interface Settings {
  model: string                    // "mock/ekara-mock" | "anthropic/claude-opus-5-5" | "openai/<model>" | "openrouter/<model>" | "ollama/<model>"
  review_model?: string
  local_only: boolean
  providers: {[name: string]: {configured: boolean, base_url?: string}}
  theme: "system" | "light" | "dark"
  budget: {per_turn_usd?: number, per_day_usd?: number}
  auto_run_accepted: boolean
}
interface FileEvent { file_event_id: string; ts: string; op: "create"|"modify"|"move"|"delete"|"restore";
  path: string; abs_path: string; size?: number; actor: Actor; run_id?: string; turn_id?: string; diff?: string }
interface UsageRecord { ts; feature; turn_id?; provider; model;
  tokens: {input, cache_read, cache_write, output, thinking}; cost: {usd, source: "reported"|"computed"|"unpriced"|"local"} }
```

## Notifications (server → client)

| Event | Params |
|---|---|
| `cell.queued` / `cell.started` | `{path, id, run_id?}` |
| `cell.output` | `{path, id, output}` (streamed; the client appends) |
| `cell.finished` | `{path, id, run: RunSummary, outputs: Output[]}` (final, authoritative) |
| `cell.states` | `{path, states}` |
| `notebook.changed` | `{path, revision, cells, reason: "external"\|"agent"}` |
| `kernel.status` | `{path, status: "starting"\|"idle"\|"busy"\|"dead"}` |
| `agent.delta` | `{turn_id, text}` |
| `agent.tool_call` | `{turn_id, tool_call_id, name, input, status: "running"\|"done"\|"error", result_summary?}` |
| `agent.proposal` | `{turn_id, proposal_id, cells: [{kind, source, after?}], rationale}` |
| `agent.turn_finished` | `{turn_id, answer, citations: [{marker, run_id, figure, valid, reason?}], uncited: string[], usage: UsageRecord[], status: "ok"\|"error"\|"interrupted"\|"refused"}` |
| `file.changed` | `{event: FileEvent}` |
| `usage.recorded` | `{record: UsageRecord}` |

## Mock provider behaviour (deterministic, for tests and demos)

The mock provider is `model = "mock/ekara-mock"`. It follows the agent loop's tool protocol:
1. On a user message, it calls `notebook_read`. If a DataFrame variable exists in the outputs (`application/vnd.ekara.table+json` with `name`), it calls `propose_cells` with one Python cell, `<name>.describe()`. Otherwise it proposes `print("hello from mock")`. It then finishes with "I proposed 1 cell. Accept it to run."
2. When the turn is a continuation after accepted cells ran (the loop continues automatically when `auto_run_accepted` is on, or the user sends "continue"), it calls `cell_read_output` and answers with one figure from that output followed by `⟦run:<run_id>⟧`.
3. It reports fake usage of `{input: 100, output: 20}`, priced from `prices.toml`'s `mock/ekara-mock` row at $0.

It never makes network calls.
