// Types copied from docs/v1/rpc.md (contract v0). Keep in sync with that file.

export type CellKind = "python" | "markdown" | "sql";
/** v0.2 adds "interrupted" and "dead" (the last run of that cell). */
export type CellState = "ok" | "stale" | "error" | "never_run" | "running" | "queued" | "interrupted" | "dead";

export interface Cell {
  id: string;
  kind: CellKind;
  source: string;
  meta: Record<string, string>;
}

/** nbformat v4 output dict, plus Ekara MIME types in `data`. */
export type Output =
  | { output_type: "stream"; name: "stdout" | "stderr"; text: string | string[] }
  | { output_type: "display_data"; data: MimeBundle; metadata?: Record<string, unknown> }
  | { output_type: "execute_result"; data: MimeBundle; metadata?: Record<string, unknown>; execution_count?: number | null }
  | { output_type: "error"; ename: string; evalue: string; traceback: string[] };

export type MimeBundle = Record<string, unknown>;

export interface Actor {
  kind: "user" | "agent" | "external" | "reviewer";
  provider?: string;
  model?: string;
  /** v0.2: "edited agent proposal" on a user-edited agent cell */
  via?: string;
}

export interface RunSummary {
  /** v0.2: the output budget cut this run's outputs; a marker output stays last */
  truncated?: boolean;
  /** Not in contract v0; the server marks profile runs with kind "profile". */
  kind?: string;
  notebook?: string;
  run_id: string;
  cell_id: string;
  status: "ok" | "error" | "interrupted" | "died";
  started_at: string;
  duration_s: number;
  actor: Actor;
  error_name?: string;
}

export const MIME_TABLE = "application/vnd.ekara.table+json";
export const MIME_VEGALITE = "application/vnd.vegalite.v5+json";
export const MIME_ROWCOUNT = "application/vnd.ekara.rowcount+json";
/** v0.2: an image over 1 MB is stored under .ekara/runs/<run>/media and referenced. */
export const MIME_IMAGE_REF = "application/vnd.ekara.image-ref+json";

export interface ImageRef {
  url: string;
  mime: string;
  width?: number | null;
  height?: number | null;
  bytes?: number;
}

export interface SliceSort { col: string; desc: boolean }
export type SliceOp = "contains" | "eq" | "ne" | "gt" | "lt" | "isnull" | "notnull";
export interface SliceFilter { col: string; op: SliceOp; value?: unknown }
export interface SliceResult {
  columns: { name: string; dtype: string; index?: boolean }[];
  rows: unknown[][];
  total_rows: number;
  filtered_rows: number;
  source: "kernel" | "output_sample";
  offset?: number;
  reason?: string;
  sample_rows?: number;
  /** output_sample only: the stored output holds every row */
  complete?: boolean;
  /** v0.3: the original index labels of the returned rows, and the index's name */
  index?: unknown[];
  index_name?: string | null;
}

export interface TableData {
  name?: string;
  /** Required for cell outputs; files.preview tables may omit it or send null rows (unknown). */
  shape: [number | null, number];
  /** `index: true` marks a non-default DataFrame index sent as leading columns (v0.1). */
  columns: { name: string; dtype: string; index?: boolean }[];
  rows: unknown[][];
  truncated: boolean;
}

export interface RowCountData {
  inputs: { name: string; rows: number }[];
  /** v0.2: `from` = the inputs it derives from ([] = a new frame); `change` = rows minus its primary input */
  outputs: { name: string; rows: number; from?: string[]; change?: number; kind?: "aggregate"; base?: string }[];
  new_nulls: Record<string, number>;
  /** v0.2: only joins/merges whose output grew past its left input */
  fanout?: { output: string; left: string; factor: number; key?: string[]; duplicated_keys?: number; example?: unknown[] };
}

export interface NotebookView {
  kernel?: KernelStatus;
  path: string;
  /** v0.6 (MLE-rc-01): true for an .ipynb; mutations then fail with kind "read_only" */
  read_only?: boolean;
  import_hint?: string | null;
  revision: number;
  cells: Cell[];
  states: Record<string, CellState>;
  /** v0.2: e.g. "uses 'customers', which is defined below in cell c7a8b9c (cell 5)" */
  warnings?: Record<string, string[]>;
  outputs: Record<string, Output[]>;
  last_runs: Record<string, RunSummary>;
}

