/*
 * In-memory fake of the Ekara core, implementing enough of docs/v1/rpc.md to build and test the UI
 * without the Python server. Enabled with `?fake=1` and used by vitest.
 * It is NOT a Python interpreter: cell "execution" pattern-matches a few shapes (print, DataFrame
 * loads, describe(), SQL, charts, errors) to produce realistic outputs and events.
 */
import type { SocketFactory, SocketLike } from "./client";
import type {
  ConnectionErrorKind,
  Actor, Cell, CellKind, CellState, Events, FileEvent, Methods, MethodName, Output,
  ProposedCell, ProviderStatus, RunSummary, Settings, TableData, ToolCallEvent, UsageRecord, ContextBlock, TurnSummary,
} from "./types";
import { MIME_IMAGE_REF, MIME_ROWCOUNT, MIME_TABLE, MIME_VEGALITE } from "./types";
import { profileTable } from "../lib/profile";
import { deriveSections } from "../lib/sections";

/** v0.7 bundled templates (the core ships these as ekara_core/templates/*.py). */
const TEMPLATES = [
  { id: "load", title: "Load data", description: "Read a file into a DataFrame and look at its shape.", cells: [{ kind: "markdown" as const, source: "## Load data" }, { kind: "python" as const, source: 'import pandas as pd\ndf = pd.read_csv("data.csv")\ndf.shape' }, { kind: "python" as const, source: "df.head()" }] },
  { id: "clean", title: "Clean & validate", description: "Nulls, dtypes and duplicates.", cells: [{ kind: "markdown" as const, source: "## Clean & validate" }, { kind: "python" as const, source: "df.isna().sum()" }, { kind: "python" as const, source: "df.dtypes" }, { kind: "python" as const, source: "df.duplicated().sum()" }] },
  { id: "eda", title: "Explore (EDA)", description: "Profile, distributions and correlations.", cells: [{ kind: "markdown" as const, source: "## Explore" }, { kind: "python" as const, source: "df.describe()" }, { kind: "python" as const, source: "df.select_dtypes('number').corr()" }] },
  { id: "train", title: "Train a model", description: "Split, baseline, model.", cells: [{ kind: "markdown" as const, source: "## Train a model" }, { kind: "python" as const, source: "from sklearn.model_selection import train_test_split" }, { kind: "python" as const, source: "baseline = y_train.mean()" }] },
  { id: "evaluate", title: "Evaluate", description: "Metrics, confusion matrix and errors.", cells: [{ kind: "markdown" as const, source: "## Evaluate" }, { kind: "python" as const, source: "from sklearn.metrics import classification_report" }] },
  { id: "report", title: "Report", description: "Summary markdown and a chart.", cells: [{ kind: "markdown" as const, source: "## Report" }, { kind: "markdown" as const, source: "Key findings:\n\n- …" }, { kind: "python" as const, source: 'ekara.chart(df, "bar", x=df.columns[0], y=df.columns[1])' }] },
];
const PLAN_WORDS = /\b(plan|outline|step by step)\b/i;
const STEP_WORDS = ["load", "clean", "explore", "model", "evaluate", "report"];
export { profileTable };

type Handler = (params: any) => unknown;

interface NB {
  path: string;
  revision: number;
  cells: Cell[];
  states: Record<string, CellState>;
  outputs: Record<string, Output[]>;
  lastRuns: Record<string, RunSummary>;
}

interface Turn {
  turn_id: string;
  thread_id: string;
  path: string;
  message: string;
  answer: string;
  status: "ok" | "error" | "interrupted" | "refused";
  citations: { marker: string; run_id: string; figure: string; valid: boolean; reason?: string }[];
  uncited: string[];
  usage: UsageRecord[];
  context: ContextBlock[];
  ts: string;
  pins: string[];
}

interface Proposal {
  proposal_id: string;
  turn_id: string;
  path: string;
  cells: ProposedCell[];
  status: "pending" | "accepted" | "rejected";
  acceptedIds: string[];
}

const ROOT = "/home/you/projects/churn-study";

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let idCounter = 0;
function hex(n: number) {
  idCounter++;
  const r = mulberry32(idCounter * 7919 + n);
  let s = "";
  for (let i = 0; i < n; i++) s += Math.floor(r() * 16).toString(16);
  return s;
}
const newCellId = () => "c" + hex(6);
const newRunId = () => "r" + hex(11);

const months = Array.from({ length: 36 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);

const FULL_ROWS = 5000;
/** The full frame behind a table output (the kernel side in the real core); outputs carry the first 500 rows. */
function ordersFull(): unknown[][] {
  const rnd = mulberry32(42);
  const statuses = ["completed", "completed", "completed", "completed", "refunded", "cancelled"];
  const regions = ["EMEA", "NA", "APAC", "LATAM"];
  const rows: unknown[][] = [];
  for (let i = 0; i < FULL_ROWS; i++) {
    const amt = Math.round((8 + rnd() * 70 + (rnd() < 0.05 ? 300 : 0)) * 100) / 100;
    rows.push([100000 + i, `C${String(Math.floor(rnd() * 9000) + 1000)}`, months[Math.floor(rnd() * 36)], amt, statuses[Math.floor(rnd() * statuses.length)], rnd() < 0.03 ? null : regions[Math.floor(rnd() * 4)]]);
  }
  return rows;
}

function ordersTable(name = "orders"): TableData {
  return {
    name,
    shape: [FULL_ROWS, 6],
    columns: [
      { name: "order_id", dtype: "int64" }, { name: "customer_id", dtype: "object" }, { name: "month", dtype: "object" },
      { name: "amount", dtype: "float64" }, { name: "status", dtype: "object" }, { name: "region", dtype: "object" },
    ],
    rows: ordersFull().slice(0, 500),
    truncated: true,
  };
}

function monthlyTable(): TableData {
  const rnd = mulberry32(7);
  return {
    name: "monthly",
    shape: [36, 3],
    columns: [{ name: "month", dtype: "object" }, { name: "orders", dtype: "int64" }, { name: "churn_rate", dtype: "float64" }],
    rows: months.map((m, i) => [m, Math.round(2900 + i * 40 + rnd() * 400), Math.round((0.052 - i * 0.0004 + rnd() * 0.006) * 10000) / 10000]),
    truncated: false,
  };
}

function describeTable(src: TableData): TableData {
  const numIdx = src.columns.map((c, i) => (/int|float/.test(c.dtype) ? i : -1)).filter((i) => i >= 0);
  const stats = ["count", "mean", "std", "min", "25%", "50%", "75%", "max"];
  const rows = stats.map((s) => [s, ...numIdx.map((i) => {
    const v = src.rows.map((r) => r[i] as number).filter((x) => typeof x === "number").sort((a, b) => a - b);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const std = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1));
    const q = (p: number) => v[Math.floor(p * (v.length - 1))];
    const val = { count: v.length, mean, std, min: v[0], "25%": q(0.25), "50%": q(0.5), "75%": q(0.75), max: v[v.length - 1] }[s]!;
    return Math.round(val * 100) / 100;
  })]);
  return { shape: [8, numIdx.length], columns: [{ name: "", dtype: "object" }, ...numIdx.map((i) => src.columns[i])], rows, truncated: false };
}

function chartSpec(): Record<string, unknown> {
  const t = monthlyTable();
  return {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    title: "Monthly churn rate",
    data: { values: t.rows.map((r) => ({ month: r[0], churn_rate: r[2], orders: r[1] })) },
    mark: { type: "line", point: true },
    encoding: {
      x: { field: "month", type: "ordinal", title: "Month" },
      y: { field: "churn_rate", type: "quantitative", title: "Churn rate", axis: { format: ".1%" } },
    },
  };
}

const DEMO_CELLS: Omit<Cell, "id">[] = [
  { kind: "markdown", meta: {}, source: "# Churn study\n\nMonthly churn from the `orders` table, defined as $\\text{churn} = \\frac{\\text{lost}}{\\text{active}_{t-1}}$.\n\nData: `data/orders.parquet`, exported 2026-12-01." },
  { kind: "python", meta: {}, source: 'import pandas as pd\n\norders = pd.read_parquet("data/orders.parquet")\norders' },
  { kind: "sql", meta: { name: "monthly" }, source: "SELECT month,\n       count(*)                          AS orders,\n       avg(status = 'refunded')::DOUBLE  AS churn_rate\nFROM orders\nGROUP BY month\nORDER BY month" },
  { kind: "python", meta: {}, source: 'import ekara\n\nekara.chart(monthly, x="month", y="churn_rate", kind="line")' },
  { kind: "python", meta: {}, source: 'print("\\x1b[1mRows by status\\x1b[0m")\nfor status, n in orders.status.value_counts().items():\n    print(f"  {status:<10} {n:>7,}")' },
];

export interface FakeOptions {
  /** Base latency for simulated work, in ms. 0 in tests. */
  latency?: number;
  seed?: boolean;
  /** v0.8: which Claude Code install to pretend (default "ready") */
  cc?: CcScenario;
}

/** v0.8 detection outcomes the fake can play (08b tests: missing CLI, old version, not signed in). */
export type CcScenario = "ready" | "missing" | "old" | "signed_out";
export function ccProvider(sc: CcScenario): ProviderStatus {
  const base = { id: "claude-code", label: "Claude Code (your install)", min_version: "2.0.0", models: ["default", "opus", "sonnet"] };
  if (sc === "missing") return { ...base, available: false, version: null, cli_path: null, reason: "`claude` was not found on PATH. Install Claude Code, then check again." };
  if (sc === "old") return { ...base, available: false, version: "1.0.31", cli_path: "/usr/local/bin/claude", reason: "Claude Code 1.0.31 is older than the minimum supported 2.0.0. Update it, then check again." };
  if (sc === "signed_out") return { ...base, available: false, version: "2.1.4", cli_path: "/usr/local/bin/claude", reason: "Run `claude` once in a terminal and sign in" };
  return { ...base, available: true, version: "2.1.4", cli_path: "/usr/local/bin/claude" };
}

