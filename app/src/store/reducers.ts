// Pure state transitions for server notifications. The Zustand store applies these; tests call them directly.
import type {
  Cell, CellState, Citation, Events, EventName, FileEvent, KernelStatus, NotebookView, Output, PermissionRequest, PlanEvent, PlanSection, ProposedCell,
  ReviewSummary, RunSummary, ToolCallEvent, TurnStatus, TurnSummary, UsageRecord,
} from "../rpc/types";
import { loadPlanDraft } from "../lib/planDrafts";

export interface NotebookData {
  path: string;
  revision: number;
  cells: Cell[];
  states: Record<string, CellState>;
  warnings: Record<string, string[]>;
  outputs: Record<string, Output[]>;
  lastRuns: Record<string, RunSummary>;
  kernel: KernelStatus;
  /** run_id announced at cell.started, before the run summary exists */
  currentRun: Record<string, string>;
  /** When each cell started running (client clock), for a live timer */
  startedAt: Record<string, number>;
  /** v0.6: an .ipynb is read-only in Ekara (MLE-rc-01); importHint is the .py notebook.import would create */
  readOnly?: boolean;
  importHint?: string | null;
}

export type TurnItem = { type: "text"; text: string } | { type: "tool"; id: string } | { type: "proposal"; id: string } | { type: "plan"; id: string } | { type: "permission"; id: string };

/** v0.8 (doc 08b): a Claude Code permission request and what became of it. */
export interface PermissionData extends PermissionRequest {
  status: "pending" | "answering" | "allowed" | "allowed_session" | "denied" | "expired";
  by?: "user" | "interrupt" | "timeout";
  error?: string;
}

/** v0.7 (spec 15, AG-09): an agent plan, several sections proposed at once. */
export interface PlanData {
  plan_id: string;
  turn_id: string;
  path?: string;
  title: string;
  sections: PlanSection[];
  after: string | null;
  status: "pending" | "partially_accepted" | "accepted" | "rejected" | "accepting" | "error";
  /** section keys the core reports as accepted */
  accepted: string[];
  /** the selection (contract v0.7: a plan is accepted once): sections left out, and cells left out of kept sections */
  skipped: string[];
  deselected: Record<string, number[]>;
  /** per-section drafts of edited cell sources, shared by the chat card and the notebook ghost */
  drafts: Record<string, string[]>;
  /** after accept: indexes of cells the user edited, per section (from the core's record, so they survive a reload) */
  edited: Record<string, number[]>;
  /** after accept: each accepted section's inserted cells, heading first (v0.7.1), to show which ones ran */
  sectionCells: Record<string, string[]>;
  review?: ReviewSummary;
  error?: string;
}

export interface ProposalData {
  proposal_id: string;
  turn_id: string;
  cells: ProposedCell[];
  rationale: string;
  status: "pending" | "accepting" | "accepted" | "rejected" | "error";
  acceptedCellIds?: string[];
  error?: string;
  review?: ReviewSummary;
  /** accepted with run: the core continues the turn on its own, so no "Continue" button */
  ranOnAccept?: boolean;
  /** One draft per proposal, shared by the notebook ghost cell and the chat card (T8, MLE-r2-03). */
  draft?: string[];
  /** The sources the user accepted, when they differ from the agent's (DA-r2-05). */
  acceptedSources?: string[];
}

export interface TurnData {
  turn_id: string;
  thread_id?: string;
  path?: string;
  /** user message; "" for automatic continuations */
  message: string;
  pins: string[];
  items: TurnItem[];
  tools: Record<string, ToolCallEvent & { ts: string }>;
  status: "streaming" | TurnStatus;
  answer?: string;
  citations: Citation[];
  uncited: string[];
  usage: UsageRecord[];
  startedAt: string;
  finishedAt?: string;
  error?: string;
  /** v0.8: a Claude Code turn that changed project files gets a review of those edits, with the paths reviewed */
  fileReview?: ReviewSummary & { paths?: string[] };
}

/** One entry per path: the latest event, how many events, and where it went if moved (CV-r1-04, MLE-r1-07). */
export interface FileEntry extends FileEvent {
  count: number;
  first_ts: string;
  movedTo?: string;
  /** the op of the first event we saw for this path (create + later writes reads as "created") */
  firstOp?: FileEvent["op"];
}