export interface ColumnProfile {
  name: string;
  dtype: string;
  nulls: number;
  null_pct: number;
  distinct: number | null;
  min?: unknown;
  max?: unknown;
  mean?: number;
  std?: number;
  /** quantiles, when the core sends them (asked for in round 5); otherwise the UI estimates them from the histogram */
  p25?: number;
  p50?: number;
  p75?: number;
  top?: [unknown, number][];
  histogram?: { bins: number[]; counts: number[] };
}

export interface Settings {
  model: string;
  review_model?: string;
  local_only: boolean;
  providers: Record<string, { configured: boolean; base_url?: string; vision?: boolean }>;
  theme: "system" | "light" | "dark";
  budget: { per_turn_usd?: number; per_day_usd?: number };
  auto_run_accepted: boolean;
  /** v0.8: the Claude Code driver's own settings ("plan": Claude Code plans first and asks before changing anything) */
  claude_code?: { permission_mode: "default" | "plan"; bash_approval: string[] };
}

export interface FileEvent {
  file_event_id: string;
  ts: string;
  op: "create" | "modify" | "move" | "delete" | "restore";
  path: string;
  abs_path: string;
  size?: number;
  actor: Actor;
  run_id?: string;
  turn_id?: string;
  diff?: string;
  /** v0.1 extras */
  src?: string;
  trash_path?: string;
  sha256?: string;
  overlap?: string[];
  restored_from?: string;
  /** v0.2 collapse: number of events for this path and the first one's time */
  count?: number;
  first_ts?: string;
  /** v0.3: first operation of a merged write or collapsed entry, and the final re-send flag */
  first_op?: "create" | "modify" | "move" | "delete" | "restore";
  final?: boolean;
  /** v0.8 (Claude Code): the tool call that wrote it, and an approved write outside the project (absolute path) */
  tool_call_id?: string;
  outside_project?: boolean;
  /** v0.7.1 collapse: the file's size now (Ekara's own notebook saves are not events) */
  current_size?: number;
}

export interface ScratchFile {
  session: string;
  path: string;
  abs_path: string;
  size: number;
  mtime: string | number;
}

export interface UsageTokens {
  input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  thinking: number | null;
}

export interface UsageRecord {
  ts: string;
  feature: string;
  turn_id?: string;
  provider: string;
  model: string;
  tokens: UsageTokens;
  /** v0.8: "api_equivalent" is the cost Claude Code reports for a subscription-backed turn; Ekara bills nothing */
  cost: { usd: number | null; source: "reported" | "computed" | "unpriced" | "local" | "api_equivalent"; billed?: boolean; label?: string };
  /** doc 09: context used by this call and the model's window, when the provider reports it */
  context?: { used: number; window: number };
}

/** The server sends token totals per group as an object; older fakes sent a number. */
export type GroupTokens = number | Partial<UsageTokens>;

/** v0.8: `api_equivalent_usd` sums records Ekara does not bill (Claude Code); they are left out of `usd`. */
type Group = { usd: number; api_equivalent_usd?: number; tokens?: GroupTokens; calls?: number };
export interface UsageSummary {
  total_usd: number;
  api_equivalent_usd?: number;
  by_day: ({ day: string } & Group)[];
  by_model: ({ model: string } & Group)[];
  by_feature: ({ feature: string } & Group)[];
  by_notebook?: ({ notebook: string } & Group)[];
  price_table?: string;
  records: UsageRecord[];
}

export interface Citation {
  marker: string;
  run_id: string;
  figure: string;
  valid: boolean;
  reason?: string;
  /** v0.7.1: the cited run's status when it did not finish ok (a figure-less reference to it is valid) */
  run_status?: string;
}

/** The contract does not define TurnSummary yet; these are the fields the server sends and the UI uses. */
export interface TurnSummary {
  turn_id: string;
  kind?: string;
  model?: string;
  started_at?: string;
  finished_at?: string;
  /** v0.7: plans in turn history */
  plans?: (PlanEvent & { status?: string; accepted_section_keys?: string[]; accepted_section_cells?: Record<string, string[]>;
    edits?: { section_key: string; index: number; cell_id?: string; agent_source: string; user_source: string }[] })[];
  proposals?: (ProposalEvent & { status?: string; accepted_cell_ids?: string[]; edits?: { index: number; cell_id?: string; agent_source: string; user_source: string }[] })[];
  tool_calls?: Omit<ToolCallEvent, "turn_id">[];
  message?: string;
  answer?: string;
  status?: TurnStatus;
  ts?: string;
  citations?: Citation[];
  uncited?: string[];
  usage?: UsageRecord[];
  /** v0.8: the turn's Claude Code permission requests and their answers */
  permission_requests?: (Omit<PermissionRequest, "input"> & { allow?: boolean; by?: "user" | "interrupt" | "timeout"; remember_for_session?: boolean })[];
  /** v0.8: "claude-code" for a turn driven by the user's Claude Code; its CLI session; the review of its file edits */
  driver?: string;
  session_id?: string;
  file_review?: ReviewSummary & { paths?: string[] };
}

