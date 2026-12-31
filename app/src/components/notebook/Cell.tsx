import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Cell as CellT, CellKind, CellState, Output, RunSummary } from "../../rpc/types";
import { useApp } from "../../store/app";
import { CellEditor } from "./CellEditor";
import { OutputArea } from "../outputs/OutputArea";
import { Avatar, MenuButton, StateBadge, copyText, useElapsed, type MenuItem } from "../common/bits";
import { Icon } from "../common/Icon";
import { renderMarkdown } from "../../lib/markdown";
import { bodyWithoutHeading, deriveSections } from "../../lib/sections";
import { copyCitation } from "../../lib/citations";
import { actorTitle, formatDuration, relativeTime } from "../../lib/format";

const KINDS: CellKind[] = ["python", "sql", "markdown"];

export interface CellProps {
  cell: CellT;
  index: number;
  count: number;
  path: string;
  state: CellState;
  outputs: Output[];
  lastRun?: RunSummary;
  startedAt?: number;
  selected: boolean;
  editing: boolean;
  warnings?: string[];
  /** MLE-rc-01: an .ipynb is read-only in Ekara */
  readOnly?: boolean;
  /** Spec 15 (NB-13): set on a heading cell, which then renders as a section header. */
  section?: SectionInfo;
}

export interface SectionInfo {
  title: string;
  level: 1 | 2 | 3;
  summary: string;
  /** DES-r3-05: the worst state and its count, shown when the column is narrow */
  short: string;
  tone: string;
  /** cells in the section besides the heading */
  inner: number;
  collapsed: boolean;
  canUp: boolean;
  canDown: boolean;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** SQL result name (as=) in the cell header (DA-r1-06). */
function SqlName({ cellId, value }: { cellId: string; value?: string }) {
  const setCellMeta = useApp((s) => s.setCellMeta);
  const [draft, setDraft] = useState(value ?? "");
  const [err, setErr] = useState(false);
  useEffect(() => setDraft(value ?? ""), [value]);
  const commit = async () => {
    const v = draft.trim();
    if (v === (value ?? "")) return;
    if (v && !IDENT.test(v)) { setErr(true); return; }
    setErr(false);
    if (!(await setCellMeta(cellId, { as: v || null }))) setDraft(value ?? "");
  };
  const reason = err ? (/^\d/.test(draft.trim()) ? "can't start with a digit" : "letters, digits and _ only") : null;
  return (
    <label className={`sql-name${err ? " invalid" : ""}`} title={reason ? `Not a valid name: ${reason}` : "Name of the result DataFrame, usable in later cells (as=)"}>
      <span>as</span>
      <input className="mono" value={draft} placeholder={`df_${cellId}`} spellCheck={false} aria-label="SQL result name" aria-invalid={err || undefined} data-testid="sql-name"
        onChange={(e) => { setDraft(e.target.value); setErr(!!e.target.value.trim() && !IDENT.test(e.target.value.trim())); }}
        onBlur={() => void commit()}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } if (e.key === "Escape") { setDraft(value ?? ""); setErr(false); (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }} />
      {reason && <span className="sql-name-err" role="alert" data-testid="sql-name-error">{reason}</span>}
    </label>
  );
}

