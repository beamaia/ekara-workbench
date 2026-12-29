import { useEffect, useRef, useState } from "react";
import { useApp, errorText, type Drawer } from "../../store/app";
import type { ColumnProfile, Output, RunSummary, TableData } from "../../rpc/types";
import { DrawerShell, Avatar, Dialog, copyText } from "../common/bits";
import { ZoomSurface, ZoomToolbar, type ViewerImage } from "../outputs/ImageViewer";
import { rawUrl } from "../../rpc/client";
import { Icon } from "../common/Icon";
import { OutputArea } from "../outputs/OutputArea";
import { TableGrid, fmtPct } from "../outputs/TableGrid";
import { CellEditor } from "../notebook/CellEditor";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { actorTitle, formatBytes, formatDuration, formatNumber } from "../../lib/format";
import { copyCitation } from "../../lib/citations";

const NOOP = { onChange() {}, onRun() {}, onRunAdvance() {}, onRunInsert() {}, onEscape() {}, onFocus() {} };

function RunDrawer({ run_id, onClose }: { run_id: string; onClose: () => void }) {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const select = useApp((s) => s.select);
  const notebooks = useApp((s) => s.notebooks);
  const [data, setData] = useState<{ run: RunSummary; code: string; source?: string; outputs: Output[] } | null>(null);
  const [showRan, setShowRan] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setErr(null);
    call("run.get", { run_id }).then(setData, (e) => setErr(errorText(e)));
  }, [run_id, call]);
  const nbPath = data && Object.values(notebooks).find((n) => n.cells.some((c) => c.id === data.run.cell_id))?.path;
  const currentSrc = nbPath ? notebooks[nbPath].cells.find((c) => c.id === data!.run.cell_id)?.source : undefined;
  const ranSrc = data ? data.source ?? data.code : "";
  const changed = data && currentSrc !== undefined && currentSrc !== ranSrc;
  const isSql = !!data && (nbPath ? notebooks[nbPath].cells.find((c) => c.id === data.run.cell_id)?.kind === "sql" : /^\s*(select|with)\b/i.test(ranSrc));
  return (
    <DrawerShell title={<>Run <span className="mono">{run_id}</span></>} subtitle="The exact code and outputs behind a citation. Outputs are stored per run, so this stays valid after the cell is edited." onClose={onClose}
      actions={<button type="button" className="btn sm" onClick={() => void copyText(copyCitation(run_id)).then(() => toast("Citation copied", "ok"))}><Icon name="link" size={12} /> Copy citation</button>}>
      {err && <div className="empty"><Icon name="alert" size={22} /><strong>Could not load this run</strong><span>{err}</span><span className="hint">A citation to a run that doesn't exist is shown in amber.</span></div>}
      {!data && !err && <div className="empty">Loading…</div>}
      {data && (
        <>
          <section className="drawer-section" data-testid="run-drawer">
            <dl className="kv">
              {data.run.kind && data.run.kind !== "cell" && <><dt>Kind</dt><dd>{data.run.kind}</dd></>}
              <dt>Status</dt><dd><span className={`pill ${data.run.status === "ok" ? "s-ok" : "s-error"}`}><span className="dot" />{data.run.status}{data.run.error_name ? ` · ${data.run.error_name}` : ""}</span></dd>
              <dt>Cell</dt><dd><span className="mono">{data.run.cell_id}</span>{nbPath && <> in <span className="mono">{nbPath}</span> <button type="button" className="link-btn" onClick={() => { void useApp.getState().openNotebook(nbPath).then(() => { select(data.run.cell_id); onClose(); setTimeout(() => document.querySelector(`[data-cell-id="${data.run.cell_id}"]`)?.scrollIntoView({ block: "center" }), 50); }); }}>go to cell</button></>}</dd>
              <dt>Ran by</dt><dd style={{ display: "flex", alignItems: "center", gap: 6 }}><Avatar actor={data.run.actor} /> {actorTitle(data.run.actor)}</dd>
              <dt>Started</dt><dd>{new Date(data.run.started_at).toLocaleString()}</dd>
              <dt>Duration</dt><dd>{formatDuration(data.run.duration_s)}</dd>
            </dl>
          </section>
          <section className="drawer-section">
            <h3>{data.run.kind === "profile" ? "Profiled cell" : "Source"} {changed && <span className="pill s-stale" title="The cell's current source differs from the source that ran">cell edited since</span>}</h3>
            <div className="drawer-code"><CellEditor source={ranSrc} kind={isSql ? "sql" : "python"} readOnly handlers={NOOP} /></div>
            {data.source !== undefined && data.source !== data.code && (
              <>
                <button type="button" className="btn ghost sm" style={{ marginTop: 6 }} aria-expanded={showRan} onClick={() => setShowRan(!showRan)}>
                  <Icon name={showRan ? "chevronDown" : "chevronRight"} size={12} /> Code that actually ran
                </button>
                {showRan && <div className="drawer-code"><CellEditor source={data.code} kind="python" readOnly handlers={NOOP} /></div>}
              </>
            )}
          </section>
          <section className="drawer-section">
            <h3>Outputs</h3>
            {data.outputs.length ? <OutputArea outputs={data.outputs} ctx={{}} /> : <span className="hint">No outputs.</span>}
          </section>
        </>
      )}
    </DrawerShell>
  );
}