export type TurnStatus = "ok" | "error" | "interrupted" | "refused";

export interface ContextBlock {
  label: string;
  kind: string;
  tokens: number;
  text: string;
}

export interface ProposedCell {
  kind: CellKind;
  source: string;
  after?: string | null;
}

export interface Hello {
  version: string;
  project: { root: string; name: string };
  notebooks: string[];
  settings: Settings;
}

export type KernelStatus = "starting" | "idle" | "busy" | "dead";

/** Method name -> [params, result]. */
export interface Methods {
  "server.hello": [Record<string, never> | undefined, Hello];
  "project.notebooks": [Record<string, never> | undefined, string[]];
  "notebook.create": [{ path: string }, NotebookView];
  "notebook.import": [{ path: string; dst?: string; overwrite?: boolean }, NotebookView];
  "notebook.open": [{ path: string }, NotebookView];
  "cell.insert": [{ path: string; after: string | null; kind: CellKind; source: string }, { cell: Cell; revision: number }];
  "cell.update": [{ path: string; id: string; source?: string; kind?: CellKind; meta?: Record<string, string | null> }, { revision: number }];
  "cell.delete": [{ path: string; id: string }, { revision: number }];
  "cell.move": [{ path: string; id: string; index: number }, { revision: number }];
  "notebook.save": [{ path: string }, { revision: number }];
  "cell.run": [{ path: string; ids: string[] }, { job_id: string }];
  "notebook.run_all": [{ path: string }, { job_id: string }];
  "kernel.interrupt": [{ path: string }, Record<string, never>];
  "kernel.restart": [{ path: string }, Record<string, never>];
  "runs.list": [{ path?: string; cell_id?: string; limit?: number }, RunSummary[]];
  "run.get": [{ run_id: string }, { run: RunSummary; code: string; source?: string; outputs: Output[] }];
  "data.slice": [{ path: string; cell_id: string; name?: string; offset: number; limit: number; sort?: SliceSort[]; filter?: SliceFilter[] }, SliceResult];
  "data.profile": [{ path: string; cell_id: string; column?: string; record?: boolean }, { columns: ColumnProfile[]; rows?: number; name?: string; run_id?: string; source?: "kernel" | "output" | "output_sample"; sample_rows?: number; total_rows?: number }];
  "settings.get": [Record<string, never> | undefined, Settings];
  "settings.update": [Partial<Settings>, Settings];
  "agent.set_key": [{ provider: string; key: string }, { configured: true }];
  "agent.send": [{ path: string; message: string; pins?: string[]; thread_id?: string }, { turn_id: string; thread_id: string }];
  "agent.interrupt": [{ turn_id: string }, Record<string, never>];
  "agent.threads": [{ path: string }, { thread_id: string; title: string; turns: TurnSummary[] }[]];
  "proposal.accept": [{ proposal_id: string; run?: boolean; edits?: { index: number; source: string }[] }, { cells: Cell[]; revision: number; job_id?: string }];
  "proposal.reject": [{ proposal_id: string }, Record<string, never>];
  // v0.7 (spec 15): sections, many-cell inserts, templates, agent plans
  "section.run": [{ path: string; section_id: string; stop_on_error?: boolean }, { job_id: string }];
  "section.move": [{ path: string; section_id: string; after: string | null }, { revision: number }];
  "section.delete": [{ path: string; section_id: string }, { revision: number; deleted: Cell[] }];
  "cells.insert_many": [{ path: string; after: string | null; cells: { kind: CellKind; source: string; meta?: Record<string, string> }[] }, { cells: Cell[]; revision: number }];
  /** v0.7.1: the Undo of section.delete and cell.delete; cells keep their ids, so outputs and states return */
  "cells.restore": [{ path: string; after: string | null; cells: Cell[] }, { cells: Cell[]; revision: number }];
  "templates.list": [Record<string, never> | undefined, Template[]];
  "plan.accept": [{ plan_id: string; section_keys?: string[]; cell_indexes?: Record<string, number[]>; edits?: Record<string, { index: number; source: string }[]>; run?: boolean }, { cells: Cell[]; revision: number; job_id?: string }];
  "plan.reject": [{ plan_id: string }, Record<string, never>];
  "turn.get": [{ turn_id: string }, { turn: TurnSummary & Record<string, unknown>; context: ContextBlock[]; request_payload: unknown; usage: UsageRecord[]; note?: string }];
  "files.list": [{ limit?: number; collapse?: boolean }, FileEvent[]];
  "files.preview": [{ path: string }, { kind: "text" | "image" | "table" | "binary"; text?: string; data_url?: string; table?: TableData; size: number }];
  "files.move": [{ src: string; dst: string }, { event: FileEvent }];
  "files.delete": [{ path: string }, { event: FileEvent }];
  "files.restore": [{ file_event_id: string }, { event: FileEvent }];
  "files.scratch": [Record<string, never> | undefined, ScratchFile[]];
  "review.get": [{ review_id: string }, ReviewSummary & { request_payload?: unknown; usage?: UsageRecord[]; [k: string]: unknown }];
  "agent.estimate": [{ path: string; message: string; pins?: string[]; thread_id?: string }, Estimate];
  "usage.summary": [{ days?: number }, UsageSummary];
  "usage.export_csv": [Record<string, never> | undefined, { path: string }];
  // v0.8 (doc 08/08b): the Claude Code driver, the user's own `claude` CLI and its sign-in
  "providers.list": [{ refresh?: boolean } | undefined, ProviderStatus[]];
  // v0.8.1: the "Connect a model" screen
  "providers.test": [{ provider: string; model?: string }, ConnectionTest];
  "providers.ollama": [Record<string, never> | undefined, OllamaStatus];
  "agent.permission_respond": [{ request_id: string; allow: boolean; remember_for_session?: boolean }, Record<string, never>];
  "usage.limits": [{ provider?: string } | undefined, UsageLimits];
}