export interface Data {
  fileIndex: Record<string, FileEntry>;
  notebooks: Record<string, NotebookData>;
  turns: Record<string, TurnData>;
  turnOrder: string[];
  proposals: Record<string, ProposalData>;
  plans: Record<string, PlanData>;
  permissions: Record<string, PermissionData>;
  files: FileEvent[];
  usageLive: UsageRecord[];
  runs: RunSummary[];
}

export const emptyData = (): Data => ({ fileIndex: {}, notebooks: {}, turns: {}, turnOrder: [], proposals: {}, plans: {}, permissions: {}, files: [], usageLive: [], runs: [] });

const planStatus = (s?: string): PlanData["status"] => (s === "accepted" || s === "rejected" || s === "partially_accepted" ? s : "pending");
export function planFromEvent(e: PlanEvent, prev?: PlanData, status?: string, accepted?: string[],
  record?: { accepted_section_cells?: Record<string, string[]>; edits?: { section_key: string; index: number }[] }): PlanData {
  const st = prev && prev.status !== "pending" ? prev.status : planStatus(status);
  // A pending plan picks up the choices kept from before a reload (DA-r5 minor 8).
  const saved = !prev && st === "pending" ? loadPlanDraft(e.plan_id) : null;
  const edited: Record<string, number[]> = { ...(prev?.edited ?? {}) };
  for (const ed of record?.edits ?? []) edited[ed.section_key] = [...new Set([...(edited[ed.section_key] ?? []), ed.index])];
  return {
    plan_id: e.plan_id, turn_id: e.turn_id, path: e.path, title: e.title, sections: e.sections, after: e.after,
    status: st, accepted: prev?.accepted.length ? prev.accepted : accepted ?? [],
    skipped: prev?.skipped ?? saved?.skipped ?? [], deselected: prev?.deselected ?? saved?.deselected ?? {}, drafts: prev?.drafts ?? saved?.drafts ?? {},
    edited, sectionCells: { ...(record?.accepted_section_cells ?? {}), ...(prev?.sectionCells ?? {}) },
    review: prev?.review ?? e.review, error: prev?.error,
  };
}

/** Cell state after a run finishes (v0.2 distinguishes interrupted and dead). */
export function runState(status: RunSummary["status"]): CellState {
  return status === "ok" ? "ok" : status === "interrupted" ? "interrupted" : status === "died" ? "dead" : "error";
}

export function notebookFromView(v: NotebookView, kernel: KernelStatus = "idle"): NotebookData {
  return { path: v.path, revision: v.revision, cells: v.cells, states: v.states, warnings: v.warnings ?? {}, outputs: v.outputs, lastRuns: v.last_runs, kernel: v.kernel ?? kernel, currentRun: {}, startedAt: {},
    // Older cores don't send read_only; an .ipynb is still treated as read-only, never rewritten from here.
    readOnly: v.read_only ?? /\.ipynb$/i.test(v.path), importHint: v.import_hint ?? (/\.ipynb$/i.test(v.path) ? v.path.replace(/\.ipynb$/i, ".py") : null) };
}