function Histogram({ p }: { p: ColumnProfile }) {
  if (p.histogram) {
    const { counts, bins } = p.histogram;
    const max = Math.max(...counts, 1);
    return (
      <div>
        <svg viewBox={`0 0 ${counts.length * 12} 80`} className="hist" preserveAspectRatio="none" role="img" aria-label={`Histogram of ${p.name}`}>
          {counts.map((c, i) => <rect key={i} x={i * 12 + 1} y={80 - (c / max) * 78} width={10} height={(c / max) * 78}><title>{`${formatNumber(bins[i])} – ${formatNumber(bins[i + 1])}: ${c}`}</title></rect>)}
        </svg>
        <div className="hist-axis num"><span>{formatNumber(bins[0])}</span><span>{formatNumber(bins[bins.length - 1])}</span></div>
      </div>
    );
  }
  if (p.top?.length) {
    const max = Math.max(...p.top.map(([, n]) => n), 1);
    return (
      <div className="top-values">
        {p.top.map(([v, n]) => (
          <div key={String(v)} className="tv-row">
            <span className="tv-label mono" title={String(v)}>{v === null ? "null" : String(v)}</span>
            <span className="tv-bar"><span style={{ width: `${(n / max) * 100}%` }} /></span>
            <span className="tv-n num">{n.toLocaleString()}</span>
          </div>
        ))}
      </div>
    );
  }
  return <span className="hint">No distribution available.</span>;
}

function ProfileDrawer({ d, onClose }: { d: Extract<Drawer, { kind: "profile" }>; onClose: () => void }) {
  const call = useApp((s) => s.call);
  const [p, setP] = useState<ColumnProfile>(d.profile);
  const [sample, setSample] = useState(d.sample);
  useEffect(() => {
    if (!d.source) return;
    call("data.profile", { ...d.source, column: d.column }).then((r) => {
      if (r.columns[0]) setP(r.columns[0]);
      setSample(r.source === "output_sample" ? { rows: r.sample_rows ?? r.rows ?? 0, total: r.total_rows } : undefined);
    }, () => {});
  }, [d, call]);
  return (
    <DrawerShell title={<>Column <span className="mono">{d.column}</span></>} subtitle={`${d.tableName ? `${d.tableName} · ` : ""}${p.dtype}${d.source ? ` · cell ${d.source.cell_id}` : " · computed from the rows shown"}`} onClose={onClose}>
      {sample && (
        <div className="trunc-banner" role="note" data-testid="profile-sample">
          <Icon name="alert" size={13} />
          <span><b>Sample of {sample.rows.toLocaleString()} rows{sample.total ? ` (of ${sample.total.toLocaleString()})` : ""}.</b> The kernel doesn't have this frame right now, so these figures describe the stored sample, not the full frame. Re-run the cell for full-frame stats.</span>
        </div>
      )}
      <section className="drawer-section" data-testid="profile-drawer">
        <dl className="kv">
          <dt>Type</dt><dd className="mono">{p.dtype}</dd>
          <dt>Nulls</dt><dd>{p.nulls.toLocaleString()} ({fmtPct(p.null_pct)})</dd>
          <dt>Distinct</dt><dd>{p.distinct === null || p.distinct === undefined ? "—" : p.distinct.toLocaleString()}</dd>
          {p.min !== undefined && <><dt>Min</dt><dd>{formatNumber(p.min)}</dd></>}
          {p.max !== undefined && <><dt>Max</dt><dd>{formatNumber(p.max)}</dd></>}
          {p.mean !== undefined && <><dt>Mean</dt><dd>{formatNumber(p.mean)}</dd></>}
          {p.std !== undefined && <><dt>Std</dt><dd>{formatNumber(p.std)}</dd></>}
        </dl>
      </section>
      <section className="drawer-section">
        <h3>{p.histogram ? "Distribution" : "Top values"}</h3>
        <Histogram p={p} />
      </section>
    </DrawerShell>
  );
}