/** v0.8: a provider's install and sign-in state. For "claude-code" it comes from `claude --version` and the CLI's auth status. */
export interface ProviderStatus {
  id: string;
  label?: string;
  available: boolean;
  version?: string | null;
  min_version?: string;
  cli_path?: string | null;
  /** why it is not available, as the core words it (e.g. "Run `claude` once in a terminal and sign in") */
  reason?: string;
  /** the model sub-choices, e.g. ["default", "opus", "sonnet"] */
  models?: string[];
  disclosure?: string;
  remote?: boolean;
  /** "unknown" when an older CLI can't say whether it's signed in */
  auth?: string;
}

/** v0.8: plan limit windows as the CLI reports them; Ekara never estimates them. */
export interface UsageLimits {
  provider: string;
  reported: boolean;
  windows?: { name: string; status?: string | null; used_pct?: number | null; resets_at?: string | null }[];
  overage?: { status?: string | null; disabled_reason?: string | null };
  updated_at?: string;
  note?: string;
}

/** v0.8: Claude Code asks before a tool call Ekara can't allow on its own (e.g. a write outside the project). */
export interface PermissionRequest {
  turn_id: string;
  thread_id?: string;
  request_id: string;
  tool: string;
  summary: string;
  /** why Ekara asks (e.g. the path is outside the project) */
  reason?: string;
  path?: string;
  input?: unknown;
  tool_call_id?: string | null;
  /** false: this kind of call can't be remembered, so there's no "Allow for this session" */
  can_remember?: boolean;
}

export type MethodName = keyof Methods;
export type ParamsOf<M extends MethodName> = Methods[M][0];
export type ResultOf<M extends MethodName> = Methods[M][1];

export interface ToolCallEvent {
  turn_id: string;
  tool_call_id: string;
  name: string;
  input: unknown;
  status: "running" | "done" | "error";
  result_summary?: string;
  /** v0.4: the tool read image outputs; seen: false means the model got only their size and type */
  images?: { count: number; seen: boolean; note?: string };
  /** v0.8 (Claude Code): how the permission check went; a denied notebook write is steered to a proposal */
  permission?: { decision: "allowed" | "denied" | "asked"; by?: "policy" | "user" | "session" | "interrupt" | "timeout"; reason?: string; steered_to?: string; path?: string; outside_project?: boolean };
}

export interface ReviewFinding { severity: "high" | "medium" | "low"; line?: number; kind: string; text: string; /** v0.8: files reviews */ path?: string }

