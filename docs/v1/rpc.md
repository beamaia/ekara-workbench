# Ekara v1 RPC contract (v0.1)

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
| `agent.estimate` | `{path, message, pins?, thread_id?}` | `{model, tokens, usd: number\|null, source: "estimate", price_table, blocks: [{label, kind, tokens}]}` (CX-03 pre-send estimate; ≈4 chars/token, input cost of the first request only) |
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
| `files.scratch` | – | `[{session, path, abs_path, size, mtime}]` (FS-06: files in `.ekara/scratch/`) |
| `review.get` | `{review_id}` | `Review` (full record, incl. `request_payload` and `usage`) |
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
| `notebook.changed` | `{path, revision, cells, reason: "external"\|"agent", conflicts: string[]}` |
| `kernel.status` | `{path, status: "starting"\|"idle"\|"busy"\|"dead"}` |
| `agent.turn_started` | `{turn_id, thread_id, path, kind: "user"\|"continuation", message, continuation_of?}` |
| `agent.delta` | `{turn_id, text}` |
| `agent.tool_call` | `{turn_id, tool_call_id, name, input, status: "running"\|"done"\|"error", result_summary?}` |
| `agent.proposal` | `{turn_id, proposal_id, path, cells: [{kind, source, after?}], rationale}` |
| `proposal.updated` | `{proposal_id, status: "accepted"\|"rejected", cell_ids?}` |
| `agent.turn_finished` | `{turn_id, thread_id, answer, citations: [{marker, run_id, figure, valid, reason?}], uncited: string[], usage: UsageRecord[], status: "ok"\|"error"\|"interrupted"\|"refused", error?}` |
| `review.finished` | `{proposal_id, review: ReviewSummary}` |
| `file.changed` | `{event: FileEvent}` |
| `usage.recorded` | `{record: UsageRecord}` |

## Mock provider behaviour (deterministic, for tests and demos)

The mock provider is `model = "mock/ekara-mock"`. It follows the agent loop's tool protocol:
1. On a user message, it calls `notebook_read`. If a DataFrame variable exists in the outputs (`application/vnd.ekara.table+json` with `name`), it calls `propose_cells` with one Python cell, `<name>.describe()`. Otherwise it proposes `print("hello from mock")`. It then finishes with "I proposed 1 cell. Accept it to run."
2. When the turn is a continuation after accepted cells ran (the loop continues automatically when `auto_run_accepted` is on, or the user sends "continue"), it calls `cell_read_output` and answers with one figure from that output followed by `⟦run:<run_id>⟧`.
3. It reports fake usage of `{input: 100, output: 20}`, priced from `prices.toml`'s `mock/ekara-mock` row at $0.

It never makes network calls.

## Cross-model review (stretch, TR-10–12)

Every proposal gets a review. With `review_model` set, that model reviews the proposed cells in the background; otherwise the review is `unavailable` ("no reviewer available"). The proposal objects in `agent.threads` carry the latest `review` summary.

```ts
interface ReviewSummary { review_id: string; status: "pending"|"done"|"error"|"unavailable"; reason?: string;
  verdict?: "ok"|"concerns"|"reject"; findings?: [{severity: "high"|"medium"|"low", line?: number, kind: string, text: string}];
  reviewer_model?: string; reviewer_family?: string; author_family: string; independent: boolean }
```

`independent` is true only when the reviewer's model family differs from the author's (TR-12): show "independent review · <model>" or "same-family review · not independent". Review calls are usage records with `feature: "review"`. The mock reviewer (`review_model = "mock/ekara-mock"`) flags drops, unseeded samples and filters deterministically.

## Changes in v0.1 (backend round 1)

All changes are additive; nothing in v0 was removed or renamed.

- **New methods** `files.scratch`, `review.get` and `agent.estimate` (above).
- **New events** `review.finished`, `agent.turn_started` (a continuation turn starts on its own after accepted cells run, so the client needs to learn its id) and `proposal.updated`.
- `notebook.changed` carries `conflicts`: ids of cells changed both locally (unsaved) and in the file; the file's version wins for those.
- `NotebookView` has `kernel: "starting"|"idle"|"busy"|"dead"`.
- `RunSummary` may carry `kind: "profile"` (a `data.profile` run, citable like a cell run) and `notebook`.
- `run.get` also returns `source` (the cell source; `code` is what ran, e.g. the DuckDB Python of a SQL cell).
- `data.profile` also returns `rows`, `name?`, `run_id` (the profile is stored as a run) and `source: "kernel"|"output_sample"`. When the kernel no longer has the variable (after a restart), the stored output sample (≤ 500 rows) is profiled, with `sample_rows` and `total_rows`. Error kinds: `no_dataframe`, `not_found` (column).
- Table columns may carry `index: true`: a non-default index is sent as leading columns.
- `cell.insert`: `after` defaults to `null` (insert at the top), `source` to `""`.
- `proposal.accept`: `run` defaults to the `auto_run_accepted` setting. When the accepted cells run as part of the accept, the agent continues in the same thread with a new turn (announced by `agent.turn_started`, `kind: "continuation"`). Accepted cells carry `meta.actor = "agent:<provider>/<model>"`; their runs carry the agent actor.
- `turn.get`: `request_payload` is the last model request of the turn; `requests` lists every request; `turn` also has `thread_id`, `notebook`, `pins`, `actor`, `messages` and `tool_calls_full`.
- `agent.threads` turn summaries: `{turn_id, kind, message, status, answer, model, started_at, finished_at, citations, uncited, proposals, tool_calls, usage, usd, error}`.
- `usage.summary` also returns `by_notebook`, `sources` (count per cost source) and `price_table` (date of the price table). Each group is `{<key>, usd, calls, tokens, unpriced_calls}`.
- `FileEvent` extra fields: `src` (move), `trash_path` (delete through Ekara), `sha256`, `overlap` (run ids when attribution windows overlapped), `restored_from`.
- `files.list` defaults to `limit: 500`.
- `Settings.providers`: `mock` and `ollama` are always `configured: true` (no key needed).
- `agent.send` fails with `data.kind` = `no_key`, `local_only`, `budget` (daily budget reached), `busy` (a turn is running in that thread) or `bad_model`.

**Error kinds** (`error.data.kind`): `invalid_params`, `not_found`, `exists`, `path_outside_root`, `forbidden`, `conflict`, `format_error`, `no_dataframe`, `not_restorable`, `kernel`, `no_key`, `local_only`, `budget`, `busy`, `bad_model`, `closed`.