export class FakeBackend {
  private sockets = new Set<SocketLike>();
  private nbs = new Map<string, NB>();
  private runs = new Map<string, { run: RunSummary; code: string; outputs: Output[] }>();
  private turns = new Map<string, Turn>();
  private threads = new Map<string, { thread_id: string; title: string; path: string; turnIds: string[] }>();
  private proposals = new Map<string, Proposal>();
  private plans = new Map<string, { plan_id: string; turn_id: string; path: string; title: string; sections: { section_key: string; heading: string; purpose: string; cells: { kind: CellKind; source: string }[] }[]; after: string | null; status: string; accepted: string[] }>();
  private files: FileEvent[] = [];
  private tombstones = new Map<string, CellState | undefined>();
  private usage: UsageRecord[] = [];
  private queue: { path: string; id: string; run_id: string; actor: Actor }[] = [];
  private running: { path: string; id: string; run_id: string; timers: ReturnType<typeof setTimeout>[]; finish: (status: RunSummary["status"]) => void } | null = null;
  private kernel = new Map<string, "starting" | "idle" | "busy" | "dead">();
  private pendingContinuation = new Map<string, { thread_id: string; path: string; run_ids: string[] }>();
  private jobs = 0;
  /** v0.8: Claude Code permission requests waiting for agent.permission_respond */
  private permWaits = new Map<string, { turn_id: string; resolve: (r: { allow: boolean; session: boolean }) => void }>();
  private permSession = new Set<string>();
  cc: CcScenario;
  latency: number;
  settings: Settings = {
    model: "mock/ekara-mock",
    review_model: undefined,
    local_only: false,
    providers: { mock: { configured: true }, anthropic: { configured: false }, openai: { configured: false }, openrouter: { configured: false }, ollama: { configured: false, base_url: "http://127.0.0.1:11434" } },
    theme: "system",
    budget: { per_turn_usd: 1, per_day_usd: 10 },
    auto_run_accepted: false,
    claude_code: { permission_mode: "default", bash_approval: [] },
  };
  /** Keys the demo was given, so its connection test can play an error; never sent anywhere. */
  fakeKeys: Record<string, string> = {};
  /** Every request received, for assertions in tests. */
  log: { method: string; params: unknown }[] = [];

  constructor(opts: FakeOptions = {}) {
    this.latency = opts.latency ?? 0;
    this.cc = opts.cc ?? "ready";
    if (opts.seed !== false) this.seed();
  }

  // ---------- transport ----------
  factory(): SocketFactory {
    return () => this.connect();
  }

  connect(): SocketLike {
    const be = this;
    const sock: SocketLike = {
      onopen: null, onclose: null, onmessage: null, onerror: null,
      send(data: string) {
        if (!be.sockets.has(sock)) return;
        void be.handle(sock, data);
      },
      close() {
        if (!be.sockets.delete(sock)) return;
        setTimeout(() => sock.onclose?.(), 0);
      },
    };
    this.sockets.add(sock);
    setTimeout(() => sock.onopen?.(), 0);
    return sock;
  }

  /** Simulate a dropped connection (server restart, network blip). */
  dropConnections() {
    for (const s of [...this.sockets]) {
      this.sockets.delete(s);
      s.onclose?.();
    }
  }

  private emit<E extends keyof Events>(method: E, params: Events[E]) {
    const msg = JSON.stringify({ jsonrpc: "2.0", method, params });
    for (const s of this.sockets) s.onmessage?.({ data: msg });
  }

  private async handle(sock: SocketLike, data: string) {
    const req = JSON.parse(data) as { id: number; method: MethodName; params: unknown };
    this.log.push({ method: req.method, params: req.params });
    const h = (this.methods as Record<string, Handler>)[req.method];
    let reply: unknown;
    try {
      if (!h) throw Object.assign(new Error(`method not found: ${req.method}`), { code: -32601 });
      const result = await h.call(this, req.params ?? {});
      reply = { jsonrpc: "2.0", id: req.id, result: result ?? {} };
    } catch (e) {
      const err = e as Error & { code?: number; kind?: string };
      reply = { jsonrpc: "2.0", id: req.id, error: { code: err.code ?? -32000, message: err.message, data: { kind: err.kind ?? "app" } } };
    }
    const send = () => this.sockets.has(sock) && sock.onmessage?.({ data: JSON.stringify(reply) });
    if (this.latency) setTimeout(send, Math.min(this.latency, 30));
    else queueMicrotask(send);
  }

  private later(ms: number, fn: () => void) {
    return setTimeout(fn, this.latency ? ms : 0);
  }

  // ---------- seed ----------
  private seed() {
    const nb = this.newNb("analysis.py");
    for (const c of DEMO_CELLS) nb.cells.push({ ...c, id: newCellId() });
    nb.cells.forEach((c) => (nb.states[c.id] = c.kind === "markdown" ? "ok" : "never_run"));
    // Pre-run the first three code cells so the demo opens with outputs.
    const user: Actor = { kind: "user" };
    for (const c of nb.cells.slice(1, 5)) {
      const outs = this.simulate(nb, c);
      const run = this.recordRun(nb, c, outs.status, user, outs.outputs, 0.08 + (c.source.length % 7) / 10, "2026-12-27T15:0" + (nb.cells.indexOf(c)) + ":12Z");
      nb.states[c.id] = run.status === "ok" ? "ok" : "error";
    }
    nb.states[nb.cells[4].id] = "stale";
    const scratch = this.newNb("scratch.py");
    scratch.cells.push({ id: newCellId(), kind: "python", meta: {}, source: "2 + 2" });
    scratch.states[scratch.cells[0].id] = "never_run";

    const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    const runIds = [...this.runs.keys()];
    this.files.push(
      { file_event_id: "fe" + hex(8), ts: ago(30), op: "create", path: "data/orders.parquet", abs_path: `${ROOT}/data/orders.parquet`, size: 4_812_330, actor: { kind: "external" } },
      { file_event_id: "fe" + hex(8), ts: ago(5), op: "create", path: "reports/monthly_churn.csv", abs_path: `${ROOT}/reports/monthly_churn.csv`, size: 1_204, actor: { kind: "user" }, run_id: runIds[1] },
      { file_event_id: "fe" + hex(8), ts: ago(4.5), op: "create", path: ".ekara/scratch/s1/tmp_profile.json", abs_path: `${ROOT}/.ekara/scratch/s1/tmp_profile.json`, size: 2_310, actor: { kind: "agent", provider: "mock", model: "ekara-mock" }, turn_id: "t-seed01" },
      { file_event_id: "fe" + hex(8), ts: ago(4.4), op: "modify", path: "notes/findings.md", abs_path: `${ROOT}/notes/findings.md`, size: 812, actor: { kind: "agent", provider: "mock", model: "ekara-mock" }, turn_id: "t-seed01", diff: "@@ -1,3 +1,4 @@\n # Findings\n-Churn looks flat.\n+Churn falls from 5.4% to 4.1% over 36 months.\n+Refunds spike in 2025-11.\n" },
      { file_event_id: "fe" + hex(8), ts: ago(2), op: "create", path: "reports/fig_churn.png", abs_path: `${ROOT}/reports/fig_churn.png`, size: 88_412, actor: { kind: "user" }, run_id: runIds[2] },
    );
    this.files.reverse();

    // Usage history: a few days of spend so the Usage tab has shape.
    const models = [["anthropic", "claude-opus-5-5", 5, 25], ["anthropic", "claude-haiku-5-5", 1, 5], ["mock", "ekara-mock", 0, 0]] as const;
    const rnd = mulberry32(3);
    for (let d = 6; d >= 0; d--)
      for (let k = 0; k < 3 + Math.floor(rnd() * 4); k++) {
        const [provider, model, pin, pout] = models[Math.floor(rnd() * (d === 0 ? 3 : 2))];
        const input = Math.floor(2000 + rnd() * 30000);
        const output = Math.floor(200 + rnd() * 2000);
        const cache_read = Math.floor(rnd() * 40000);
        const usd = provider === "mock" ? 0 : (input * pin + output * pout + cache_read * pin * 0.1) / 1e6;
        const ts = new Date(Date.now() - d * 86400_000 - k * 1800_000).toISOString();
        this.usage.push({ ts, feature: k % 4 === 3 ? "review" : "chat", provider, model, turn_id: "t-hist" + d + k, tokens: { input, cache_read, cache_write: 0, output, thinking: null }, cost: { usd: Math.round(usd * 10000) / 10000, source: provider === "mock" ? "computed" : "computed" } });
      }
  }

  private newNb(path: string): NB {
    const nb: NB = { path, revision: 1, cells: [], states: {}, outputs: {}, lastRuns: {} };
    this.nbs.set(path, nb);
    this.kernel.set(path, "idle");
    return nb;
  }

  private nb(path: string): NB {
    const nb = this.nbs.get(path);
    if (!nb) throw Object.assign(new Error(`no such notebook: ${path}`), { kind: "not_found" });
    return nb;
  }

  /** v0.6 (MLE-rc-01): an .ipynb is read-only in Ekara; every mutation is refused with kind "read_only". */
  private writable(path: string) {
    if (/\.ipynb$/i.test(path)) {
      const hint = path.replace(/\.ipynb$/i, ".py");
      throw Object.assign(new Error(`${path} is a Jupyter notebook and read-only in Ekara; import it as ${hint} to edit`), { kind: "read_only", import_hint: hint });
    }
  }

  private view(nb: NB) {
    const ro = /\.ipynb$/i.test(nb.path);
    return { path: nb.path, read_only: ro, import_hint: ro ? nb.path.replace(/\.ipynb$/i, ".py") : null, revision: nb.revision, cells: structuredClone(nb.cells), states: { ...nb.states }, warnings: this.warnings(nb), outputs: structuredClone(nb.outputs), last_runs: structuredClone(nb.lastRuns), kernel: this.kernel.get(nb.path) ?? "idle" };
  }