function FileDrawer({ path, abs, onClose }: { path: string; abs?: string; onClose: () => void }) {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const openDrawer = useApp((s) => s.openDrawer);
  const [r, setR] = useState<{ kind: string; text?: string; data_url?: string; table?: TableData; size: number; abs_path?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState({ w: 0, h: 0, zoom: 1 });
  const [moving, setMoving] = useState(false);
  const [dst, setDst] = useState(path);
  const [deleting, setDeleting] = useState(false);
  const surfaceBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    call("files.preview", { path }).then(setR, (e) => setErr(errorText(e)));
  }, [path, call]);
  const absPath = abs ?? r?.abs_path ?? path;
  const img: ViewerImage | null = r?.kind === "image" && r.data_url ? { src: r.data_url, alt: path, bytes: r.size, path, filename: path.split("/").pop() } : null;
  return (
    <DrawerShell title={<span className="mono">{path}</span>} subtitle={absPath} onClose={onClose}
      actions={
        <div className="drawer-actions">
          <a className="btn sm" href={rawUrl(path)} target="_blank" rel="noopener" data-testid="open-raw" title="Open the file itself in a new browser tab"><Icon name="external" size={12} /> Open in new tab</a>
          <a className="btn sm" href={rawUrl(path)} download={path.split("/").pop()} data-testid="download-raw"><Icon name="download" size={12} /> Download</a>
          <button type="button" className="btn sm" onClick={() => void copyText(absPath).then(() => toast("Path copied", "ok"))}><Icon name="copy" size={12} /> Copy path</button>
          <button type="button" className="btn sm" onClick={() => { setDst(path); setMoving(true); }}><Icon name="move" size={12} /> Move</button>
          <button type="button" className="btn sm danger" onClick={() => setDeleting(true)}><Icon name="trash" size={12} /> Delete</button>
        </div>
      }>
      <div data-testid="file-preview" className="file-preview">
        {err && <div className="empty"><Icon name="alert" size={22} /><strong>No preview</strong><span>{err}</span></div>}
        {!r && !err && <div className="empty">Loading…</div>}
        {r && <div className="hint" style={{ marginBottom: 8 }}>{r.kind} · {formatBytes(r.size)}</div>}
        {r?.kind === "text" && <pre className="code-block" style={{ maxHeight: "none" }}>{r.text}</pre>}
        {img && (
          <div className="preview-viewer" ref={surfaceBox}>
            <ZoomToolbar surface={() => surfaceBox.current?.querySelector<HTMLElement>(".zoom-surface") ?? null} info={info} img={img} />
            <ZoomSurface img={img} onInfo={setInfo} height="min(70vh, 640px)" />
            <span className="hint">Scroll to zoom · drag to pan · double-click toggles fit / 100%</span>
          </div>
        )}
        {r?.kind === "table" && r.table && <TableGrid table={r.table} maxHeight={520} />}
        {r?.kind === "binary" && (
          <div className="empty"><Icon name="file" size={22} /><strong>Binary file · {formatBytes(r.size)}</strong>
            <span>Ekara can't preview this type. Use <b>Download</b> or <b>Open in new tab</b> above, or copy the absolute path. "Reveal in file manager" comes with the desktop app.</span>
          </div>
        )}
      </div>
      {moving && (
        <Dialog title="Move or rename" onClose={() => setMoving(false)}
          footer={<><button type="button" className="btn" onClick={() => setMoving(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={!dst.trim() || dst === path} onClick={() => void call("files.move", { src: path, dst: dst.trim() }).then(() => { toast(`Moved to ${dst}`, "ok"); setMoving(false); openDrawer({ kind: "file", path: dst.trim() }); }, (e) => toast(`Move failed: ${errorText(e)}`, "error"))}>Move</button></>}>
          <label className="field">New path, relative to the project<input className="input mono" value={dst} onChange={(e) => setDst(e.target.value)} autoFocus /></label>
        </Dialog>
      )}
      {deleting && (
        <Dialog title="Delete to trash?" onClose={() => setDeleting(false)}
          footer={<><button type="button" className="btn" onClick={() => setDeleting(false)}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => void call("files.delete", { path }).then(() => { toast(`Moved ${path} to .ekara/trash`, "ok"); setDeleting(false); onClose(); }, (e) => toast(`Delete failed: ${errorText(e)}`, "error"))}>Move to trash</button></>}>
          <span><code>{path}</code> moves to <code>.ekara/trash</code>. You can restore it from the files panel.</span>
        </Dialog>
      )}
    </DrawerShell>
  );
}

export function Drawers() {
  const d = useApp((s) => s.drawer);
  const openDrawer = useApp((s) => s.openDrawer);
  if (!d) return null;
  const close = () => openDrawer(null);
  return <ErrorBoundary key={JSON.stringify(d).slice(0, 200)} label="This panel"><DrawerFor d={d} close={close} /></ErrorBoundary>;
}

function DrawerFor({ d, close }: { d: Drawer; close: () => void }) {
  switch (d.kind) {
    case "run": return <RunDrawer run_id={d.run_id} onClose={close} />;
    case "profile": return <ProfileDrawer d={d} onClose={close} />;
    case "file": return <FileDrawer path={d.path} abs={d.abs_path} onClose={close} />;
    case "data": return <DrawerShell title={d.title} onClose={close}><TableGrid table={{ shape: [d.rows.length, d.columns.length], columns: d.columns, rows: d.rows, truncated: false }} maxHeight={600} /></DrawerShell>;
    case "code": return <DrawerShell title={d.title} onClose={close}><pre className="code-block" style={{ maxHeight: "none" }}>{d.code}</pre></DrawerShell>;
  }
}
