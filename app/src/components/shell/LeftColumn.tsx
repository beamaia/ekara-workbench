import { useEffect, useMemo, useState } from "react";
import { useApp } from "../../store/app";
import type { FileEvent, ScratchFile } from "../../rpc/types";
import { errorText } from "../../store/app";
import { Icon } from "../common/Icon";
import { Avatar, Dialog, MenuButton, copyText, type MenuItem } from "../common/bits";
import { formatBytes, relativeTime, shortId, actorTitle } from "../../lib/format";
import { parseUnified } from "../../lib/diff";

function Notebooks() {
  const list = useApp((s) => s.notebookList);
  const active = useApp((s) => s.activePath);
  const open = useApp((s) => s.openNotebook);
  const create = useApp((s) => s.createNotebook);
  const nbs = useApp((s) => s.notebooks);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  return (
    <section className="nb-list" aria-label="Notebooks">
      <div className="panel-head">
        <span className="panel-title">Notebooks</span>
        <span className="panel-sub">{list.length}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="icon-btn sm" title="New notebook" aria-label="New notebook" data-testid="new-notebook" onClick={() => setAdding(true)}><Icon name="plus" size={14} /></button>
      </div>
      <div className="nb-items">
        {adding && (
          <form className="nb-new" onSubmit={(e) => { e.preventDefault(); void create(name).then(() => { setAdding(false); setName(""); }); }}>
            <input className="input sm" autoFocus placeholder="analysis.py" value={name} onChange={(e) => setName(e.target.value)} aria-label="New notebook path" data-testid="new-notebook-input"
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
              {n?.kernel === "busy" && <span className="kdot-sm busy" title="running" />}
              {err > 0 && <span className="mini s-error" title={`${err} with errors`}>{err}</span>}
              {stale > 0 && <span className="mini s-stale" title={`${stale} stale`}>{stale}</span>}
            </button>
          );
        })}
        {!list.length && !adding && <div className="hint" style={{ padding: "6px 12px" }}>No notebooks. Create one with +.</div>}
      </div>
    </section>
  );
}

const OP: Record<FileEvent["op"], { sym: string; label: string; cls: string }> = {
  create: { sym: "+", label: "created", cls: "op-create" },
  modify: { sym: "~", label: "modified", cls: "op-modify" },
  move: { sym: "→", label: "moved", cls: "op-move" },
  delete: { sym: "−", label: "deleted", cls: "op-delete" },
  restore: { sym: "↺", label: "restored", cls: "op-restore" },
};

type GroupBy = "turn" | "folder" | "time";
type ActorFilter = "all" | "user" | "agent" | "cells" | "external";

