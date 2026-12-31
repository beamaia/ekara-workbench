# Ekara v1 RPC contract (v0.8.1)

**Transport.** JSON-RPC 2.0 over WebSocket at `ws://127.0.0.1:<port>/rpc?token=<token>`.
- The server prints and opens `http://127.0.0.1:<port>/?token=<token>`. The page reads the token from the URL and keeps it in `sessionStorage`.
- Requests carry `id`. Notifications are server→client messages with no `id`, of the form `{"jsonrpc":"2.0","method":"<event>","params":{…}}`.
- Errors use JSON-RPC error objects: `-32602` for invalid params, `-32000` for an app error (`data.kind` says which).
- Paths are relative to the project root, in POSIX form. Any path that escapes the root is rejected.

## Shared shapes

```ts
type CellKind = "python" | "markdown" | "sql"
type CellState = "ok" | "stale" | "error" | "never_run" | "running" | "queued"
               | "interrupted" | "dead"   // v0.2: state of the cell's last run
interface Cell { id: string; kind: CellKind; source: string; meta: Record<string,string> }
interface Output   // nbformat v4 output dict; extra MIME types below
interface Actor { kind: "user" | "agent" | "external" | "reviewer"; provider?: string; model?: string;
                  via?: "edited agent proposal" }   // v0.2: a user-edited agent cell
interface RunSummary { run_id: string; cell_id: string; status: "ok"|"error"|"interrupted"|"died";
                       started_at: string; duration_s: number; actor: Actor; error_name?: string;
                       truncated?: true;              // v0.2: the output budget dropped something
                       kind?: "profile"; notebook?: string }
```

Extra output MIME types, produced by the kernel extension:
- `application/vnd.ekara.table+json`, for pandas DataFrames:
  `{name?: string, shape: [rows, cols], columns: [{name, dtype}], rows: any[][] (first ≤ 500), truncated: bool}`
- `application/vnd.vegalite.v5+json`: a Vega-Lite spec with inline `data.values`.
- `application/vnd.ekara.rowcount+json` (TR-06): `RowCount` below. **v0.2:** each output says which input it derives from and its change against that input; `fanout` appears only for a join or merge whose output has more rows than its left input.
- `application/vnd.ekara.image-ref+json` (v0.2; threshold 64 KB since v0.3): `ImageRef` below. An image over 64 KB is stored as `.ekara/runs/<run_id>/media/<n>.<ext>` and the output's `data` becomes `{"application/vnd.ekara.image-ref+json": ImageRef, "text/plain": "<image WxH, N MB, stored at …>"}`. Fetch it from `GET /media/<run_id>/<n>.<ext>?token=<token>` (same token; served with a sandboxing CSP).

**Outputs are never dropped silently (v0.2, v0.3).** Text and images have separate budgets:
- Text and other non-image outputs: 1 MB per run. Beyond it, the run has `truncated: true` and a stream marker `[ekara] output truncated after N bytes: M more bytes in K more output(s) were not kept` stands where text stopped. Later images and every error output are still kept.
- Images (v0.3): they never count against the text budget. Up to 500 images or 200 MB per run are kept (each over 64 KB as an image-ref). Beyond that, the run has `truncated: true` and one stream marker `[ekara] N more image(s) (X MB) were not kept: the limit is 500 images or 200 MB per run` stands where the first image was dropped.

**Interruption and kernel death (v0.2).** A run with status `died` ends with an error output `{ename: "KernelDied", evalue: "The kernel stopped (exit or crash). All variables are lost; the next run starts a fresh kernel. Output that was not flushed before the crash may be missing."}`. The core reads iopub for up to 1 s after the death, and `os._exit` in a kernel flushes stdout and stderr first, so output printed before the exit is kept (v0.3). While the kernel is dead, every other cell reads `never_run` (v0.3). An `interrupted` run ends with `{ename: "Interrupted", evalue: "Interrupted by the user. …"}` (or "Stopped after the time limit.") carrying the KeyboardInterrupt traceback. `kernel.status` goes `dead`, then `starting` and `idle` when the next run restarts the kernel. The cell whose run killed the kernel shows `dead` until it runs again or the user restarts the kernel.

## Methods

