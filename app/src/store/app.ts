import { useMemo } from "react";
import { create } from "zustand";
import type { RpcClient } from "../rpc/client";
import { RpcError } from "../rpc/client";
import type { CellKind, ConnStatusLike, EventName, Events, Hello, Settings, UsageSummary } from "./types";
import type { Cell, ColumnProfile, NotebookView, OllamaStatus, ProviderStatus, Template, UsageLimits } from "../rpc/types";
import { markConnectSeen, shouldOfferConnect } from "../lib/connect";
import { isBilled } from "../lib/usage";
import { deriveSections, moveTarget } from "../lib/sections";
import { attachUserMessage, buildFileIndex, mergeFileEvents, mergeFileIndex, emptyData, notebookFromView, planCellOn, planOpen, permissionStatus, planSelection, reduce, restoreTurn, setDraft, setProposalStatus, type Data, type NotebookData } from "./reducers";
import { extractPins } from "../lib/mentions";
import { clearPlanDraft, savePlanDraft } from "../lib/planDrafts";

export type ThemePref = "system" | "light" | "dark";
export type BottomTab = "runlog" | "context" | "usage" | "files";
/** What the rail's flyout shows (Night shift): notebooks & files, the run log or usage. */
export type LeftView = "files" | "outline" | "activity" | "runlog" | "usage";

export type Drawer =
  | { kind: "run"; run_id: string }
  | { kind: "profile"; source?: { path: string; cell_id: string }; column: string; profile: ColumnProfile; tableName?: string; sample?: { rows: number; total?: number } }
  | { kind: "file"; path: string; abs_path?: string }
  | { kind: "data"; title: string; columns: { name: string; dtype: string }[]; rows: unknown[][] }
  | { kind: "code"; title: string; code: string; language: "json" | "python" | "sql" | "text" };

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error" | "ok";
  /** one action button, e.g. "Undo" after a delete (CV-rc-01) */
  action?: { label: string; run: () => void };
}

/** What Undo needs to put a deleted cell back. */
export interface DeletedCell { path: string; index: number; after: string | null; id: string; kind: CellKind; source: string; meta: Record<string, unknown> }

export interface AppState extends Data {
  client: RpcClient | null;
  conn: ConnStatusLike;
  hello: Hello | null;
  settings: Settings | null;
  notebookList: string[];
  activePath: string | null;
  selectedCell: string | null;
  editingCell: string | null;
  bootError: string | null;
  usageToday: number; // from usage.summary at boot; live records are added on top
  usageTodayAt: number;
  activeThread: Record<string, string | undefined>;
  contextTurn: string | null;
  theme: ThemePref;
  bottomTab: BottomTab;
  bottomOpen: boolean;
  leftOpen: boolean;
  leftView: LeftView;
  /** a pinned flyout docks beside the notebook; unpinned it floats and collapses on Escape or an outside click */
  leftPinned: boolean;
  /** Open a flyout view from the rail; the same view again closes it. */
  openLeft(view: LeftView): void;
  setLeftPinned(pinned: boolean): void;
  /** Notebook tabs in the top bar, one per open notebook. */
  openTabs: string[];
  addTab(path: string): void;
  closeTab(path: string): void;
  rightOpen: boolean;
  bottomMax: boolean;
  toggleBottomMax(): void;
  drawer: Drawer | null;
  paletteOpen: boolean;
  settingsOpen: boolean;
  composerDraft: string;
  toasts: Toast[];
  pendingEdits: Record<string, { source?: string; kind?: CellKind }>;
  /** Notebooks whose kernel died since the user last ran something (MLE-r1-03). */
  kernelLost: Record<string, boolean>;
  /** Bumped when a notebook's kernel dies or restarts: answers from the old kernel are void. */
  kernelEpoch: Record<string, number>;
  dismissKernelLost(path: string): void;

  init(client: RpcClient): () => void;
  boot(): Promise<void>;
  openNotebook(path: string): Promise<void>;
  createNotebook(path: string): Promise<void>;
  select(id: string | null, edit?: boolean): void;
  insertCell(after: string | null, kind?: CellKind, source?: string, edit?: boolean): Promise<string | null>;
  editSource(id: string, source: string): void;
  setKind(id: string, kind: CellKind): Promise<void>;
  setCellMeta(id: string, meta: Record<string, string | null>): Promise<boolean>;
  deleteCell(id: string): Promise<void>;
  moveCell(id: string, delta: number): Promise<void>;
  flushEdits(): Promise<void>;
  runCells(ids: string[]): Promise<void>;
  runAll(): Promise<void>;
  interrupt(): Promise<void>;
  restart(): Promise<void>;
  sendMessage(message: string): Promise<void>;
  interruptTurn(turn_id: string): Promise<void>;
  acceptProposal(id: string, run: boolean): Promise<void>;