/** Rebuilds a finished turn from agent.threads history (tool calls, proposals, answer). */
export function restoreTurn(d: Data, th: { thread_id: string }, path: string, t: TurnSummary): Data {
  if (d.turns[t.turn_id] && d.turns[t.turn_id].status === "streaming") return d;
  const items: TurnItem[] = [];
  const tools: TurnData["tools"] = {};
  const proposals = { ...d.proposals };
  for (const tc of t.tool_calls ?? []) {
    const started = (tc as { started_at?: string }).started_at;
    tools[tc.tool_call_id] = { ...tc, turn_id: t.turn_id, ts: started ?? d.turns[t.turn_id]?.tools[tc.tool_call_id]?.ts ?? t.started_at ?? t.ts ?? "" };
    items.push({ type: "tool", id: tc.tool_call_id });
  }
  for (const pr of t.proposals ?? []) {
    const st = pr.status === "accepted" || pr.status === "rejected" ? pr.status : "pending";
    proposals[pr.proposal_id] = { proposal_id: pr.proposal_id, turn_id: t.turn_id, cells: pr.cells, rationale: pr.rationale, status: d.proposals[pr.proposal_id]?.status ?? st, acceptedCellIds: pr.accepted_cell_ids ?? (pr as { cell_ids?: string[] }).cell_ids, review: pr.review,
      acceptedSources: d.proposals[pr.proposal_id]?.acceptedSources ?? editedSources(pr) };
    items.push({ type: "proposal", id: pr.proposal_id });
  }
  const plans = { ...d.plans };
  for (const pl of t.plans ?? []) {
    plans[pl.plan_id] = planFromEvent({ ...pl, turn_id: t.turn_id, path: pl.path ?? path }, d.plans[pl.plan_id], pl.status, pl.accepted_section_keys, pl);
    items.push({ type: "plan", id: pl.plan_id });
  }
  // v0.8: each permission request goes after the tool call it was about (or after the tools).
  const permissions = { ...d.permissions };
  for (const pr of t.permission_requests ?? []) {
    const answered = typeof pr.allow === "boolean";
    permissions[pr.request_id] = { ...pr, turn_id: t.turn_id, status: answered ? permissionStatus(!!pr.allow, pr.remember_for_session, pr.by) : "expired" };
    const at = pr.tool_call_id ? items.findIndex((x) => x.type === "tool" && x.id === pr.tool_call_id) : -1;
    const lastTool = items.map((x) => x.type).lastIndexOf("tool");
    items.splice(at >= 0 ? at + 1 : lastTool + 1, 0, { type: "permission", id: pr.request_id });
  }
  if (t.answer) items.push({ type: "text", text: t.answer });
  const turn = newTurn(t.turn_id, {
    thread_id: th.thread_id, path, message: t.kind === "continuation" ? "" : t.message ?? "", items, tools,
    status: t.status ?? "ok", answer: t.answer, citations: t.citations ?? [], uncited: t.uncited ?? [], usage: t.usage ?? [],
    startedAt: t.started_at ?? t.ts ?? new Date().toISOString(), finishedAt: t.finished_at,
    fileReview: t.file_review ?? d.turns[t.turn_id]?.fileReview,
  });
  const exists = !!d.turns[t.turn_id];
  return { ...d, proposals, plans, permissions, turns: { ...d.turns, [t.turn_id]: turn }, turnOrder: exists ? d.turnOrder : [...d.turnOrder, t.turn_id] };
}

/** Appends an output, merging consecutive stream chunks of the same name like Jupyter does. */
export function appendOutput(list: Output[], o: Output): Output[] {
  const last = list[list.length - 1];
  if (o.output_type === "stream" && last && last.output_type === "stream" && last.name === o.name) {
    const text = joinText(last.text) + joinText(o.text);
    return [...list.slice(0, -1), { ...last, text }];
  }
  return [...list, o];
}

export function joinText(t: string | string[]): string {
  return Array.isArray(t) ? t.join("") : t;
}

function patchNb(d: Data, path: string, fn: (nb: NotebookData) => NotebookData): Data {
  const nb = d.notebooks[path];
  if (!nb) return d;
  return { ...d, notebooks: { ...d.notebooks, [path]: fn(nb) } };
}

export function newTurn(turn_id: string, init: Partial<TurnData> = {}): TurnData {
  return { turn_id, message: "", pins: [], items: [], tools: {}, status: "streaming", citations: [], uncited: [], usage: [], startedAt: new Date().toISOString(), ...init };
}

function patchTurn(d: Data, turn_id: string, fn: (t: TurnData) => TurnData): Data {
  const existing = d.turns[turn_id];
  const t = fn(existing ?? newTurn(turn_id));
  return { ...d, turns: { ...d.turns, [turn_id]: t }, turnOrder: existing ? d.turnOrder : [...d.turnOrder, turn_id] };
}

const MAX_RUNS = 500;
const MAX_FILES = 1000;