function FileRow({ e, deletedRestorable }: { e: FileEvent; deletedRestorable: boolean }) {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const openDrawer = useApp((s) => s.openDrawer);
  const [diff, setDiff] = useState(false);
  const [moving, setMoving] = useState(false);
  const [dst, setDst] = useState(e.path);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const op = OP[e.op];
  const name = e.path.split("/").pop() ?? e.path;
  const dir = e.path.slice(0, e.path.length - name.length);
  const gone = e.op === "delete";
  const items = (): MenuItem[] => [
    { label: "Preview", icon: "eye", disabled: gone, onSelect: () => openDrawer({ kind: "file", path: e.path, abs_path: e.abs_path }) },
    { label: "Copy absolute path", icon: "copy", onSelect: () => void copyText(e.abs_path).then(() => toast("Path copied", "ok")) },
    { label: "Move or rename…", icon: "move", disabled: gone, onSelect: () => { setDst(e.path); setMoving(true); } },
    ...(e.diff ? [{ label: diff ? "Hide diff" : "Show diff", icon: "code" as const, onSelect: () => setDiff(!diff) }] : []),
    { separator: true, label: "" },
    gone
      ? { label: "Restore from trash", icon: "undo", disabled: !deletedRestorable, onSelect: () => void call("files.restore", { file_event_id: e.file_event_id }).then(() => toast(`Restored ${e.path}`, "ok"), (err) => toast(`Restore failed: ${err.message}`, "error")) }
      : { label: "Delete to trash", icon: "trash", danger: true, onSelect: () => setConfirmDelete(true) },
  ];
  return (
    <div className={`file-row ${op.cls}${gone ? " gone" : ""}`} data-testid="file-row" data-path={e.path}>
      <div className="file-line">
        <span className="file-op" title={op.label} aria-label={op.label}>{op.sym}</span>
        <button type="button" className="file-name" disabled={gone} title={`${e.abs_path}\n${op.label} ${relativeTime(e.ts)} by ${actorTitle(e.actor)}`}
          onClick={() => openDrawer({ kind: "file", path: e.path, abs_path: e.abs_path })}>
          <span className="file-dir">{dir}</span><span className="file-base">{name}</span>
        </button>
        {e.diff && <button type="button" className="icon-btn sm" title="Show diff" aria-label="Show diff" aria-pressed={diff} onClick={() => setDiff(!diff)}><Icon name="code" size={12} /></button>}
        <MenuButton items={items} className="icon-btn sm file-more" title="File actions" align="right" label={`Actions for ${e.path}`}><Icon name="more" size={13} /></MenuButton>
      </div>
      <div className="file-meta">
        <Avatar actor={e.actor} />
        <span>{op.label}</span>
        {e.src && <span className="mono" title={e.src}>from {e.src.split("/").pop()}</span>}
        {e.size !== undefined && <span className="num">{formatBytes(e.size)}</span>}
        {e.overlap && e.overlap.length > 1 && <span className="overlap" title={`Written while ${e.overlap.length} runs overlapped: ${e.overlap.join(", ")}`}>⚑ {e.overlap.length} runs</span>}
        <span title={new Date(e.ts).toLocaleString()}>{relativeTime(e.ts)}</span>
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
            <button type="button" className="btn primary" disabled={!dst.trim() || dst === e.path} onClick={() => void call("files.move", { src: e.path, dst: dst.trim() }).then(() => { toast(`Moved to ${dst}`, "ok"); setMoving(false); }, (err) => toast(`Move failed: ${err.message}`, "error"))}>Move</button></>}>
          <label className="field">New path, relative to the project
            <input className="input mono" value={dst} onChange={(ev) => setDst(ev.target.value)} autoFocus onKeyDown={(ev) => { if (ev.key === "Enter" && dst.trim() && dst !== e.path) (ev.currentTarget.closest(".dialog")?.querySelector(".btn.primary") as HTMLButtonElement | null)?.click(); }} />
          </label>
          <span className="hint">From <code>{e.path}</code>. Paths outside the project are refused.</span>
        </Dialog>
      )}
      {confirmDelete && (
        <Dialog title="Delete to trash?" onClose={() => setConfirmDelete(false)}
          footer={<><button type="button" className="btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => void call("files.delete", { path: e.path }).then(() => { toast(`Moved ${e.path} to .ekara/trash`, "ok"); setConfirmDelete(false); }, (err) => toast(`Delete failed: ${err.message}`, "error"))}>Move to trash</button></>}>
          <span><code>{e.path}</code> moves to <code>.ekara/trash</code>. Ekara never deletes permanently; you can restore it from this list.</span>
        </Dialog>
      )}
    </div>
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
                <span className="file-dir">{f.path.slice(0, f.path.length - name.length).replace(/^\.ekara\/scratch\//, "")}</span><span className="file-base">{name}</span>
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

function Files() {
  const files = useApp((s) => s.files);
  const runs = useApp((s) => s.runs);
  const turns = useApp((s) => s.turns);
  const [groupBy, setGroupBy] = useState<GroupBy>("turn");
  const [actor, setActor] = useState<ActorFilter>("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"activity" | "scratch">("activity");
  const filtered = files.filter((e) => {
    if (q && !e.path.toLowerCase().includes(q.toLowerCase())) return false;
    if (actor === "all") return true;
    if (actor === "cells") return !!e.run_id;
    return e.actor.kind === actor;
  });
  // Restorable: a delete event whose path has not been restored since.
  const restorable = useMemo(() => {
    const ok = new Set<string>();
    const seen = new Set<string>();
    for (const e of files) {
      if (seen.has(e.path)) continue;
      seen.add(e.path);
      if (e.op === "delete") ok.add(e.file_event_id);
    }
    return ok;
  }, [files]);
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; title: string; sub: string; events: FileEvent[] }>();
    for (const e of filtered) {
      let key: string, title: string, sub: string;
      if (groupBy === "folder") {
        const dir = e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : ".";
        key = dir; title = dir + "/"; sub = "";
      } else if (groupBy === "time") {
        key = "all"; title = ""; sub = "";
      } else if (e.turn_id) {
        key = `t:${e.turn_id}`;
        const msg = turns[e.turn_id]?.message;
        title = msg ? `“${msg.slice(0, 36)}${msg.length > 36 ? "…" : ""}”` : `turn ${shortId(e.turn_id, 10)}`;
        sub = e.actor.kind === "agent" ? e.actor.model ?? "agent" : "turn";
      } else if (e.run_id) {
        key = `r:${e.run_id}`;
        const run = runs.find((r) => r.run_id === e.run_id);
        title = run ? `cell ${run.cell_id}` : `run ${shortId(e.run_id, 10)}`;
        sub = run ? `run ${relativeTime(run.started_at)}` : "cell run";
      } else {
        key = `a:${e.actor.kind}`;
        title = e.actor.kind === "user" ? "You, in Ekara" : e.actor.kind === "external" ? "Outside Ekara" : "Agent";
        sub = e.actor.kind === "external" ? "editor, git, other programs" : "";
      }
      const g = m.get(key) ?? { key, title, sub, events: [] };
      g.events.push(e);
      m.set(key, g);
    }
    return [...m.values()];
  }, [filtered, groupBy, runs, turns]);
  const counts = { agent: files.filter((f) => f.actor.kind === "agent").length, cells: files.filter((f) => f.run_id).length };
  return (
    <section className="files" aria-label="File activity">
      <div className="panel-head">
        <div className="seg seg-sm" role="tablist" aria-label="Files view">
          <button type="button" role="tab" aria-selected={view === "activity"} className={`seg-btn${view === "activity" ? " on" : ""}`} onClick={() => setView("activity")}>Activity <span className="count">{files.length}</span></button>
          <button type="button" role="tab" aria-selected={view === "scratch"} className={`seg-btn${view === "scratch" ? " on" : ""}`} onClick={() => setView("scratch")} data-testid="scratch-tab">Scratch</button>
        </div>
        <span style={{ flex: 1 }} />
        {view === "activity" && <select className="select sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group files by">
          <option value="turn">by turn / cell</option>
          <option value="folder">by folder</option>
          <option value="time">by time</option>
        </select>}
      </div>
      {view === "scratch" ? <div className="panel-body"><Scratch /></div> : <>
      <div className="files-filters">
        <div className="chips" role="radiogroup" aria-label="Filter by actor">
          {(["all", "agent", "cells", "user", "external"] as ActorFilter[]).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={actor === a} className={`chip${actor === a ? " on" : ""}`} onClick={() => setActor(a)}>
              {a === "user" ? "you" : a}{a === "agent" && counts.agent ? ` ${counts.agent}` : a === "cells" && counts.cells ? ` ${counts.cells}` : ""}
            </button>
          ))}
        </div>
        <input className="input sm files-search" placeholder="Filter paths" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter paths" />
      </div>
      <div className="panel-body files-body" data-testid="files-panel">
        {groups.length === 0 && (
          <div className="empty"><Icon name="folder" size={22} /><strong>No file activity{actor !== "all" || q ? " for this filter" : " yet"}</strong><span>Every file a cell, the agent or another program writes in the project shows up here, with who wrote it.</span></div>
        )}
        {groups.map((g) => (
          <div key={g.key} className="file-group">
            {g.title && (
              <div className="file-group-head">
                <span className="fg-title">{g.title}</span>
                {g.sub && <span className="fg-sub">{g.sub}</span>}
                <span className="fg-count">{g.events.length} file{g.events.length === 1 ? "" : "s"}</span>
              </div>
            )}
            {g.events.map((e) => <FileRow key={e.file_event_id} e={e} deletedRestorable={restorable.has(e.file_event_id)} />)}
          </div>
        ))}
      </div>
      </>}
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
