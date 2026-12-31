import { useState } from "react";
import type { ReviewSummary } from "../../rpc/types";
import { useApp, errorText } from "../../store/app";
import { Icon } from "../common/Icon";

/** Cross-model review of a proposal (TR-10–12): verdict, independence label and findings. */
export function ReviewBadge({ review }: { review?: ReviewSummary }) {
  const call = useApp((s) => s.call);
  const openDrawer = useApp((s) => s.openDrawer);
  const toast = useApp((s) => s.toast);
  const [open, setOpen] = useState(false);
  if (!review) return null;
  const who = review.reviewer_model ? (review.independent ? `independent review · ${review.reviewer_model}` : `same-family review · not independent (${review.reviewer_model})`) : "";
  const details = () =>
    call("review.get", { review_id: review.review_id }).then(
      (r) => openDrawer({ kind: "code", title: `Review ${review.review_id}`, code: JSON.stringify(r, null, 2), language: "json" }),
      (e) => toast(`Could not load the review: ${errorText(e)}`, "error"),
    );
  if (review.status === "pending")
    return <div className="review r-pending" data-testid="review"><Icon name="restart" size={12} className="spin" /> <b>review pending</b><span className="hint">You can accept before it finishes.</span></div>;
  if (review.status === "unavailable")
    // One quiet line, not a box: the absence of a reviewer is information, not an event (DES-r1-09).
    return <div className="review-none" data-testid="review" title={`${(review.reason ?? "").replace(/^no reviewer available:?\s*/i, "") || "no review model is configured"}. Set a review model in Settings for a second opinion.`}><Icon name="info" size={11} /> No reviewer configured</div>;
  if (review.status === "error")
    return <div className="review r-error" data-testid="review"><Icon name="alert" size={12} /> <b>review failed</b><span className="hint">{review.reason}</span></div>;
  const findings = review.findings ?? [];
  const verdict = review.verdict ?? "ok";
  return (
    <div className={`review r-${verdict}${review.independent ? "" : " same"}`} data-testid="review" data-verdict={verdict}>
      <div className="review-line">
        <Icon name={verdict === "ok" ? "check" : "alert"} size={12} />
        <b>{verdict === "ok" ? "review ok" : verdict === "concerns" ? `review: ${findings.length} concern${findings.length === 1 ? "" : "s"}` : "review: reject"}</b>
        <span className={`review-who${review.independent ? "" : " warn"}`} title="TR-12: independent only when the reviewer's model family differs from the author's">{who}</span>
        <span style={{ flex: 1 }} />
        {findings.length > 0 && <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "hide" : "findings"}</button>}
        <button type="button" className="link-btn" onClick={() => void details()}>details</button>
      </div>
      {open && (
        <ul className="review-findings">
          {findings.map((f, i) => (
            <li key={i}><span className={`sev sev-${f.severity}`}>{f.severity}</span>{f.path && <span className="mono hint">{f.path}</span>}{f.line !== undefined && <span className="mono hint">line {f.line}</span>}<span className="mono hint">{f.kind}</span> {f.text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