export function reduce<E extends EventName>(d: Data, method: E, p: Events[E]): Data {
  switch (method) {
    case "cell.queued": {
      const e = p as Events["cell.queued"];
      return patchNb(d, e.path, (nb) => ({ ...nb, states: { ...nb.states, [e.id]: "queued" } }));
    }
    case "cell.started": {
      const e = p as Events["cell.started"];
      return patchNb(d, e.path, (nb) => ({
        ...nb,
        states: { ...nb.states, [e.id]: "running" },
        outputs: { ...nb.outputs, [e.id]: [] },
        currentRun: e.run_id ? { ...nb.currentRun, [e.id]: e.run_id } : nb.currentRun,
        startedAt: { ...nb.startedAt, [e.id]: Date.now() },
      }));
    }
    case "cell.output": {
      const e = p as Events["cell.output"];
      return patchNb(d, e.path, (nb) => {
        if (e.output.output_type === "display_data" && (e.output.metadata as { clear?: boolean } | undefined)?.clear) return { ...nb, outputs: { ...nb.outputs, [e.id]: [] } };
        return { ...nb, outputs: { ...nb.outputs, [e.id]: appendOutput(nb.outputs[e.id] ?? [], e.output) } };
      });
    }
    case "cell.finished": {
      const e = p as Events["cell.finished"];
      const d2 = patchNb(d, e.path, (nb) => {
        const { [e.id]: _a, ...currentRun } = nb.currentRun;
        const { [e.id]: _b, ...startedAt } = nb.startedAt;
        void _a; void _b;
        return {
          ...nb,
          outputs: { ...nb.outputs, [e.id]: e.outputs },
          lastRuns: { ...nb.lastRuns, [e.id]: e.run },
          states: { ...nb.states, [e.id]: runState(e.run.status) },
          currentRun,
          startedAt,
        };
      });
      return { ...d2, runs: [e.run, ...d2.runs.filter((r) => r.run_id !== e.run.run_id)].slice(0, MAX_RUNS) };
    }
    case "cell.states": {
      const e = p as Events["cell.states"];
      return patchNb(d, e.path, (nb) => ({ ...nb, states: { ...nb.states, ...e.states }, warnings: e.warnings ?? nb.warnings }));
    }
    case "notebook.changed": {
      const e = p as Events["notebook.changed"];
      return patchNb(d, e.path, (nb) => {
        if (e.revision < nb.revision) return nb;
        const ids = new Set(e.cells.map((c) => c.id));
        const states: Record<string, CellState> = {};
        for (const c of e.cells) states[c.id] = nb.states[c.id] ?? (c.kind === "markdown" ? "ok" : "never_run");
        const outputs = Object.fromEntries(Object.entries(nb.outputs).filter(([k]) => ids.has(k)));
        return { ...nb, revision: e.revision, cells: e.cells, states, outputs };
      });
    }
    case "kernel.status": {
      const e = p as Events["kernel.status"];
      return patchNb(d, e.path, (nb) => ({ ...nb, kernel: e.status }));
    }
    case "agent.turn_started": {
      const e = p as Events["agent.turn_started"];
      return patchTurn(d, e.turn_id, (t) => ({ ...t, thread_id: e.thread_id, path: e.path, message: t.message || (e.continuation_of ? "" : e.message ?? "") }));
    }
    case "agent.delta": {
      const e = p as Events["agent.delta"];
      return patchTurn(d, e.turn_id, (t) => {
        const last = t.items[t.items.length - 1];
        const items: TurnItem[] = last && last.type === "text" ? [...t.items.slice(0, -1), { type: "text", text: last.text + e.text }] : [...t.items, { type: "text", text: e.text }];
        return { ...t, items };
      });
    }
    case "agent.tool_call": {
      const e = p as Events["agent.tool_call"];
      return patchTurn(d, e.turn_id, (t) => {
        const seen = !!t.tools[e.tool_call_id];
        // v0.8: Claude Code can ask about a tool before its call is reported; the call still goes first.
        const ask = seen ? -1 : t.items.findIndex((x) => x.type === "permission" && d.permissions[x.id]?.tool_call_id === e.tool_call_id);
        const items = seen ? t.items : ask >= 0 ? [...t.items.slice(0, ask), { type: "tool" as const, id: e.tool_call_id }, ...t.items.slice(ask)] : [...t.items, { type: "tool" as const, id: e.tool_call_id }];
        return {
          ...t,
          tools: { ...t.tools, [e.tool_call_id]: { ...t.tools[e.tool_call_id], ...e, ts: t.tools[e.tool_call_id]?.ts ?? new Date().toISOString() } },
          items,
        };
      });
    }
    case "agent.proposal": {
      const e = p as Events["agent.proposal"];
      const d2 = patchTurn(d, e.turn_id, (t) => (t.items.some((i) => i.type === "proposal" && i.id === e.proposal_id) ? t : { ...t, path: t.path ?? e.path, items: [...t.items, { type: "proposal", id: e.proposal_id }] }));
      const prev = d2.proposals[e.proposal_id];
      return { ...d2, proposals: { ...d2.proposals, [e.proposal_id]: { proposal_id: e.proposal_id, turn_id: e.turn_id, cells: e.cells, rationale: e.rationale, status: prev?.status ?? "pending", acceptedCellIds: prev?.acceptedCellIds, review: prev?.review ?? e.review } } };
    }
    case "agent.plan": {
      const e = p as Events["agent.plan"];
      const d2 = patchTurn(d, e.turn_id, (t) => (t.items.some((i) => i.type === "plan" && i.id === e.plan_id) ? t : { ...t, path: t.path ?? e.path, items: [...t.items, { type: "plan", id: e.plan_id }] }));
      return { ...d2, plans: { ...d2.plans, [e.plan_id]: planFromEvent(e, d2.plans[e.plan_id]) } };
    }
    case "review.finished": {
      const e = p as Events["review.finished"];
      if (e.plan_id) {
        const pl = d.plans[e.plan_id];
        return pl ? { ...d, plans: { ...d.plans, [e.plan_id]: { ...pl, review: e.review } } } : d;
      }
      if (e.kind === "files") {
        if (!e.turn_id || !d.turns[e.turn_id]) return d;
        return patchTurn(d, e.turn_id, (t) => ({ ...t, fileReview: { ...e.review, paths: e.paths ?? t.fileReview?.paths } }));
      }
      if (!e.proposal_id) return d;
      const pr = d.proposals[e.proposal_id];
      if (!pr) return d;
      return { ...d, proposals: { ...d.proposals, [e.proposal_id]: { ...pr, review: e.review } } };
    }
    case "proposal.updated": {
      const e = p as Events["proposal.updated"];
      if (e.plan_id) {
        const pl = d.plans[e.plan_id];
        if (!pl) return d;
        return { ...d, plans: { ...d.plans, [e.plan_id]: { ...pl, status: planStatus(e.status), accepted: e.accepted_section_keys ?? pl.accepted, sectionCells: e.accepted_section_cells ?? pl.sectionCells, error: undefined } } };
      }
      if (!e.proposal_id) return d;
      const pr = d.proposals[e.proposal_id];
      if (!pr) return d;
      const st = e.status === "accepted" || e.status === "rejected" ? e.status : pr.status;
      return { ...d, proposals: { ...d.proposals, [e.proposal_id]: { ...pr, status: st, acceptedCellIds: e.cell_ids ?? pr.acceptedCellIds } } };
    }
    case "agent.permission_request": {
      const e = p as Events["agent.permission_request"];
      const d2 = patchTurn(d, e.turn_id, (t) => {
        if (t.items.some((i) => i.type === "permission" && i.id === e.request_id)) return t;
        const at = e.tool_call_id ? t.items.findIndex((x) => x.type === "tool" && x.id === e.tool_call_id) : -1;
        const items = [...t.items];
        items.splice(at >= 0 ? at + 1 : items.length, 0, { type: "permission", id: e.request_id });
        return { ...t, items };
      });
      const prev = d2.permissions[e.request_id];
      return { ...d2, permissions: { ...d2.permissions, [e.request_id]: { ...e, status: prev?.status ?? "pending" } } };
    }
    case "agent.permission_resolved": {
      const e = p as Events["agent.permission_resolved"];
      const pr = d.permissions[e.request_id];
      if (!pr) return d;
      return { ...d, permissions: { ...d.permissions, [e.request_id]: { ...pr, status: permissionStatus(e.allow, e.remember_for_session, e.by), by: e.by, error: undefined } } };
    }
    case "agent.turn_finished": {
      const e = p as Events["agent.turn_finished"];
      // A request still open when its turn ends can no longer be answered (interrupt, error, timeout).
      const open = Object.values(d.permissions).filter((x) => x.turn_id === e.turn_id && (x.status === "pending" || x.status === "answering"));
      if (open.length) {
        const permissions = { ...d.permissions };
        for (const x of open) permissions[x.request_id] = { ...x, status: "expired" };
        d = { ...d, permissions };
      }
      return patchTurn(d, e.turn_id, (t) => ({
        ...t,
        thread_id: t.thread_id ?? e.thread_id,
        status: e.status,
        answer: e.answer,
        citations: e.citations ?? [],
        uncited: e.uncited ?? [],
        usage: e.usage ?? [],
        error: e.error,
        finishedAt: new Date().toISOString(),
      }));
    }
    case "file.changed": {
      const e = p as Events["file.changed"];
      const i = d.files.findIndex((f) => f.file_event_id === e.event.file_event_id);
      if (i >= 0) {
        // v0.3: a merged write is re-sent with its final size when the run window closes (final: true).
        const files = [...d.files];
        files[i] = { ...files[i], ...e.event };
        const cur = d.fileIndex[e.event.path];
        const fileIndex = cur && cur.file_event_id === e.event.file_event_id ? { ...d.fileIndex, [e.event.path]: { ...cur, ...e.event, count: cur.count, first_ts: cur.first_ts, firstOp: e.event.first_op ?? cur.firstOp } } : d.fileIndex;
        return { ...d, files, fileIndex };
      }
      return { ...d, files: [e.event, ...d.files].slice(0, MAX_FILES), fileIndex: foldFile({ ...d.fileIndex }, e.event) };
    }
    case "usage.recorded": {
      const e = p as Events["usage.recorded"];
      return { ...d, usageLive: [...d.usageLive, e.record] };
    }
    default:
      return d;
  }
}