  // ----- v0.7 (spec 15): sections, templates, plans -----
  /** collapsed section ids per notebook (kept in localStorage) */
  collapsed: Record<string, string[]>;
  toggleCollapse(sectionId: string, force?: boolean): void;
  setCollapsed(ids: string[]): void;
  runSection(sectionId: string): Promise<void>;
  moveSection(sectionId: string, dir: -1 | 1): Promise<void>;
  deleteSection(sectionId: string): Promise<void>;
  insertMany(after: string | null, cells: { kind: CellKind; source: string; meta?: Record<string, string> }[], path?: string): Promise<Cell[] | null>;
  /** A template or blank section; on a new notebook it replaces the empty, unedited starter cell (DA-r5 minor 7). */
  insertSection(after: string | null, cells: { kind: CellKind; source: string }[]): Promise<Cell[] | null>;
  /** Re-reads a notebook from the core (after block operations), keeping the selection. */
  reloadNotebook(path: string): Promise<void>;
  templates: Template[] | null;
  loadTemplates(): Promise<void>;
  /** The template picker: open with the cell to insert after (null = top), or closed. */
  templatePicker: { after: string | null } | null;
  setTemplatePicker(p: { after: string | null } | null): void;
  editPlanCell(planId: string, key: string, index: number, source: string | undefined): void;
  /** Selection model (contract v0.7): include or leave out a whole section, or one cell of it. */
  selectPlanSection(planId: string, key: string, on: boolean): void;
  selectPlanCell(planId: string, key: string, index: number, on: boolean): void;
  /** One `plan.accept` with the whole selection; the plan then ends accepted or partially accepted. */
  acceptPlan(planId: string, opts: { run: boolean }): Promise<void>;
  rejectPlan(planId: string): Promise<void>;
  // ----- v0.8 (doc 08/08b): the Claude Code driver -----
  /** providers.list; null until loaded, or when the core predates v0.8 */
  providers: ProviderStatus[] | null;
  providersLoading: boolean;
  /** `refresh` re-runs detection on the core (its result is cached for a minute). */
  loadProviders(refresh?: boolean): Promise<void>;
  /** plan limit windows per provider, as the CLI reports them (usage.limits) */
  usageLimits: Record<string, UsageLimits>;
  /** Answers a Claude Code permission request (agent.permission_respond). */
  answerPermission(requestId: string, allow: boolean, rememberForSession?: boolean): Promise<void>;
  // ----- v0.8.1: the "Connect a model" screen -----
  /** why the screen is open (null: closed) */
  connectOpen: null | "first-run" | "settings" | "menu";
  /** Closing marks the screen as seen for this project, so it doesn't open on its own again. */
  setConnectOpen(open: null | "first-run" | "settings" | "menu"): void;
  ollama: OllamaStatus | null;
  ollamaLoading: boolean;
  loadOllama(): Promise<void>;
  editProposal(id: string, draft: string[] | undefined): void;
  rejectProposal(id: string): Promise<void>;
  newThread(): void;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  setKey(provider: string, key: string): Promise<void>;
  setTheme(t: ThemePref): void;
  setBottomTab(t: BottomTab): void;
  toggleBottom(): void;
  toggleColumn(which: "left" | "right"): void;
  openDrawer(d: Drawer | null): void;
  setPalette(open: boolean): void;
  setSettingsOpen(open: boolean): void;
  importOpen: boolean;
  /** open the import dialog; `confirm` starts at the overwrite question for `src` */
  setImportOpen(open: boolean, preset?: { src: string; confirm?: boolean }): void;
  importPreset: { src: string; confirm?: boolean } | null;
  /** Make a notebook view the active notebook (after create or import). */
  adoptNotebook(path: string, view: NotebookView, edit?: boolean): void;
  setComposerDraft(s: string): void;
  setContextTurn(id: string | null): void;
  toast(text: string, kind?: Toast["kind"], opts?: { action?: Toast["action"]; ttl?: number }): void;
  /** Put a deleted cell back where it was (cell.insert with its kind and source, then its meta). */
  restoreCell(snap: DeletedCell): Promise<void>;
  /** MLE-rc-01: true (and says so) when the notebook is a read-only .ipynb. */
  refuseReadOnly(path?: string | null): boolean;
  /** Import the given .ipynb as .py and open it; an existing .py goes through the import dialog's confirm. */
  importIpynb(path: string): Promise<void>;
  dismissToast(id: number): void;
  refreshUsage(): Promise<UsageSummary | null>;
  call: RpcClient["call"];
}

let toastId = 0;
const editTimers = new Map<string, ReturnType<typeof setTimeout>>();
const editPromises = new Map<string, Promise<unknown>>();
const EDIT_DEBOUNCE_MS = 400;

function readCollapsed(path: string): string[] {
  try { return JSON.parse(localStorage.getItem(`ekara.collapsed.${path}`) ?? "[]") as string[]; } catch { return []; }
}
function writeCollapsed(path: string, ids: string[]) {
  try { localStorage.setItem(`ekara.collapsed.${path}`, JSON.stringify(ids)); } catch { /* ignore */ }
}
export function collapsedFor(s: { collapsed: Record<string, string[]> }, path: string | null): string[] {
  return path ? s.collapsed[path] ?? readCollapsed(path) : [];
}
const NONE: string[] = [];
/** The collapsed section ids of a notebook, stable between renders (store first, else localStorage). */
export function useCollapsed(path: string | null): string[] {
  const stored = useApp((s) => (path ? s.collapsed[path] : undefined));
  return useMemo(() => (stored ?? (path ? readCollapsed(path) : NONE)), [stored, path]);
}

function readFlag(key: string, fallback = true): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v !== "0";
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, v: boolean): boolean {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    /* ignore */
  }
  return v;
}

function readTheme(): ThemePref {
  try {
    const t = localStorage.getItem("ekara.theme");
    // Night shift: dark is the default; "system" (follow the OS) is a choice the user makes.
    return t === "light" || t === "dark" || t === "system" ? t : "dark";
  } catch {
    return "dark";
  }
}

/** Friendly text for agent.send failures (error kinds from rpc.md v0.1). */
export function agentErrorText(e: unknown, model?: string): string {
  const kind = e instanceof RpcError ? e.data?.kind : undefined;
  const provider = model?.split("/")[0] ?? "this provider";
  switch (kind) {
    case "no_key": return `No API key for ${provider}. Add one in Settings, or switch to mock/ekara-mock.`;
    case "local_only": return `Local-only mode is on, so ${model ?? "a remote model"} can't be used. Pick a local model or turn local-only off in Settings.`;
    case "budget": return "Today's budget is used up. Raise the daily limit in Settings to continue.";
    case "busy": return "The agent is still working in this thread. Wait for it, stop it, or start a new thread.";
    case "bad_model": return `Unknown model "${model ?? ""}". Check the model name in Settings.`;
    default: return `Agent: ${errorText(e)}`;
  }
}

