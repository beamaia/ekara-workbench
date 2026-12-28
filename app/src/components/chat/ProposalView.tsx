import { useState } from "react";
import type { ProposalData } from "../../store/reducers";
import { useApp } from "../../store/app";
import { diffLines } from "../../lib/diff";
import { Icon } from "../common/Icon";
import { CellEditor } from "../notebook/CellEditor";
import { ReviewBadge } from "./ReviewBadge";

function Diff({ source }: { source: string }) {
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

/** A proposal from the agent: ghost cell(s) with a diff and Accept / Accept & run / Edit / Reject (TR-04). */
export function ProposalView({ p, variant }: { p: ProposalData; variant: "ghost" | "card" }) {
  const accept = useApp((s) => s.acceptProposal);
  const reject = useApp((s) => s.rejectProposal);
  const model = useApp((s) => s.settings?.model);
  const autoRun = useApp((s) => s.settings?.auto_run_accepted);
  const cells = useApp((s) => (s.activePath ? s.notebooks[s.activePath]?.cells : undefined));
  const select = useApp((s) => s.select);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<string[]>(() => p.cells.map((c) => c.source));
  const busy = p.status === "accepting";
  const after = p.cells[0]?.after;
  const afterIdx = after && cells ? cells.findIndex((c) => c.id === after) : -1;
  const where = after && afterIdx >= 0 ? `after cell ${afterIdx + 1} (${after})` : "at the end";

  if (p.status === "accepted" || p.status === "rejected") {
    return (
      <div className={`proposal ${variant} done`} data-testid="proposal" data-status={p.status}>
        <Icon name={p.status === "accepted" ? "check" : "x"} size={13} />
        <span>{p.status === "accepted" ? `Accepted · ${p.cells.length} cell${p.cells.length === 1 ? "" : "s"} added` : "Rejected"}</span>
        {p.review?.status === "done" && (
          <span className={`review-mini r-${p.review.verdict ?? "ok"}`} title={p.review.independent ? `independent review · ${p.review.reviewer_model}` : `same-family review · not independent (${p.review.reviewer_model})`}>
            review {p.review.verdict ?? "ok"}{p.review.findings?.length ? ` · ${p.review.findings.length}` : ""}{p.review.independent ? "" : " · same family"}
          </span>
        )}
        {p.status === "accepted" && p.acceptedCellIds?.[0] && (
          <button type="button" className="btn ghost sm" onClick={() => {
            select(p.acceptedCellIds![0]);
            document.querySelector(`[data-cell-id="${p.acceptedCellIds![0]}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
          }}>Show cell</button>
        )}
      </div>
    );
  }

  const edited = editing && drafts.some((d, i) => d !== p.cells[i].source);
  return (
    <div className={`proposal ${variant}`} data-testid="proposal" data-status={p.status} data-proposal-id={p.proposal_id}>
      <div className="proposal-head">
        <span className="avatar a-agent"><Icon name="spark" size={11} /></span>
        <span className="proposal-title">Proposed {p.cells.length === 1 ? "cell" : `${p.cells.length} cells`}</span>
        <span className="pill s-queued" title="Nothing runs until you accept">not run</span>
        <span className="proposal-where hint">{where} · by {model ?? "agent"}</span>
        {variant === "card" && (
          <button type="button" className="link-btn proposal-show" onClick={() => {
            const el = document.querySelector<HTMLElement>(`.proposal.ghost[data-proposal-id="${p.proposal_id}"]`);
            el?.scrollIntoView({ block: "center", behavior: "smooth" });
            el?.classList.add("flash");
            setTimeout(() => el?.classList.remove("flash"), 1200);
          }}>show in notebook</button>
        )}
      </div>
      {p.rationale && <div className="proposal-why">{p.rationale}</div>}
      <ReviewBadge review={p.review} />
      {p.cells.map((c, i) => (
        <div key={i} className="proposal-cell">
          <div className="proposal-cell-kind"><span className={`tag k-${c.kind}`}>{c.kind}</span>{p.cells.length > 1 && <span className="hint">cell {i + 1} of {p.cells.length}</span>}</div>
          {editing ? (
            <div className="proposal-editor">
              <CellEditor source={drafts[i]} kind={c.kind} autoFocus={i === 0} ariaLabel="Edit proposed cell"
                handlers={{
                  onChange: (v) => setDrafts((d) => d.map((x, k) => (k === i ? v : x))),
                  onRun: () => void accept(p.proposal_id, true, drafts),
                  onRunAdvance: () => void accept(p.proposal_id, true, drafts),
                  onRunInsert: () => {},
                  onEscape: () => setEditing(false),
                  onFocus: () => {},
                }} />
            </div>
          ) : (
            <Diff source={c.source} />
          )}
        </div>
      ))}
      {p.status === "error" && <div className="proposal-err"><Icon name="alert" size={12} /> {p.error}</div>}
      <div className="proposal-actions">
        <button type="button" className={`btn sm${autoRun !== false ? " primary" : ""}`} disabled={busy} data-testid="accept-run" onClick={() => void accept(p.proposal_id, true, editing ? drafts : undefined)}>
          {busy ? <Icon name="restart" size={12} className="spin" /> : <Icon name="play" size={11} />} {edited ? "Accept edited & run" : "Accept & run"}
        </button>
        <button type="button" className={`btn sm${autoRun === false ? " primary" : ""}`} disabled={busy} data-testid="accept" onClick={() => void accept(p.proposal_id, false, editing ? drafts : undefined)}>
          <Icon name="check" size={12} /> {edited ? "Accept edited" : "Accept"}
        </button>
        <button type="button" className={`btn ghost sm${editing ? " on" : ""}`} disabled={busy} aria-pressed={editing} onClick={() => { setEditing(!editing); setDrafts(p.cells.map((c) => c.source)); }}>
          <Icon name="edit" size={12} /> {editing ? "Cancel edit" : "Edit"}
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn ghost sm danger" disabled={busy} data-testid="reject" onClick={() => void reject(p.proposal_id)}>
          <Icon name="x" size={12} /> Reject
        </button>
      </div>
      <div className="hint">“Accept &amp; run” runs the cell and lets the agent continue with the result. “Accept” only adds it.</div>
    </div>
  );
}
