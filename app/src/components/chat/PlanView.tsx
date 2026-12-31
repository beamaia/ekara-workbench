import { useEffect, useRef, useState } from "react";
import type { PlanData } from "../../store/reducers";
import type { Cell, CellState, RunSummary } from "../../rpc/types";
import { planCellOn, planOpen, planSelection } from "../../store/reducers";
import { useApp } from "../../store/app";
import { Icon } from "../common/Icon";
import { CellEditor } from "../notebook/CellEditor";
import { ReviewBadge } from "./ReviewBadge";

const KIND_SHORT = { python: "py", sql: "sql", markdown: "md" } as const;

/**
 * What happened to an accepted section's code (CV-r5 minor 3, DA-r5 minor 1): a stopped run must not read as
 * "accepted and run". From the notebook's states of the cells the plan inserted, and, for a cell this kernel
 * has not run, its last stored run: after a restart the sections ran "in an earlier session", not "not run"
 * (DA-r5c minor 2).
 */
export function sectionRun(cellIds: string[] | undefined, cells: Cell[], states: Record<string, CellState | undefined>, lastRuns: Record<string, RunSummary | undefined> = {}): { tone: "ok" | "earlier" | "error" | "running" | "never_run" | "partial" | "none"; text: string } | null {
  if (!cellIds) return null;
  const code = cellIds.filter((id) => { const c = cells.find((x) => x.id === id); return c && c.kind !== "markdown"; });
  if (!code.length) return { tone: "none", text: "no code" };
  const st = code.map((id) => states[id] ?? "never_run");
  if (st.some((s) => s === "running" || s === "queued")) return { tone: "running", text: "running" };
  if (st.some((s) => s === "error" || s === "dead" || s === "interrupted")) return { tone: "error", text: "error" };
  const before = code.map((id, i) => (st[i] === "never_run" ? lastRuns[id] : undefined));
  if (before.some((r) => r && r.status !== "ok")) return { tone: "error", text: "error in an earlier session" };
  if (before.every((r, i) => r || st[i] !== "never_run") && before.some(Boolean)) return { tone: "earlier", text: "ran in an earlier session" };
  const notRun = st.filter((s, i) => s === "never_run" && !before[i]).length;
  if (notRun === code.length) return { tone: "never_run", text: code.length === 1 ? "not run" : `${code.length} cells not run` };
  if (notRun) return { tone: "partial", text: `${code.length - notRun} of ${code.length} cells ran` };
  return { tone: "ok", text: "ran" };
}

/** MLE-r5 minor 5: a kept section that reads a name only left-out sections define, e.g. "uses df from Load and check". */
export function missingInputs(pl: PlanData): Record<string, { name: string; from: string }[]> {
  const out: Record<string, { name: string; from: string }[]> = {};
  const kept = (k: string) => !pl.skipped.includes(k);
  pl.sections.forEach((sec, i) => {
    if (!kept(sec.section_key)) return;
    for (const name of sec.uses ?? []) {
      const before = pl.sections.slice(0, i).filter((s) => (s.defines ?? []).includes(name));
      if (before.length && !before.some((s) => kept(s.section_key))) (out[sec.section_key] ??= []).push({ name, from: bare(before[before.length - 1].heading) });
    }
  });
  return out;
}
const NOOP = { onChange() {}, onRun() {}, onRunAdvance() {}, onRunInsert() {}, onEscape() {}, onFocus() {} };
const bare = (h: string) => h.replace(/^#+\s*/, "");

/** A checkbox that can show "some" (indeterminate), which only the DOM property can set. */
function Check({ checked, some, disabled, label, testId, onChange }: {
  checked: boolean; some?: boolean; disabled?: boolean; label: string; testId: string; onChange(on: boolean): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!some; }, [some]);
  return (
    <input ref={ref} type="checkbox" className="plan-check" checked={checked} disabled={disabled} aria-label={label}
      data-testid={testId} onChange={(e) => onChange(e.target.checked)} />
  );
}

/**
 * An agent plan (spec 15, AG-09): several sections proposed at once. The same component is the chat card
 * ("card") and the dashed ghost block in the notebook ("ghost"); both share the plan's selection and drafts.
 *
 * Contract v0.7 accepts a plan once, so this is a selection model: every section and cell starts selected, the
 * user leaves out what they don't want (and edits what they keep), then one Accept or Accept & run sends it all.
 */