/** User-facing error text. Error codes are for developers: they go to the console, not the toast (DES-r1-20). */
export function errorText(e: unknown): string {
  if (e instanceof RpcError) {
    if (e.data?.kind && e.data.kind !== "app") console.warn(`[ekara] ${e.data.kind}: ${e.message}`);
    return e.message;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

export const useApp = create<AppState>((set, get) => {
  const nb = (): NotebookData | null => {
    const s = get();
    return s.activePath ? s.notebooks[s.activePath] ?? null : null;
  };
  const patchNb = (path: string, fn: (n: NotebookData) => NotebookData) =>
    set((s) => (s.notebooks[path] ? { notebooks: { ...s.notebooks, [path]: fn(s.notebooks[path]) } } : {}));
  const guard = async <T,>(p: Promise<T>, what: string): Promise<T | null> => {
    try {
      return await p;
    } catch (e) {
      get().toast(`${what}: ${errorText(e)}`, "error");
      return null;
    }
  };
  const callFn = ((...args: Parameters<RpcClient["call"]>) => {
    const c = get().client;
    if (!c) return Promise.reject(new Error("not connected"));
    return (c.call as (...a: unknown[]) => Promise<unknown>)(...args);
  }) as RpcClient["call"];

  return {
    ...emptyData(),
    client: null,
    conn: "connecting",
    hello: null,
    settings: null,
    notebookList: [],
    activePath: null,
    selectedCell: null,
    editingCell: null,
    bootError: null,
    usageToday: 0,
    usageTodayAt: 0,
    providers: null,
    providersLoading: false,
    usageLimits: {},
    connectOpen: null,
    ollama: null,
    ollamaLoading: false,
    activeThread: {},
    contextTurn: null,
    theme: readTheme(),
    bottomTab: "runlog",
    // Night shift: the inspector starts as a tab strip under the chat; a tab opens it.
    bottomOpen: readFlag("ekara.open.bottom", false),
    // Narrow windows start with the files column closed unless the user opened it before (DES-r1-01).
    // Night shift: the flyout starts closed (the notebook is the hero); a pinned flyout reopens docked.
    leftOpen: readFlag("ekara.open.left", false),
    leftView: "files",
    leftPinned: readFlag("ekara.pin.left", false),
    openTabs: [],
    bottomMax: false,
    toggleBottomMax() {
      set((s) => ({ bottomMax: !s.bottomMax, bottomOpen: true }));
    },
    rightOpen: readFlag("ekara.open.right"),
    drawer: null,
    paletteOpen: false,
    settingsOpen: false,
    importOpen: false,
    importPreset: null,
    collapsed: {},
    templates: null,
    templatePicker: null,
    composerDraft: "",
    toasts: [],
    pendingEdits: {},
    kernelLost: {},
    kernelEpoch: {},
    dismissKernelLost(path) {
      set((s) => ({ kernelLost: { ...s.kernelLost, [path]: false } }));
    },
    call: callFn,

    init(client) {
      set({ client });
      const offAny = client.onAny((method, params) => {
        set((s) => reduce(s, method as EventName, params as Events[EventName]));
        if (method === "usage.limits") {
          const e = params as Events["usage.limits"];
          set((s) => ({ usageLimits: { ...s.usageLimits, [e.provider]: e } }));
        }
        if (method === "kernel.status") {
          const e = params as Events["kernel.status"];
          if (e.status === "dead" || e.status === "starting") set((s) => ({ kernelEpoch: { ...s.kernelEpoch, [e.path]: (s.kernelEpoch[e.path] ?? 0) + 1 } }));
          // MLE-r2-04: other cells' variables are gone with the kernel; don't leave them green "ok".
          if (e.status === "dead") set((s) => {
            const nb = s.notebooks[e.path];
            if (!nb) return {};
            const states = { ...nb.states };
            for (const c of nb.cells) if (c.kind !== "markdown" && (states[c.id] === "ok" || states[c.id] === "stale")) states[c.id] = "never_run";
            return { notebooks: { ...s.notebooks, [e.path]: { ...nb, states } } };
          });
          if (e.status === "dead" && !get().kernelLost[e.path]) {
            // The core sends one "dead" per death. The cell's own card says what happened, so a toast is
            // only needed when that cell isn't on screen (DES-r1-12).
            const nb = get().notebooks[e.path];
            // The died run may land before or after this status: the dying cell is the running one, or the dead one.
            const dying = nb ? (nb.cells.find((c) => nb.states[c.id] === "running") ?? nb.cells.find((c) => nb.states[c.id] === "dead"))?.id : undefined;
            set((s) => ({ kernelLost: { ...s.kernelLost, [e.path]: true } }));
            if (e.path !== get().activePath || !cellOnScreen(dying)) get().toast(`The kernel for ${e.path} died; all variables are lost.`, "error");
          }
        }
        if (method === "notebook.changed") {
          const e = params as Events["notebook.changed"];
          if (e.conflicts?.length) get().toast(`${e.path} changed on disk while you were editing ${e.conflicts.length} cell${e.conflicts.length === 1 ? "" : "s"} (${e.conflicts.join(", ")}). The file's version was kept.`, "error");
          else if (e.reason === "external" && e.path === get().activePath) get().toast(`${e.path} was changed outside Ekara and reloaded.`, "info");
        }
      });
      const offStatus = client.onStatus((status, reconnected) => {
        set({ conn: status });
        if (status === "open" && reconnected) void get().boot();
      });
      set({ conn: client.status });
      return () => {
        offAny();
        offStatus();
      };
    },

    async boot() {
      const call = get().call;
      try {
        const hello = await call("server.hello");
        set({ hello, settings: hello.settings, notebookList: hello.notebooks, bootError: null });
        if (!localStorage.getItem("ekara.theme") && hello.settings.theme && hello.settings.theme !== "system") get().setTheme(hello.settings.theme);
        const key = `ekara.lastNotebook.${hello.project.root}`;
        const want = get().activePath ?? localStorage.getItem(key);
        const path = want && hello.notebooks.includes(want) ? want : hello.notebooks[0];
        if (path) await get().openNotebook(path);
        // The run log is project-wide, so agent history of every notebook is loaded, not just the open one (T9).
        for (const other of hello.notebooks) if (other !== path) void loadThreads(other, false);
        // Merge, don't replace: live file.changed events can arrive before these answers on a busy core.
        void call("files.list", { limit: 500 }).then((files) => set((s) => ({ files: mergeFileEvents(files, s.files) })), () => {});
        void call("files.list", { limit: 5000, collapse: true }).then((list) => set((s) => ({ fileIndex: mergeFileIndex(buildFileIndex(list), s.fileIndex) })), () => {});
        void call("runs.list", { limit: 200 }).then((runs) => set({ runs }), () => {});
        void get().refreshUsage();
        void get().loadProviders();
        // v0.8.1: the first time a project opens on the demo model, offer to connect a real one.
        if (shouldOfferConnect(hello.settings, hello.project.root)) set({ connectOpen: "first-run" });
      } catch (e) {
        set({ bootError: errorText(e) });
      }
    },

    setConnectOpen(open) {
      if (!open) markConnectSeen(get().hello?.project.root);
      set({ connectOpen: open, ...(open ? { settingsOpen: false } : {}) });
    },

    async loadOllama() {
      set({ ollamaLoading: true });
      try {
        set({ ollama: await get().call("providers.ollama", {}) });
      } catch {
        set({ ollama: null }); // a core before v0.8.1
      } finally {
        set({ ollamaLoading: false });
      }
    },

    async loadProviders(refresh) {
      set({ providersLoading: true });
      try {
        let providers;
        try {
          providers = await get().call("providers.list", refresh ? { refresh: true } : {});
        } catch (e) {
          if (!refresh) throw e;
          providers = await get().call("providers.list", {});
        }
        set({ providers });
        if (providers.some((p) => p.id === "claude-code" && p.available)) {
          void get().call("usage.limits", { provider: "claude-code" }).then((l) => set((s) => ({ usageLimits: { ...s.usageLimits, [l.provider]: l } })), () => {});
        }
      } catch {
        // A core before v0.8 has no providers.list: no Claude Code card status, nothing else changes.
        set({ providers: null });
      } finally {
        set({ providersLoading: false });
      }
    },

    async answerPermission(requestId, allow, rememberForSession) {
      const pr = get().permissions[requestId];
      if (!pr || (pr.status !== "pending" && pr.status !== "answering")) return;
      set((s) => ({ permissions: { ...s.permissions, [requestId]: { ...pr, status: "answering", error: undefined } } }));
      try {
        await get().call("agent.permission_respond", { request_id: requestId, allow, ...(allow && rememberForSession ? { remember_for_session: true } : {}) });
        set((s) => ({ permissions: { ...s.permissions, [requestId]: { ...s.permissions[requestId], status: permissionStatus(allow, allow && rememberForSession) } } }));
      } catch (e) {
        const kind = e instanceof RpcError ? e.data?.kind : (e as { kind?: string }).kind;
        // The turn moved on (interrupted, timed out): the request can't be answered any more.
        const status = kind === "not_found" || kind === "conflict" ? "expired" : "pending";
        set((s) => ({ permissions: { ...s.permissions, [requestId]: { ...s.permissions[requestId], status, error: errorText(e) } } }));
      }
    },

    async refreshUsage() {
      try {
        const s = await get().call("usage.summary", { days: 1 });
        set({ usageToday: s.total_usd, usageTodayAt: Date.now(), usageLive: [] });
        return s;
      } catch {
        return null;
      }
    },

    async openNotebook(path) {
      const view = await guard(get().call("notebook.open", { path }), `Could not open ${path}`);
      if (!view) return;
      set((s) => ({
        notebooks: { ...s.notebooks, [path]: notebookFromView(view, s.notebooks[path]?.kernel ?? "idle") },
        activePath: path,
        selectedCell: s.activePath === path ? s.selectedCell : view.cells[0]?.id ?? null,
        editingCell: null,
      }));
      const root = get().hello?.project.root;
      if (root) localStorage.setItem(`ekara.lastNotebook.${root}`, path);
      void loadThreads(path, true);
    },

    async createNotebook(path) {
      let p = path.trim();
      if (!p) return;
      if (!/\.(py|ipynb)$/.test(p)) p += ".py";
      const view = await guard(get().call("notebook.create", { path: p }), "Could not create notebook");
      if (!view) return;
      get().adoptNotebook(p, view);
    },

    adoptNotebook(p, view, edit = true) {
      set((s) => ({
        notebookList: s.notebookList.includes(p) ? s.notebookList : [...s.notebookList, p],
        notebooks: { ...s.notebooks, [p]: notebookFromView(view) },
        activePath: p,
        selectedCell: view.cells[0]?.id ?? null,
        editingCell: edit ? view.cells[0]?.id ?? null : null,
      }));
      const root = get().hello?.project.root;
      if (root) localStorage.setItem(`ekara.lastNotebook.${root}`, p);
    },

    select(id, edit = false) {
      set({ selectedCell: id, editingCell: edit ? id : null });
    },

    async insertCell(after, kind = "python", source = "", edit = true) {
      const n = nb();
      if (!n) return null;
      if (get().refuseReadOnly(n.path)) return null;
      await get().flushEdits();
      const r = await guard(get().call("cell.insert", { path: n.path, after, kind, source }), "Insert failed");
      if (!r) return null;
      patchNb(n.path, (x) => {
        const cells = [...x.cells];
        const idx = after === null ? 0 : cells.findIndex((c) => c.id === after) + 1;
        if (!cells.some((c) => c.id === r.cell.id)) cells.splice(idx, 0, r.cell);
        return { ...x, cells, revision: r.revision, states: { ...x.states, [r.cell.id]: x.states[r.cell.id] ?? (kind === "markdown" ? "ok" : "never_run") } };
      });
      set({ selectedCell: r.cell.id, editingCell: edit ? r.cell.id : null });
      return r.cell.id;
    },

    editSource(id, source) {
      const n = nb();
      if (!n) return;
      if (n.readOnly) return; // the editor is read-only too; never queue an autosave into an .ipynb
      const path = n.path;
      patchNb(path, (x) => ({ ...x, cells: x.cells.map((c) => (c.id === id ? { ...c, source } : c)) }));
      set((s) => ({ pendingEdits: { ...s.pendingEdits, [id]: { ...s.pendingEdits[id], source } } }));
      const t = editTimers.get(id);
      if (t) clearTimeout(t);
      editTimers.set(id, setTimeout(() => void flushOne(path, id), EDIT_DEBOUNCE_MS));
    },

    async setKind(id, kind) {
      const n = nb();
      if (!n) return;
      if (get().refuseReadOnly(n.path)) return;
      patchNb(n.path, (x) => ({ ...x, cells: x.cells.map((c) => (c.id === id ? { ...c, kind } : c)) }));
      const r = await guard(get().call("cell.update", { path: n.path, id, kind }), "Could not change cell kind");
      if (r) patchNb(n.path, (x) => ({ ...x, revision: r.revision }));
    },

    async setCellMeta(id, meta) {
      const n = nb();
      if (!n) return false;
      if (get().refuseReadOnly(n.path)) return false;
      const before = n.cells.find((c) => c.id === id)?.meta ?? {};
      const next = { ...before };
      for (const [k, v] of Object.entries(meta)) { if (v === null) delete next[k]; else next[k] = v; }
      patchNb(n.path, (x) => ({ ...x, cells: x.cells.map((c) => (c.id === id ? { ...c, meta: next } : c)) }));
      const r = await guard(get().call("cell.update", { path: n.path, id, meta }), "Could not save the cell setting");
      if (!r) { patchNb(n.path, (x) => ({ ...x, cells: x.cells.map((c) => (c.id === id ? { ...c, meta: before } : c)) })); return false; }
      patchNb(n.path, (x) => ({ ...x, revision: r.revision }));
      return true;
    },

    async deleteCell(id) {
      const n = nb();
      if (!n) return;
      if (get().refuseReadOnly(n.path)) return;
      const idx = n.cells.findIndex((c) => c.id === id);
      if (idx < 0) return;
      const before = n.cells;
      const cell = before[idx];
      // Snapshot with any unsaved edit, so Undo brings back what the user saw.
      const pending = get().pendingEdits[id];
      const snap: DeletedCell = { path: n.path, index: idx, after: before[idx - 1]?.id ?? null, id: cell.id, kind: pending?.kind ?? cell.kind, source: pending?.source ?? cell.source, meta: { ...(cell.meta ?? {}) } };
      set((s) => { const pe = { ...s.pendingEdits }; delete pe[id]; return { pendingEdits: pe }; });
      patchNb(n.path, (x) => ({ ...x, cells: x.cells.filter((c) => c.id !== id) }));
      const next = before[idx + 1]?.id ?? before[idx - 1]?.id ?? null;
      set({ selectedCell: next, editingCell: null });
      const r = await guard(get().call("cell.delete", { path: n.path, id }), "Delete failed");
      if (!r) { patchNb(n.path, (x) => ({ ...x, cells: before })); return; }
      patchNb(n.path, (x) => ({ ...x, revision: r.revision }));
      // Destructive shortcuts are undoable (CV-rc-01).
      get().toast("Cell deleted", "info", { ttl: 8000, action: { label: "Undo", run: () => void get().restoreCell(snap) } });
    },

    toggleCollapse(sectionId, force) {
      const path = get().activePath;
      if (!path) return;
      const cur = new Set(get().collapsed[path] ?? readCollapsed(path));
      const on = force ?? !cur.has(sectionId);
      if (on) cur.add(sectionId); else cur.delete(sectionId);
      writeCollapsed(path, [...cur]);
      set((s) => ({ collapsed: { ...s.collapsed, [path]: [...cur] } }));
    },
    setCollapsed(ids) {
      const path = get().activePath;
      if (!path) return;
      writeCollapsed(path, ids);
      set((s) => ({ collapsed: { ...s.collapsed, [path]: ids } }));
    },
    async runSection(sectionId) {
      const n = nb();
      if (!n) return;
      if (get().kernelLost[n.path]) get().dismissKernelLost(n.path);
      await get().flushEdits();
      const sec = deriveSections(n.cells, n.states).find((x) => x.id === sectionId);
      const code = (sec?.cell_ids ?? []).filter((id) => n.cells.find((c) => c.id === id)?.kind !== "markdown");
      if (!code.length) { get().toast("This section has no code cells to run.", "info"); return; }
      patchNb(n.path, (x) => ({ ...x, states: { ...x.states, ...Object.fromEntries(code.map((id) => [id, x.states[id] === "running" ? "running" : "queued"])) } }));
      await guard(get().call("section.run", { path: n.path, section_id: sectionId, stop_on_error: true }), "Run section failed");
    },
    async moveSection(sectionId, dir) {
      const n = nb();
      if (!n || get().refuseReadOnly(n.path)) return;
      await get().flushEdits();
      const secs = deriveSections(n.cells, n.states);
      const sec = secs.find((x) => x.id === sectionId);
      if (!sec) return;
      const after = moveTarget(n.cells, secs, sec, dir);
      if (after === undefined) return;
      const r = await guard(get().call("section.move", { path: n.path, section_id: sectionId, after }), "Move section failed");
      if (r) await get().reloadNotebook(n.path);
    },
    async deleteSection(sectionId) {
      const n = nb();
      if (!n || get().refuseReadOnly(n.path)) return;
      await get().flushEdits();
      const order = n.cells.map((c) => c.id);
      const sec = deriveSections(n.cells, n.states).find((x) => x.id === sectionId);
      if (!sec) return;
      const at = order.indexOf(sec.cell_ids[0]);
      const after = at > 0 ? order[at - 1] : null;
      const r = await guard(get().call("section.delete", { path: n.path, section_id: sectionId }), "Delete section failed");
      if (!r) return;
      await get().reloadNotebook(n.path);
      const path = n.path;
      // Undoable, exactly (CV-r5 M2, MLE-r5-03, DA-r5 M1): cells.restore puts the same cells back with their ids,
      // so their outputs, run states and the file's bytes are as before the delete (one revision).
      get().toast(`Section deleted · ${r.deleted.length} cell${r.deleted.length === 1 ? "" : "s"}`, "info", { ttl: 8000, action: { label: "Undo", run: () => void (async () => {
        const at = after && get().notebooks[path]?.cells.some((c) => c.id === after) ? after : null;
        const back = await guard(get().call("cells.restore", { path, after: at, cells: r.deleted }), "Undo failed");
        if (!back) return;
        await get().reloadNotebook(path);
        if (back.cells[0] && get().activePath === path) set({ selectedCell: back.cells[0].id, editingCell: null });
        get().toast("Section restored", "ok");
      })() } });
    },
    async insertMany(after, cells, path) {
      const p = path ?? get().activePath;
      if (!p || get().refuseReadOnly(p)) return null;
      await get().flushEdits();
      const r = await guard(get().call("cells.insert_many", { path: p, after, cells }), "Insert failed");
      if (!r) return null;
      await get().reloadNotebook(p);
      if (r.cells[0] && get().activePath === p) set({ selectedCell: r.cells[0].id, editingCell: null });
      return r.cells;
    },
    async insertSection(after, cells) {
      // On a new notebook, whose only cell is the empty starter, the section replaces that cell rather than
      // leaving an empty "not run" cell above it. Checked after the insert, which saves pending typing first.
      const before = get();
      const p = before.activePath;
      const only = p ? before.notebooks[p]?.cells : undefined;
      const starterId = only?.length === 1 ? only[0].id : null;
      const made = await get().insertMany(after, cells);
      if (!made || !p || !starterId) return made;
      const n = get().notebooks[p];
      const starter = n?.cells.find((c) => c.id === starterId);
      const unedited = !!starter && starter.kind !== "markdown" && !starter.source.trim() && !(n!.outputs[starterId]?.length)
        && !n!.lastRuns?.[starterId] && (n!.states[starterId] ?? "never_run") === "never_run";
      if (!n || !unedited || n.cells.length !== made.length + 1) return made;
      try {
        await get().call("cell.delete", { path: p, id: starterId });
        await get().reloadNotebook(p);
        if (get().activePath === p) set({ selectedCell: made[0].id, editingCell: null });
      } catch { /* the starter stays; nothing lost */ }
      return made;
    },
    async reloadNotebook(path) {
      const view = await guard(get().call("notebook.open", { path }), `Could not reload ${path}`);
      if (!view) return;
      set((s) => {
        const prev = s.notebooks[path];
        const next = notebookFromView(view, prev?.kernel ?? "idle");
        return { notebooks: { ...s.notebooks, [path]: prev ? { ...next, currentRun: prev.currentRun, startedAt: prev.startedAt } : next } };
      });
    },
    async loadTemplates() {
      if (get().templates) return;
      const t = await guard(get().call("templates.list", {}), "Could not load templates");
      if (t) set({ templates: t });
    },
    setTemplatePicker(p) {
      set({ templatePicker: p });
      if (p) void get().loadTemplates();
    },
    editPlanCell(planId, key, index, source) {
      set((s) => {
        const pl = s.plans[planId];
        if (!pl) return {};
        const sec = pl.sections.find((x) => x.section_key === key);
        if (!sec) return {};
        const drafts = { ...pl.drafts };
        if (source === undefined) delete drafts[key];
        else drafts[key] = (drafts[key] ?? sec.cells.map((c) => c.source)).map((x, i) => (i === index ? source : x));
        if (planOpen(pl)) savePlanDraft(planId, { drafts, skipped: pl.skipped, deselected: pl.deselected });
        return { plans: { ...s.plans, [planId]: { ...pl, drafts } } };
      });
    },
    selectPlanSection(planId, key, on) {
      set((s) => {
        const pl = s.plans[planId];
        if (!pl || !planOpen(pl)) return {};
        const skipped = on ? pl.skipped.filter((k) => k !== key) : [...new Set([...pl.skipped, key])];
        const deselected = { ...pl.deselected };
        delete deselected[key];
        savePlanDraft(planId, { drafts: pl.drafts, skipped, deselected });
        return { plans: { ...s.plans, [planId]: { ...pl, skipped, deselected } } };
      });
    },
    selectPlanCell(planId, key, index, on) {
      set((s) => {
        const pl = s.plans[planId];
        const sec = pl?.sections.find((x) => x.section_key === key);
        if (!pl || !sec || !planOpen(pl)) return {};
        const n = sec.cells.length;
        // Turning a cell on in a left-out section keeps that cell only; turning the last cell off leaves the section out.
        let off = pl.skipped.includes(key) ? sec.cells.map((_, i) => i) : [...(pl.deselected[key] ?? [])];
        off = on ? off.filter((i) => i !== index) : [...new Set([...off, index])];
        const deselected = { ...pl.deselected };
        let skipped = pl.skipped.filter((k) => k !== key);
        if (n && off.length >= n) { skipped = [...skipped, key]; delete deselected[key]; }
        else if (off.length) deselected[key] = off.sort((a, b) => a - b);
        else delete deselected[key];
        savePlanDraft(planId, { drafts: pl.drafts, skipped, deselected });
        return { plans: { ...s.plans, [planId]: { ...pl, skipped, deselected } } };
      });
    },
    async acceptPlan(planId, { run }) {
      const pl = get().plans[planId];
      if (!pl || !planOpen(pl)) return;
      const path = pl.path ?? get().turns[pl.turn_id]?.path ?? get().activePath;
      if (path && get().refuseReadOnly(path)) return;
      const { section_keys, cell_indexes } = planSelection(pl);
      if (!section_keys.length) return;
      // Per-cell edits of kept cells go with the accept, so the record keeps both texts (as for proposals).
      const edits: Record<string, { index: number; source: string }[]> = {};
      for (const k of section_keys) {
        const d = pl.drafts[k];
        const sec = pl.sections.find((x) => x.section_key === k);
        if (!d || !sec) continue;
        const ch = d.map((src, index) => ({ index, source: src }))
          .filter((e) => e.source !== sec.cells[e.index]?.source && planCellOn(pl, k, e.index));
        if (ch.length) edits[k] = ch;
      }
      const prevStatus = pl.status;
      set((s) => ({ plans: { ...s.plans, [planId]: { ...pl, status: "accepting", error: undefined } } }));
      try {
        await get().flushEdits();
        await get().call("plan.accept", {
          plan_id: planId, section_keys,
          ...(Object.keys(cell_indexes).length ? { cell_indexes } : {}),
          ...(Object.keys(edits).length ? { edits } : {}), run,
        });
        clearPlanDraft(planId);
        // The edits stay marked after a reload too (the core's record has them; CV-r5 minor 2).
        const edited = Object.fromEntries(Object.entries(edits).map(([k, es]) => [k, es.map((x) => x.index)]));
        // proposal.updated normally lands first; this covers a reply that beats the event.
        set((s) => {
          const cur = s.plans[planId];
          if (!cur) return {};
          if (cur.status !== "accepting") return { plans: { ...s.plans, [planId]: { ...cur, edited: { ...cur.edited, ...edited } } } };
          const status = section_keys.length >= cur.sections.length ? "accepted" : "partially_accepted";
          return { plans: { ...s.plans, [planId]: { ...cur, accepted: section_keys, status, edited: { ...cur.edited, ...edited } } } };
        });
        if (path) await get().reloadNotebook(path);
      } catch (e) {
        set((s) => ({ plans: { ...s.plans, [planId]: { ...s.plans[planId], status: prevStatus === "accepting" ? "pending" : prevStatus, error: errorText(e) } } }));
      }
    },
    async rejectPlan(planId) {
      const pl = get().plans[planId];
      if (!pl) return;
      const r = await guard(get().call("plan.reject", { plan_id: planId }), "Reject failed");
      if (r) { clearPlanDraft(planId); set((s) => ({ plans: { ...s.plans, [planId]: { ...s.plans[planId], status: "rejected" } } })); }
    },

    refuseReadOnly(path) {
      const n = path ? get().notebooks[path] : null;
      if (!n?.readOnly) return false;
      get().toast(`${n.path} is a Jupyter notebook, read-only in Ekara. Import it as .py to edit.`, "info", { ttl: 8000, action: { label: "Import as .py", run: () => void get().importIpynb(n.path) } });
      return true;
    },

    async importIpynb(path) {
      try {
        const view = await get().call("notebook.import", { path });
        get().adoptNotebook(view.path, view, false);
        get().toast(`Imported ${path} as ${view.path}`, "ok");
      } catch (e) {
        // An existing .py: the dialog asks before overwriting it (it starts with the active .ipynb).
        if (e instanceof RpcError && e.data?.kind === "exists") get().setImportOpen(true, { src: path, confirm: true });
        else get().toast(`Import failed: ${errorText(e)}`, "error");
      }
    },

    async restoreCell(snap) {
      const n = get().notebooks[snap.path];
      if (!n) return;
      // The cell that was above it, if it is still there; else whatever now sits at that position.
      const after = snap.after && n.cells.some((c) => c.id === snap.after) ? snap.after : snap.index > 0 ? n.cells[Math.min(snap.index, n.cells.length) - 1]?.id ?? null : null;
      const meta0 = Object.fromEntries(Object.entries(snap.meta).filter(([, v]) => typeof v === "string")) as Record<string, string>;
      // v0.7.1: the same cell, same id, so its last run (outputs, state) applies again.
      try {
        const back = await get().call("cells.restore", { path: snap.path, after, cells: [{ id: snap.id, kind: snap.kind, source: snap.source, meta: meta0 }] });
        await get().reloadNotebook(snap.path);
        if (get().activePath === snap.path) set({ selectedCell: back.cells[0]?.id ?? snap.id, editingCell: null });
        get().toast("Cell restored", "ok");
        return;
      } catch (e) {
        // An older core, or the id came back meanwhile (an external edit): put a copy back instead.
        if (!(e instanceof RpcError) || (e.code !== -32601 && e.data?.kind !== "conflict" && e.data?.kind !== "method_not_found")) { get().toast(`Undo failed: ${errorText(e)}`, "error"); return; }
      }
      const r = await guard(get().call("cell.insert", { path: snap.path, after, kind: snap.kind, source: snap.source }), "Undo failed");
      if (!r) return;
      let revision = r.revision;
      const meta = Object.fromEntries(Object.entries(snap.meta).filter(([, v]) => typeof v === "string")) as Record<string, string>;
      if (Object.keys(meta).length) {
        const u = await guard(get().call("cell.update", { path: snap.path, id: r.cell.id, meta }), "Undo could not restore the cell's settings");
        if (u) revision = u.revision;
      }
      patchNb(snap.path, (x) => {
        const cells = x.cells.filter((c) => c.id !== r.cell.id);
        const at = after === null ? 0 : cells.findIndex((c) => c.id === after) + 1;
        cells.splice(at, 0, { ...r.cell, meta: { ...(r.cell.meta ?? {}), ...meta } });
        return { ...x, cells, revision, states: { ...x.states, [r.cell.id]: x.states[r.cell.id] ?? (snap.kind === "markdown" ? "ok" : "never_run") } };
      });
      if (get().activePath === snap.path) set({ selectedCell: r.cell.id, editingCell: null });
      get().toast("Cell restored", "ok");
    },

    async moveCell(id, delta) {
      const n = nb();
      if (!n) return;
      if (get().refuseReadOnly(n.path)) return;
      const i = n.cells.findIndex((c) => c.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= n.cells.length) return;
      const cells = [...n.cells];
      const [c] = cells.splice(i, 1);
      cells.splice(j, 0, c);
      patchNb(n.path, (x) => ({ ...x, cells }));
      const r = await guard(get().call("cell.move", { path: n.path, id, index: j }), "Move failed");
      if (r) patchNb(n.path, (x) => ({ ...x, revision: r.revision }));
    },

    async flushEdits() {
      const n = nb();
      if (!n) return;
      const ids = Object.keys(get().pendingEdits);
      await Promise.all([...ids.map((id) => flushOne(n.path, id)), ...editPromises.values()]);
    },

    async runCells(ids) {
      const n = nb();
      if (!n || !ids.length) return;
      await get().flushEdits();
      const runnable = ids.filter((id) => n.cells.find((c) => c.id === id)?.kind !== "markdown");
      if (!runnable.length) return;
      patchNb(n.path, (x) => ({ ...x, states: { ...x.states, ...Object.fromEntries(runnable.map((id) => [id, x.states[id] === "running" ? "running" : "queued"])) } }));
      await guard(get().call("cell.run", { path: n.path, ids: runnable }), "Run failed");
    },

    async runAll() {
      const n = nb();
      if (!n) return;
      if (get().kernelLost[n.path]) get().dismissKernelLost(n.path);
      await get().flushEdits();
      await guard(get().call("notebook.run_all", { path: n.path }), "Run all failed");
    },

    async interrupt() {
      const n = nb();
      if (n) await guard(get().call("kernel.interrupt", { path: n.path }), "Interrupt failed");
    },

    async restart() {
      const n = nb();
      if (!n) return;
      const r = await guard(get().call("kernel.restart", { path: n.path }), "Restart failed");
      if (get().kernelLost[n.path]) get().dismissKernelLost(n.path);
      if (r) {
        patchNb(n.path, (x) => ({ ...x, states: Object.fromEntries(x.cells.map((c) => [c.id, c.kind === "markdown" ? "ok" : "never_run"])) }));
        get().toast("Kernel restarted. All cells are now not run.", "info");
      }
    },

    async sendMessage(message) {
      const n = nb();
      const text = message.trim();
      if (!n || !text) return;
      await get().flushEdits();
      const pins = extractPins(text);
      const thread_id = get().activeThread[n.path];
      try {
        const r = await get().call("agent.send", { path: n.path, message: text, pins: pins.length ? pins : undefined, thread_id });
        set((s) => ({
          ...attachUserMessage(s, r.turn_id, { thread_id: r.thread_id, path: n.path, message: text, pins }),
          activeThread: { ...s.activeThread, [n.path]: r.thread_id },
          contextTurn: r.turn_id,
        }));
      } catch (e) {
        get().toast(agentErrorText(e, get().settings?.model), "error");
        throw e;
      }
    },

    async interruptTurn(turn_id) {
      await guard(get().call("agent.interrupt", { turn_id }), "Could not stop the agent");
    },

    editProposal(id, draft) {
      set((s) => setDraft(s, id, draft));
    },

    async acceptProposal(id, run) {
      // Whichever card the button is on, the shared draft is what gets accepted (T8).
      const edited = get().proposals[id]?.draft;
      set((s) => setProposalStatus(s, id, { status: "accepting", error: undefined, ranOnAccept: run }));
      try {
        // v0.2: edits go with the accept, so the record keeps both texts. Older cores: accept, update, run.
        const prop = get().proposals[id];
        const edits = edited?.map((source, index) => ({ index, source })).filter((e) => e.source !== prop?.cells[e.index]?.source);
        let r: { cells: Cell[]; revision: number; job_id?: string };
        let legacyEdits = false;
        try {
          r = await get().call("proposal.accept", { proposal_id: id, run, ...(edits?.length ? { edits } : {}) });
        } catch (e) {
          if (!(edits?.length && e instanceof RpcError && e.code === -32602)) throw e;
          legacyEdits = true;
          r = await get().call("proposal.accept", { proposal_id: id, run: false });
        }
        const path = get().turns[get().proposals[id]?.turn_id]?.path ?? get().activePath;
        const changed = edited && edited.some((src, i) => src !== prop?.cells[i]?.source);
        set((s) => setProposalStatus(s, id, { status: "accepted", acceptedCellIds: r.cells.map((c) => c.id), draft: undefined, acceptedSources: changed ? edited : undefined }));
        if (path)
          patchNb(path, (x) => {
            if (r.revision < x.revision) return x;
            const cells = [...x.cells];
            const known = new Set(cells.map((c) => c.id));
            const prop = get().proposals[id];
            let anchor = prop?.cells[0]?.after ?? null;
            for (const c of r.cells) {
              if (known.has(c.id)) { anchor = c.id; continue; }
              const idx = anchor ? cells.findIndex((y) => y.id === anchor) + 1 : cells.length;
              cells.splice(idx > 0 ? idx : cells.length, 0, c);
              anchor = c.id;
            }
            return { ...x, cells, revision: r.revision, states: { ...Object.fromEntries(r.cells.map((c) => [c.id, "never_run" as const])), ...x.states } };
          });
        if (legacyEdits && edited && path) {
          for (let i = 0; i < r.cells.length; i++) {
            const src = edited[i];
            if (src !== undefined && src !== r.cells[i].source) {
              await get().call("cell.update", { path, id: r.cells[i].id, source: src });
              patchNb(path, (x) => ({ ...x, cells: x.cells.map((c) => (c.id === r.cells[i].id ? { ...c, source: src } : c)) }));
            }
          }
          if (run) await get().call("cell.run", { path, ids: r.cells.map((c) => c.id) });
        }
        if (r.cells[0]) set({ selectedCell: r.cells[0].id });
      } catch (e) {
        set((s) => setProposalStatus(s, id, { status: "error", error: errorText(e) }));
        get().toast(`Accept failed: ${errorText(e)}`, "error");
      }
    },

    async rejectProposal(id) {
      const prev = get().proposals[id]?.status;
      set((s) => setProposalStatus(s, id, { status: "rejected" }));
      try {
        await get().call("proposal.reject", { proposal_id: id });
      } catch (e) {
        set((s) => setProposalStatus(s, id, { status: prev ?? "pending" }));
        get().toast(`Reject failed: ${errorText(e)}`, "error");
      }
    },

    newThread() {
      const p = get().activePath;
      if (p) set((s) => ({ activeThread: { ...s.activeThread, [p]: undefined } }));
    },

    async updateSettings(patch) {
      const r = await guard(get().call("settings.update", patch), "Could not save settings");
      if (r) set({ settings: r });
    },

    async setKey(provider, key) {
      const r = await guard(get().call("agent.set_key", { provider, key }), `Could not store the ${provider} key`);
      if (r) {
        set((s) => (s.settings ? { settings: { ...s.settings, providers: { ...s.settings.providers, [provider]: { ...s.settings.providers[provider], configured: true } } } } : {}));
        get().toast(`${provider} key stored outside the project.`, "ok");
      }
    },

    setTheme(t) {
      try {
        // Every choice is stored, "system" included: with dark as the default, "system" must be remembered.
        localStorage.setItem("ekara.theme", t);
      } catch {
        /* storage unavailable */
      }
      set({ theme: t });
      applyTheme(t);
      if (get().settings && get().settings!.theme !== t) void get().call("settings.update", { theme: t }).then((s) => set({ settings: s }), () => {});
    },

    setBottomTab(t) {
      set({ bottomTab: t, bottomOpen: writeFlag("ekara.open.bottom", true), rightOpen: writeFlag("ekara.open.right", true) });
    },
    toggleBottom() {
      set((s) => ({ bottomOpen: writeFlag("ekara.open.bottom", !s.bottomOpen) }));
    },
    openLeft(view) {
      const s0 = get();
      if (s0.leftOpen && s0.leftView === view) set({ leftOpen: writeFlag("ekara.open.left", false) });
      else set({ leftView: view, leftOpen: writeFlag("ekara.open.left", true) });
    },
    setLeftPinned(pinned) {
      set({ leftPinned: writeFlag("ekara.pin.left", pinned) });
    },
    addTab(path) {
      if (get().openTabs.includes(path)) return;
      const tabs = [...get().openTabs, path];
      set({ openTabs: tabs });
      try { localStorage.setItem(`ekara.tabs.${get().hello?.project.root ?? ""}`, JSON.stringify(tabs)); } catch { /* ignore */ }
    },
    closeTab(path) {
      const tabs = get().openTabs;
      const i = tabs.indexOf(path);
      const rest = tabs.filter((t) => t !== path);
      set({ openTabs: rest });
      try { localStorage.setItem(`ekara.tabs.${get().hello?.project.root ?? ""}`, JSON.stringify(rest)); } catch { /* ignore */ }
      if (get().activePath !== path) return;
      const next = rest[Math.min(i, rest.length - 1)];
      if (next) void get().openNotebook(next);
      else set({ activePath: null, selectedCell: null, editingCell: null });
    },

    toggleColumn(which) {
      if (which === "left") set((s) => ({ leftOpen: writeFlag("ekara.open.left", !(s.leftOpen && s.leftView === "files")), leftView: "files" }));
      else set((s) => ({ rightOpen: writeFlag("ekara.open.right", !s.rightOpen) }));
    },
    openDrawer(d) {
      set({ drawer: d });
    },
    setPalette(open) {
      set({ paletteOpen: open });
    },
    setSettingsOpen(open) {
      set({ settingsOpen: open });
    },
    setImportOpen(open, preset) {
      set({ importOpen: open, importPreset: open ? preset ?? null : null });
    },
    setComposerDraft(s) {
      set({ composerDraft: s });
    },
    setContextTurn(id) {
      set({ contextTurn: id });
    },
    toast(text, kind = "info", opts = {}) {
      // The same message twice in a row is one toast (e.g. d d and Ctrl+S on a read-only notebook).
      if (get().toasts.some((t) => t.text === text && t.kind === kind)) return;
      const id = ++toastId;
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind, action: opts.action }] }));
      setTimeout(() => get().dismissToast(id), opts.ttl ?? (kind === "error" ? 8000 : 4000));
    },
    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },
  };

  async function loadThreads(path: string, setActive: boolean) {
    try {
      const threads = await get().call("agent.threads", { path });
      set((s) => {
        let d: Data = s;
        for (const th of threads) for (const t of th.turns) d = restoreTurn(d, th, path, t);
        // DA-r5 M3: the most recent thread (the one whose last turn is newest), whatever order the core lists them in.
        const lastTurn = (th: (typeof threads)[number]) => th.turns[th.turns.length - 1]?.turn_id ?? "";
        const newest = threads.reduce<(typeof threads)[number] | undefined>((a, th) => (!a || lastTurn(th) > lastTurn(a) ? th : a), undefined);
        return setActive ? { ...d, activeThread: { ...s.activeThread, [path]: s.activeThread[path] ?? newest?.thread_id } } : d;
      });
    } catch {
      /* history is optional */
    }
  }

  async function flushOne(path: string, id: string) {
    const t = editTimers.get(id);
    if (t) clearTimeout(t);
    editTimers.delete(id);
    const pending = get().pendingEdits[id];
    if (!pending) return editPromises.get(id);
    set((s) => {
      const { [id]: _drop, ...rest } = s.pendingEdits;
      void _drop;
      return { pendingEdits: rest };
    });
    const p = get()
      .call("cell.update", { path, id, ...pending })
      .then((r) => patchNb(path, (x) => ({ ...x, revision: Math.max(x.revision, r.revision) })))
      .catch((e) => get().toast(`Save failed: ${errorText(e)}`, "error"))
      .finally(() => editPromises.delete(id));
    editPromises.set(id, p);
    return p;
  }
});

function cellOnScreen(id: string | undefined): boolean {
  if (!id || typeof document === "undefined") return false;
  const el = document.querySelector(`[data-cell-id="${id}"]`);
  const scroller = document.getElementById("nb-scroll");
  if (!el || !scroller) return false;
  const a = el.getBoundingClientRect(), b = scroller.getBoundingClientRect();
  return a.bottom > b.top + 24 && a.top < b.bottom - 24;
}

export function resolvedTheme(t: ThemePref): "light" | "dark" {
  if (t !== "system") return t;
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(t: ThemePref) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolvedTheme(t);
  window.dispatchEvent(new CustomEvent("ekara-theme"));
}

/** Today's spend: the boot summary plus live records since then. */
export function selectToday(s: AppState): number {
  // API-equivalent cost (Claude Code on the user's own plan) is not money Ekara spent, so it isn't "today".
  return s.usageToday + s.usageLive.reduce((a, r) => a + (isBilled(r) ? r.cost.usd ?? 0 : 0), 0);
}
