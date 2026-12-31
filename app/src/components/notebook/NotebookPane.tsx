import { useEffect, useMemo, useState } from "react";
import { useApp } from "../../store/app";
import { ghostAnchors, planAnchors } from "../../store/reducers";
import { PlanView } from "../chat/PlanView";
import { useCollapsed } from "../../store/app";
import { compactSummary, deriveSections, hiddenCells, stateSummary, stateTone, type Section } from "../../lib/sections";
import type { SectionInfo } from "./Cell";

/** A collapsed section's "+ Section" gap goes after its last (hidden) cell, so the new one follows the block. */
function lastVisibleOf(id: string, sections: Section[], info: Record<string, SectionInfo>): string {
  if (!info[id]?.collapsed) return id;
  const sec = sections.find((x) => x.id === id);
  return sec ? sec.cell_ids[sec.cell_ids.length - 1] : id;
}
import { Cell } from "./Cell";
import { ProposalView } from "../chat/ProposalView";
import { Icon } from "../common/Icon";
import { Dialog, InlineCode } from "../common/bits";
import type { CellKind, ScratchFile } from "../../rpc/types";
import { errorText } from "../../store/app";
import { formatBytes } from "../../lib/format";

/** DES-r3-08: one word per state ("not run"), plural where it reads better ("2 errors"). */
function countLabel(k: "error" | "interrupted" | "stale" | "never_run", n: number): string {
  if (k === "never_run") return "not run";
  if (k === "error") return n === 1 ? "error" : "errors";
  return k;
}

function AddBar({ after }: { after: string | null }) {
  const insertCell = useApp((s) => s.insertCell);
  const add = (k: CellKind) => void insertCell(after, k, "", true);
  return (
    <div className="add-bar">
      <button type="button" className="btn ghost sm" onClick={() => add("python")} data-testid="add-python"><Icon name="plus" size={12} /> Python</button>
      <button type="button" className="btn ghost sm" onClick={() => add("sql")}><Icon name="plus" size={12} /> SQL</button>
      <button type="button" className="btn ghost sm" onClick={() => add("markdown")}><Icon name="plus" size={12} /> Markdown</button>
      <button type="button" className="btn ghost sm add-section" data-testid="add-section" onClick={() => useApp.getState().setTemplatePicker({ after })}><Icon name="layers" size={12} /> Section</button>
    </div>
  );
}

/** "+ Section" between cells (spec 15): a hover line that opens the template picker. */
function GapAdd({ after }: { after: string }) {
  return (
    <div className="gap-add">
      <button type="button" className="gap-add-btn" title="Add a section here from a template" aria-label="Add a section here"
        onClick={() => useApp.getState().setTemplatePicker({ after })}><Icon name="plus" size={11} /> Section</button>
    </div>
  );
}

/** The empty notebook offers the bundled templates (NB-14): one click inserts all of a template's cells. */
function TemplateStrip({ after }: { after: string | null }) {
  const templates = useApp((s) => s.templates);
  const load = useApp((s) => s.loadTemplates);
  const insertSection = useApp((s) => s.insertSection);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="template-strip" data-testid="template-strip">
      <div className="template-strip-head"><Icon name="layers" size={13} /> Start from a template</div>
      <div className="template-grid">
        {(templates ?? []).map((t) => (
          <button key={t.id} type="button" className="template-card" data-testid="template" onClick={() => void insertSection(after, t.cells)}>
            <span className="template-title">{t.title}</span>
            <span className="template-desc"><InlineCode text={t.description} /></span>
            <span className="template-meta">{t.cells.length} cells</span>
          </button>
        ))}
        {!templates && <span className="hint">Loading templates…</span>}
      </div>
    </div>
  );
}

type ScratchChoice = "keep" | "move" | "trash";

