import { useState } from "react";
import type { ProposalData } from "../../store/reducers";
import { useApp } from "../../store/app";
import { diffLines } from "../../lib/diff";
import { Icon } from "../common/Icon";
import { CellEditor } from "../notebook/CellEditor";
import { ReviewBadge } from "./ReviewBadge";

const KIND_SHORT = { python: "py", sql: "sql", markdown: "md" } as const;
const NOOP_HANDLERS = { onChange() {}, onRun() {}, onRunAdvance() {}, onRunInsert() {}, onEscape() {}, onFocus() {} };

export function Diff({ source }: { source: string }) {
  const lines = diffLines("", source);
  return (
    <div className="diff" aria-label="Proposed code">
      {lines.map((l, i) => (
        <div key={i} className={`diff-line ${l.op === "+" ? "add" : l.op === "-" ? "del" : ""}`}>
          <span className="sign">{l.op}</span>
          <span>{l.text || " "}</span>
        </div>
      ))}
    </div>
  );
}

/** Agent's code vs what the user accepted. */
function Compare({ agent, mine }: { agent: string; mine: string }) {
  const lines = diffLines(agent, mine);
  return (
    <div className="diff" aria-label="Agent's code compared with yours">
      {lines.map((l, i) => (
        <div key={i} className={`diff-line ${l.op === "+" ? "add" : l.op === "-" ? "del" : ""}`}>
          <span className="sign">{l.op}</span>
          <span>{l.text || " "}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * A proposal from the agent: ghost cell(s) with a diff and Accept / Accept & run / Edit / Reject (TR-04).
 * The notebook ghost and the chat card are two views of one proposal: the draft lives in the store, so an
 * edit made on either is what Accept & run sends, from either (T8, MLE-r2-03, CV-r2-07).
 */
export function ProposalView({ p, variant }: { p: ProposalData; variant: "ghost" | "card" }) {
  const accept = useApp((s) => s.acceptProposal);
  const reject = useApp((s) => s.rejectProposal);
  const editProposal = useApp((s) => s.editProposal);
  const model = useApp((s) => s.settings?.model);
  const autoRun = useApp((s) => s.settings?.auto_run_accepted);
  const cells = useApp((s) => (s.activePath ? s.notebooks[s.activePath]?.cells : undefined));
  const select = useApp((s) => s.select);
  const [compare, setCompare] = useState(false);
  const busy = p.status === "accepting";
  const editing = !!p.draft;
  const drafts = p.draft ?? p.cells.map((c) => c.source);
  const after = p.cells[0]?.after;
  const afterIdx = after && cells ? cells.findIndex((c) => c.id === after) : -1;
  const where = after && afterIdx >= 0 ? `after cell ${afterIdx + 1} (${after})` : "at the end";

  if (p.status === "accepted" || p.status === "rejected") {
    const edited = p.status === "accepted" && !!p.acceptedSources;
    return (
      <div className={`proposal ${variant} done${edited ? " edited" : ""}`} data-testid="proposal" data-status={p.status} data-edited={edited || undefined}>
        <div className="done-line">
          <Icon name={p.status === "accepted" ? "check" : "x"} size={13} />
          <span>{p.status === "accepted" ? `Accepted${edited ? " with your edits" : ""} · ${p.cells.length} cell${p.cells.length === 1 ? "" : "s"} added` : "Rejected"}</span>
          {p.review?.status === "done" && (
            <span className={`review-mini r-${p.review.verdict ?? "ok"}`} title={p.review.independent ? `independent review · ${p.review.reviewer_model}` : `same-family review · not independent (${p.review.reviewer_model})`}>
              review {p.review.verdict ?? "ok"}{p.review.findings?.length ? ` · ${p.review.findings.length}` : ""}{p.review.independent ? "" : " · same family"}
            </span>
          )}
          {edited && <button type="button" className="btn ghost sm" aria-expanded={compare} onClick={() => setCompare(!compare)} data-testid="compare-edits">{compare ? "Hide changes" : "Compare with agent's code"}</button>}
          {p.status === "accepted" && p.acceptedCellIds?.[0] && (
            <button type="button" className="btn ghost sm" onClick={() => {
              select(p.acceptedCellIds![0]);
              document.querySelector(`[data-cell-id="${p.acceptedCellIds![0]}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
            }}>Show cell</button>
          )}
        </div>
        {edited && compare && p.cells.map((c, i) => <Compare key={i} agent={c.source} mine={p.acceptedSources![i] ?? c.source} />)}
      </div>
    );
  }

  const edited = editing && drafts.some((d, i) => d !== p.cells[i].source);
  return (
    <div className={`proposal ${variant}${editing ? " is-editing" : ""}`} data-testid="proposal" data-status={p.status} data-proposal-id={p.proposal_id}>
      <div className="proposal-head">
        <span className="avatar a-agent"><Icon name="spark" size={11} /></span>
        <span className="proposal-title">Proposed {p.cells.length === 1 ? "cell" : `${p.cells.length} cells`}</span>
        <span className="pill s-queued" title="Nothing runs until you accept">not run</span>
        {edited && <span className="pill s-running" title="You changed the agent's code; Accept sends your version">edited</span>}
        {p.cells.length === 1 && <span className={`tag k-${p.cells[0].kind}`}>{KIND_SHORT[p.cells[0].kind]}</span>}
        {variant === "card" && (
          <button type="button" className="icon-btn sm proposal-show" title="Show in notebook" aria-label="Show in notebook" onClick={() => {
            const el = document.querySelector<HTMLElement>(`.proposal.ghost[data-proposal-id="${p.proposal_id}"]`);
            el?.scrollIntoView({ block: "center", behavior: "smooth" });
            el?.classList.add("flash");
            setTimeout(() => el?.classList.remove("flash"), 1200);
          }}><Icon name="external" size={13} /></button>
        )}
      </div>
      <div className="proposal-where hint">{where} · by {model ?? "agent"}</div>
      {p.rationale && <div className="proposal-why">{p.rationale}</div>}
      <ReviewBadge review={p.review} />
      {p.cells.map((c, i) => (
        <div key={i} className="proposal-cell">
          {p.cells.length > 1 && <div className="proposal-cell-kind"><span className={`tag k-${c.kind}`}>{KIND_SHORT[c.kind]}</span><span className="hint">cell {i + 1} of {p.cells.length}</span></div>}
          {editing ? (
            <div className="proposal-editor">
              <CellEditor source={drafts[i]} kind={c.kind} autoFocus={i === 0 && variant === "ghost"} ariaLabel="Edit proposed cell"
                handlers={{
                  onChange: (v) => editProposal(p.proposal_id, (useApp.getState().proposals[p.proposal_id]?.draft ?? drafts).map((x, k) => (k === i ? v : x))),
                  onRun: () => void accept(p.proposal_id, true),
                  onRunAdvance: () => void accept(p.proposal_id, true),
                  onRunInsert: () => {},
                  onEscape: () => {},
                  onFocus: () => {},
                }} />
            </div>
          ) : (
            // New cells read as code, in the same editor theme as notebook cells (DES-r1-09).
            <div className="proposal-code" data-testid="proposal-code">
              <CellEditor source={c.source} kind={c.kind} readOnly ariaLabel="Proposed code" handlers={NOOP_HANDLERS} />
            </div>
          )}
        </div>
      ))}
      {editing && variant === "card" && <div className="hint">Editing here and in the notebook is the same draft.</div>}
      {p.status === "error" && <div className="proposal-err"><Icon name="alert" size={12} /> {p.error}</div>}
      <div className="proposal-actions">
        <button type="button" className={`btn sm${autoRun !== false ? " primary" : ""}`} disabled={busy} data-testid="accept-run" title="Add the cell, run it, and let the agent continue with the result" onClick={() => void accept(p.proposal_id, true)}>
          {busy ? <Icon name="restart" size={12} className="spin" /> : <Icon name="play" size={11} />} {edited ? "Accept edited & run" : "Accept & run"}
        </button>
        <button type="button" className={`btn sm${autoRun === false ? " primary" : ""}`} disabled={busy} data-testid="accept" title="Add the cell without running it" onClick={() => void accept(p.proposal_id, false)}>
          <Icon name="check" size={12} /> {edited ? "Accept edited" : "Accept"}
        </button>
        <button type="button" className={`btn ghost sm${editing ? " on" : ""}`} disabled={busy} aria-pressed={editing} data-testid="edit-proposal"
          onClick={() => editProposal(p.proposal_id, editing ? undefined : p.cells.map((c) => c.source))}>
          <Icon name="edit" size={12} /> {editing ? "Discard edit" : "Edit"}
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn ghost sm danger" disabled={busy} data-testid="reject" onClick={() => void reject(p.proposal_id)}>
          <Icon name="x" size={12} /> Reject
        </button>
      </div>
    </div>
  );
}