/** v0.8: a "no" because the turn was stopped or nobody answered reads as expired, not as the user's denial. */
export function permissionStatus(allow: boolean, session?: boolean, by?: string): PermissionData["status"] {
  if (!allow && (by === "interrupt" || by === "timeout")) return "expired";
  return !allow ? "denied" : session ? "allowed_session" : "allowed";
}

/** The oldest request still waiting for the user (the prompt shows one at a time). */
export function pendingPermission(d: Pick<Data, "permissions" | "turnOrder" | "turns">): PermissionData | undefined {
  for (const tid of d.turnOrder) {
    for (const it of d.turns[tid]?.items ?? []) {
      if (it.type !== "permission") continue;
      const pr = d.permissions[it.id];
      if (pr && (pr.status === "pending" || pr.status === "answering")) return pr;
    }
  }
  return undefined;
}

/** Merges the result of agent.send with a turn that may already exist from early events. */
export function attachUserMessage(d: Data, turn_id: string, init: { thread_id: string; path: string; message: string; pins: string[]; startedAt?: string }): Data {
  return patchTurn(d, turn_id, (t) => ({ ...t, ...init, startedAt: init.startedAt ?? t.startedAt }));
}

export function setProposalStatus(d: Data, id: string, patch: Partial<ProposalData>): Data {
  const p = d.proposals[id];
  if (!p) return d;
  return { ...d, proposals: { ...d.proposals, [id]: { ...p, ...patch } } };
}

