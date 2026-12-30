import { useEffect, useRef, useState } from "react";
import type { PlanData } from "../../store/reducers";
import { planCellOn, planOpen, planSelection } from "../../store/reducers";
import { useApp } from "../../store/app";
import { Icon } from "../common/Icon";
import { CellEditor } from "../notebook/CellEditor";
import { ReviewBadge } from "./ReviewBadge";

const KIND_SHORT = { python: "py", sql: "sql", markdown: "md" } as const;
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
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const busy = pl.status === "accepting";
  const live = planOpen(pl);
  const done = !live;
  const total = pl.sections.length;
  const sel = planSelection(pl);
  const nSel = sel.section_keys.length;
  const nAccepted = pl.accepted.length;
  const statusText = pl.status === "rejected" ? "rejected"
    : pl.status === "accepted" ? "all sections accepted"
    : pl.status === "partially_accepted" ? `${nAccepted} of ${total} sections accepted`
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
          const edited = !!pl.drafts[key] && drafts.some((d, i) => d !== sec.cells[i]?.source);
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
                {done && accepted && <span className="plan-sec-state ok"><Icon name="check" size={11} /> accepted</span>}
                {done && !accepted && pl.status !== "rejected" && <span className="plan-sec-state">skipped</span>}
              </div>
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