export interface ReviewSummary {
  review_id: string;
  status: "pending" | "done" | "error" | "unavailable";
  reason?: string;
  verdict?: "ok" | "concerns" | "reject";
  findings?: ReviewFinding[];
  reviewer_model?: string;
  reviewer_family?: string;
  author_family: string;
  independent: boolean;
}

export interface Estimate {
  model: string;
  tokens: number;
  usd: number | null;
  source: "estimate";
  price_table?: string;
  blocks: { label: string; kind: string; tokens: number }[];
}

/** v0.7 (spec 15, AG-09): a multi-section plan proposed at once. */
export interface PlanSection { section_key: string; heading: string; purpose: string; cells: { kind: CellKind; source: string }[];
  /** v0.7.1: names the section binds, and names it reads that another section of the plan binds */
  defines?: string[]; uses?: string[] }
export interface PlanEvent {
  turn_id: string;
  plan_id: string;
  path?: string;
  title: string;
  sections: PlanSection[];
  after: string | null;
  review?: ReviewSummary;
}
export interface Template { id: string; title: string; description: string; cells: { kind: CellKind; source: string }[] }

export interface ProposalEvent {
  review?: ReviewSummary;
  turn_id: string;
  path?: string;
  proposal_id: string;
  cells: ProposedCell[];
  rationale: string;
}

export interface TurnFinishedEvent {
  turn_id: string;
  thread_id?: string;
  answer: string;
  citations: Citation[];
  uncited: string[];
  usage: UsageRecord[];
  status: TurnStatus;
  error?: string;
}

/** Notification name -> params. */
export interface Events {
  "cell.queued": { path: string; id: string; run_id?: string };
  "cell.started": { path: string; id: string; run_id?: string };
  "cell.output": { path: string; id: string; output: Output };
  "cell.finished": { path: string; id: string; run: RunSummary; outputs: Output[] };
  "cell.states": { path: string; states: Record<string, CellState>; warnings?: Record<string, string[]> };
  "notebook.changed": { path: string; revision: number; cells: Cell[]; reason: "external" | "agent"; conflicts?: string[] };
  /** v0.8: `kind: "files"` reviews a Claude Code turn's file edits (proposal_id is "files-<turn_id>") */
  "review.finished": { proposal_id?: string; plan_id?: string; kind?: "files"; turn_id?: string; paths?: string[]; review: ReviewSummary };
  /** v0.7: also covers plans (plan_id, partially_accepted, accepted_section_keys) */
  "proposal.updated": { proposal_id?: string; plan_id?: string; status: "pending" | "partially_accepted" | "accepted" | "rejected"; cell_ids?: string[]; accepted_section_keys?: string[];
    /** v0.7.1: each accepted section's inserted cells, heading first */
    accepted_section_cells?: Record<string, string[]> };
  "kernel.status": { path: string; status: KernelStatus };
  /** Not in contract v0; sent by the server at the start of every turn, including automatic continuations. */
  "agent.turn_started": { turn_id: string; thread_id: string; path: string; kind?: string; message?: string; continuation_of?: string | null };
  "agent.delta": { turn_id: string; text: string };
  "agent.tool_call": ToolCallEvent;
  "agent.proposal": ProposalEvent;
  "agent.plan": PlanEvent;
  "agent.turn_finished": TurnFinishedEvent;
  "file.changed": { event: FileEvent };
  "usage.recorded": { record: UsageRecord };
  /** v0.8 */
  "agent.permission_request": PermissionRequest;
  "agent.permission_resolved": { request_id: string; turn_id?: string; allow: boolean; remember_for_session?: boolean; by?: "user" | "interrupt" | "timeout"; reason?: string };
  "usage.limits": UsageLimits;
}

export type EventName = keyof Events;

/** v0.8.1: the result of one real 1-token call (providers.test). */
export type ConnectionErrorKind = "auth" | "network" | "model" | "quota" | "other";
export interface ConnectionTest {
  ok: boolean;
  model: string;
  latency_ms: number;
  version?: string | null;
  error?: { kind: ConnectionErrorKind; message: string };
}

/** v0.8.1: a local Ollama and its installed models (providers.ollama). */
export interface OllamaStatus {
  running: boolean;
  base_url: string;
  version?: string | null;
  models: { name: string; size: number | null; parameter_size?: string; family?: string; modified_at?: string }[];
  reason?: string;
}