/** Restart, with the FS-06 scratch cleanup: what to do with temp files before the kernel goes (T10). */
function RestartDialog({ path, onClose, onRestart }: { path: string; onClose: () => void; onRestart: () => void }) {
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const [files, setFiles] = useState<ScratchFile[] | null>(null);
  const [choice, setChoice] = useState<ScratchChoice>("keep");
  const [busy, setBusy] = useState(false);
  useEffect(() => { call("files.scratch").then(setFiles, () => setFiles([])); }, [call]);
  const go = async () => {
    setBusy(true);
    if (files?.length && choice !== "keep") {
      let ok = 0;
      for (const f of files) {
        try {
          if (choice === "trash") await call("files.delete", { path: f.path });
          else await call("files.move", { src: f.path, dst: `scratch-kept/${f.path.replace(/^\.ekara\/scratch\//, "")}` });
          ok++;
        } catch (e) { toast(`${f.path}: ${errorText(e)}`, "error"); }
      }
      toast(choice === "trash" ? `Moved ${ok} scratch file${ok === 1 ? "" : "s"} to .ekara/trash` : `Moved ${ok} scratch file${ok === 1 ? "" : "s"} into scratch-kept/`, "ok");
    }
    onClose();
    onRestart();
  };
  const total = files?.reduce((a, f) => a + (f.size ?? 0), 0) ?? 0;
  return (
    <Dialog title="Restart the kernel?" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" data-testid="confirm-restart" disabled={busy || files === null} onClick={() => void go()}>Restart</button></>}>
      <span>All variables in <code>{path}</code>'s kernel are lost and every cell becomes <b>not run</b>. Outputs stay visible, and past runs stay citable.</span>
      {files && files.length > 0 && (
        <div className="scratch-cleanup" data-testid="scratch-cleanup">
          <b>{files.length} temp file{files.length === 1 ? "" : "s"} in .ekara/scratch ({formatBytes(total)})</b>
          <ul className="confirm-list mono">{files.slice(0, 6).map((f) => <li key={f.path} title={f.abs_path}>{f.path.replace(/^\.ekara\/scratch\//, "")}</li>)}{files.length > 6 && <li>… and {files.length - 6} more</li>}</ul>
          <div className="seg" role="radiogroup" aria-label="What to do with scratch files">
            {([["keep", "Keep in scratch"], ["move", "Move into project"], ["trash", "Move to trash"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={choice === k} className={`seg-btn${choice === k ? " on" : ""}`} onClick={() => setChoice(k)} data-testid={`scratch-${k}`}>{label}</button>
            ))}
          </div>
          <span className="hint">{choice === "move" ? "They go to scratch-kept/ in the project, keeping their folders." : choice === "trash" ? "Nothing is deleted permanently; you can restore them from the files panel." : "They stay where they are; the Scratch tab lists them."}</span>
        </div>
      )}
    </Dialog>
  );
}

export function NotebookPane() {
  const path = useApp((s) => s.activePath);
  const nb = useApp((s) => (s.activePath ? s.notebooks[s.activePath] : undefined));
  const selected = useApp((s) => s.selectedCell);
  const editing = useApp((s) => s.editingCell);
  const pending = useApp((s) => Object.keys(s.pendingEdits).length);
  const runAll = useApp((s) => s.runAll);
  const interrupt = useApp((s) => s.interrupt);
  const restart = useApp((s) => s.restart);
  const turns = useApp((s) => s.turns);
  const turnOrder = useApp((s) => s.turnOrder);
  const proposals = useApp((s) => s.proposals);
  const list = useApp((s) => s.notebookList);
  const createNotebook = useApp((s) => s.createNotebook);
  const setImportOpen = useApp((s) => s.setImportOpen);
  const importIpynb = useApp((s) => s.importIpynb);
  const project = useApp((s) => s.hello?.project.name ?? "");
  const [confirmRestart, setConfirmRestart] = useState(false);
  const ghosts = useMemo(() => (nb && path ? ghostAnchors({ turns, turnOrder, proposals } as never, path, nb.cells) : {}), [nb, path, turns, turnOrder, proposals]);
  const plans = useApp((s) => s.plans);
  const planGhosts = useMemo(() => (nb && path ? planAnchors({ turns, turnOrder, plans } as never, path, nb.cells) : {}), [nb, path, turns, turnOrder, plans]);
  // Sections are derived from headings (spec 15); collapse is kept per notebook.
  const collapsedIds = useCollapsed(path);
  const sections = useMemo(() => (nb ? deriveSections(nb.cells, nb.states) : []), [nb]);
  const sectionInfo = useMemo(() => {
    const coll = new Set(collapsedIds);
    const out: Record<string, SectionInfo> = {};
    for (const sec of sections) {
      if (sec.id === "preamble" || sec.level === 0) continue;
      const sib = sections.filter((x) => x.id !== "preamble" && x.parent === sec.parent);
      const i = sib.findIndex((x) => x.id === sec.id);
      out[sec.id] = { title: sec.title, level: sec.level as 1 | 2 | 3, summary: stateSummary(sec.states), short: compactSummary(sec.states), tone: stateTone(sec.states), inner: sec.cell_ids.length - 1, collapsed: coll.has(sec.id), canUp: i > 0, canDown: i < sib.length - 1 };
    }
    // DES-r3-04: cells under a level-3 heading carry a rule; the first cell after an open heading sits close to it.
    const inL3 = new Set<string>();
    for (const sec of sections) if (sec.level === 3) for (const id of sec.cell_ids) if (id !== sec.id) inL3.add(id);
    return { info: out, hidden: hiddenCells(sections, coll), inL3 };
  }, [sections, collapsedIds]);

  if (!path || !nb) {
    return (
      // A designed first screen, not a floating icon (DES-r1-19).
      <div className="nb-empty">
        <div className="nb-empty-tile"><Icon name="notebook" size={24} /></div>
        <h2>{list.length ? "Pick a notebook" : "Start your first analysis"}</h2>
        <p>{list.length ? "Choose one in the files column on the left." : <>Notebooks are plain <code>.py</code> files in this project folder, readable in any editor and in git. The agent works in them with you.</>}</p>
        {!list.length && (
          <div className="nb-empty-actions">
            <button type="button" className="btn primary" data-testid="create-first" onClick={() => void createNotebook("analysis.py")}><Icon name="plus" size={13} /> Create analysis.py</button>
            <button type="button" className="btn" data-testid="import-first" onClick={() => setImportOpen(true)}><Icon name="download" size={13} /> Import a .ipynb…</button>
          </div>
        )}
      </div>
    );
  }
  // Empty cells (like the one added after running the last cell) don't count as "never run" (CV-r1-11).
  const counts = nb.cells.reduce<Record<string, number>>((a, c) => {
    const st = nb.states[c.id] ?? "never_run";
    if (c.kind === "markdown" || (st === "never_run" && !c.source.trim())) return a;
    a[st] = (a[st] ?? 0) + 1;
    return a;
  }, {});
  const nWarn = Object.values(nb.warnings ?? {}).filter((w) => w.length).length;
  const busy = nb.kernel === "busy" || (counts.running ?? 0) > 0 || (counts.queued ?? 0) > 0;
  return (
    <div className="nb">
      {confirmRestart && <RestartDialog path={path} onClose={() => setConfirmRestart(false)} onRestart={() => void restart()} />}
      <div className="nb-scroll" id="nb-scroll">
      {/* Sticky, translucent toolbar (Night shift): breadcrumb, saved state, Restart, Interrupt, Run all. */}
      <div className="nb-toolbar">
        <span className="nb-crumb">
          <span className="nb-crumb-project">{project}</span>
          <span className="nb-crumb-sep" aria-hidden>/</span>
          <span className="nb-path" data-testid="notebook-path">{path}</span>
        </span>
        <span className={`nb-saved${nb.readOnly ? " ro" : pending ? "" : " ok"}`} data-testid="save-state">{nb.readOnly ? "read-only" : pending ? "saving…" : "saved"}</span>
        <span className="nb-counts">
          {(["error", "interrupted", "stale", "never_run"] as const).map((k) => counts[k] ? <span key={k} className={`pill s-${k}`} title={`${counts[k]} ${countLabel(k, counts[k])}`}><span className="dot" />{counts[k]} {countLabel(k, counts[k])}</span> : null)}
          {nWarn > 0 && <span className="pill s-stale" title={nWarn === 1 ? "1 cell uses a name that a cell further down defines" : `${nWarn} cells use names that cells further down define`}><Icon name="alert" size={10} /> {nWarn} defined below</span>}
        </span>
        <button type="button" className="btn sm" onClick={() => setConfirmRestart(true)} title="Restart the kernel" aria-label="Restart" data-testid="restart"><Icon name="restart" size={12} /> <span className="btn-label">Restart</span></button>
        <button type="button" className="btn sm" onClick={() => void interrupt()} disabled={!busy} title="Interrupt the running cell (keeps kernel state)" aria-label="Interrupt" data-testid="interrupt"><Icon name="stop" size={10} /> <span className="btn-label">Interrupt</span></button>
        <button type="button" className="btn sm primary" onClick={() => void runAll()} data-testid="run-all" title="Run all cells top to bottom" aria-label="Run all"><Icon name="play" size={11} /> <span className="btn-label">Run all</span></button>
      </div>
      {nb.readOnly && (
        // MLE-rc-01: Ekara never rewrites an .ipynb; running is fine, editing goes through an import.
        <div className="ro-banner" role="note" data-testid="readonly-banner">
          <Icon name="info" size={13} />
          <span><b>Jupyter notebook, read-only in Ekara.</b> Import as <code>.py</code> to edit; you can still run its cells.</span>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn sm primary" data-testid="import-as-py" onClick={() => void importIpynb(path)}><Icon name="download" size={12} /> Import as {nb.importHint ?? ".py"}</button>
        </div>
      )}
        <div className="nb-cells">
          {nb.cells.length === 0 && <div className="empty"><strong>Empty notebook</strong><span>Add a cell, or start from a template below.</span></div>}
          {nb.cells.map((c, i) => sectionInfo.hidden.has(c.id) ? null : (
            <div key={c.id} className={`cell-wrap${sectionInfo.info[c.id] ? ` sec-start sec-l${sectionInfo.info[c.id].level}` : ""}${i > 0 && sectionInfo.info[nb.cells[i - 1].id] && !sectionInfo.info[nb.cells[i - 1].id].collapsed && !sectionInfo.info[c.id] && !planGhosts[nb.cells[i - 1].id]?.length && !ghosts[nb.cells[i - 1].id]?.length ? " sec-first" : ""}${sectionInfo.inL3.has(c.id) ? " in-l3" : ""}`}>
              <Cell cell={c} index={i} count={nb.cells.length} path={path} state={nb.states[c.id] ?? "never_run"} outputs={nb.outputs[c.id] ?? []}
                lastRun={nb.lastRuns[c.id]} startedAt={nb.startedAt[c.id]} selected={selected === c.id} editing={editing === c.id} warnings={nb.warnings?.[c.id]} readOnly={!!nb.readOnly}
                section={sectionInfo.info[c.id]} />
              {ghosts[c.id]?.map((p) => <ProposalView key={p.proposal_id} p={p} variant="ghost" />)}
              {planGhosts[c.id]?.map((pl) => <PlanView key={pl.plan_id} pl={pl} variant="ghost" />)}
              {!nb.readOnly && i < nb.cells.length - 1 && <GapAdd after={lastVisibleOf(c.id, sections, sectionInfo.info)} />}
            </div>
          ))}
          {ghosts.__end__?.map((p) => <ProposalView key={p.proposal_id} p={p} variant="ghost" />)}
          {planGhosts.__end__?.map((pl) => <PlanView key={pl.plan_id} pl={pl} variant="ghost" />)}
          {!nb.readOnly && (nb.cells.length === 0 || (nb.cells.length === 1 && !nb.cells[0].source.trim())) && <TemplateStrip after={nb.cells[0]?.id ?? null} />}
          {!nb.readOnly && <AddBar after={nb.cells[nb.cells.length - 1]?.id ?? null} />}
          {!nb.readOnly && <div className="nb-keys hint">
            <span><kbd>⇧</kbd><kbd>↵</kbd> run</span><span><kbd>Esc</kbd> command mode</span><span><kbd>A</kbd>/<kbd>B</kbd> insert</span><span><kbd>D</kbd><kbd>D</kbd> delete</span><span><kbd>M</kbd>/<kbd>Y</kbd>/<kbd>S</kbd> kind</span><span><kbd>Ctrl</kbd><kbd>K</kbd> commands</span>
          </div>}
        </div>
      </div>
    </div>
  );
}