/** Where a ghost (proposed) cell should render: after the cell id given, or at the end. */
export function ghostAnchors(d: Data, path: string, cells: Cell[]): Record<string, ProposalData[]> {
  const out: Record<string, ProposalData[]> = {};
  const ids = new Set(cells.map((c) => c.id));
  for (const tid of d.turnOrder) {
    const t = d.turns[tid];
    if (t.path && t.path !== path) continue;
    for (const it of t.items) {
      if (it.type !== "proposal") continue;
      const pr = d.proposals[it.id];
      if (!pr || (pr.status !== "pending" && pr.status !== "accepting" && pr.status !== "error")) continue;
      const after = pr.cells[0]?.after;
      const key = after && ids.has(after) ? after : "__end__";
      (out[key] ??= []).push(pr);
    }
  }
  return out;
}

/** Where a plan's ghost block renders: after its `after` cell, or at the end. Only plans with sections left. */
export function planAnchors(d: Data, path: string, cells: Cell[]): Record<string, PlanData[]> {
  const out: Record<string, PlanData[]> = {};
  const ids = new Set(cells.map((c) => c.id));
  for (const tid of d.turnOrder) {
    const t = d.turns[tid];
    if (t.path && t.path !== path) continue;
    for (const it of t.items) {
      if (it.type !== "plan") continue;
      const pl = d.plans[it.id];
      if (!pl || !planOpen(pl)) continue;
      const key = pl.after && ids.has(pl.after) ? pl.after : "__end__";
      (out[key] ??= []).push(pl);
    }
  }
  return out;
}

