import { useEffect, useMemo, useState } from "react";
import { useApp, errorText } from "../../store/app";
import { rawUrl } from "../../rpc/client";
import { buildFileIndex, mergeFileIndex, type FileEntry } from "../../store/reducers";
import type { FileEvent, ScratchFile } from "../../rpc/types";
import { Icon } from "../common/Icon";
import { Avatar, Dialog, MenuButton, Select, copyText, type MenuItem } from "../common/bits";
import { formatBytes, relativeTime, shortId, actorTitle, formatDateTime, movePathProblem } from "../../lib/format";
import { parseUnified } from "../../lib/diff";

function Notebooks() {
  const list = useApp((s) => s.notebookList);
  const active = useApp((s) => s.activePath);
  const open = useApp((s) => s.openNotebook);
  const create = useApp((s) => s.createNotebook);
  const setImportOpen = useApp((s) => s.setImportOpen);
  const nbs = useApp((s) => s.notebooks);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  return (
    <section className="nb-list" aria-label="Notebooks">
      <div className="panel-head">
        <span className="panel-title">Notebooks</span>
        <span className="panel-sub">{list.length}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="icon-btn sm" title="Import a Jupyter notebook (.ipynb)" aria-label="Import a Jupyter notebook" data-testid="import-notebook" onClick={() => setImportOpen(true)}><Icon name="download" size={14} /></button>
        <button type="button" className="icon-btn sm" title="New notebook" aria-label="New notebook" data-testid="new-notebook-list" onClick={() => setAdding(true)}><Icon name="plus" size={14} /></button>
      </div>
      <div className="nb-items">
        {adding && (
          <form className="nb-new" onSubmit={(e) => { e.preventDefault(); void create(name).then(() => { setAdding(false); setName(""); }); }}>
            <input className="input sm" autoFocus placeholder="analysis.py" value={name} onChange={(e) => setName(e.target.value)} aria-label="New notebook path" data-testid="new-notebook-list-input"
              onKeyDown={(e) => e.key === "Escape" && (setAdding(false), setName(""))} onBlur={() => !name && setAdding(false)} />
          </form>
        )}
        {list.map((p) => {
          const n = nbs[p];
          const states = n ? Object.values(n.states) : [];
          const err = states.filter((s) => s === "error").length;
          const stale = states.filter((s) => s === "stale").length;
          return (
            <button key={p} type="button" className={`nb-item${p === active ? " active" : ""}`} onClick={() => void open(p)} aria-current={p === active ? "page" : undefined} data-testid="notebook-item">
              <Icon name="notebook" size={14} />
              <span className="nb-item-name">{p}</span>
              {/\.ipynb$/i.test(p) && <span className="tag k-ipynb" title="Jupyter notebook: read-only in Ekara, import as .py to edit">ipynb</span>}
              {n?.kernel === "busy" && <span className="kdot-sm busy" title="running" />}
              {err > 0 && <span className="mini s-error" title={`${err} with errors`}>{err}</span>}
              {stale > 0 && <span className="mini s-stale" title={`${stale} stale`}>{stale}</span>}
            </button>
          );
        })}
        {!list.length && !adding && <div className="hint" style={{ padding: "6px 12px" }}>No notebooks. Create one with +, or import a .ipynb.</div>}
      </div>
    </section>
  );
}

