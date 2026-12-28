import { memo, useMemo, useRef } from "react";
import type { Cell as CellT, CellKind, CellState, Output, RunSummary } from "../../rpc/types";
import { useApp } from "../../store/app";
import { CellEditor } from "./CellEditor";
import { OutputArea } from "../outputs/OutputArea";
import { Avatar, MenuButton, StateBadge, copyText, useElapsed, type MenuItem } from "../common/bits";
import { Icon } from "../common/Icon";
import { renderMarkdown } from "../../lib/markdown";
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
}

export const Cell = memo(function Cell({ cell, index, count, path, state, outputs, lastRun, startedAt, selected, editing }: CellProps) {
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
  const showEditor = !isMd || editing || !cell.source.trim();
  const mdHtml = useMemo(() => (isMd && !showEditor ? renderMarkdown(cell.source) : ""), [isMd, showEditor, cell.source]);

  const advance = async (insert: boolean) => {
    const cells = cellsNow();
    const i = cells.findIndex((c) => c.id === cell.id);
    if (!isMd) void runCells([cell.id]);
    if (insert || i === cells.length - 1) {
      await insertCell(cell.id, "python", "", true);
      return;
    }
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
    { separator: true, label: "" },
    { label: "Insert above", icon: "plus", hint: "A", onSelect: () => void insertCell(cellsNow()[index - 1]?.id ?? null) },
    { label: "Insert below", icon: "plus", hint: "B", onSelect: () => void insertCell(cell.id) },
    { label: "Move up", icon: "chevronUp", disabled: index === 0, onSelect: () => void moveCell(cell.id, -1) },
    { label: "Move down", icon: "chevronDown", disabled: index === count - 1, onSelect: () => void moveCell(cell.id, 1) },
    { separator: true, label: "" },
    { label: "Delete cell", icon: "trash", hint: "D D", danger: true, onSelect: () => void deleteCell(cell.id) },
  ];

  const kindMenu = (): MenuItem[] => KINDS.map((k) => ({ label: k, icon: k === cell.kind ? "check" : undefined, hint: k === "python" ? "Y" : k === "markdown" ? "M" : "S", onSelect: () => void setKind(cell.id, k) }));

  const duration = state === "running" ? elapsed : lastRun?.duration_s;
  return (
    <div
      ref={ref}
      className={`cell k-${cell.kind} st-${state}${selected ? " selected" : ""}${editing ? " editing" : ""}`}
      data-cell-id={cell.id}
      data-testid="cell"
      tabIndex={-1}
      aria-label={`Cell ${index + 1}, ${cell.kind}, ${state.replace("_", " ")}`}
      onMouseDown={(e) => {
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
        <div className="cell-head">
          <MenuButton items={kindMenu} className="tag-btn" title="Cell kind (M markdown, Y python, S sql)" label={`Cell kind: ${cell.kind}`}>
            <span className={`tag k-${cell.kind}`}>{cell.kind === "python" ? "py" : cell.kind === "markdown" ? "md" : "sql"}</span>
          </MenuButton>
          <button type="button" className="cell-id mono" title="Copy cell id (use @id in chat)" onClick={() => void copyText(cell.id).then(() => toast(`Copied ${cell.id}`, "ok"))}>{cell.id}</button>
          {!isMd && <StateBadge state={state} />}
          {!isMd && duration !== undefined && <span className="cell-dur num" title={lastRun ? `Last run ${relativeTime(lastRun.started_at)}` : undefined}>{formatDuration(duration)}</span>}
          {lastRun && !isMd && (
            <span className="cell-actor" title={`Last run by ${actorTitle(lastRun.actor)} · ${relativeTime(lastRun.started_at)}`}>
              <Avatar actor={lastRun.actor} />
            </span>
          )}
          {cell.meta.actor?.startsWith("agent") && <span className="hint" title={`Written by ${cell.meta.actor}`}>agent-written</span>}
          <span style={{ flex: 1 }} />
          <div className="cell-tools">
            {lastRun && (
              <button type="button" className="icon-btn sm" title="Copy citation for the last run" aria-label="Copy citation"
                onClick={() => void copyText(copyCitation(lastRun.run_id)).then(() => toast(`Copied ${copyCitation(lastRun.run_id)}`, "ok"))}>
                <Icon name="link" size={13} />
              </button>
            )}
            <button type="button" className="icon-btn sm" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => void moveCell(cell.id, -1)}><Icon name="chevronUp" size={13} /></button>
            <button type="button" className="icon-btn sm" title="Move down" aria-label="Move down" disabled={index === count - 1} onClick={() => void moveCell(cell.id, 1)}><Icon name="chevronDown" size={13} /></button>
            <button type="button" className="icon-btn sm" title="Delete (D D)" aria-label="Delete cell" onClick={() => void deleteCell(cell.id)}><Icon name="trash" size={13} /></button>
            <MenuButton items={menu} className="icon-btn sm" title="More" align="right" label="Cell actions"><Icon name="more" size={14} /></MenuButton>
          </div>
        </div>
        {showEditor ? (
          <div className="cell-src">
            <CellEditor
              source={cell.source}
              kind={cell.kind}
              autoFocus={editing}
              ariaLabel={`Cell ${index + 1} source`}
              placeholder={cell.kind === "sql" ? "SELECT … (DuckDB; dataframes are tables)" : cell.kind === "markdown" ? "Markdown and $math$" : "Python. Shift+Enter runs."}
              handlers={{
                onChange: (v) => editSource(cell.id, v),
                onRun: () => { if (!isMd) void runCells([cell.id]); else select(cell.id, false); },
                onRunAdvance: () => void advance(false),
                onRunInsert: () => void advance(true),
                onEscape: () => { select(cell.id, false); requestAnimationFrame(() => ref.current?.focus()); },
                onFocus: () => { if (!editing || !selected) select(cell.id, true); },
                onArrowOut: (dir) => {
                  const c = cellsNow();
                  const next = c[c.findIndex((x) => x.id === cell.id) + dir];
                  if (next) select(next.id, true);
                },
              }}
            />
          </div>
        ) : (
          <div className="cell-md prose" onDoubleClick={() => select(cell.id, true)} title="Double-click to edit" dangerouslySetInnerHTML={{ __html: mdHtml }} />
        )}
        {!isMd && (
          <OutputArea outputs={outputs} ctx={{ path, cellId: cell.id, runId: lastRun?.run_id, onAskAgent: () => setComposerDraft(`@${cell.id}.output Fix this error. `) }} />
        )}
      </div>
    </div>
  );
});

function cellsNow() {
  const s = useApp.getState();
  return s.activePath ? s.notebooks[s.activePath]?.cells ?? [] : [];
}