| Method | Params | Result |
|---|---|---|
| `server.hello` | – | `{version, project: {root, name}, notebooks: string[], settings: Settings}` |
| `project.notebooks` | – | `string[]` |
| `notebook.create` | `{path}` | `NotebookView` |
| `notebook.import` | `{path: "<x>.ipynb", dst?: "<x>.py", overwrite?: boolean}` | `NotebookView` of the new `.py` (v0.5; see below) |
| `notebook.open` | `{path}` | `NotebookView = {path, revision, read_only: boolean, import_hint: string\|null, cells: Cell[], states: {[id]: CellState}, warnings: {[id]: string[]}, outputs: {[id]: Output[]}, last_runs: {[id]: RunSummary}, kernel}` (v0.6 `read_only`, `import_hint`: see below; v0.7 `sections: Section[]`) |
| `cell.insert` | `{path, after: string\|null, kind, source}` | `{cell: Cell, revision}` |
| `cell.update` | `{path, id, source?, kind?, meta?: {[key]: string\|null}}` | `{revision}` (v0.2 `meta`: `null` deletes a key; F4 rules; `id` cannot be set; a SQL `as` must be a valid identifier) |
| `cell.delete` | `{path, id}` | `{revision}` |
| `cell.move` | `{path, id, index}` | `{revision}` |
| `cells.insert_many` | `{path, after: string\|null, cells: {kind, source, meta?}[]}` | `{cells: Cell[], revision}` (v0.7: one revision, one autosave, one undo step; up to 500 cells) |
| `section.run` | `{path, section_id, stop_on_error?: boolean}` | `{job_id}` (v0.7: the section's code cells, children included, in document order; `stop_on_error` defaults to `true`) |
| `section.move` | `{path, section_id, after: string\|null}` | `{revision}` (v0.7: the whole block, children included, after cell `after` or to the top; moving it into itself is `-32602`) |
| `section.delete` | `{path, section_id}` | `{revision, deleted: Cell[]}` (v0.7: keep `deleted` for Undo; v0.7.1: Undo is `cells.restore`) |
| `cells.restore` | `{path, after: string\|null, cells: Cell[]}` | `{cells: Cell[], revision}` (v0.7.1: the Undo of `section.delete` and `cell.delete`; the cells come back with their own ids, so outputs, run states and the file's bytes are as before; an id already in the notebook is `conflict`, and nothing is inserted) |
| `templates.list` | – | `[{id, title, description, cells: {kind, source}[]}]` (v0.7: the bundled section templates) |
| `notebook.save` | `{path}` | `{revision}` (edits also autosave, debounced ≤ 1 s) |
| `cell.run` | `{path, ids: string[]}` | `{job_id}` (queued; progress via events) |
| `notebook.run_all` | `{path}` | `{job_id}` |
| `kernel.interrupt` | `{path}` | `{}` |
| `kernel.restart` | `{path}` | `{}` (all states → `never_run`) |
| `runs.list` | `{path?, cell_id?, limit?}` | `RunSummary[]` (newest first) |
| `run.get` | `{run_id}` | `{run: RunSummary, code: string, outputs: Output[]}` (citations open this) |
| `data.profile` | `{path, cell_id, column?, record?: boolean}` | `Profile` (see shapes below) |
| `data.slice` | `{path, cell_id, name?, offset, limit (1–5000), sort?: [{col, desc}], filter?: [{col, op, value?}]}` | `DataSlice` (v0.2: sort/filter/page the full frame in the kernel; `op`: `contains`, `eq`, `ne`, `gt`, `lt`, `isnull`, `notnull`) |
| `settings.get` | – | `Settings` |
| `settings.update` | `Partial<Settings>` | `Settings` |
| `agent.set_key` | `{provider, key}` | `{configured: true}` (stored outside project; never returned) |
| `agent.send` | `{path, message, pins?: string[], thread_id?}` | `{turn_id, thread_id}` |
| `agent.estimate` | `{path, message, pins?, thread_id?}` | `{model, tokens, usd: number\|null, source: "estimate", price_table, blocks: [{label, kind, tokens}]}` (CX-03 pre-send estimate; ≈4 chars/token, input cost of the first request only) |
| `agent.interrupt` | `{turn_id}` | `{}` |
| `agent.threads` | `{path}` | `[{thread_id, title, turns: TurnSummary[]}]` |
| `proposal.accept` | `{proposal_id, run?: boolean, edits?: [{index, source}]}` | `{cells: Cell[], revision, job_id?}` |
| `proposal.reject` | `{proposal_id}` | `{}` |
| `plan.accept` | `{plan_id, section_keys?: string[], cell_indexes?: {[section_key]: number[]}, edits?: {[section_key]: [{index, source}]}, run?: boolean}` | `{cells: Cell[], revision, job_id?}` (v0.7, see "Agent plans") |
| `plan.reject` | `{plan_id}` | `{}` (v0.7) |
| `turn.get` | `{turn_id}` | `{turn, context: [{label, kind, tokens, text}], request_payload, usage}` (context inspector) |
| `files.list` | `{limit?, collapse?: boolean}` | `FileEvent[]` (newest first; with `collapse`, one entry per path: its latest event plus `count` and `first_ts`) |
| `files.preview` | `{path}` | `{kind: "text"\|"image"\|"table"\|"binary", text?, data_url?, table?: {columns, rows, truncated, shape: [rows\|null, cols]}, size}` |
| `files.move` | `{src, dst}` | `{event: FileEvent}` |
| `files.delete` | `{path}` | `{event: FileEvent}` (to `.ekara/trash`) |
| `files.restore` | `{file_event_id}` | `{event: FileEvent}` |
| `files.scratch` | – | `[{session, path, abs_path, size, mtime}]` (FS-06: files in `.ekara/scratch/`) |
| `review.get` | `{review_id}` | `Review` (full record, incl. `request_payload` and `usage`) |
| `usage.summary` | `{days?: number}` | `{total_usd, by_day: [...], by_model: [...], by_feature: [...], records: UsageRecord[]}` |
| `usage.export_csv` | – | `{path}` (written to `.ekara/exports/`) |
| `usage.limits` | `{provider?: "claude-code"}` | `UsageLimits` (v0.8: plan limit windows as the CLI last reported them, or `{reported: false, note: "not reported"}`) |
| `providers.list` | `{refresh?: boolean}` | `ProviderStatus[]` (v0.8; `claude-code` from `claude --version` and the CLI's own auth status; cached 60 s unless `refresh`) |
| `providers.test` | `{provider, model?}` | `{ok, model, latency_ms, error?: {kind: "auth"\|"network"\|"model"\|"quota"\|"other", message}}` (v0.8.1: one real 1-token call with the saved key; see "Changes in v0.8.1") |
| `providers.ollama` | – | `{running, base_url, version?, models: [{name, size, parameter_size?, family?, modified_at?}], reason?}` (v0.8.1: a local Ollama and its installed models) |
| `agent.permission_respond` | `{request_id, allow: boolean, remember_for_session?: boolean}` | `{}` (v0.8: answers `agent.permission_request`; unknown or already answered is `not_found`) |

```ts
interface Settings {
  model: string                    // "mock/ekara-mock" | "anthropic/claude-opus-5-5" | "openai/<model>" | "openrouter/<model>" | "ollama/<model>"
  review_model?: string
  local_only: boolean
  providers: {[name: string]: {configured: boolean, base_url?: string}}
  theme: "system" | "light" | "dark"
  budget: {per_turn_usd?: number, per_day_usd?: number}
  auto_run_accepted: boolean
  claude_code: {permission_mode: "default" | "plan", bash_approval: string[]}   // v0.8
}
interface FileEvent { file_event_id: string; ts: string; op: "create"|"modify"|"move"|"delete"|"restore";
  path: string; abs_path: string; size?: number; actor: Actor; run_id?: string; turn_id?: string; diff?: string;
  tool_call_id?: string; outside_project?: true }   // v0.8 (Claude Code)
interface UsageRecord { ts; feature; turn_id?; provider; model; context: {used: number|null, window: number|null};
  tokens: {input, cache_read, cache_write, output, thinking};
  cost: {usd, source: "reported"|"computed"|"unpriced"|"local"|"api_equivalent", billed?: false, label?: string} }  // v0.8
```

## Notifications (server → client)

| Event | Params |
|---|---|
| `cell.queued` / `cell.started` | `{path, id, run_id?}` |
| `cell.output` | `{path, id, output}` (streamed; the client appends) |
| `cell.finished` | `{path, id, run: RunSummary, outputs: Output[]}` (final, authoritative) |
| `cell.states` | `{path, states, warnings: {[id]: string[]}, sections: Section[]}` |
| `notebook.changed` | `{path, revision, cells, reason: "external"\|"agent", conflicts: string[], sections: Section[]}` |
| `kernel.status` | `{path, status: "starting"\|"idle"\|"busy"\|"dead"}` |
| `agent.turn_started` | `{turn_id, thread_id, path, kind: "user"\|"continuation", message, continuation_of?}` |
| `agent.delta` | `{turn_id, text}` |
| `agent.tool_call` | `{turn_id, tool_call_id, name, input, status: "running"\|"done"\|"error", result_summary?, images?: {count, seen: boolean, note?}}` (v0.4 `images`: the tool read image outputs; `seen: false` means the model got only their size and type, show `note`; v0.8 `permission?`, see "Changes in v0.8") |
| `agent.proposal` | `{turn_id, proposal_id, path, cells: [{kind, source, after?}], rationale}` |
| `agent.plan` | `{turn_id, plan_id, path, title, sections: [{section_key, heading, purpose, cells: [{kind, source}]}], after: string\|null}` (v0.7) |
| `proposal.updated` | `{proposal_id, status: "accepted"\|"rejected", cell_ids?}`; for plans (v0.7) `{plan_id, proposal_id, status: "pending"\|"partially_accepted"\|"accepted"\|"rejected", accepted_section_keys, cell_ids?}` |
| `agent.turn_finished` | `{turn_id, thread_id, answer, citations: [{marker, run_id, figure, valid, reason?}], uncited: string[], usage: UsageRecord[], status: "ok"\|"error"\|"interrupted"\|"refused", error?}` |
| `review.finished` | `{proposal_id, plan_id?, review: ReviewSummary}` (v0.7: `plan_id` when the reviewed unit is a plan; `proposal_id` equals it. v0.8: `kind: "files", turn_id, paths` for a Claude Code turn's file edits) |
| `file.changed` | `{event: FileEvent, final?: true}` (v0.3: `final` when a run's window closed and size/sha256 were re-read; same `file_event_id`, so replace) |
| `usage.recorded` | `{record: UsageRecord}` |
| `agent.permission_request` | `PermissionRequest` (v0.8) |
| `agent.permission_resolved` | `{request_id, turn_id, allow, remember_for_session, by: "user"\|"interrupt"\|"timeout"}` (v0.8) |
| `usage.limits` | `UsageLimits` (v0.8: when the CLI reports a plan window) |

## Mock provider behaviour (deterministic, for tests and demos)

The mock provider is `model = "mock/ekara-mock"`. It follows the agent loop's tool protocol:
1. On a user message, it calls `notebook_read`. If a DataFrame variable exists in the outputs (`application/vnd.ekara.table+json` with `name`), it calls `propose_cells` with one Python cell, `<name>.describe()`. Otherwise it proposes `print("hello from mock")`. It then finishes with "I proposed one cell. Accept it to run."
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

## Shapes added in v0.2 (TypeScript)

```ts
interface ImageRef { url: string; mime: string; width: number|null; height: number|null; bytes: number }

interface RowCount {
  inputs: {name: string; rows: number}[]                 // DataFrames the cell read before writing them
  outputs: {name: string; rows: number;
            from: string[];                              // inputs it derives from ([] = a new frame, e.g. read_csv)
            change?: number                              // rows minus its primary input (the left input of a merge)
            base?: string                                // v0.4: that primary input; also first in `from`
            kind?: "aggregate"}[]                        // v0.3: a group-by/aggregate (pivot, value_counts, describe,
                                                         // crosstab, resample; SQL GROUP BY or aggregate functions):
                                                         // fewer rows by design, not data loss
  new_nulls: {[col: string]: number}
  fanout?: {output: string; left: string; factor: number; key?: string[];
            duplicated_keys?: number; example?: unknown[]}   // only joins/merges that grew
}

interface DataSlice {
  columns: {name: string; dtype: string; index?: true}[]
  rows: unknown[][]; offset: number
  total_rows: number          // rows of the whole frame
  filtered_rows: number       // rows after the filter (over the sample when source is output_sample)
  source: "kernel" | "output_sample"
  reason?: "kernel restarted" | "kernel busy" | "variable reassigned or gone" | "variable not available"
  sample_rows?: number; complete?: true   // output_sample only; complete: the stored output has every row
  name?: string
  index: unknown[]            // v0.3: original index labels of the returned rows (positions for a default index)
  index_name: string | null   // v0.3: the index's name(s), " / "-joined for a MultiIndex
}

interface Profile {
  rows: number; name?: string
  source: "kernel" | "output" | "output_sample"     // "output": stored output holding every row
  sample_rows?: number; total_rows?: number
  run_id?: string                                   // only with record: true
  columns: {name: string; dtype: string; nulls: number; null_pct: number; distinct: number|null;
            min?: number|string; max?: number|string; mean?: number; std?: number;
            p25?: number; p50?: number; p75?: number;    // v0.5: numeric columns, full data only
            top?: [unknown, number][]; histogram?: {bins: number[]; counts: number[]}}[]
}

interface FileEvent { file_event_id: string; ts: string; op: "create"|"modify"|"move"|"delete"|"restore";
  path: string; abs_path: string; size?: number; sha256?: string; actor: Actor; run_id?: string; turn_id?: string;
  diff?: string; src?: string; trash_path?: string; overlap?: string[]; restored_from?: string;
  count?: number; first_ts?: string    // v0.2: repeated writes in one run are one event
  first_op?: "create"|"modify"|"move"|"delete"|"restore" }   // v0.3: op of the first raw event

interface Citation { marker: string; run_id: string; figure: string; valid: boolean; reason?: string; run_status?: string }   // v0.7.1 run_status

interface Proposal {
  proposal_id: string; turn_id: string; thread_id: string; notebook: string
  cells: {kind: CellKind; source: string; after?: string}[]; rationale: string
  status: "pending" | "accepting" | "accepted" | "rejected"; actor: Actor; created_at: string
  accepted_cell_ids?: string[]; accepted_at?: string; rejected_at?: string
  edits?: {index: number; cell_id: string; agent_source: string; user_source: string}[]
  review?: ReviewSummary
}

// TurnSummary also has `plans: Plan[]` (v0.7, see "Agent plans").
interface ToolCallSummary { tool_call_id: string; name: string; input: unknown;
  status: "running" | "done" | "error"; result_summary?: string; started_at: string; finished_at?: string
  images?: {count: number; seen: boolean; note?: string} }   // v0.4

interface TurnSummary {
  turn_id: string; kind: "user" | "continuation"; message: string
  status: "running" | "ok" | "error" | "interrupted" | "refused"
  answer: string; model: string; started_at: string; finished_at: string | null
  citations: Citation[]; uncited: string[]; proposals: Proposal[]; tool_calls: ToolCallSummary[]
  usage: UsageRecord[]; usd: number | null; error?: string | null
}

interface ContextBlock { label: string; kind: "system"|"tools"|"memory"|"conversation"|"pin"|"state"|"message"|"tool_result"|"image";
  tokens: number; text: string }

interface Review extends ReviewSummary {
  v: 1; proposal_id: string; turn_id: string; author_model: string; created_at: string; finished_at: string
  usage?: UsageRecord; request_payload?: unknown
}
```

`turn.get` returns `{turn: TurnSummary & {thread_id, notebook, pins, actor, messages, tool_calls_full}, context: ContextBlock[], request_payload, requests, usage, note}`. Tool results (`tool_result`) and images sent to a vision model (`image`) are appended to `context` as the turn runs. Logged request payloads replace base64 image data with a placeholder (size and sha256).

## Changes in v0.8.1 (connecting a model)

Two methods for the "Connect a model" screen. Neither returns or logs a key.

**`providers.test {provider, model?}`** makes one real request for a single output token (a short "Reply with OK." prompt, no tools, no thinking, no retries, 20 s timeout) with the key saved by `agent.set_key`, and returns a plain result instead of an error:
- `provider` is one of `mock`, `anthropic`, `openai`, `gemini`, `openrouter`, `deepseek`, `ollama`, `claude-code`. `model` is the model id with or without the `<provider>/` prefix. Without it, the provider's suggested first model is used: `anthropic` `claude-opus-5-5`, `openai` `gpt-5.1`, `gemini` `gemini-4-neon`, `openrouter` `google/gemini-4-neon`, `deepseek` `deepseek-chat`. `ollama` needs `model`. `model` in the result is the id tested, without the prefix.
- The request goes where turns go: the provider's endpoint, or `providers.<name>.base_url` from settings.
- `error.kind`:
  - `auth`: no key is saved, or the provider refused it (401/403).
  - `network`: the provider could not be reached (connection refused, DNS, timeout).
  - `model`: the model id is unknown or not available to this key (404, or a 400 about the model).
  - `quota`: out of credit or over a quota (402, a quota or billing message), or rate limited (429).
  - `other`: anything else.
- `error.message` is the provider's own message on one line, with key-like strings cut to their first 4 characters.
- A successful test is a usage record with `feature: "connection_test"` (a fraction of a cent; local Ollama is $0), so it shows in Usage. A failed test records nothing.
- For an OpenAI model that refuses `max_tokens`, the test retries once with `max_completion_tokens`.
- `claude-code` runs no turn (that would spend the user's plan): its test is the detection of `providers.list`, `ok` when available, otherwise `error.kind` `auth` for a signed-out CLI and `other` for a missing or too-old one, with the detection reason as `message`.
- `mock` is always `ok`.
- With `local_only` on, a remote provider fails with kind `local_only`, like `agent.send`.
- Unknown `provider`, a blank `model`, or `ollama` without `model`: invalid params.

**`providers.ollama {}`** asks the Ollama at `providers.ollama.base_url` (default `http://localhost:11434`; a trailing `/v1` is dropped) for `/api/tags` and `/api/version`, with a 2 s timeout:
- When it answers, `running` is `true`, with `version` and `models` (from `details`: `parameter_size`, `family`). With no models, `reason` is "Ollama is running but has no models yet (ollama pull <model>)".
- When it doesn't answer, `running` is `false`, `models` is `[]` and `reason` says why ("Ollama is not running at …").
- A URL that is not on this computer is not probed: `running: false` with the reason "… is not on this computer".

Select an Ollama model with `settings.update({model: "ollama/<name>"})` as before.

## Changes in v0.8 (the Claude Code driver, design docs 08 and 08b)

Ekara drives the user's own installed `claude` CLI, signed in with their own account or plan. Ekara never reads, stores, proxies or refreshes Claude credentials and has no Claude sign-in of its own. Select it with `settings.update({model: "claude-code/<alias>"})`, where the alias is `default` (the CLI's own default model), `opus` or `sonnet`. Label it "Claude Code (your install)" and show the disclosure from `ProviderStatus.disclosure`.

```ts
interface ProviderStatus {
  id: string                    // "mock" | "anthropic" | … | "claude-code"
  available: boolean
  remote: boolean
  reason?: string               // why not available, ready to show; for a signed-out CLI exactly
                                // "Run `claude` once in a terminal and sign in"
  // claude-code only:
  label?: "Claude Code (your install)"; version?: string | null; min_version?: string   // "2.0.0"
  cli_path?: string | null; models?: ["default", "opus", "sonnet"]; disclosure?: string
  auth?: "unknown"              // an older CLI without `claude auth status`
}
interface PermissionRequest {
  turn_id: string; thread_id: string; request_id: string
  tool: string                  // "Write", "Bash", "WebFetch", "ExitPlanMode", …
  summary: string               // one line (plus the plan for ExitPlanMode), ready to show
  reason: string                // which rule asked
  path?: string                 // absolute; for writes outside the project
  input?: object                // the tool input; long strings cut at 4000 characters
  tool_call_id?: string
  can_remember: boolean         // whether remember_for_session applies
}
interface UsageLimits {
  provider: "claude-code"; reported: boolean; note?: "not reported"
  windows: {name: string /* five_hour | seven_day | seven_day_opus | … */, status?: string,
            used_pct: number | null, resets_at: string | null}[]
  overage?: {status, disabled_reason}; updated_at?: string
}
```

**Turns.** `agent.send` with a `claude-code/…` model fails up front with kind `unavailable` (the CLI is missing, too old or signed out; the message carries `reason`) or `local_only`. Otherwise the turn uses the same events as any model: `agent.turn_started`, `agent.delta` (streamed from the CLI's partial messages), `agent.tool_call`, `agent.proposal`, `agent.plan`, `agent.turn_finished`. Differences:
- Tool calls carry Claude Code's tool names (`Write`, `Bash`, `Read`, …). Ekara's own tools appear as `mcp__ekara__<name>`: `ekara_notebook_read`, `ekara_cell_states`, `ekara_read_output`, `ekara_propose_cells`, `ekara_propose_plan`, `ekara_run_cells`, `ekara_cite`, `ekara_data_slice`. They use the built-in agent's code paths, so proposals, plans, runs, reviews and citations are the same objects.
- `agent.tool_call` gains `permission?: {decision: "allowed"|"denied"|"asked", by?: "policy"|"user"|"session", reason?, steered_to?: "ekara_propose_cells", path?, outside_project?: true}`. `asked` is sent while the user is being asked.
- **Rules.** Reads are allowed. Write, Edit, MultiEdit and NotebookEdit on an Ekara notebook (`.ipynb`, a `.py` with `# %%` headers, or any notebook open in Ekara) are denied with `steered_to`, and the model is told to use `ekara_propose_cells` or `ekara_propose_plan`. Writes inside the project are allowed, except Ekara's own `.ekara/` state, where only `.ekara/scratch/` is writable. Writes outside the project ask the user. Bash is checked against a deny list (`rm -rf /`, `sudo`, `git push --force`, `mkfs`, …), then against "ask" rules: a download piped into a shell, plus `claude_code.bash_approval` (glob patterns). Anything else is allowed. WebFetch, WebSearch, ExitPlanMode and unknown tools ask the user.
- **Remember for this session.** A remembered allow lasts for the thread's Claude Code session and covers: the same folder for writes outside the project, the same command for Bash, the same host for WebFetch, and the same tool otherwise.
- `TurnSummary` gains `driver: "claude-code"`, `session_id` (the CLI session; follow-up turns in the thread resume it) and `file_review?: ReviewSummary`.
- `agent.interrupt` sends the CLI's interrupt. A pending permission ask resolves as denied with `by: "interrupt"`.
- `turn.get`'s `request_payload` is `{driver: "claude-code", argv, message}`. Claude Code's own system prompt and API payloads are not visible to Ekara. Ekara's appended instructions live in `.ekara/claude/EKARA.md`, which is written once and can be edited.
- Temporary files: TMPDIR, TEMP and TMP point to `.ekara/scratch/cc-<thread_id>/`.

**Files.** Files a Claude Code tool call writes are credited to it. Each FileEvent gains `tool_call_id?`, with `actor: {kind: "agent", provider: "claude-code", model: <alias>}` and `turn_id`. An approved write outside the project is recorded with `outside_project: true` and an absolute `path`.

**Usage.** There is one UsageRecord per model the CLI reports, with `provider: "claude-code"` and the real model id. `cost` is `{usd, source: "api_equivalent", billed: false, label: "API-equivalent $X (not billed by Ekara)"}`, or `{usd: null, source: "unpriced", billed: false}` when the CLI reports no cost. Records with `billed: false` are left out of `total_usd`, the per-day budget and the groups' `usd`; they are summed in `api_equivalent_usd` instead, both at the top level and per group. `context.used` comes from the turn's last model call, and `context.window` from the CLI. Plan limits are never estimated.

**Review.** Proposals and plans from Claude Code are reviewed with `author_family: "anthropic"`. When a turn changed files in the project (not scratch), their diffs are reviewed too. `review.finished` is then `{proposal_id: "files-<turn_id>", kind: "files", turn_id, paths, review}`, and the summary is attached to the turn as `file_review`. Mock review findings for files carry `path`. `claude-code/…` cannot be the `review_model`.

## Changes in v0.7.1 (review round 5 fixes; additive)

- **`cells.restore {path, after, cells: Cell[]}` → `{cells, revision}`** is the Undo of `section.delete` and `cell.delete`. The cells come back in order after `after` (or at the top) with their own ids, kind, source and meta, as one revision. Each cell's last run then applies again, so its outputs, run state and the section's summary are as before the delete, and the saved `.py` has the same bytes. An id already in the notebook is `conflict` (nothing is inserted); an invalid id is `-32602`. Refused on a read-only `.ipynb`. `cells.insert_many` is still the way to insert new cells (templates, plans).
- **Plans.** Each section of `agent.plan`, `Plan.sections` and `TurnSummary.plans[].sections` gains `defines: string[]` (names its cells bind) and `uses: string[]` (names it reads that another section of the plan binds). The UI warns when a kept section uses a name that only a left-out section defines. `proposal.updated` for a plan also carries `accepted_section_cells: {[section_key]: string[]}` (heading included), so a client can show which accepted sections ran.
- **Plan continuation.** The message lists, per accepted section, its last run and `"; k of n cells ran"` when the run stopped inside it, or `not run (n cells; the run stopped at the error in <section>)`. The mock's answer ends with `Not run: <section> (n cells), because the run stopped at the error in <section>.`
- **Citations.** `Citation` gains `run_status?: string`, set when the cited run did not finish `ok`. A marker with no figure before it is a reference: it is valid whenever the run exists (a failed run reads as a neutral reference, not as a fault). A figure claimed from a failed run is still invalid. Scientific notation (`1.198e+06`) is one figure, matched at its own precision (here, to the thousands).
- **`notebook_read` (model-facing).** `dataframes` lists every DataFrame bound to a variable in the notebook's kernel (`in_kernel: true`, with `shape`, `columns` and the defining `cell_id`), then named table outputs the kernel no longer holds (`in_kernel: false`). When the kernel is not running or busy, the list comes from outputs only and the result carries `kernel` and a `note`. The mock plans on a frame the kernel holds (`df` first), and creates a small `df` only when the kernel holds none.
- **`files.list {collapse: true}`** entries carry `current_size` (bytes now) for files that exist: Ekara's own notebook saves are not file events, so `size` (at the event) could be the size at creation.
- **Charts.** On a `mark="rect"` heatmap, a numeric `x` or `y` without an explicit type is ordinal (integer class labels are categories); `:Q` still forces quantitative.
- **matplotlib.** The Night-shift style adds UI type sizes (title 12 semi-bold, labels 10, ticks 9) and registers the bundled Geist (OFL, `kernel_ext/fonts/`). A matplotlibrc of the user's own (`MATPLOTLIBRC`, or one matplotlib finds) now wins key by key: the keys it sets are kept and Ekara's style fills in the rest. `EKARA_MPL_STYLE=off` still opts out.
- **Templates.** Evaluate builds the confusion matrix with scikit-learn over every test row (it asserts the total) and draws it on ordinal axes. Explore draws a 30-bin histogram of the first informative numeric column (not constant, not an ID). Train a model leaves ID columns out of the features. Report leaves IDs and constants out of the summary and charts rows per `TARGET` class.

## Changes in v0.7 (sections and agent plans, design doc 15)

### Sections (NB-13)

A section is derived from headings and never stored: it starts at a markdown cell whose first non-blank line is an ATX heading (`#` to `###`) and runs until the next heading cell of the same or a higher level, or the end of the notebook. A `#` line inside a code cell is not a heading. Cells before the first heading form the implicit `preamble` section. Sections nest.

```ts
interface Section {
  id: string                 // the heading cell's id ("preamble" for the implicit one)
  title: string              // heading text without the #'s ("" for the preamble)
  level: 0 | 1 | 2 | 3       // 0 only for the preamble
  cell_ids: string[]         // every cell in the section, heading included, children included
  own_cell_ids: string[]     // cells in this section but not in a child section
  children: string[]         // child section ids
  states: { ok: number; stale: number; error: number; never_run: number; running: number }
}
```

- `NotebookView`, `notebook.changed` and `cell.states` carry `sections: Section[]`: a flat list in document order, nesting given by `children`. The preamble appears only when there are cells before the first heading.
- `states` counts code cells (children included): `interrupted` and `dead` count as `error`, `queued` as `running`.
- `section.run`, `section.move`, `section.delete` and `cells.insert_many` are in the methods table. `section_id` is a heading cell id or `"preamble"`.

### Templates (NB-14)

`templates.list` returns the bundled templates in `ekara_core/templates/*.py` (percent-format files): `load-data`, `clean-validate`, `explore`, `train-model`, `evaluate`, `report`. Each starts with a `##` heading, so inserting its `cells` with `cells.insert_many` creates a section.

### Agent plans (AG-09)

- The model-facing tool `propose_plan {title, sections: [{heading, purpose, cells: [{kind, source}]}]}` creates a plan (1–12 sections, up to 20 cells each); headings without `#` get `## `. Real models are told to use it for multi-step work and `propose_cells` for one-off cells. A read-only `.ipynb` refuses it.
- `agent.plan` announces it. `after` is the cell the plan would be inserted after (the end of the notebook when proposed; if that cell is gone at accept time, the end of the notebook).
- `plan.accept` inserts the accepted parts with one `cells.insert_many`: for each accepted section, in plan order, its heading cell, then its cells (`cell_indexes` picks cells by index; `edits` replaces sources by index). Inserted cells carry `meta.actor = "agent:<provider>/<model>"`, or `"user (edited agent proposal)"` with `meta.agent` for edited cells, whose runs carry `Actor.via = "edited agent proposal"`.
- With `run` (default: the `auto_run_accepted` setting) the code cells run in document order, section by section, stopping at the first error. When they have run, the agent continues in the same thread (`agent.turn_started`, `kind: "continuation"`) and summarises each section, citing its run (TR-01).
- Status: `pending` → `accepted` (all sections) or `partially_accepted` (some), or `rejected`. A plan is accepted once; skipped sections are dropped. `proposal.accept`/`proposal.reject` on a plan id fail with `conflict`.
- A plan is reviewed as one unit by the cross-model reviewer; the review is attached to the plan (`review.finished` carries `plan_id`).
- `TurnSummary` gains `plans: Plan[]`.

```ts
interface Plan {
  kind: "plan"; plan_id: string; proposal_id: string   // proposal_id == plan_id
  turn_id: string; thread_id: string; notebook: string; title: string
  sections: {section_key: string; heading: string; purpose: string; cells: {kind: CellKind; source: string}[]}[]
  after: string | null
  status: "pending" | "accepting" | "partially_accepted" | "accepted" | "rejected"
  accepted_section_keys: string[]
  accepted_cell_ids?: string[]; accepted_section_cells?: {[section_key: string]: string[]}
  edits?: {section_key: string; index: number; cell_id: string; agent_source: string; user_source: string}[]
  actor: Actor; created_at: string; accepted_at?: string; rejected_at?: string
  review?: ReviewSummary
}
```

**Mock provider.** A message containing "plan", "outline" or "step by step", or naming two or more of load / clean / explore / model / evaluate / report, gets `notebook_read`, then `propose_plan` with three sections on `df` (or the first named DataFrame; with none, a small `df` is created in the first section): "Load and check" (`df.info()`), "Explore" (`df.describe()`), "Summarise" (`len(df)`), and the answer "I proposed a plan with three sections. Accept all or part of it to run." On the continuation it reads each section's run and answers with one cited figure per section (`Load and check: 3 ⟦run:…⟧. …`).

### Charts

The kernel's matplotlib style uses the Night-shift palette (accent, info, ok, warn, error, then the other chart tokens) and the neutral ink `#787b8a`; Geist comes first in the sans-serif list.

## Changes in v0.6 (backend round 8, release fixes)

- **`.ipynb` files are read-only in Ekara (MLE-rc-01).** `NotebookView.read_only` is `true` for an `.ipynb`, and `import_hint` names the `.py` that `notebook.import` would create (`null` for `.py` notebooks).
  - Every mutation of a read-only notebook (`cell.insert`, `cell.update` including `meta`, `cell.delete`, `cell.move`, `notebook.save`, and `proposal.accept` into it) fails with `-32000`, `data.kind: "read_only"`, `data.import_hint`, and a message pointing to `notebook.import`. The agent's `propose_cells` refuses too.
  - Autosave never writes an `.ipynb`. Running its cells is allowed; outputs go only to Ekara's run store, never into the file. Its saved outputs are shown in `outputs` (cells without ids in the file get stable ids for the session).
- **No external change is lost silently.** Before the core overwrites a notebook whose contents on disk differ from what it last loaded or wrote (an external edit it has not merged), or replaces a `.py` with `notebook.import {overwrite: true}`, the version on disk is copied to `.ekara/trash/<file_event_id>/` and a `file.changed` event is logged: `{op: "modify", trash_path, reason}`. `files.restore` restores any event with a `trash_path` (it refuses with `exists` while a file is at the path).
- **Bar sort (DA-rc-02).** The default value sort applies only to unordered categories. Dates and periods (`2026-01`, `2026-Q1`, `2026-01-15`, `2026-W05`), month and weekday names or abbreviations, numeric strings, ordered Categoricals, categories already in order, and frames already sorted by value keep the data order, emitted as `sort: null`. With 2 or fewer categories the data order is kept. `sort=` overrides either way; `sort=None` now emits `sort: null` (the data order), where before it left Vega-Lite's alphabetical default.

## Changes in v0.5 (backend round 6)

- **`notebook.import {path, dst?, overwrite?}`** converts an `.ipynb` in the project to a percent-format `.py` (default `dst`: the same path with `.py`) and returns its `NotebookView`.
  - Cell ids, kinds and sources come over as `ekara convert` does. The `.ipynb` outputs are kept in the output store under the input hashes of the written file, so the view shows them for every cell that has not run here, as long as its code and inputs are unchanged.
  - An existing `dst` is refused with `exists` unless `overwrite: true`. A `dst` not ending in `.py`, or a `path` not ending in `.ipynb`, is `-32602`; an unreadable notebook is `format_error`; paths outside the project are `path_outside_root`.
  - A file event (`op: "create"`, or `"modify"` when overwriting) is logged with `imported_from: "<x>.ipynb"`.
- **`data.profile`** numeric columns gain `p25`, `p50` and `p75` (linear interpolation, like pandas). They are computed from the full frame (`source: "kernel"`, or `"output"` when the stored output holds every row) and left out for `"output_sample"`, rather than guessed.
- `NotebookView.outputs` also shows outputs from the output store (imported or converted notebooks) for cells with no run, while their input hash is unchanged.

## Round 5 notes (no shape changes; still v0.4)

- `ekara.chart` bar specs on a nominal axis carry `sort: "-y"` (or `"-x"` for horizontal bars) unless the caller passes `sort`. Narrowed in v0.6 to unordered categories (DA-rc-02).
- Kernels apply a transparent, theme-neutral matplotlib style unless the user configured matplotlib, so matplotlib PNGs are RGBA with a transparent background by default.
- One kernel death is exactly one `kernel.status {status: "dead"}` event and one `cell.finished` with `run.status: "died"` (for the cell that was running). `cell.states` may follow several times as states settle; it is state, not an announcement. The UI should announce a death once, from `kernel.status: "dead"`.
- `ekara serve --project DIR` creates DIR when it does not exist.

## Changes in v0.4 (backend round 4, release candidate)

- **Charts (CV-r3-01):** a labelled chart (`text=True` with a numeric colour) now carries `"resolve": {"scale": {"color": "independent"}}`, so it compiles in vega-lite. Every spec `ekara.chart` can emit is compiled with the app's vega-lite in the backend suite.
- **RowCount (DA-r3-01):** outputs carry `base` (the input `change` is measured against: the left frame of a merge or join, else the first input read), and `from` lists `base` first, then the other inputs in source order.
- **SQL inputs (DA-r3-03):** a SQL cell's inputs and dependencies are the tables DuckDB's parser finds in the query (column aliases are not tables). Unparsable SQL falls back to matching identifiers.
- **Images the model can't see (CV-r2-06):** `agent.tool_call` (status `done`) and `TurnSummary.tool_calls[]` carry `images: {count, seen, note?}` when a tool read image outputs; for a model without vision `seen` is false and `note` is "This model can't see images; it got their size and type only." The `result_summary` also says "N image(s) not visible to this model".

## Changes in v0.3 (backend round 3)

- **Dependency analysis (T1):** a cell's uses are its free variables. Loop targets, `with … as`, `except … as`, comprehension targets, lambda and function parameters and locals, and names the cell binds before reading are not uses. This changes `states`, `warnings` and RowCount `inputs`; no shape changed.
- **Images (T2):** threshold 64 KB, a separate image budget of 500 images or 200 MB per run, one marker for dropped images; text and errors are never dropped because of images.
- **`data.slice` (T3)** adds `index` and `index_name`, from the kernel and from the stored sample.
- **`data.profile` (T4):** uses the live kernel variable whenever it exists and is still the cell's output (same shape), waiting behind running cells (up to 300 s) instead of answering from the sample. Only `kernel` and complete `output` results are cached, per (cell run, column), and a cell's cached profiles are dropped whenever it runs. `source` is always present.
- **File events (T5):** all watcher events for one path within one run are one event: `count` (raw events), `first_op`, latest `size`/`sha256`/`diff`. A created file that is then written stays `op: "create"`; one that ends deleted is `op: "delete"`. When a run's window closes, its events are re-read and re-sent as `file.changed {event, final: true}`. `files.list {collapse}` entries carry `first_op`.
- **Kernel death (T6):** see "Interruption and kernel death". The KernelDied message gains "Output that was not flushed before the crash may be missing."
- **New route (T7):** `GET /raw/<project-relative path>?token=<token>` serves a project file. Images, PDF and text are `Content-Disposition: inline`, everything else `attachment`. Paths that escape the project (`..`, symlinks out) are 404. Responses carry a sandboxing CSP, so an HTML or SVG file never runs script in the app's origin.
- **Usage (T10):** every `UsageRecord` carries `context: {used, window}`: tokens sent (input + cache read + cache write) against the model's context window from `prices.toml` (`context_window`; `null` when unknown).
- **Charts (T10):** with `text=True` and a numeric colour field, the colour scale is fixed to `viridis` in the spec and each label is black or white by its cell's luminance (data field `__ekara_text_color`). Errors list the available columns.
- **Scratch (T10):** ipykernel's own `ipykernel_*` folders and empty session folders are removed when a kernel stops and at start-up; `files.scratch` lists files, so only non-empty sessions appear.
- RowCount outputs may carry `kind: "aggregate"` when the output comes from a group-by or aggregate (UI ask from DA-r2-07), so a large negative `change` is not read as data loss.
- Run all skips empty cells. Mock tool-call ids are unique across turns (`toolu_mock_<ulid>`).

## Changes in v0.2 (backend round 2)

- **New method** `data.slice`, and the `GET /media/<run_id>/<file>?token=` route.
- `data.profile` gains `record` (default `false`): no run record unless asked for; results are cached per (cell run, column). It reads the kernel only when the kernel still holds that run's variables and is not busy running cells; otherwise the stored output is profiled (`source: "output"` when it holds every row, else `"output_sample"`).
- `cell.update` gains `meta`. `proposal.accept` gains `edits`; edited cells get `meta = {actor: "user (edited agent proposal)", agent: "<provider>/<model>"}` and their runs the actor `{kind: "user", via: "edited agent proposal", provider, model}`; the proposal keeps both sources in `edits`.
- `NotebookView.warnings` and `cell.states.warnings` (uses before definition). Such a cell becomes `stale` once the defining cell ran after it.
- `CellState` gains `interrupted` and `dead`; `RunSummary.truncated`; KernelDied/Interrupted error outputs; the image-ref MIME type.
- RowCount gains `from`, `change` and `fanout`.
- `files.list` gains `collapse`; `FileEvent` gains `count` and `first_ts`. A file write is credited to the run executing at the file's mtime. ipykernel's own code files in scratch are no longer logged. The usage CSV export is logged as a file event.
- `files.preview` tables gain `shape`.
- `Settings.providers.<name>.vision?: boolean` overrides whether an OpenAI-compatible model is sent images (default: yes, except `deepseek` and `ollama`). Anthropic models always get images.
- Citations: small whole numbers (≤ 100) that count app objects ("1 cell", "2 proposals", "3 new files") are not listed as uncited. The mock's first answer is "I proposed one cell. Accept it to run."
- Review `reason` for an unavailable reviewer is the cause only (e.g. "no review_model is configured"); the UI supplies "no reviewer available".
- `ekara.chart(..., text=True | "col")` layers value labels on a chart (heatmap counts), with light text on dark cells.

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