/** FS-06: what is in .ekara/scratch, with keep / move into project / delete. */
function Scratch() {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const openDrawer = useApp((s) => s.openDrawer);
  const filesCount = useApp((s) => s.files.length);
  const [items, setItems] = useState<ScratchFile[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [moving, setMoving] = useState<ScratchFile | null>(null);
  const [dst, setDst] = useState("");
  const load = () => call("files.scratch").then((r) => { setItems(r); setErr(null); }, (e) => setErr(errorText(e)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [filesCount]);
  if (err) return <div className="empty"><span>{err}</span></div>;
  if (!items) return <div className="empty">Loading…</div>;
  const total = items.reduce((a, b) => a + (b.size ?? 0), 0);
  return (
    <div className="scratch" data-testid="scratch-list">
      <div className="hint scratch-intro">Temp files from cells and the agent land in <code>.ekara/scratch/</code> (kernels get <code>TMPDIR</code> there). {items.length ? `${items.length} files · ${formatBytes(total)}.` : ""} Keep them, move them into the project, or delete them to trash. Nothing is deleted silently.</div>
      {items.length === 0 && <div className="empty"><Icon name="folder" size={20} /><strong>Scratch is empty</strong></div>}
      {items.map((f) => {
        const name = f.path.split("/").pop() ?? f.path;
        return (
          <div key={f.path} className="file-row">
            <div className="file-line">
              <span className="file-op" aria-hidden>·</span>
              <button type="button" className="file-name" title={f.abs_path} onClick={() => openDrawer({ kind: "file", path: f.path, abs_path: f.abs_path })}>
                <PathLabel path={f.path.replace(/^\.ekara\/scratch\//, "")} />
              </button>
              <MenuButton className="icon-btn sm file-more" title="Scratch file actions" align="right" label={`Actions for ${f.path}`} items={[
                { label: "Preview", icon: "eye", onSelect: () => openDrawer({ kind: "file", path: f.path, abs_path: f.abs_path }) },
                { label: "Copy absolute path", icon: "copy", onSelect: () => void copyText(f.abs_path).then(() => toast("Path copied", "ok")) },
                { label: "Move into project…", icon: "move", onSelect: () => { setMoving(f); setDst(name); } },
                { separator: true, label: "" },
                { label: "Delete to trash", icon: "trash", danger: true, onSelect: () => void call("files.delete", { path: f.path }).then(() => { toast(`Moved ${name} to .ekara/trash`, "ok"); void load(); }, (e) => toast(`Delete failed: ${errorText(e)}`, "error")) },
              ]}><Icon name="more" size={13} /></MenuButton>
            </div>
            <div className="file-meta"><span>session {f.session}</span><span className="num">{formatBytes(f.size)}</span>{typeof f.mtime === "string" && <span>{relativeTime(f.mtime)}</span>}</div>
          </div>
        );
      })}
      {moving && (
        <Dialog title="Move into the project" onClose={() => setMoving(null)}
          footer={<><button type="button" className="btn" onClick={() => setMoving(null)}>Cancel</button>
            <button type="button" className="btn primary" disabled={!dst.trim()} onClick={() => void call("files.move", { src: moving.path, dst: dst.trim() }).then(() => { toast(`Moved to ${dst}`, "ok"); setMoving(null); void load(); }, (e) => toast(`Move failed: ${errorText(e)}`, "error"))}>Move</button></>}>
          <label className="field">Destination, relative to the project
            <input className="input mono" value={dst} onChange={(e) => setDst(e.target.value)} autoFocus />
          </label>
          <span className="hint">From <code>{moving.path}</code>.</span>
        </Dialog>
      )}
    </div>
  );
}

const OP: Record<FileEvent["op"], { sym: string; label: string; cls: string }> = {
  create: { sym: "+", label: "created", cls: "op-create" },
  modify: { sym: "~", label: "modified", cls: "op-modify" },
  move: { sym: "→", label: "moved here", cls: "op-move" },
  delete: { sym: "−", label: "deleted", cls: "op-delete" },
  restore: { sym: "↺", label: "restored", cls: "op-restore" },
};

type GroupBy = "folder" | "cell" | "time";
type ActorFilter = "all" | "user" | "agent" | "cells" | "external";

/**
 * Middle ellipsis: the start of a long path gives way first, so the end that tells files apart (last
 * folders and the filename) stays visible. The full path is on hover (MLE-r1-07).
 */
export function PathLabel({ path, strike }: { path: string; strike?: boolean }) {
  const TAIL = 26;
  const head = path.length > TAIL + 4 ? path.slice(0, path.length - TAIL) : "";
  const tail = head ? path.slice(path.length - TAIL) : path;
  return (
    <span className={`path-label${strike ? " strike" : ""}`} title={path}>
      {head && <span className="path-head">{head}</span>}
      <span className="path-tail">{tail}</span>
    </span>
  );
}

function FileRow({ e, selected, onSelect, showDir }: { e: FileEntry; selected: boolean; onSelect: (v: boolean) => void; showDir: boolean }) {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const openDrawer = useApp((s) => s.openDrawer);
  const [diff, setDiff] = useState(false);
  const [moving, setMoving] = useState(false);
  const [dst, setDst] = useState(e.path);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const gone = e.op === "delete" || !!e.movedTo;
  // A file created and then rewritten reads as created, with its write count (CV-r1-04).
  const shownOp = e.op === "modify" && e.firstOp === "create" ? "create" : e.op;
  const op = e.movedTo ? { sym: "→", label: `moved to ${e.movedTo}`, cls: "op-move" } : OP[shownOp];
  const items = (): MenuItem[] => [
    { label: "Preview", icon: "eye", disabled: gone, onSelect: () => openDrawer({ kind: "file", path: e.path, abs_path: e.abs_path }) },
    { label: "Open in new tab", icon: "external", disabled: gone, onSelect: () => window.open(rawUrl(e.path), "_blank", "noopener") },
    { label: "Copy absolute path", icon: "copy", onSelect: () => void copyText(e.abs_path).then(() => toast("Path copied", "ok")) },
    { label: "Move or rename…", icon: "move", disabled: gone, onSelect: () => { setDst(e.path); setMoving(true); } },
    ...(e.diff ? [{ label: diff ? "Hide diff" : "Show diff", icon: "code" as const, onSelect: () => setDiff(!diff) }] : []),
    { separator: true, label: "" },
    e.op === "delete"
      ? { label: "Restore from trash", icon: "undo", onSelect: () => void call("files.restore", { file_event_id: e.file_event_id }).then(() => toast(`Restored ${e.path}`, "ok"), (err) => toast(`Restore failed: ${errorText(err)}`, "error")) }
      : { label: "Delete to trash", icon: "trash", danger: true, disabled: !!e.movedTo, onSelect: () => setConfirmDelete(true) },
  ];
  const name = showDir ? e.path : e.path.split("/").pop() ?? e.path;
  return (
    <div className={`file-row ${op.cls}${gone ? " gone" : ""}${selected ? " selected" : ""}`} data-testid="file-row" data-path={e.path}>
      <div className="file-line">
        <input type="checkbox" className="file-check" checked={selected} disabled={gone} onChange={(ev) => onSelect(ev.target.checked)} aria-label={`Select ${e.path}`} />
        <span className="file-op" title={op.label} aria-label={op.label}>{op.sym}</span>
        <button type="button" className="file-name" disabled={gone} onClick={() => openDrawer({ kind: "file", path: e.path, abs_path: e.abs_path })} title={`${e.abs_path}\n${op.label} ${relativeTime(e.ts)} by ${actorTitle(e.actor)}`}>
          <PathLabel path={name} strike={gone} />
        </button>
        {e.diff && <button type="button" className="icon-btn sm" title="Show diff" aria-label="Show diff" aria-pressed={diff} onClick={() => setDiff(!diff)}><Icon name="code" size={12} /></button>}
        <MenuButton items={items} className="icon-btn sm file-more" title="File actions" align="right" label={`Actions for ${e.path}`}><Icon name="more" size={13} /></MenuButton>
      </div>
      <div className="file-meta">
        <Avatar actor={e.actor} />
        <span title={e.first_ts && e.first_ts !== e.ts ? `first seen ${formatDateTime(e.first_ts)}` : undefined}>{e.movedTo ? "moved away" : op.label}</span>
        {e.size !== undefined && !gone && <span className="num">{formatBytes(e.size)}</span>}
        <span title={formatDateTime(e.ts)}>{relativeTime(e.ts)}</span>
        {e.overlap && e.overlap.length > 1 && <span className="overlap" title={`Written while ${e.overlap.length} runs overlapped (${e.overlap.join(", ")}); attribution may be ambiguous`}>⚑ ambiguous</span>}
      </div>
      {diff && e.diff && (
        <div className="diff file-diff">
          {parseUnified(e.diff).map((l, i) => (
            <div key={i} className={`diff-line ${l.op === "+" ? "add" : l.op === "-" ? "del" : l.op === "@" ? "hunk" : ""}`}><span className="sign">{l.op === "@" ? "" : l.op}</span><span>{l.text || " "}</span></div>
          ))}
        </div>
      )}
      {moving && (
        <Dialog title="Move or rename" onClose={() => setMoving(false)}
          footer={<><button type="button" className="btn" onClick={() => setMoving(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={!dst.trim() || dst === e.path || !!movePathProblem(dst)} onClick={() => void call("files.move", { src: e.path, dst: dst.trim() }).then(() => { toast(`Moved to ${dst}`, "ok"); setMoving(false); }, (err) => toast(`Move failed: ${errorText(err)}`, "error"))}>Move</button></>}>
          <label className="field">New path, relative to the project
            <input className="input mono" value={dst} onChange={(ev) => setDst(ev.target.value)} autoFocus aria-invalid={!!movePathProblem(dst)} aria-describedby="move-hint" onKeyDown={(ev) => { if (ev.key === "Enter" && dst.trim() && dst !== e.path && !movePathProblem(dst)) (ev.currentTarget.closest(".dialog")?.querySelector(".btn.primary") as HTMLButtonElement | null)?.click(); }} />
          </label>
          {movePathProblem(dst)
            ? <span className="hint field-error" id="move-hint" role="alert">{movePathProblem(dst)}</span>
            : <span className="hint" id="move-hint">From <code>{e.path}</code>. Paths outside the project are refused.</span>}
        </Dialog>
      )}
      {confirmDelete && (
        <Dialog title="Delete to trash?" onClose={() => setConfirmDelete(false)}
          footer={<><button type="button" className="btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => void call("files.delete", { path: e.path }).then(() => { toast(`Moved ${e.path} to .ekara/trash`, "ok"); setConfirmDelete(false); }, (err) => toast(`Delete failed: ${errorText(err)}`, "error"))}>Move to trash</button></>}>
          <span><code>{e.path}</code> moves to <code>.ekara/trash</code>. Ekara never deletes permanently; you can restore it from this list.</span>
        </Dialog>
      )}
    </div>
  );
}

const FOLD_AT = 8;

export function Files() {
  const index = useApp((s) => s.fileIndex);
  const runs = useApp((s) => s.runs);
  const nbs = useApp((s) => s.notebooks);
  const turns = useApp((s) => s.turns);
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const [groupBy, setGroupBy] = useState<GroupBy>(() => (localStorage.getItem("ekara.files.groupBy") as GroupBy) || "folder");
  const [actor, setActor] = useState<ActorFilter>("all");
  const [hideScratch, setHideScratch] = useState(() => localStorage.getItem("ekara.files.hideScratch") !== "0");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"activity" | "scratch">("activity");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState<{ paths: string[]; title: string } | null>(null);
  useEffect(() => { localStorage.setItem("ekara.files.groupBy", groupBy); }, [groupBy]);
  useEffect(() => { localStorage.setItem("ekara.files.hideScratch", hideScratch ? "1" : "0"); }, [hideScratch]);
  // DA-r5 minor 4: sizes as they are now. Ekara's own notebook saves are not file events, so the index is
  // fetched again (with current_size, v0.7.1) when the Files view opens and, debounced, after notebook saves.
  const revs = useApp((s) => Object.values(s.notebooks).reduce((a, n) => a + n.revision, 0));
  useEffect(() => {
    const t = setTimeout(() => void call("files.list", { limit: 5000, collapse: true })
      .then((list) => useApp.setState((s) => ({ fileIndex: mergeFileIndex(buildFileIndex(list), s.fileIndex) })), () => {}), revs ? 1500 : 0);
    return () => clearTimeout(t);
  }, [call, revs]);
  const all = useMemo(() => Object.values(index).sort((a, b) => b.ts.localeCompare(a.ts)), [index]);
  const isScratch = (p: string) => p.startsWith(".ekara/scratch/");
  const entries = all.filter((e) => {
    if (hideScratch && isScratch(e.path)) return false;
    if (q && !e.path.toLowerCase().includes(q.toLowerCase())) return false;
    if (actor === "all") return true;
    if (actor === "cells") return !!e.run_id;
    return e.actor.kind === actor;
  });
  const cellOfRun = (run_id: string) => {
    const r = runs.find((x) => x.run_id === run_id);
    if (!r) return null;
    for (const n of Object.values(nbs)) { const i = n.cells.findIndex((c) => c.id === r.cell_id); if (i >= 0) return { id: r.cell_id, label: `${n.path} · cell ${i + 1} (${r.cell_id})` }; }
    return { id: r.cell_id, label: `cell ${r.cell_id}` };
  };
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; title: string; sub: string; entries: FileEntry[]; folder?: string }>();
    for (const e of entries) {
      let key: string, title: string, sub = "", folder: string | undefined;
      if (groupBy === "folder") {
        folder = e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : "";
        key = `f:${folder}`; title = folder ? folder + "/" : "project root";
      } else if (groupBy === "time") {
        key = "all"; title = "";
      } else if (e.run_id) {
        const c = cellOfRun(e.run_id);
        key = `c:${c?.id ?? e.run_id}`; title = c ? c.label : `run ${shortId(e.run_id, 10)}`; sub = "cell runs";
      } else if (e.turn_id) {
        key = `t:${e.turn_id}`; const msg = turns[e.turn_id]?.message;
        title = msg ? `agent: “${msg.slice(0, 32)}${msg.length > 32 ? "…" : ""}”` : `agent turn ${shortId(e.turn_id, 10)}`;
      } else {
        key = `a:${e.actor.kind}`;
        title = e.actor.kind === "user" ? "You, in Ekara" : e.actor.kind === "external" ? "Outside Ekara" : "Agent";
        sub = e.actor.kind === "external" ? "editor, git, other programs" : "";
      }
      const g = m.get(key) ?? { key, title, sub, entries: [], folder };
      g.entries.push(e);
      m.set(key, g);
    }
    return [...m.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, groupBy, runs, nbs, turns]);
  const live = (es: FileEntry[]) => es.filter((e) => e.op !== "delete" && !e.movedTo);
  const toggle = (p: string, v: boolean) => setSel((cur) => { const n = new Set(cur); if (v) n.add(p); else n.delete(p); return n; });
  const deletePaths = async (paths: string[]) => {
    let ok = 0;
    for (const p of paths) {
      try { await call("files.delete", { path: p }); ok++; } catch (e) { toast(`Could not delete ${p}: ${errorText(e)}`, "error"); }
    }
    if (ok) toast(`Moved ${ok} file${ok === 1 ? "" : "s"} to .ekara/trash`, "ok");
    setSel(new Set());
  };
  // Count files that exist, not events or removed paths (MLE-r2-05, CV-r2-03).
  const fileCount = all.filter((e) => !(hideScratch && isScratch(e.path)) && e.op !== "delete" && !e.movedTo).length;
  const scratchCount = all.filter((e) => isScratch(e.path) && e.op !== "delete").length;
  return (
    <section className="files" aria-label="Files">
      <div className="panel-head">
        <div className="seg seg-sm" role="tablist" aria-label="Files view">
          <button type="button" role="tab" aria-selected={view === "activity"} className={`seg-btn${view === "activity" ? " on" : ""}`} onClick={() => setView("activity")}>Files <span className="count">{fileCount}</span></button>
          <button type="button" role="tab" aria-selected={view === "scratch"} className={`seg-btn${view === "scratch" ? " on" : ""}`} onClick={() => setView("scratch")} data-testid="scratch-tab">Scratch{scratchCount ? <span className="count"> {scratchCount}</span> : null}</button>
        </div>
        <span style={{ flex: 1 }} />
        {view === "activity" && (
          <Select className="sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group files by" data-testid="files-group">
            <option value="folder">by folder</option>
            <option value="cell">by cell / turn</option>
            <option value="time">by time</option>
          </Select>
        )}
      </div>
      {view === "scratch" ? <div className="panel-body"><Scratch /></div> : <>
        <div className="files-filters" hidden={all.length === 0 && !q}>
          <div className="chips" role="radiogroup" aria-label="Filter by who wrote it">
            {(["all", "agent", "cells", "user", "external"] as ActorFilter[]).map((a) => (
              <button key={a} type="button" role="radio" aria-checked={actor === a} className={`chip${actor === a ? " on" : ""}`} onClick={() => setActor(a)}>{a === "user" ? "you" : a === "external" ? "ext" : a}</button>
            ))}
          </div>
          <div className="files-row2">
            <input className="input sm files-search" placeholder="Filter paths" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter paths" />
            <label className="mini-check" title="Temp files from kernels and the agent; the Scratch tab lists them"><input type="checkbox" checked={hideScratch} onChange={(e) => setHideScratch(e.target.checked)} data-testid="hide-scratch" />hide scratch</label>
          </div>
        </div>
        {sel.size > 0 && (
          <div className="sel-bar" data-testid="selection-bar">
            <b>{sel.size} selected</b>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn sm danger" onClick={() => setConfirm({ paths: [...sel], title: `Delete ${sel.size} file${sel.size === 1 ? "" : "s"} to trash?` })} data-testid="delete-selected"><Icon name="trash" size={12} /> Delete</button>
            <button type="button" className="btn ghost sm" onClick={() => setSel(new Set())}>Clear</button>
          </div>
        )}
        <div className="panel-body files-body" data-testid="files-panel">
          {groups.length === 0 && (
            <div className="empty"><Icon name="folder" size={22} /><strong>No files{actor !== "all" || q ? " for this filter" : " yet"}</strong><span>Every file a cell, the agent or another program writes in the project shows up here, with who wrote it.</span></div>
          )}
          {groups.map((g) => {
            const isFolded = folded[g.key] ?? false;
            const many = g.entries.length > FOLD_AT && !expanded[g.key];
            const shown = many ? g.entries.slice(0, 5) : g.entries;
            const liveEs = live(g.entries);
            const bytes = liveEs.reduce((a, e) => a + (e.size ?? 0), 0);
            const allSel = liveEs.length > 0 && liveEs.every((e) => sel.has(e.path));
            return (
              <div key={g.key} className="file-group" data-testid="file-group">
                {g.title && (
                  <div className="file-group-head">
                    <input type="checkbox" className="file-check" checked={allSel} disabled={!liveEs.length} aria-label={`Select all in ${g.title}`}
                      onChange={(e) => setSel((cur) => { const n = new Set(cur); for (const x of liveEs) if (e.target.checked) n.add(x.path); else n.delete(x.path); return n; })} />
                    <button type="button" className="fg-toggle" aria-expanded={!isFolded} onClick={() => setFolded({ ...folded, [g.key]: !isFolded })}>
                      <Icon name={isFolded ? "chevronRight" : "chevronDown"} size={11} />
                      <span className="fg-title" title={g.title}>{g.title}</span>
                    </button>
                    <span className="fg-count" data-testid="group-count" title={g.entries.length > liveEs.length ? `${g.entries.length - liveEs.length} deleted or moved away` : undefined}>
                      {liveEs.length} file{liveEs.length === 1 ? "" : "s"}{bytes ? ` · ${formatBytes(bytes)}` : ""}{g.entries.length > liveEs.length ? ` · ${g.entries.length - liveEs.length} removed` : ""}
                    </span>
                    {groupBy === "folder" && liveEs.length > 0 && (
                      <MenuButton className="icon-btn sm" title="Folder actions" label={`Actions for ${g.title}`} align="right" items={[
                        { label: `Select all ${liveEs.length}`, icon: "check", onSelect: () => setSel((cur) => new Set([...cur, ...liveEs.map((x) => x.path)])) },
                        { label: "Copy folder path", icon: "copy", onSelect: () => void copyText(g.folder ?? "").then(() => toast("Path copied", "ok")) },
                        { separator: true, label: "" },
                        { label: `Delete folder to trash (${liveEs.length} files)`, icon: "trash", danger: true, onSelect: () => setConfirm({ paths: liveEs.map((x) => x.path), title: `Delete ${g.title} to trash?` }) },
                      ]}><Icon name="more" size={13} /></MenuButton>
                    )}
                  </div>
                )}
                {!isFolded && shown.map((e) => <FileRow key={e.path} e={e} selected={sel.has(e.path)} onSelect={(v) => toggle(e.path, v)} showDir={groupBy !== "folder"} />)}
                {!isFolded && many && (
                  <button type="button" className="btn ghost sm fg-more" onClick={() => setExpanded({ ...expanded, [g.key]: true })}>Show {g.entries.length - 5} more</button>
                )}
              </div>
            );
          })}
        </div>
      </>}
      {confirm && (
        <Dialog title={confirm.title} onClose={() => setConfirm(null)}
          footer={<><button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button>
            <button type="button" className="btn primary" data-testid="confirm-delete" onClick={() => { const p = confirm.paths; setConfirm(null); void deletePaths(p); }}>Move {confirm.paths.length} to trash</button></>}>
          <span>{confirm.paths.length} file{confirm.paths.length === 1 ? "" : "s"} move to <code>.ekara/trash</code>; nothing is deleted permanently and each can be restored from this list.</span>
          <ul className="confirm-list mono">{confirm.paths.slice(0, 8).map((p) => <li key={p}>{p}</li>)}{confirm.paths.length > 8 && <li>… and {confirm.paths.length - 8} more</li>}</ul>
        </Dialog>
      )}
    </section>
  );
}

export function LeftColumn() {
  return (
    <div className="left">
      <Notebooks />
      <Files />
    </div>
  );
}