export function PlanView({ pl, variant }: { pl: PlanData; variant: "card" | "ghost" }) {
  const accept = useApp((s) => s.acceptPlan);
  const reject = useApp((s) => s.rejectPlan);
  const selSection = useApp((s) => s.selectPlanSection);
  const selCell = useApp((s) => s.selectPlanCell);
  const edit = useApp((s) => s.editPlanCell);
  const autoRun = useApp((s) => s.settings?.auto_run_accepted);
  const nbCells = useApp((s) => (pl.path ? s.notebooks[pl.path]?.cells : undefined));
  const nbStates = useApp((s) => (pl.path ? s.notebooks[pl.path]?.states : undefined));
  const nbLastRuns = useApp((s) => (pl.path ? s.notebooks[pl.path]?.lastRuns : undefined));
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const busy = pl.status === "accepting";
  const live = planOpen(pl);
  const done = !live;
  const total = pl.sections.length;
  const sel = planSelection(pl);
  const nSel = sel.section_keys.length;
  const nAccepted = pl.accepted.length;
  const runs = Object.fromEntries(pl.accepted.map((k) => [k, nbCells && nbStates ? sectionRun(pl.sectionCells[k], nbCells, nbStates, nbLastRuns) : null]));
  const notRun = pl.accepted.filter((k) => runs[k]?.tone === "never_run" || runs[k]?.tone === "partial").length;
  const missing = live ? missingInputs(pl) : {};
  const statusText = pl.status === "rejected" ? "rejected"
    : pl.status === "accepted" ? `all sections accepted${notRun ? ` · ${notRun} not run` : ""}`
    : pl.status === "partially_accepted" ? `${nAccepted} of ${total} sections accepted${notRun ? ` · ${notRun} not run` : ""}`
    : busy ? "adding…"
    : !nSel ? "nothing selected"
    : sel.partial ? `${nSel} of ${total} sections selected` : "not accepted yet";
  const what = !sel.partial ? "all" : nSel === total ? "selected" : `${nSel} of ${total}`;
  return (
    <div className={`plan proposal ${variant}${done ? " done" : ""}`} data-testid={variant === "card" ? "plan-card" : "plan-ghost"} data-plan-id={pl.plan_id} data-status={pl.status}>
      <div className="proposal-head">
        <span className="avatar a-agent"><Icon name="spark" size={11} /></span>
        <span className="proposal-title">Plan · {total} section{total === 1 ? "" : "s"}</span>
        <span className={`plan-status${nAccepted ? " some" : ""}`} data-testid="plan-status">{statusText}</span>
      </div>
      <div className="plan-title">{pl.title}</div>
      {variant === "card" && <ReviewBadge review={pl.review} />}
      <div className="plan-sections">
        {pl.sections.map((sec) => {
          const key = sec.section_key;
          const accepted = pl.accepted.includes(key);
          const kept = !pl.skipped.includes(key);
          const off = pl.deselected[key] ?? [];
          const isOpen = open[key] ?? (variant === "ghost" && kept);
          const drafts = pl.drafts[key] ?? sec.cells.map((c) => c.source);
          const edited = (!!pl.drafts[key] && drafts.some((d, i) => d !== sec.cells[i]?.source)) || (done && (pl.edited[key]?.length ?? 0) > 0);
          const run = done && accepted ? runs[key] : null;
          const nCells = sec.cells.length;
          const count = live && off.length ? `${nCells - off.length} of ${nCells} cells` : `${nCells} cell${nCells === 1 ? "" : "s"}`;
          return (
            <div key={key} className={`plan-sec${accepted ? " accepted" : ""}${(live ? !kept : !accepted) ? " skipped" : ""}`} data-testid="plan-section" data-key={key}>
              <div className="plan-sec-head">
                {live && (
                  <Check checked={kept} some={kept && off.length > 0} disabled={busy} testId="plan-section-check"
                    label={`Include section ${bare(sec.heading)}`} onChange={(on) => selSection(pl.plan_id, key, on)} />
                )}
                <button type="button" className="plan-sec-toggle" aria-expanded={isOpen} onClick={() => setOpen({ ...open, [key]: !isOpen })}>
                  <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={12} />
                  <span className="plan-sec-heading">{bare(sec.heading)}</span>
                  <span className="plan-sec-count">{count}{edited ? " · edited" : ""}</span>
                </button>
                {done && accepted && (!run || run.tone === "ok" || run.tone === "none" || run.tone === "running") && <span className="plan-sec-state ok" data-testid="plan-sec-state"><Icon name="check" size={11} /> accepted{run?.tone === "running" ? " · running" : ""}</span>}
                {done && accepted && run?.tone === "earlier" && <span className="plan-sec-state ok" data-testid="plan-sec-state" title="Its cells ran before the kernel was restarted; their stored results are what the reply cites"><Icon name="check" size={11} /> accepted · {run.text}</span>}
                {done && accepted && run && (run.tone === "never_run" || run.tone === "partial" || run.tone === "error") && (
                  <span className={`plan-sec-state ${run.tone === "error" ? "err" : "warn"}`} data-testid="plan-sec-state" title={run.tone === "error" ? "Accepted; its run stopped at an error" : "Accepted, but the run stopped before it: run the section to get its results"}>
                    <Icon name={run.tone === "error" ? "alert" : "clock"} size={11} /> accepted · {run.text}
                  </span>
                )}
                {done && !accepted && pl.status !== "rejected" && <span className="plan-sec-state">skipped</span>}
              </div>
              {missing[key] && (
                <div className="plan-warn" role="note" data-testid="plan-missing">
                  <Icon name="alert" size={11} />
                  <span>Uses {missing[key].map((m, j) => <span key={m.name}>{j ? ", " : ""}<code>{m.name}</code> from {m.from}</span>)}, which is left out: it will fail unless the kernel already has {missing[key].length === 1 ? "it" : "them"}.</span>
                </div>
              )}
              {isOpen && (
                <div className="plan-sec-body">
                  {sec.purpose && <div className="plan-purpose">{sec.purpose}</div>}
                  {sec.cells.map((c, i) => {
                    const on = planCellOn(pl, key, i);
                    const ek = `${key}:${i}`;
                    const canEdit = live && on && !busy;
                    return (
                      <div key={i} className={`plan-cell${live && !on ? " off" : ""}`}>
                        <div className="plan-cell-bar">
                          {live && nCells > 1 && (
                            <Check checked={on} disabled={busy} testId="plan-cell-check" label={`Include cell ${i + 1} of ${bare(sec.heading)}`}
                              onChange={(v) => selCell(pl.plan_id, key, i, v)} />
                          )}
                          <span className={`tag k-${c.kind}`}>{KIND_SHORT[c.kind]}</span>
                          <span style={{ flex: 1 }} />
                          {canEdit && (editing[ek]
                            ? <button type="button" className="btn ghost sm" onClick={() => setEditing({ ...editing, [ek]: false })}><Icon name="check" size={11} /> Done</button>
                            : <button type="button" className="btn ghost sm" data-testid="plan-edit-cell" onClick={() => setEditing({ ...editing, [ek]: true })}><Icon name="edit" size={11} /> Edit</button>)}
                        </div>
                        <div className={`proposal-code${editing[ek] && canEdit ? " editing" : ""}`} data-testid="plan-cell-code">
                          {editing[ek] && canEdit ? (
                            <CellEditor source={drafts[i]} kind={c.kind} autoFocus ariaLabel={`Edit ${bare(sec.heading)}, cell ${i + 1}`}
                              handlers={{ ...NOOP, onChange: (v) => edit(pl.plan_id, key, i, v), onEscape: () => setEditing({ ...editing, [ek]: false }) }} />
                          ) : (
                            <CellEditor source={drafts[i]} kind={c.kind} readOnly ariaLabel={`Proposed code: ${bare(sec.heading)}, cell ${i + 1}`} handlers={NOOP} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {pl.error && <div className="proposal-err"><Icon name="alert" size={12} /> {pl.error}</div>}
      {live && (
        <div className="proposal-actions">
          <button type="button" className={`btn sm${autoRun !== false ? " primary" : ""}`} disabled={busy || !nSel} data-testid="plan-accept-run"
            title="Add the selected sections and run them section by section, stopping at the first error. A plan is accepted once."
            onClick={() => void accept(pl.plan_id, { run: true })}>
            {busy ? <Icon name="restart" size={12} className="spin" /> : <Icon name="play" size={11} />} Accept {what} &amp; run
          </button>
          <button type="button" className={`btn sm${autoRun === false ? " primary" : ""}`} disabled={busy || !nSel} data-testid="plan-accept-all"
            title="Add the selected sections without running them. A plan is accepted once."
            onClick={() => void accept(pl.plan_id, { run: false })}>
            <Icon name="check" size={12} /> Accept {what}
          </button>
          <button type="button" className="btn ghost sm danger plan-reject" disabled={busy} data-testid="plan-reject" onClick={() => void reject(pl.plan_id)}>
            <Icon name="x" size={12} /> Reject plan
          </button>
        </div>
      )}
    </div>
  );
}