  /** v0.2 uses-before-definition: a cell reading a name that only a later cell assigns. */
  warnings(nb: NB): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    const defined = (c: Cell) => [...c.source.matchAll(/^(\w+)\s*=(?!=)/gm)].map((m) => m[1]).concat(c.kind === "sql" && c.meta.as ? [c.meta.as] : []);
    nb.cells.forEach((c, i) => {
      if (c.kind === "markdown") return;
      nb.cells.slice(i + 1).forEach((later, j) => {
        for (const name of defined(later)) {
          const usedBefore = nb.cells.slice(0, i).some((x) => defined(x).includes(name));
          if (!usedBefore && !defined(c).includes(name) && new RegExp(`\\b${name}\\b`).test(c.source))
            (out[c.id] ??= []).push(`uses '${name}', which is defined below in cell ${later.id} (cell ${i + j + 2})`);
        }
      });
    });
    return out;
  }

  private statesEvent(nb: NB) {
    this.emit("cell.states", { path: nb.path, states: { ...nb.states }, warnings: this.warnings(nb) });
  }

  private bump(nb: NB) {
    nb.revision++;
    return nb.revision;
  }

  private recordRun(nb: NB, cell: Cell, status: RunSummary["status"], actor: Actor, outputs: Output[], duration: number, startedAt?: string, runId?: string) {
    const run: RunSummary = { run_id: runId ?? newRunId(), cell_id: cell.id, status, started_at: startedAt ?? new Date().toISOString(), duration_s: Math.round(duration * 1000) / 1000, actor };
    if (status === "error") {
      const err = outputs.find((o) => o.output_type === "error") as { ename: string } | undefined;
      if (err) run.error_name = err.ename;
    }
    this.runs.set(run.run_id, { run, code: cell.source, outputs: structuredClone(outputs) });
    nb.outputs[cell.id] = outputs;
    nb.lastRuns[cell.id] = run;
    return run;
  }

  // ---------- simulated execution ----------
  private findTable(nb: NB, name?: string): TableData | undefined {
    for (const c of nb.cells)
      for (const o of nb.outputs[c.id] ?? [])
        if ((o.output_type === "execute_result" || o.output_type === "display_data") && o.data[MIME_TABLE]) {
          const t = o.data[MIME_TABLE] as TableData;
          if (!name || t.name === name) return t;
        }
    return undefined;
  }

  simulate(nb: NB, cell: Cell): { status: RunSummary["status"]; outputs: Output[]; truncated?: boolean } {
    const src = cell.source;
    const outs: Output[] = [];
    if (cell.kind === "markdown") return { status: "ok", outputs: [] };
    if (cell.kind === "sql") {
      if (!/select/i.test(src)) return { status: "error", outputs: [{ output_type: "error", ename: "ParserException", evalue: "Parser Error: syntax error at or near \"" + src.split(/\s+/)[0] + "\"", traceback: ["\x1b[31mParserException\x1b[0m: Parser Error: syntax error"] }] };
      const t = monthlyTable();
      t.name = cell.meta.name || "result";
      outs.push({ output_type: "display_data", data: { [MIME_ROWCOUNT]: { inputs: [{ name: "orders", rows: FULL_ROWS }], outputs: [{ name: t.name, rows: t.shape[0] as number, from: ["orders"], change: (t.shape[0] as number) - FULL_ROWS }], new_nulls: {} }, "text/plain": "orders 5,000 → monthly 36 rows" } });
      outs.push({ output_type: "execute_result", execution_count: null, data: { [MIME_TABLE]: t, "text/plain": `<${t.shape[0]} rows × ${t.shape[1]} columns>` } });
      return { status: "ok", outputs: outs };
    }
    if (/os\._exit|kill_kernel/.test(src)) {
      const pre = [...src.matchAll(/print\((["'])(.*?)\1\)/g)].map((m): Output => ({ output_type: "stream", name: "stdout", text: m[2] + "\n" }));
      return { status: "died", outputs: [...pre, { output_type: "error", ename: "KernelDied", evalue: "The kernel stopped (exit or crash). All variables are lost; the next run starts a fresh kernel.", traceback: [] }] };
    }
    const gallery = /for .* in .*:\s*\n\s*display\(/.exec(src);
    if (gallery) {
      const n = Number(/range\((\d+)\)/.exec(src)?.[1] ?? 24);
      return { status: "ok", outputs: Array.from({ length: n }, (_, i): Output => ({ output_type: "display_data", data: { "image/svg+xml": tileSvg(i), "text/plain": `<Image ${i}>` } })) };
    }
    if (/Image\.fromarray|big_image/.test(src)) {
      return { status: "ok", outputs: [
        { output_type: "display_data", data: { [MIME_IMAGE_REF]: { url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(bigSvg()), mime: "image/png", width: 1024, height: 1024, bytes: 3_150_000 }, "text/plain": "<PIL.Image.Image image mode=RGB size=1024x1024>" } },
        { output_type: "stream", name: "stdout", text: "noise 640x480\n" },
      ] };
    }
    if (/truncate_me/.test(src)) {
      const text = Array.from({ length: 3000 }, (_, i) => `step ${i} loss ${(1 / (i + 1)).toFixed(6)}`).join("\n");
      return { status: "ok", outputs: [{ output_type: "stream", name: "stdout", text: text + "\n[ekara] output truncated after 1000000 bytes (50000 lines written)\n" }], truncated: true } as never;
    }
    if (/raise |1\s*\/\s*0|undefined_name/.test(src)) {
      const isZero = /1\s*\/\s*0/.test(src);
      const ename = isZero ? "ZeroDivisionError" : /raise (\w+)/.exec(src)?.[1] ?? "NameError";
      const evalue = isZero ? "division by zero" : /raise \w+\(["'](.*)["']\)/.exec(src)?.[1] ?? "name 'undefined_name' is not defined";
      return { status: "error", outputs: [{ output_type: "error", ename, evalue, traceback: [
        "\x1b[0;31m---------------------------------------------------------------------------\x1b[0m",
        `\x1b[0;31m${ename}\x1b[0m                         Traceback (most recent call last)`,
        `Cell \x1b[0;32mIn[3], line 1\x1b[0m\n\x1b[0;32m----> 1\x1b[0m ${src.split("\n")[0]}`,
        `\x1b[0;31m${ename}\x1b[0m: ${evalue}`,
      ] }] };
    }
    for (const m of src.matchAll(/print\((?:f)?(["'])(.*?)\1\)/g)) {
      const text = m[2].replace(/\\x1b/g, "\x1b").replace(/\\n/g, "\n").replace(/\\t/g, "\t");
      outs.push({ output_type: "stream", name: "stdout", text: text + "\n" });
    }
    if (/value_counts/.test(src)) outs.push({ output_type: "stream", name: "stdout", text: "  completed   80,287\n  refunded    20,071\n  \x1b[33mcancelled   20,073\x1b[0m\n" });
    if (/warn/i.test(src)) outs.push({ output_type: "stream", name: "stderr", text: "UserWarning: something to look at\n" });
    const describe = /(\w+)\.describe\(\)/.exec(src);
    if (describe) {
      const t = this.findTable(nb, describe[1]) ?? ordersTable(describe[1]);
      const d = describeTable(t);
      outs.push({ output_type: "execute_result", execution_count: 1, data: { [MIME_TABLE]: d, "text/plain": "describe()" } });
    } else if (/read_parquet|read_csv|DataFrame\(/.test(src)) {
      const name = /(\w+)\s*=\s*pd\./.exec(src)?.[1] ?? "df";
      const t = ordersTable(name);
      outs.push({ output_type: "execute_result", execution_count: 1, data: { [MIME_TABLE]: t, "text/plain": `<${t.shape[0]} rows × ${t.shape[1]} columns>` } });
    } else if (/ekara\.chart|alt\.Chart|vega/.test(src)) {
      outs.push({ output_type: "display_data", data: { [MIME_VEGALITE]: chartSpec(), "text/plain": "<Chart>" } });
    } else if (/to_html|HTML\(/.test(src)) {
      outs.push({ output_type: "display_data", data: { "text/html": "<table><tr><th>metric</th><th>value</th></tr><tr><td>churn</td><td>4.1%</td></tr></table>", "text/plain": "<HTML>" } });
    } else if (/plt\.|savefig|Image/.test(src)) {
      outs.push({ output_type: "display_data", data: { "image/svg+xml": demoSvg(), "text/plain": "<Figure>" } });
    } else if (/Markdown\(|Latex\(/.test(src)) {
      outs.push({ output_type: "display_data", data: { "text/markdown": "**Result:** $\\hat\\beta = 0.42$", "text/plain": "<Markdown>" } });
    } else {
      const last = src.trim().split("\n").pop() ?? "";
      const m = /^\s*(\d+(?:\.\d+)?)\s*([+\-*])\s*(\d+(?:\.\d+)?)\s*$/.exec(last);
      if (m) {
        const [a, b] = [Number(m[1]), Number(m[3])];
        const v = m[2] === "+" ? a + b : m[2] === "-" ? a - b : a * b;
        outs.push({ output_type: "execute_result", execution_count: 1, data: { "text/plain": String(v) } });
      } else if (/^\s*len\((\w+)\)\s*$/.test(last)) {
        outs.push({ output_type: "execute_result", execution_count: 1, data: { "text/plain": "5000" } });
      }
    }
    return { status: "ok", outputs: outs };
  }

  private enqueue(path: string, ids: string[], actor: Actor) {
    const nb = this.nb(path);
    const job_id = "j" + ++this.jobs;
    for (const id of ids) {
      const cell = nb.cells.find((c) => c.id === id);
      if (!cell) throw Object.assign(new Error(`no such cell: ${id}`), { kind: "not_found" });
      if (cell.kind === "markdown") continue;
      const run_id = newRunId();
      this.queue.push({ path, id, run_id, actor });
      nb.states[id] = "queued";
      this.emit("cell.queued", { path, id, run_id });
    }
    this.emit("cell.states", { path, states: { ...nb.states } });
    this.pump();
    return { job_id };
  }

  private setKernel(path: string, status: "starting" | "idle" | "busy" | "dead") {
    this.kernel.set(path, status);
    this.emit("kernel.status", { path, status });
  }

  private pump(): void {
    if (this.running || !this.queue.length) return;
    const job = this.queue.shift()!;
    const nb = this.nbs.get(job.path);
    const cell = nb?.cells.find((c) => c.id === job.id);
    if (!nb || !cell) return this.pump();
    this.setKernel(job.path, "busy");
    nb.states[cell.id] = "running";
    nb.outputs[cell.id] = [];
    this.emit("cell.started", { path: job.path, id: cell.id, run_id: job.run_id });
    this.emit("cell.states", { path: job.path, states: { ...nb.states } });
    const sim = this.simulate(nb, cell);
    const { status, outputs } = sim;
    const started = Date.now();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const streamed: Output[] = [];
    const slow = /sleep|train|fit\(/.test(cell.source);
    outputs.forEach((o, i) => {
      timers.push(this.later(120 + i * 140 + (slow ? i * 600 : 0), () => {
        streamed.push(o);
        this.emit("cell.output", { path: job.path, id: cell.id, output: o });
      }));
    });
    const finish = (st: RunSummary["status"]) => {
      timers.forEach(clearTimeout);
      this.running = null;
      let outs = st === "ok" || st === "error" ? outputs : streamed;
      if (st === "interrupted") outs = [...streamed, { output_type: "error", ename: "Interrupted", evalue: "Stopped by you. Variables assigned before the interrupt are kept.", traceback: [] }];
      const run = this.recordRun(nb, cell, st, job.actor, outs, (Date.now() - started) / 1000 || 0.05 + outputs.length * 0.11, undefined, job.run_id);
      nb.states[cell.id] = st === "ok" ? "ok" : st === "interrupted" ? "interrupted" : st === "died" ? "dead" : "error";
      if ((sim as { truncated?: boolean }).truncated) run.truncated = true;
      // Downstream cells that read names this cell defines become stale (very rough).
      this.emit("cell.finished", { path: job.path, id: cell.id, run, outputs: outs });
      this.statesEvent(nb);
      const ck = /save_checkpoints\((\d+)\)/.exec(cell.source);
      if (st === "ok" && ck) for (let e = 0; e < Number(ck[1]); e++) {
        this.fileEvent({ op: "create", path: `checkpoints/epoch_${String(e).padStart(3, "0")}.pt`, size: 4_200_000, actor: job.actor, run_id: run.run_id });
        this.fileEvent({ op: e ? "modify" : "create", path: "checkpoints/metrics.json", size: 300 + e * 40, actor: job.actor, run_id: run.run_id });
      }
      const fileMatch = /to_(?:csv|parquet)\(["']([^"']+)["']/.exec(cell.source);
      if (st === "ok" && fileMatch) this.fileEvent({ op: "create", path: fileMatch[1], size: 1840, actor: job.actor, run_id: run.run_id });
      if (st === "died") {
        // v0.2: dead, then starting when it restarts on its own; every cell loses its kernel state.
        this.setKernel(job.path, "dead");
        for (const c of nb.cells) if (c.id !== cell.id && c.kind !== "markdown") nb.states[c.id] = "never_run";
        this.statesEvent(nb);
        this.later(400, () => { this.setKernel(job.path, "starting"); this.later(300, () => this.setKernel(job.path, "idle")); });
      } else if (!this.queue.length) this.setKernel(job.path, "idle");
      this.afterRun(job.path, run);
      this.pump();
    };
    this.running = { path: job.path, id: cell.id, run_id: job.run_id, timers, finish };
    timers.push(this.later(220 + outputs.length * 140 + (slow ? 2400 : 0), () => finish(status)));
  }

  private afterRun(path: string, run: RunSummary) {
    for (const [pid, cont] of this.pendingContinuation) {
      cont.run_ids = cont.run_ids.filter((r) => r !== run.run_id);
      if (!cont.run_ids.length) {
        this.pendingContinuation.delete(pid);
        if (this.settings.auto_run_accepted) this.later(150, () => this.startTurn(path, "", cont.thread_id, [], run));
      }
    }
  }

  private fileEvent(e: Omit<FileEvent, "file_event_id" | "ts" | "abs_path">) {
    const ev: FileEvent = { file_event_id: "fe" + hex(8), ts: new Date().toISOString(), abs_path: `${ROOT}/${e.path}`, ...e };
    this.files.unshift(ev);
    this.emit("file.changed", { event: ev });
    return ev;
  }

  // ---------- agent (mock provider behaviour from rpc.md) ----------
  private agentActor(): Actor {
    const [provider, ...rest] = this.settings.model.split("/");
    return { kind: "agent", provider, model: rest.join("/") };
  }

  private lastOkRun(nb: NB): RunSummary | undefined {
    return Object.values(nb.lastRuns).filter((r) => r.status === "ok").sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  }

  private startTurn(path: string, message: string, thread_id: string, pins: string[], continuationRun?: RunSummary) {
    const nb = this.nb(path);
    const turn_id = "t-" + hex(10);
    const thread = this.threads.get(thread_id)!;
    thread.turnIds.push(turn_id);
    const turn: Turn = { turn_id, thread_id, path, message, answer: "", status: "ok", citations: [], uncited: [], usage: [], context: [], ts: new Date().toISOString(), pins };
    this.turns.set(turn_id, turn);
    const isContinue = !!continuationRun || message.trim().toLowerCase() === "continue";
    const tc = (name: string, input: unknown, summary: string, at: number) => {
      const tool_call_id = "tc" + hex(6);
      this.later(at, () => this.emit("agent.tool_call", { turn_id, tool_call_id, name, input, status: "running" }));
      this.later(at + 180, () => this.emit("agent.tool_call", { turn_id, tool_call_id, name, input, status: "done", result_summary: summary }));
    };
    const stream = (text: string, at: number) => {
      const parts = text.match(/.{1,14}(\s|$)|.+/g) ?? [text];
      parts.forEach((p, i) => this.later(at + i * 35, () => this.emit("agent.delta", { turn_id, text: p })));
      return at + parts.length * 35;
    };
    if (!isContinue && this.settings.model.startsWith("claude-code/")) {
      void this.ccTurn(turn, nb);
      return { turn_id, thread_id };
    }
    let end: number;
    if (isContinue) {
      const run = continuationRun ?? this.lastOkRun(nb);
      tc("cell_read_output", { cell_id: run?.cell_id }, run ? `table digest · run ${run.run_id}` : "no output", 60);
      let answer: string;
      if (run) {
        const outs = this.runs.get(run.run_id)?.outputs ?? [];
        const table = outs.map((o) => ("data" in o ? (o.data[MIME_TABLE] as TableData | undefined) : undefined)).find(Boolean);
        let figure = "120,431";
        let what = "`orders` has";
        let unit = " rows";
        if (table && table.rows[0]?.[0] === "count") {
          const mean = table.rows.find((r) => r[0] === "mean");
          figure = String(mean?.[2] ?? mean?.[1] ?? "42.17");
          what = "The mean order amount is";
          unit = "";
        }
        answer = `${what} ${figure}${unit} ⟦run:${run.run_id}⟧. About 17% of orders were refunded, so treat the mean with care.`;
        turn.citations = [{ marker: `⟦run:${run.run_id}⟧`, run_id: run.run_id, figure, valid: true }];
        turn.uncited = ["17%"];
      } else {
        answer = "There is no run output to read yet.";
      }
      end = stream(answer, 320);
      turn.answer = answer;
    } else if (PLAN_WORDS.test(message) || STEP_WORDS.filter((w) => message.toLowerCase().includes(w)).length >= 2) {
      // v0.7 mock plan (spec 15): three sections on an existing DataFrame.
      const table = this.findTable(nb);
      const name = table?.name ?? "df";
      tc("notebook_read", { path }, `${nb.cells.length} cells, ${Object.keys(nb.outputs).length} with outputs`, 60);
      const plan_id = "pl" + hex(8);
      const last = nb.cells[nb.cells.length - 1];
      const plan = { plan_id, turn_id, path, title: `Analyse ${name}`, after: last?.id ?? null, status: "pending", accepted: [] as string[], sections: [
        { section_key: "s1", heading: "## Load and check", purpose: `Check the shape and dtypes of \`${name}\`.`, cells: [{ kind: "python" as CellKind, source: `${name}.info()` }] },
        { section_key: "s2", heading: "## Explore", purpose: "Summary statistics for every numeric column.", cells: [{ kind: "python" as CellKind, source: `${name}.describe()` }, { kind: "python" as CellKind, source: `${name}.isna().sum()` }] },
        { section_key: "s3", heading: "## Summarise", purpose: "The figure the answer will cite.", cells: [{ kind: "python" as CellKind, source: `len(${name})` }] },
      ] };
      this.plans.set(plan_id, plan);
      const tcid = "tc" + hex(6);
      this.later(300, () => this.emit("agent.tool_call", { turn_id, tool_call_id: tcid, name: "propose_plan", input: { title: plan.title, sections: plan.sections.length }, status: "running" }));
      this.later(420, () => {
        const author_family = this.settings.model.split("/")[0];
        const review_id = "rv" + hex(6);
        const rv = this.settings.review_model;
        this.emit("agent.plan", { turn_id, plan_id, path, title: plan.title, sections: plan.sections, after: plan.after, review: { review_id, status: "pending", author_family, independent: false } });
        this.emit("agent.tool_call", { turn_id, tool_call_id: tcid, name: "propose_plan", input: { title: plan.title, sections: plan.sections.length }, status: "done", result_summary: "3 sections proposed" });
        this.later(1200, () => this.emit("review.finished", { plan_id, review: rv
          ? { review_id, status: "done", verdict: "ok", findings: [], reviewer_model: rv, reviewer_family: rv.split("/")[0], author_family, independent: rv.split("/")[0] !== author_family }
          : { review_id, status: "unavailable", reason: "No review model is set.", author_family, independent: false } }));
      });
      turn.answer = "I proposed a plan with 3 sections. Accept all, or section by section.";
      end = stream(turn.answer, 520);
    } else {
      const table = this.findTable(nb);
      tc("notebook_read", { path }, `${nb.cells.length} cells, ${Object.keys(nb.outputs).length} with outputs`, 60);
      const source = table?.name ? `${table.name}.describe()` : 'print("hello from mock")';
      const proposal_id = "p" + hex(8);
      const lastCode = [...nb.cells].reverse().find((c) => c.kind !== "markdown");
      const proposal: Proposal = { proposal_id, turn_id, path, cells: [{ kind: "python", source, after: lastCode?.id ?? null }], status: "pending", acceptedIds: [] };
      this.proposals.set(proposal_id, proposal);
      const tcid = "tc" + hex(6);
      this.later(300, () => this.emit("agent.tool_call", { turn_id, tool_call_id: tcid, name: "propose_cells", input: { cells: proposal.cells }, status: "running" }));
      this.later(420, () => {
        const rv = this.settings.review_model;
        const review_id = "rv" + hex(6);
        const author_family = this.settings.model.split("/")[0];
        this.later(1400, () => this.emit("review.finished", { proposal_id, review: rv
          ? { review_id, status: "done", verdict: "concerns", findings: [{ severity: "medium", line: 1, kind: "summary_only", text: "describe() skips non-numeric columns; status and region are not summarised." }], reviewer_model: rv, reviewer_family: rv.split("/")[0], author_family, independent: rv.split("/")[0] !== author_family }
          : { review_id, status: "unavailable", reason: "No review model is set.", author_family, independent: false } }));
        this.emit("agent.proposal", { turn_id, proposal_id, review: { review_id, status: "pending", author_family, independent: false }, cells: proposal.cells, rationale: table?.name ? `Summarise \`${table.name}\` before answering, so every figure comes from a run.` : "Check the kernel responds." });
        this.emit("agent.tool_call", { turn_id, tool_call_id: tcid, name: "propose_cells", input: { cells: proposal.cells }, status: "done", result_summary: "1 cell proposed" });
      });
      turn.answer = "I proposed 1 cell. Accept it to run.";
      end = stream(turn.answer, 520);
    }
    const [provider, ...rest] = this.settings.model.split("/");
    const rec: UsageRecord = { ts: new Date().toISOString(), feature: "chat", turn_id, provider, model: rest.join("/"), tokens: { input: 100, cache_read: 0, cache_write: 0, output: 20, thinking: null }, cost: { usd: 0, source: "computed" }, context: { used: 2400 + this.turns.size * 1800, window: 200_000 } };
    turn.usage = [rec];
    turn.context = this.buildContext(nb, message, pins);
    this.later(end + 60, () => {
      this.usage.push(rec);
      this.emit("usage.recorded", { record: rec });
      this.emit("agent.turn_finished", { turn_id, answer: turn.answer, citations: turn.citations, uncited: turn.uncited, usage: turn.usage, status: turn.status });
    });
    return { turn_id, thread_id };
  }

  /**
   * v0.8 (08b): a scripted Claude Code turn, as the fake `claude` executable in the core's tests plays it. It reads
   * the notebook, tries a direct Write (denied: Ekara notebooks change through proposals), proposes instead, then
   * writes a file outside the project, which asks the user. Usage is API-equivalent, not billed by Ekara.
   */
  private async ccTurn(turn: Turn, nb: NB) {
    const { turn_id } = turn;
    const sleep = (ms: number) => new Promise<void>((r) => this.later(ms, r));
    const call = async (name: string, input: unknown, summary: string, extra: Partial<ToolCallEvent> = {}, status: ToolCallEvent["status"] = "done") => {
      const tool_call_id = "tc" + hex(6);
      this.emit("agent.tool_call", { turn_id, tool_call_id, name, input, status: "running" });
      await sleep(160);
      if (turn.status === "interrupted") return;
      this.emit("agent.tool_call", { turn_id, tool_call_id, name, input, status, result_summary: summary, ...extra });
    };
    const stream = async (text: string) => {
      for (const p of text.match(/.{1,14}(\s|$)|.+/g) ?? [text]) { if (turn.status === "interrupted") return; this.emit("agent.delta", { turn_id, text: p }); await sleep(30); }
    };
    const abs = `${ROOT}/${nb.path}`;
    const table = this.findTable(nb);
    await sleep(80);
    await call("Read", { file_path: abs }, `${nb.cells.length} cells`);
    // A direct write to the notebook is denied by policy and steered to a proposal (08b).
    await call("Edit", { file_path: abs, old_string: "…", new_string: "…" }, "denied: Ekara notebooks change through proposals; use ekara_propose_cells", {
      permission: { decision: "denied", by: "policy", reason: "Ekara notebooks change through proposals, so they can be reviewed and cited", steered_to: "ekara_propose_cells" },
    }, "error");
    const proposal_id = "p" + hex(8);
    const source = table?.name ? `${table.name}.describe()` : 'print("hello from Claude Code")';
    const lastCode = [...nb.cells].reverse().find((c) => c.kind !== "markdown");
    const proposal: Proposal = { proposal_id, turn_id, path: nb.path, cells: [{ kind: "python", source, after: lastCode?.id ?? null }], status: "pending", acceptedIds: [] };
    this.proposals.set(proposal_id, proposal);
    await call("mcp__ekara__ekara_propose_cells", { notebook: nb.path, cells: proposal.cells }, "1 cell proposed");
    const author_family = "anthropic";
    const review_id = "rv" + hex(6);
    this.emit("agent.proposal", { turn_id, proposal_id, review: { review_id, status: "pending", author_family, independent: false }, cells: proposal.cells, rationale: "Proposed instead of editing the notebook file, so the change is reviewed and its figures cited." });
    const rv = this.settings.review_model;
    this.later(900, () => this.emit("review.finished", { proposal_id, review: rv
      ? { review_id, status: "done", verdict: "ok", findings: [], reviewer_model: rv, reviewer_family: rv.split("/")[0], author_family, independent: rv.split("/")[0] !== author_family }
      : { review_id, status: "unavailable", reason: "No review model is set.", author_family, independent: false } }));
    // A write outside the project asks the user (doc 08 §Permissions).
    const out = `${ROOT.replace(/\/[^/]+$/, "")}/exports/churn-summary.md`;
    let allowed = this.permSession.has("Write");
    if (!allowed) {
      const request_id = "perm-" + hex(8);
      const answer = new Promise<{ allow: boolean; session: boolean }>((resolve) => this.permWaits.set(request_id, { turn_id, resolve }));
      this.emit("agent.permission_request", { turn_id, thread_id: turn.thread_id, request_id, tool: "Write", summary: "Write a summary file outside the project folder.", reason: "The path is outside the project, so Ekara asks first.", path: out, input: { file_path: out }, can_remember: true });
      const r = await answer;
      if (turn.status === "interrupted") return this.ccFinish(turn, "");
      allowed = r.allow;
      if (r.allow && r.session) this.permSession.add("Write");
    }
    if (allowed) {
      await call("Write", { file_path: out, content: "# Churn summary\n" }, "wrote 1 file", { permission: { decision: "allowed", by: this.permSession.has("Write") ? "session" : "user" } });
      this.fileEvent({ op: "create", path: out, size: 16, actor: { kind: "agent", provider: "claude-code", model: this.settings.model.split("/")[1] }, turn_id });
    } else {
      await call("Write", { file_path: out }, "denied by you", { permission: { decision: "denied", by: "user" } }, "error");
    }
    const answer = `I couldn't edit \`${nb.path}\` directly, so I proposed the cell instead. ${allowed ? `The summary is in \`${out}\`.` : "I didn't write the summary outside the project."}`;
    await stream(answer);
    this.ccFinish(turn, answer);
  }

  private ccFinish(turn: Turn, answer: string) {
    const rec: UsageRecord = { ts: new Date().toISOString(), feature: "chat", turn_id: turn.turn_id, provider: "claude-code", model: this.settings.model.split("/")[1] ?? "default",
      tokens: { input: 3120, cache_read: 18400, cache_write: 900, output: 412, thinking: null }, cost: { usd: 0.0731, source: "api_equivalent", billed: false } };
    turn.answer = answer;
    turn.usage = [rec];
    this.usage.push(rec);
    for (const [id, w] of this.permWaits) if (w.turn_id === turn.turn_id) this.permWaits.delete(id);
    this.emit("usage.recorded", { record: rec });
    this.emit("agent.turn_finished", { turn_id: turn.turn_id, answer, citations: [], uncited: [], usage: turn.usage, status: turn.status });
  }

  private buildContext(nb: NB, message: string, pins: string[]): ContextBlock[] {
    const tok = (s: string) => Math.max(1, Math.ceil(s.length / 4));
    const sys = "You are Ekara's analysis agent. Propose cells; never claim a number without a run citation ⟦run:<id>⟧. Use .ekara/scratch for temp files.";
    const tools = "notebook_read, cell_read_output, propose_cells, data_profile, data_sample, files_write";
    const nbText = nb.cells.map((c) => `# %% [${c.kind}] id=${c.id}\n${c.source}`).join("\n\n");
    const blocks: ContextBlock[] = [
      { label: "System prompt", kind: "system", tokens: 812, text: sys },
      { label: "Tools (6)", kind: "tools", tokens: 1460, text: tools },
      { label: "Project memory", kind: "memory", tokens: tok("# Metric definitions\nchurn = lost / active previous month"), text: "# Metric definitions\nchurn = lost / active previous month" },
      ...pins.map((p) => ({ label: `Pinned ${p}`, kind: "pin", tokens: 120, text: p.endsWith(".output") ? `digest of ${p}: schema, shape, profile, 20 rows` : nb.cells.find((c) => p.includes(c.id))?.source ?? p })),
      { label: "Notebook snapshot", kind: "notebook", tokens: tok(nbText), text: nbText },
      { label: "This message", kind: "message", tokens: tok(message || "(continuation)"), text: message || "(continuation after accepted cells ran)" },
    ];
    return blocks;
  }

  // ---------- methods ----------
  methods: { [M in MethodName]: (p: Methods[M][0]) => Methods[M][1] | Promise<Methods[M][1]> } = {
    "server.hello": () => ({ version: "0.1.0-fake", project: { root: ROOT, name: "churn-study" }, notebooks: [...this.nbs.keys()], settings: structuredClone(this.settings) }),
    "project.notebooks": () => [...this.nbs.keys()],
    "notebook.import": ({ path, dst, overwrite }) => {
      if (!path.endsWith(".ipynb")) throw Object.assign(new Error("path must end in .ipynb"), { code: -32602 });
      const out = dst ?? path.replace(/\.ipynb$/, ".py");
      if (this.nbs.has(out) && !overwrite) throw Object.assign(new Error(`${out} already exists`), { kind: "exists" });
      const nb = this.newNb(out);
      const c: Cell = { id: newCellId(), kind: "python", source: `# imported from ${path}`, meta: {} };
      nb.cells.push(c);
      nb.states[c.id] = "never_run";
      this.fileEvent({ op: overwrite ? "modify" : "create", path: out, size: 40, actor: { kind: "user" } });
      return this.view(nb);
    },
    "notebook.create": ({ path }) => {
      if (!/\.(py|ipynb)$/.test(path)) throw Object.assign(new Error("notebook path must end in .py or .ipynb"), { code: -32602 });
      if (this.nbs.has(path)) throw Object.assign(new Error(`${path} already exists`), { kind: "exists" });
      const nb = this.newNb(path);
      const c: Cell = { id: newCellId(), kind: "python", source: "", meta: {} };
      nb.cells.push(c);
      nb.states[c.id] = "never_run";
      this.fileEvent({ op: "create", path, size: 40, actor: { kind: "user" } });
      return this.view(nb);
    },
    "notebook.open": ({ path }) => this.view(this.nb(path)),
    "cell.insert": ({ path, after, kind, source }) => {
      this.writable(path);
      const nb = this.nb(path);
      const cell: Cell = { id: newCellId(), kind, source, meta: {} };
      const idx = after === null ? 0 : nb.cells.findIndex((c) => c.id === after) + 1;
      nb.cells.splice(idx, 0, cell);
      nb.states[cell.id] = kind === "markdown" ? "ok" : "never_run";
      return { cell: structuredClone(cell), revision: this.bump(nb) };
    },
    "cell.update": ({ path, id, source, kind, meta }) => {
      this.writable(path);
      const nb = this.nb(path);
      const c = nb.cells.find((x) => x.id === id);
      if (!c) throw Object.assign(new Error(`no such cell: ${id}`), { kind: "not_found" });
      if (source !== undefined && source !== c.source) {
        c.source = source;
        if (nb.states[id] === "ok" || nb.states[id] === "error") nb.states[id] = "stale";
        this.emit("cell.states", { path, states: { ...nb.states } });
      }
      if (kind) {
        c.kind = kind;
        if (kind === "markdown") nb.states[id] = "ok";
      }
      if (meta) {
        for (const [k, v] of Object.entries(meta)) {
          if (v !== null && !/^[A-Za-z_][\w]*$/.test(v) && k === "as") throw Object.assign(new Error(`invalid name for as=: ${v}`), { code: -32602, kind: "invalid_params" });
          if (v === null) delete c.meta[k];
          else c.meta[k] = v;
        }
        this.statesEvent(nb);
      }
      return { revision: this.bump(nb) };
    },
    "cell.delete": ({ path, id }) => {
      this.writable(path);
      const nb = this.nb(path);
      nb.cells = nb.cells.filter((c) => c.id !== id);
      this.tombstones.set(id, nb.states[id]);
      delete nb.states[id];
      return { revision: this.bump(nb) };
    },
    "cell.move": ({ path, id, index }) => {
      this.writable(path);
      const nb = this.nb(path);
      const i = nb.cells.findIndex((c) => c.id === id);
      const [c] = nb.cells.splice(i, 1);
      nb.cells.splice(index, 0, c);
      return { revision: this.bump(nb) };
    },
    "notebook.save": ({ path }) => { this.writable(path); return { revision: this.nb(path).revision }; },
    "cell.run": ({ path, ids }) => this.enqueue(path, ids, { kind: "user" }),
    "notebook.run_all": ({ path }) => this.enqueue(path, this.nb(path).cells.filter((c) => c.kind !== "markdown").map((c) => c.id), { kind: "user" }),
    "kernel.interrupt": ({ path }) => {
      for (const q of this.queue.filter((x) => x.path === path)) {
        const nb = this.nb(path);
        nb.states[q.id] = nb.lastRuns[q.id] ? "stale" : "never_run";
      }
      this.queue = this.queue.filter((q) => q.path !== path);
      if (this.running?.path === path) this.running.finish("interrupted");
      else this.emit("cell.states", { path, states: { ...this.nb(path).states } });
      return {};
    },
    "kernel.restart": ({ path }) => {
      const nb = this.nb(path);
      this.queue = this.queue.filter((q) => q.path !== path);
      if (this.running?.path === path) this.running.finish("died");
      this.setKernel(path, "starting");
      for (const c of nb.cells) nb.states[c.id] = c.kind === "markdown" ? "ok" : "never_run";
      this.emit("cell.states", { path, states: { ...nb.states } });
      this.later(300, () => this.setKernel(path, "idle"));
      return {};
    },
    "runs.list": ({ path, cell_id, limit }) => {
      let rs = [...this.runs.values()].map((r) => r.run);
      if (path) {
        const ids = new Set(this.nbs.get(path)?.cells.map((c) => c.id) ?? []);
        rs = rs.filter((r) => ids.has(r.cell_id) || [...this.nbs.get(path)!.cells].length === 0);
      }
      if (cell_id) rs = rs.filter((r) => r.cell_id === cell_id);
      rs.sort((a, b) => b.started_at.localeCompare(a.started_at));
      return structuredClone(rs.slice(0, limit ?? 200));
    },
    "run.get": ({ run_id }) => {
      const r = this.runs.get(run_id);
      if (!r) throw Object.assign(new Error(`no such run: ${run_id}`), { kind: "not_found" });
      return { ...structuredClone(r), source: r.code };
    },
    "data.profile": ({ path, cell_id, column }) => {
      const nb = this.nb(path);
      const out = (nb.outputs[cell_id] ?? []).find((o) => "data" in o && o.data[MIME_TABLE]) as { data: Record<string, unknown> } | undefined;
      if (!out) throw Object.assign(new Error("cell has no table output"), { kind: "no_table" });
      const cols = profileTable(out.data[MIME_TABLE] as TableData);
      return { columns: column ? cols.filter((c) => c.name === column) : cols };
    },
    "settings.get": () => structuredClone(this.settings),
    "settings.update": (patch) => {
      this.settings = { ...this.settings, ...patch, budget: { ...this.settings.budget, ...(patch.budget ?? {}) }, providers: { ...this.settings.providers, ...(patch.providers ?? {}) } };
      return structuredClone(this.settings);
    },
    "agent.set_key": ({ provider, key }) => {
      if (!key) throw Object.assign(new Error("empty key"), { code: -32602 });
      this.settings.providers[provider] = { ...(this.settings.providers[provider] ?? {}), configured: true };
      this.fakeKeys[provider] = key;
      return { configured: true };
    },
    "agent.send": ({ path, message, pins, thread_id }) => {
      this.nb(path);
      let tid = thread_id;
      if (!tid || !this.threads.has(tid)) {
        tid = "th-" + hex(8);
        this.threads.set(tid, { thread_id: tid, title: message.slice(0, 48) || "New thread", path, turnIds: [] });
      }
      return this.startTurn(path, message, tid, pins ?? []);
    },
    "agent.interrupt": ({ turn_id }) => {
      const t = this.turns.get(turn_id);
      if (t) t.status = "interrupted";
      for (const [id, w] of this.permWaits) if (w.turn_id === turn_id) { this.permWaits.delete(id); w.resolve({ allow: false, session: false }); }
      return {};
    },
    "providers.list": () => [ccProvider(this.cc)],
    // v0.8.1: the demo plays a connection test from the key's text ("bad", "quota", "offline", "nomodel"), never a real call.
    "providers.test": async ({ provider, model }) => {
      const m = (model ?? { anthropic: "claude-opus-5-5", openai: "gpt-5.1", gemini: "gemini-4-neon", openrouter: "google/gemini-4-neon", deepseek: "deepseek-chat" }[provider] ?? "").replace(`${provider}/`, "");
      await new Promise((r) => setTimeout(r, 250));
      if (provider === "mock") return { ok: true, model: "ekara-mock", latency_ms: 0 };
      if (provider === "claude-code") {
        const cc = ccProvider(this.cc);
        return cc.available ? { ok: true, model: m || "default", latency_ms: 0 } : { ok: false, model: m || "default", latency_ms: 0, error: { kind: cc.reason?.includes("sign in") && cc.version ? "auth" : "other", message: cc.reason ?? "not available" } };
      }
      if (provider === "ollama") return { ok: true, model: m, latency_ms: 140 };
      const key = this.fakeKeys[provider];
      if (!key) return { ok: false, model: m, latency_ms: 0, error: { kind: "auth", message: `no API key is saved for ${provider}` } };
      const errors: [string, ConnectionErrorKind, string][] = [["bad", "auth", "invalid x-api-key"], ["quota", "quota", "Your credit balance is too low to access the API."], ["offline", "network", "could not connect"], ["nomodel", "model", `model: ${m}`]];
      const hit = errors.find(([k]) => key.includes(k));
      return hit ? { ok: false, model: m, latency_ms: 310, error: { kind: hit[1], message: hit[2] } } : { ok: true, model: m, latency_ms: 420 };
    },
    "providers.ollama": () => ({ running: true, base_url: "http://localhost:11434", version: "0.9.1", models: [
      { name: "qwen3-coder:14b", size: 9_000_000_000, parameter_size: "14.8B", family: "qwen3" },
      { name: "llama3.2:3b", size: 2_000_000_000, parameter_size: "3.2B", family: "llama" },
    ] }),
    "usage.limits": () => ({ provider: "claude-code", reported: false, note: "the CLI didn't report plan windows" }),
    "agent.permission_respond": ({ request_id, allow, remember_for_session }) => {
      const w = this.permWaits.get(request_id);
      if (!w) throw Object.assign(new Error(`no open permission request ${request_id}`), { kind: "not_found" });
      this.permWaits.delete(request_id);
      this.emit("agent.permission_resolved", { request_id, turn_id: w.turn_id, allow, remember_for_session: !!remember_for_session, by: "user" });
      w.resolve({ allow, session: !!remember_for_session });
      return {};
    },
    "agent.threads": ({ path }) => [...this.threads.values()].filter((t) => t.path === path).map((t) => ({
      thread_id: t.thread_id,
      title: t.title,
      turns: t.turnIds.map((id) => this.turns.get(id)!).map((x): TurnSummary => ({ turn_id: x.turn_id, message: x.message, answer: x.answer, status: x.status, ts: x.ts, citations: x.citations, uncited: x.uncited, usage: x.usage })),
    })),
    "proposal.accept": ({ proposal_id, run, edits }) => {
      const p = this.proposals.get(proposal_id);
      if (!p) throw Object.assign(new Error(`no such proposal: ${proposal_id}`), { kind: "not_found" });
      if (p.status !== "pending") throw Object.assign(new Error(`proposal already ${p.status}`), { kind: "conflict" });
      this.writable(p.path);
      const nb = this.nb(p.path);
      const cells: Cell[] = [];
      let after: string | null | undefined;
      for (const [i, pc] of p.cells.entries()) {
        const edit = edits?.find((e) => e.index === i);
        const cell: Cell = { id: newCellId(), kind: pc.kind, source: edit ? edit.source : pc.source, meta: { actor: edit ? "user (edited agent proposal)" : `agent:${this.settings.model}` } };
        const anchor = after ?? pc.after;
        const idx = anchor ? nb.cells.findIndex((c) => c.id === anchor) + 1 : nb.cells.length;
        nb.cells.splice(idx <= 0 ? nb.cells.length : idx, 0, cell);
        nb.states[cell.id] = "never_run";
        cells.push(cell);
        after = cell.id;
      }
      p.status = "accepted";
      p.acceptedIds = cells.map((c) => c.id);
      this.emit("proposal.updated", { proposal_id, status: "accepted", cell_ids: p.acceptedIds });
      const revision = this.bump(nb);
      this.emit("notebook.changed", { path: p.path, revision, cells: structuredClone(nb.cells), reason: "agent" });
      let job_id: string | undefined;
      if (run) {
        const before = this.queue.length;
        job_id = this.enqueue(p.path, p.acceptedIds, this.agentActor()).job_id;
        const runIds = [...this.queue.slice(before).map((q) => q.run_id), ...(this.running && p.acceptedIds.includes(this.running.id) ? [this.running.run_id] : [])];
        this.pendingContinuation.set(proposal_id, { thread_id: this.turns.get(p.turn_id)!.thread_id, path: p.path, run_ids: runIds });
      }
      return { cells: structuredClone(cells), revision, job_id };
    },
    "section.run": ({ path, section_id }) => {
      const nb = this.nb(path);
      const sec = deriveSections(nb.cells, nb.states).find((x) => x.id === section_id);
      if (!sec) throw Object.assign(new Error(`no such section: ${section_id}`), { kind: "not_found" });
      return this.enqueue(path, sec.cell_ids.filter((id) => nb.cells.find((c) => c.id === id)?.kind !== "markdown"), { kind: "user" });
    },
    "section.move": ({ path, section_id, after }) => {
      this.writable(path);
      const nb = this.nb(path);
      const sec = deriveSections(nb.cells, nb.states).find((x) => x.id === section_id);
      if (!sec) throw Object.assign(new Error(`no such section: ${section_id}`), { kind: "not_found" });
      if (after && sec.cell_ids.includes(after)) throw Object.assign(new Error("a section cannot move into itself"), { code: -32602 });
      const block = nb.cells.filter((c) => sec.cell_ids.includes(c.id));
      nb.cells = nb.cells.filter((c) => !sec.cell_ids.includes(c.id));
      const idx = after === null ? 0 : nb.cells.findIndex((c) => c.id === after) + 1;
      nb.cells.splice(idx, 0, ...block);
      return { revision: this.bump(nb) };
    },
    "section.delete": ({ path, section_id }) => {
      this.writable(path);
      const nb = this.nb(path);
      const sec = deriveSections(nb.cells, nb.states).find((x) => x.id === section_id);
      if (!sec) throw Object.assign(new Error(`no such section: ${section_id}`), { kind: "not_found" });
      const deleted = nb.cells.filter((c) => sec.cell_ids.includes(c.id));
      nb.cells = nb.cells.filter((c) => !sec.cell_ids.includes(c.id));
      for (const c of deleted) this.tombstones.set(c.id, nb.states[c.id]);
      return { revision: this.bump(nb), deleted: structuredClone(deleted) };
    },
    // v0.7.1: the same cells back with their ids; their last state applies again.
    "cells.restore": ({ path, after, cells }) => {
      this.writable(path);
      const nb = this.nb(path);
      const taken = cells.filter((c) => nb.cells.some((x) => x.id === c.id)).map((c) => c.id);
      if (taken.length) throw Object.assign(new Error(`cell id already in the notebook: ${taken.join(", ")}`), { kind: "conflict" });
      const made: Cell[] = cells.map((c) => ({ id: c.id, kind: c.kind, source: c.source, meta: { ...(c.meta ?? {}) } }));
      const idx = after === null ? 0 : nb.cells.findIndex((c) => c.id === after) + 1;
      nb.cells.splice(idx, 0, ...made);
      for (const c of made) nb.states[c.id] = this.tombstones.get(c.id) ?? (c.kind === "markdown" ? "ok" : "never_run");
      return { cells: structuredClone(made), revision: this.bump(nb) };
    },
    "cells.insert_many": ({ path, after, cells }) => {
      this.writable(path);
      const nb = this.nb(path);
      const made: Cell[] = cells.map((c) => ({ id: newCellId(), kind: c.kind, source: c.source, meta: { ...(c.meta ?? {}) } }));
      const idx = after === null ? 0 : nb.cells.findIndex((c) => c.id === after) + 1;
      nb.cells.splice(idx <= 0 && after !== null ? nb.cells.length : idx, 0, ...made);
      for (const c of made) nb.states[c.id] = c.kind === "markdown" ? "ok" : "never_run";
      return { cells: structuredClone(made), revision: this.bump(nb) };
    },
    "templates.list": () => structuredClone(TEMPLATES),
    "plan.accept": ({ plan_id, section_keys, cell_indexes, edits, run }) => {
      const pl = this.plans.get(plan_id);
      if (!pl) throw Object.assign(new Error(`no such plan: ${plan_id}`), { kind: "not_found" });
      // As the core (v0.7): a plan is accepted once; skipped sections are dropped.
      if (pl.status !== "pending") throw Object.assign(new Error(`plan is already ${pl.status}`), { kind: "conflict" });
      this.writable(pl.path);
      const nb = this.nb(pl.path);
      const keys = section_keys ?? pl.sections.map((x) => x.section_key);
      if (!keys.length || keys.some((k) => !pl.sections.some((x) => x.section_key === k))) {
        throw Object.assign(new Error("section_keys must be a non-empty list of the plan's keys"), { kind: "invalid_params" });
      }
      const made: Cell[] = [];
      for (const sec of pl.sections.filter((x) => keys.includes(x.section_key))) {
        made.push({ id: newCellId(), kind: "markdown", source: sec.heading, meta: { actor: `agent:${this.settings.model}` } });
        const pick = cell_indexes?.[sec.section_key];
        sec.cells.forEach((c, i) => {
          if (pick && !pick.includes(i)) return;
          const e = edits?.[sec.section_key]?.find((x) => x.index === i);
          made.push({ id: newCellId(), kind: c.kind, source: e ? e.source : c.source, meta: { actor: e ? "user (edited agent proposal)" : `agent:${this.settings.model}` } });
        });
      }
      // Accepted sections go in one block after the plan's insertion point, or at the end if that cell is gone.
      for (const c of made) c.meta.plan = plan_id;
      const idx = pl.after ? nb.cells.findIndex((c) => c.id === pl.after) + 1 : nb.cells.length;
      nb.cells.splice(idx <= 0 ? nb.cells.length : idx, 0, ...made);
      for (const c of made) nb.states[c.id] = c.kind === "markdown" ? "ok" : "never_run";
      pl.accepted = pl.sections.map((x) => x.section_key).filter((k) => keys.includes(k));
      pl.status = pl.accepted.length >= pl.sections.length ? "accepted" : "partially_accepted";
      this.emit("proposal.updated", { plan_id, status: pl.status as "accepted" | "partially_accepted", accepted_section_keys: pl.accepted });
      const revision = this.bump(nb);
      let job_id: string | undefined;
      if (run) job_id = this.enqueue(pl.path, made.filter((c) => c.kind !== "markdown").map((c) => c.id), this.agentActor()).job_id;
      return { cells: structuredClone(made), revision, job_id };
    },
    "plan.reject": ({ plan_id }) => {
      const pl = this.plans.get(plan_id);
      if (pl && pl.status !== "pending") throw Object.assign(new Error(`plan is already ${pl.status}`), { kind: "conflict" });
      if (pl) { pl.status = "rejected"; this.emit("proposal.updated", { plan_id, status: "rejected", accepted_section_keys: pl.accepted }); }
      return {};
    },
    "proposal.reject": ({ proposal_id }) => {
      const p = this.proposals.get(proposal_id);
      if (p) {
        p.status = "rejected";
        this.emit("proposal.updated", { proposal_id, status: "rejected" });
      }
      return {};
    },
    "turn.get": ({ turn_id }) => {
      const t = this.turns.get(turn_id);
      if (!t) throw Object.assign(new Error(`no such turn: ${turn_id}`), { kind: "not_found" });
      return {
        turn: { turn_id: t.turn_id, message: t.message, answer: t.answer, status: t.status, ts: t.ts, citations: t.citations, uncited: t.uncited },
        context: structuredClone(t.context),
        request_payload: { model: this.settings.model, max_tokens: 4096, system: t.context[0]?.text, tools: ["notebook_read", "cell_read_output", "propose_cells"], messages: [{ role: "user", content: t.message || "continue" }] },
        usage: structuredClone(t.usage),
      };
    },
    "files.list": ({ limit, collapse }) => {
      if (!collapse) return structuredClone(this.files.slice(0, limit ?? 500));
      const seen = new Map<string, FileEvent>();
      for (const e of this.files) {
        const cur = seen.get(e.path);
        if (!cur) seen.set(e.path, { ...e, count: 1, first_ts: e.ts });
        else { cur.count = (cur.count ?? 1) + 1; cur.first_ts = e.ts; }
      }
      return structuredClone([...seen.values()].slice(0, limit ?? 500));
    },
    "data.slice": ({ path, cell_id, offset, limit, sort, filter }) => {
      const nb = this.nb(path);
      const out = (nb.outputs[cell_id] ?? []).find((o) => "data" in o && o.data[MIME_TABLE]) as { data: Record<string, unknown> } | undefined;
      if (!out) throw Object.assign(new Error("cell has no table output"), { kind: "no_dataframe" });
      const t = out.data[MIME_TABLE] as TableData;
      const live = this.kernel.get(path) !== "dead" && nb.states[cell_id] !== "never_run";
      let rows = (t.truncated && live && t.shape[0] === FULL_ROWS ? ordersFull() : t.rows).map((r, i) => [...r, i]);
      const idx = (c: string) => t.columns.findIndex((x) => x.name === c);
      for (const f of filter ?? []) {
        const i = idx(f.col);
        rows = rows.filter((r) => {
          const v = r[i];
          switch (f.op) {
            case "isnull": return v === null || v === undefined;
            case "notnull": return v !== null && v !== undefined;
            case "contains": return v !== null && String(v).toLowerCase().includes(String(f.value).toLowerCase());
            case "eq": return String(v).toLowerCase() === String(f.value).toLowerCase() || Number(v) === Number(f.value);
            case "ne": return !(String(v).toLowerCase() === String(f.value).toLowerCase() || Number(v) === Number(f.value));
            case "gt": return v !== null && Number(v) > Number(f.value);
            case "lt": return v !== null && Number(v) < Number(f.value);
          }
          return true;
        });
      }
      for (const so of [...(sort ?? [])].reverse()) {
        const i = idx(so.col);
        rows = [...rows].sort((a, b) => {
          const x = a[i], y = b[i];
          if (x === null || x === undefined) return 1;
          if (y === null || y === undefined) return -1;
          const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
          return so.desc ? -d : d;
        });
      }
      const page = rows.slice(offset, offset + limit);
      return { columns: t.columns, rows: page.map((r) => r.slice(0, -1)), index: page.map((r) => r[r.length - 1]), index_name: null, offset, total_rows: (live ? t.shape[0] : t.rows.length) ?? t.rows.length, filtered_rows: rows.length, source: live ? "kernel" as const : "output_sample" as const, ...(live ? {} : { reason: "kernel restarted", sample_rows: t.rows.length }) };
    },
    "files.preview": ({ path }) => {
      if (/\.png$|\.svg$/.test(path)) return { kind: "image", data_url: "data:image/svg+xml;base64," + btoa(demoSvg()), size: 88412 };
      if (/\.csv$|\.parquet$/.test(path)) return { kind: "table", table: monthlyTable(), size: 1204 };
      if (/\.(md|py|json|txt|toml)$/.test(path)) return { kind: "text", text: path.endsWith(".json") ? '{\n  "columns": 6,\n  "rows": 120431\n}\n' : "# Findings\nChurn falls from 5.4% to 4.1% over 36 months.\nRefunds spike in 2025-11.\n", size: 812 };
      return { kind: "binary", size: 4096 };
    },
    "files.move": ({ src, dst }) => {
      if (dst.startsWith("/") || dst.includes("..")) throw Object.assign(new Error("path escapes the project root"), { code: -32602 });
      return { event: this.fileEvent({ op: "move", path: dst, src, size: this.files.find((f) => f.path === src)?.size, actor: { kind: "user" } }) };
    },
    "files.delete": ({ path }) => ({ event: this.fileEvent({ op: "delete", path, size: this.files.find((f) => f.path === path)?.size, actor: { kind: "user" } }) }),
    "files.restore": ({ file_event_id }) => {
      const e = this.files.find((f) => f.file_event_id === file_event_id);
      if (!e) throw Object.assign(new Error("no such file event"), { kind: "not_found" });
      return { event: this.fileEvent({ op: "restore", path: e.path, size: e.size, actor: { kind: "user" } }) };
    },
    "agent.estimate": ({ message, pins }) => {
      const blocks = [{ label: "System prompt", kind: "system", tokens: 812 }, { label: "Tools", kind: "tools", tokens: 1460 }, ...(pins ?? []).map((p) => ({ label: `Pinned ${p}`, kind: "pin", tokens: 120 })), { label: "This message", kind: "message", tokens: Math.ceil(message.length / 4) }];
      const tokens = blocks.reduce((a, b) => a + b.tokens, 0);
      return { model: this.settings.model, tokens, usd: this.settings.model.startsWith("mock/") ? 0 : (tokens * 5) / 1e6, source: "estimate" as const, price_table: "2026-12-01", blocks };
    },
    "review.get": ({ review_id }) => ({ review_id, status: "unavailable" as const, author_family: "mock", independent: false }),
    "files.scratch": () => [
      { session: "s1", path: ".ekara/scratch/s1/tmp_profile.json", abs_path: `${ROOT}/.ekara/scratch/s1/tmp_profile.json`, size: 2310, mtime: new Date(Date.now() - 4.5 * 3600_000).toISOString() },
      { session: "s1", path: ".ekara/scratch/s1/tmpa81kq2/part-0.parquet", abs_path: `${ROOT}/.ekara/scratch/s1/tmpa81kq2/part-0.parquet`, size: 48_120, mtime: new Date(Date.now() - 4.4 * 3600_000).toISOString() },
    ],
    "usage.summary": ({ days }) => {
      const since = Date.now() - (days ?? 30) * 86400_000;
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const recs = this.usage.filter((r) => Date.parse(r.ts) >= Math.min(since, days === 1 ? startOfToday.getTime() : since));
      const group = (key: (r: UsageRecord) => string) => {
        const m = new Map<string, { usd: number; tokens: number }>();
        for (const r of recs) {
          const k = key(r);
          const g = m.get(k) ?? { usd: 0, tokens: 0 };
          // v0.8: API-equivalent cost (Claude Code on the user's plan) is not spend; tokens still count.
          g.usd += r.cost.source === "api_equivalent" ? 0 : r.cost.usd ?? 0;
          g.tokens += (r.tokens.input ?? 0) + (r.tokens.output ?? 0) + (r.tokens.cache_read ?? 0);
          m.set(k, g);
        }
        return [...m.entries()].map(([k, v]) => ({ k, usd: Math.round(v.usd * 10000) / 10000, tokens: v.tokens }));
      };
      return {
        total_usd: Math.round(recs.reduce((a, r) => a + (r.cost.source === "api_equivalent" ? 0 : r.cost.usd ?? 0), 0) * 10000) / 10000,
        api_equivalent_usd: Math.round(recs.reduce((a, r) => a + (r.cost.billed === false ? r.cost.usd ?? 0 : 0), 0) * 10000) / 10000,
        by_day: group((r) => r.ts.slice(0, 10)).map(({ k, ...v }) => ({ day: k, ...v })).sort((a, b) => a.day.localeCompare(b.day)),
        by_model: group((r) => `${r.provider}/${r.model}`).map(({ k, ...v }) => ({ model: k, ...v })),
        by_feature: group((r) => r.feature).map(({ k, ...v }) => ({ feature: k, ...v })),
        records: structuredClone([...recs].reverse()),
      };
    },
    "usage.export_csv": () => {
      const path = `.ekara/exports/usage-${new Date().toISOString().slice(0, 10)}.csv`;
      this.fileEvent({ op: "create", path, size: 120 * this.usage.length, actor: { kind: "user" } });
      return { path };
    },
  };
}

function tileSvg(i: number) {
  const hue = (i * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue},45%,55%)"/><circle cx="${30 + (i % 5) * 9}" cy="${34 + (i % 3) * 12}" r="${12 + (i % 4) * 4}" fill="hsl(${(hue + 180) % 360},60%,85%)"/><text x="6" y="90" font-family="monospace" font-size="11" fill="#fff">#${i}</text></svg>`;
}

function bigSvg() {
  const cells = Array.from({ length: 64 }, (_, k) => `<rect x="${(k % 8) * 128}" y="${Math.floor(k / 8) * 128}" width="128" height="128" fill="hsl(${(k * 37) % 360},40%,${35 + (k % 5) * 8}%)"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${cells}<text x="20" y="1000" font-family="monospace" font-size="28" fill="#fff">1024 x 1024 (3.15 MB as PNG)</text></svg>`;
}

function demoSvg() {
  const pts = Array.from({ length: 24 }, (_, i) => `${20 + i * 15},${120 - Math.round(40 * Math.sin(i / 3) + i * 2)}`).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="160" viewBox="0 0 400 160"><rect width="400" height="160" fill="#ffffff"/><polyline points="${pts}" fill="none" stroke="#2f6db5" stroke-width="2"/><text x="20" y="20" font-family="sans-serif" font-size="12" fill="#333">loss</text></svg>`;
}

export function kindOf(kind: string): CellKind {
  return kind === "sql" || kind === "markdown" ? kind : "python";
}