/** Whether a plan cell is in the current selection. */
export function planCellOn(pl: PlanData, key: string, index: number): boolean {
  return !pl.skipped.includes(key) && !(pl.deselected[key] ?? []).includes(index);
}
/** The selection as `plan.accept` params: kept sections in plan order, and cell indexes only where some are left out. */
export function planSelection(pl: PlanData): { section_keys: string[]; cell_indexes: Record<string, number[]>; partial: boolean } {
  const section_keys: string[] = [];
  const cell_indexes: Record<string, number[]> = {};
  for (const s of pl.sections) {
    if (pl.skipped.includes(s.section_key)) continue;
    section_keys.push(s.section_key);
    const off = pl.deselected[s.section_key] ?? [];
    if (off.length) cell_indexes[s.section_key] = s.cells.map((_, i) => i).filter((i) => !off.includes(i));
  }
  return { section_keys, cell_indexes, partial: section_keys.length < pl.sections.length || Object.keys(cell_indexes).length > 0 };
}
/** A plan is accepted once (contract v0.7), so it is open until accepted or rejected. */
export function planOpen(pl: PlanData): boolean {
  return pl.status === "pending" || pl.status === "accepting" || pl.status === "error";
}

/** Folds one event (oldest first) into the per-path index. Server-collapsed entries carry their own count. */
export function foldFile(index: Record<string, FileEntry>, e: FileEvent): Record<string, FileEntry> {
  const prev = index[e.path];
  const n = e.count ?? 1;
  const firstOp = e.first_op ?? (prev && !prev.movedTo && prev.op !== "delete" ? prev.firstOp ?? prev.op : e.op);
  // v0.7.1: a collapsed listing's current_size is the size now (DA-r5 minor 4); size is the size at the event.
  index[e.path] = { ...e, ...(e.current_size !== undefined ? { size: e.current_size } : {}), count: (prev?.count ?? 0) + n, first_ts: prev?.first_ts ?? e.first_ts ?? e.ts, movedTo: undefined, firstOp };
  if (e.op === "move" && e.src && index[e.src]) index[e.src] = { ...index[e.src], movedTo: e.path };
  return index;
}

/** Builds the index from a files.list result (newest first), collapsed by the server or not. */
export function buildFileIndex(events: FileEvent[]): Record<string, FileEntry> {
  const index: Record<string, FileEntry> = {};
  for (let i = events.length - 1; i >= 0; i--) foldFile(index, events[i]);
  return index;
}

/** v0.3 Proposal.edits → the user's sources per cell, when any cell was edited. */
function editedSources(pr: { cells: { source: string }[]; edits?: { index: number; user_source: string }[] }): string[] | undefined {
  if (!pr.edits?.length) return undefined;
  return pr.cells.map((c, i) => pr.edits!.find((e) => e.index === i)?.user_source ?? c.source);
}

/** Starts, changes or clears the shared draft of a proposal. */
export function setDraft(d: Data, id: string, draft: string[] | undefined): Data {
  return setProposalStatus(d, id, { draft });
}

/** Merges a fetched index with the live one: per path, the newer event wins (boot races live events). */
export function mergeFileIndex(fetched: Record<string, FileEntry>, live: Record<string, FileEntry>): Record<string, FileEntry> {
  const out = { ...fetched };
  for (const [path, e] of Object.entries(live)) {
    const f = out[path];
    if (!f || Date.parse(e.ts) > Date.parse(f.ts) || (e.ts === f.ts && e.file_event_id !== f.file_event_id)) out[path] = f ? { ...e, first_ts: f.first_ts < e.first_ts ? f.first_ts : e.first_ts, firstOp: f.firstOp ?? e.firstOp } : e;
  }
  return out;
}

/** Merges a fetched event list (newest first) with live events, by id, newest first. */
export function mergeFileEvents(fetched: FileEvent[], live: FileEvent[]): FileEvent[] {
  const byId = new Map<string, FileEvent>();
  for (const e of [...fetched, ...live]) byId.set(e.file_event_id, { ...byId.get(e.file_event_id), ...e });
  return [...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts));
}