/** "uses 'x', which is defined below in cell c7a8b9c (cell 5)" with the cell id as a link (DA-r1-03). */
function CellWarnings({ warnings }: { warnings: string[] }) {
  const select = useApp((s) => s.select);
  const go = (id: string) => {
    select(id);
    const el = document.querySelector<HTMLElement>(`[data-cell-id="${id}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.focus({ preventScroll: true });
  };
  return (
    <div className="cell-warn" role="note" data-testid="cell-warning">
      <Icon name="alert" size={12} />
      <div>
        {warnings.map((w, i) => {
          const parts = w.split(/(\bc[0-9a-z]{6,}\b)/);
          return <div key={i}>{parts.map((p, k) => (/^c[0-9a-z]{6,}$/.test(p) ? <button key={k} type="button" className="link-btn mono" onClick={() => go(p)}>{p}</button> : p))}</div>;
        })}
        <div className="hint">Run all goes top to bottom, so this cell runs before the name is set: it sees an old value, or fails with NameError after a restart. Move the defining cell above this one.</div>
      </div>
    </div>
  );
}

export const Cell = memo(function Cell({ cell, index, count, path, state, outputs, lastRun, startedAt, selected, editing, warnings, readOnly = false, section }: CellProps) {
  const select = useApp((s) => s.select);
  const editSource = useApp((s) => s.editSource);
  const runCells = useApp((s) => s.runCells);
  const insertCell = useApp((s) => s.insertCell);
  const deleteCell = useApp((s) => s.deleteCell);
  const moveCell = useApp((s) => s.moveCell);
  const setKind = useApp((s) => s.setKind);
  const openDrawer = useApp((s) => s.openDrawer);
  const toast = useApp((s) => s.toast);
  const setComposerDraft = useApp((s) => s.setComposerDraft);
  const ref = useRef<HTMLDivElement>(null);
  const elapsed = useElapsed(state === "running" ? startedAt ?? Date.now() : undefined);
  const isMd = cell.kind === "markdown";
  // MLE-rc-01: an .ipynb opens read-only; markdown stays rendered, code shows in a read-only editor.
  const showEditor = !isMd || (editing && !readOnly) || !cell.source.trim();
  // A section heading shows its title in the header bar; the rest of the cell is its body.
  const mdBody = section ? bodyWithoutHeading(cell.source) : cell.source;
  const mdHtml = useMemo(() => (isMd && !showEditor && mdBody.trim() ? renderMarkdown(mdBody) : ""), [isMd, showEditor, mdBody]);
  const toggleCollapse = useApp((s) => s.toggleCollapse);
  const runSection = useApp((s) => s.runSection);
  const moveSection = useApp((s) => s.moveSection);
  const deleteSection = useApp((s) => s.deleteSection);
  const setCollapsed = useApp((s) => s.setCollapsed);
  const setTemplatePicker = useApp((s) => s.setTemplatePicker);

  const advance = async (insert: boolean) => {
    const cells = cellsNow();
    const i = cells.findIndex((c) => c.id === cell.id);
    if (!isMd) void runCells([cell.id]);
    if (!readOnly && (insert || i === cells.length - 1)) {
      await insertCell(cell.id, "python", "", true);
      return;
    }
    if (i === cells.length - 1) return;
    select(cells[i + 1].id, false);
    focusCell();
  };
  const focusCell = () => requestAnimationFrame(() => {
    const id = useApp.getState().selectedCell;
    const el = document.querySelector<HTMLElement>(`[data-cell-id="${id}"]`);
    if (el && !useApp.getState().editingCell) el.focus({ preventScroll: false });
    el?.scrollIntoView({ block: "nearest" });
  });

  const menu = (): MenuItem[] => [
    { label: "Run cell", icon: "play", hint: "⇧↵", disabled: isMd, onSelect: () => void runCells([cell.id]) },
    { label: "Run above", icon: "arrowUp", onSelect: () => { const c = cellsNow(); void runCells(c.slice(0, c.findIndex((x) => x.id === cell.id)).map((x) => x.id)); } },
    { label: "Run this and below", icon: "arrowDown", onSelect: () => { const c = cellsNow(); void runCells(c.slice(c.findIndex((x) => x.id === cell.id)).map((x) => x.id)); } },
    { separator: true, label: "" },
    { label: "Copy citation", icon: "link", disabled: !lastRun, hint: lastRun ? "last run" : "no run yet", onSelect: () => lastRun && copyText(copyCitation(lastRun.run_id)).then(() => toast(`Copied ${copyCitation(lastRun.run_id)}`, "ok")) },
    { label: "View last run", icon: "eye", disabled: !lastRun, onSelect: () => lastRun && openDrawer({ kind: "run", run_id: lastRun.run_id }) },
    { label: "Copy cell id", icon: "copy", onSelect: () => void copyText(cell.id).then(() => toast(`Copied ${cell.id}`, "ok")) },
    { label: "Ask agent about this cell", icon: "spark", onSelect: () => setComposerDraft(`@${cell.id}${outputs.length ? ".output" : ""} `) },
    ...(readOnly ? [] : [
      { separator: true, label: "" },
      { label: "Insert above", icon: "plus", hint: "A", onSelect: () => void insertCell(cellsNow()[index - 1]?.id ?? null) },
      { label: "Insert below", icon: "plus", hint: "B", onSelect: () => void insertCell(cell.id) },
      { label: "Move up", icon: "chevronUp", disabled: index === 0, onSelect: () => void moveCell(cell.id, -1) },
      { label: "Move down", icon: "chevronDown", disabled: index === count - 1, onSelect: () => void moveCell(cell.id, 1) },
      { separator: true, label: "" },
      { label: "Delete cell", icon: "trash", hint: "D D", danger: true, onSelect: () => void deleteCell(cell.id) },
    ] as MenuItem[]),
  ];

  const kindMenu = (): MenuItem[] => KINDS.map((k) => ({ label: k, icon: k === cell.kind ? "check" : undefined, hint: k === "python" ? "Y" : k === "markdown" ? "M" : "S", onSelect: () => void setKind(cell.id, k) }));

  const duration = state === "running" ? elapsed : lastRun?.duration_s;
  return (
    <div
      ref={ref}
      className={`cell k-${cell.kind} st-${state}${selected ? " selected" : ""}${editing ? " editing" : ""}${section ? ` section-head lvl-${section.level}${section.collapsed ? " collapsed" : ""}` : ""}`}
      data-cell-id={cell.id}
      data-testid="cell"
      tabIndex={-1}
      aria-label={section ? `Section ${section.title}, cell ${index + 1}` : `Cell ${index + 1}, ${cell.kind}, ${state.replace("_", " ")}`}
      onMouseDown={(e) => {
        // Only presses on the cell's own DOM count: portals (lightbox, menus, drawers) bubble through React too.
        if (!ref.current?.contains(e.target as Node)) return;
        if (!selected) select(cell.id, editing);
        if (!(e.target as HTMLElement).closest(".cell-editor, button, input, .outputs")) requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
      }}
    >
      <div className="cell-gutter">
        <button type="button" className={`run-btn${state === "running" ? " running" : ""}`} disabled={isMd} title={isMd ? "Markdown cells don't run" : "Run cell (Shift+Enter)"} aria-label="Run cell" data-testid="run-cell"
          onClick={() => void runCells([cell.id])}>
          {state === "running" ? <Icon name="restart" size={13} className="spin" /> : state === "queued" ? <Icon name="clock" size={13} /> : <Icon name="play" size={12} />}
        </button>
        <span className="cell-num num">{index + 1}</span>
      </div>
      <div className="cell-main">
        {section ? (
          <div className="cell-head section-bar" data-testid="section-header">
            <button type="button" className="section-toggle" aria-expanded={!section.collapsed} data-testid="section-toggle"
              title={section.collapsed ? "Expand section (])" : "Collapse section ([)"} aria-label={`${section.collapsed ? "Expand" : "Collapse"} section ${section.title}`}
              onClick={() => toggleCollapse(cell.id)}>
              <Icon name={section.collapsed ? "chevronRight" : "chevronDown"} size={13} />
            </button>
            <span className={`section-title lvl-${section.level}`}
              // DES-r4-01: the 8ch floor applies only to titles longer than that, so a short title has no gap after it.
              style={{ "--title-min": `${(section.title.length * 0.5).toFixed(1)}em` } as React.CSSProperties} onDoubleClick={() => { if (!readOnly) select(cell.id, true); }} title={readOnly ? section.title : "Double-click to edit"}>{section.title}</span>
            <span className={`section-sum t-${section.tone}`} data-testid="section-summary" title={section.summary}><span className="dot" aria-hidden /><span className="sum-text sum-full">{section.summary}</span><span className="sum-text sum-short" aria-hidden>{section.short}</span></span>
            {section.collapsed && <span className="section-count" data-testid="section-count">{section.inner} cell{section.inner === 1 ? "" : "s"} hidden</span>}
            <span style={{ flex: 1 }} />
            <button type="button" className="btn ghost sm section-run" data-testid="section-run" title="Run every code cell in this section, top to bottom (Shift+Enter on the header)" onClick={() => void runSection(cell.id)}>
              <Icon name="play" size={10} /> Run section
            </button>
            <MenuButton className="icon-btn sm" align="right" label={`Section actions: ${section.title}`} testId="section-menu" items={() => [
              { label: "Move section up", icon: "chevronUp", disabled: readOnly || !section.canUp, onSelect: () => void moveSection(cell.id, -1) },
              { label: "Move section down", icon: "chevronDown", disabled: readOnly || !section.canDown, onSelect: () => void moveSection(cell.id, 1) },
              { label: "Collapse others", icon: "layers", onSelect: () => setCollapsed(sectionsNow().filter((x) => x.id !== "preamble" && x.id !== cell.id && !x.cell_ids.includes(cell.id) && !sectionsNow().find((y) => y.id === cell.id)?.cell_ids.includes(x.id)).map((x) => x.id)) },
              { label: "Add section below…", icon: "plus", disabled: readOnly, onSelect: () => { const sec = sectionsNow().find((x) => x.id === cell.id); setTemplatePicker({ after: sec?.cell_ids[sec.cell_ids.length - 1] ?? cell.id }); } },
              { separator: true, label: "" },
              { label: "Delete section", icon: "trash", danger: true, disabled: readOnly, hint: "undoable", onSelect: () => void deleteSection(cell.id) },
            ]}><Icon name="more" size={14} /></MenuButton>
          </div>
        ) : (
        <div className="cell-head">
          {readOnly ? <span className={`tag k-${cell.kind}`} title={`Cell kind ${cell.kind}`}>{cell.kind === "python" ? "py" : cell.kind === "markdown" ? "md" : "sql"}</span> : (
            <MenuButton items={kindMenu} className="tag-btn" title="Cell kind (M markdown, Y python, S sql)" label={`${cell.kind === "python" ? "py" : cell.kind === "markdown" ? "md" : "sql"}: cell kind ${cell.kind}`}>
              <span className={`tag k-${cell.kind}`}>{cell.kind === "python" ? "py" : cell.kind === "markdown" ? "md" : "sql"}</span>
            </MenuButton>
          )}
          <button type="button" className="cell-id mono" title="Copy cell id (use @id in chat)" onClick={() => void copyText(cell.id).then(() => toast(`Copied ${cell.id}`, "ok"))}>{cell.id}</button>
          {!isMd && <StateBadge state={state} extra={state === "ok" && lastRun?.truncated ? <span className="trunc-tag" data-testid="truncated-badge" title="The run finished, but the output budget dropped some output">· truncated</span> : undefined} />}
          {!isMd && duration !== undefined && <span className="cell-dur num" title={lastRun ? `Last run ${relativeTime(lastRun.started_at)}` : undefined}>{formatDuration(duration)}</span>}
          {lastRun && !isMd && (
            <span className="cell-actor" title={`Last run by ${actorTitle(lastRun.actor)} · ${relativeTime(lastRun.started_at)}`}>
              <Avatar actor={lastRun.actor} />
            </span>
          )}
          {cell.kind === "sql" && <SqlName cellId={cell.id} value={cell.meta.as} />}
          {warnings && warnings.length > 0 && <span className="pill s-stale" title={warnings.join("\n")}><Icon name="alert" size={10} /> defined below</span>}
          {cell.meta.actor?.startsWith("agent") && <span className="hint" title={`Written by ${cell.meta.actor}`}>agent-written</span>}
          {cell.meta.actor?.startsWith("user (edited") && <span className="hint" title="You edited the agent's proposal before accepting it">edited proposal</span>}
          <span style={{ flex: 1 }} />
          <div className="cell-tools">
            {lastRun && (
              <button type="button" className="icon-btn sm" title="Copy citation for the last run" aria-label="Copy citation"
                onClick={() => void copyText(copyCitation(lastRun.run_id)).then(() => toast(`Copied ${copyCitation(lastRun.run_id)}`, "ok"))}>
                <Icon name="link" size={13} />
              </button>
            )}
            {!readOnly && <>
              <button type="button" className="icon-btn sm" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => void moveCell(cell.id, -1)}><Icon name="chevronUp" size={13} /></button>
              <button type="button" className="icon-btn sm" title="Move down" aria-label="Move down" disabled={index === count - 1} onClick={() => void moveCell(cell.id, 1)}><Icon name="chevronDown" size={13} /></button>
              <button type="button" className="icon-btn sm" title="Delete (D D)" aria-label="Delete cell" onClick={() => void deleteCell(cell.id)}><Icon name="trash" size={13} /></button>
            </>}
            <MenuButton items={menu} className="icon-btn sm" title="More" align="right" label="Cell actions"><Icon name="more" size={14} /></MenuButton>
          </div>
        </div>
        )}
        {warnings && warnings.length > 0 && <CellWarnings warnings={warnings} />}
        {showEditor ? (
          <div className="cell-src">
            <CellEditor
              source={cell.source}
              kind={cell.kind}
              autoFocus={editing}
              readOnly={readOnly}
              ariaLabel={`Cell ${index + 1} source`}
              placeholder={cell.kind === "sql" ? "SELECT … (DuckDB; dataframes are tables)" : cell.kind === "markdown" ? "Markdown and $math$" : "Python. Shift+Enter runs."}
              handlers={{
                onChange: (v) => editSource(cell.id, v),
                onRun: () => { if (!isMd) void runCells([cell.id]); else select(cell.id, false); },
                onRunAdvance: () => void advance(false),
                onRunInsert: () => void advance(true),
                onEscape: () => { select(cell.id, false); ref.current?.focus({ preventScroll: true }); },
                onFocus: () => { if (!editing || !selected) select(cell.id, true); },
                onArrowOut: (dir) => {
                  const c = cellsNow();
                  const next = c[c.findIndex((x) => x.id === cell.id) + dir];
                  if (next) select(next.id, true);
                },
              }}
            />
          </div>
        ) : section && (section.collapsed || !mdHtml) ? null : (
          <div className="cell-md prose" onDoubleClick={() => { if (!readOnly) select(cell.id, true); }} title={readOnly ? undefined : "Double-click to edit"} dangerouslySetInnerHTML={{ __html: mdHtml }} />
        )}
        {!isMd && outputs.length > 0 && (state === "stale" || state === "never_run") && (
          <div className="stale-ribbon" data-testid="stale-ribbon">
            <Icon name="clock" size={12} />
            {state === "stale"
              ? <>Output is out of date: this cell or an input changed since it ran{lastRun ? ` (${relativeTime(lastRun.started_at)})` : ""}.</>
              : <>Output is from an earlier kernel session{lastRun ? ` (${relativeTime(lastRun.started_at)})` : ""}; it hasn't run in this one.</>}
          </div>
        )}
        {!isMd && (
          <OutputArea outputs={outputs} ctx={{ path, cellId: cell.id, cellNumber: index + 1, runId: lastRun?.run_id, truncated: lastRun?.truncated, onAskAgent: () => setComposerDraft(`@${cell.id}.output Fix this error. `) }} />
        )}
      </div>
    </div>
  );
});

function sectionsNow() {
  const s = useApp.getState();
  const n = s.activePath ? s.notebooks[s.activePath] : undefined;
  return n ? deriveSections(n.cells, n.states) : [];
}

function cellsNow() {
  const s = useApp.getState();
  return s.activePath ? s.notebooks[s.activePath]?.cells ?? [] : [];
}
