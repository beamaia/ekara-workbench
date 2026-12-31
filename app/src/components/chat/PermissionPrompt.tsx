import { useRef } from "react";
import { createPortal } from "react-dom";
import { useApp } from "../../store/app";
import { pendingPermission, type PermissionData } from "../../store/reducers";
import { containEvents, useOverlay } from "../common/overlay";
import { Icon } from "../common/Icon";
import { displayToolName, outsideProject, rememberScope } from "../../lib/claudeCode";

/** Mounted once; shows the oldest open Claude Code permission request, if any (v0.8, doc 08 §Permissions). */
export function PermissionPrompts() {
  const pr = useApp((s) => pendingPermission(s));
  const waiting = useApp((s) => Object.values(s.permissions).filter((x) => x.status === "pending" || x.status === "answering").length);
  return pr ? <PermissionPrompt key={pr.request_id} pr={pr} queued={waiting - 1} /> : null;
}

/**
 * Keyboard-first: focus starts on Deny, so Enter is the safe answer. A allows once, S allows for this session,
 * D or Escape denies. It sits on the overlay stack, so notebook shortcuts are inert and focus stays inside.
 */
function PermissionPrompt({ pr, queued }: { pr: PermissionData; queued: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const answer = useApp((s) => s.answerPermission);
  const root = useApp((s) => s.hello?.project.root);
  const turnMsg = useApp((s) => s.turns[pr.turn_id]?.message);
  const busy = pr.status === "answering";
  const respond = (allow: boolean, session = false) => { if (!busy) void answer(pr.request_id, allow, session); };
  useOverlay(ref, () => respond(false), { initial: "[data-testid=perm-deny]" });
  const outside = outsideProject(pr.path, root);
  const canRemember = pr.can_remember !== false;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "a") { e.preventDefault(); respond(true); }
    else if (k === "s" && canRemember) { e.preventDefault(); respond(true, true); }
    else if (k === "d") { e.preventDefault(); respond(false); }
  };
  const tool = displayToolName(pr.tool);
  return createPortal(
    <div className="overlay perm-overlay" {...containEvents}>
      <div className="dialog perm-dialog" ref={ref} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="perm-title" aria-describedby="perm-desc"
        data-testid="permission-prompt" onKeyDown={onKey}>
        <div className="dialog-head">
          <span className="perm-badge"><Icon name="shield" size={14} /></span>
          <h2 id="perm-title">Allow <span className="mono">{tool}</span>?</h2>
          <span style={{ flex: 1 }} />
          {queued > 0 && <span className="pill s-stale" title="More requests are waiting after this one">+{queued} waiting</span>}
        </div>
        <div className="dialog-body perm-body">
          <p id="perm-desc" className="perm-summary" data-testid="perm-summary">{pr.summary}</p>
          {pr.reason && !pr.summary.toLowerCase().includes(pr.reason.toLowerCase()) && <p className="perm-reason hint" data-testid="perm-reason">{pr.reason}</p>}
          {pr.path && (
            <div className="perm-path-wrap">
              <span className="perm-k">{outside ? "Outside the project" : "Path"}</span>
              <code className="perm-path" data-testid="perm-path">{pr.path}</code>
            </div>
          )}
          <dl className="perm-meta">
            <dt>Tool</dt><dd className="mono">{pr.tool}</dd>
            <dt>Agent</dt><dd>Claude Code (your install){turnMsg ? <> · <span className="hint">“{turnMsg.length > 60 ? `${turnMsg.slice(0, 60)}…` : turnMsg}”</span></> : null}</dd>
          </dl>
          {canRemember && <p className="perm-scope hint" data-testid="perm-scope">“Allow for this session” covers {rememberScope(pr)} until this conversation’s Claude Code session ends.</p>}
          {pr.error && <div className="proposal-err" role="alert"><Icon name="alert" size={12} /> {pr.error}</div>}
        </div>
        <div className="dialog-foot perm-foot">
          <button type="button" className="btn" disabled={busy} data-testid="perm-deny" onClick={() => respond(false)}>
            Deny <span className="kbd" aria-hidden>D</span>
          </button>
          <span style={{ flex: 1 }} />
          {canRemember && (
            <button type="button" className="btn" disabled={busy} data-testid="perm-allow-session" onClick={() => respond(true, true)}
              title={`Allow ${rememberScope(pr)} for the rest of this conversation's Claude Code session`}>
              Allow for this session <span className="kbd" aria-hidden>S</span>
            </button>
          )}
          <button type="button" className="btn primary" disabled={busy} data-testid="perm-allow" onClick={() => respond(true)}>
            {busy ? <Icon name="restart" size={12} className="spin" /> : null} Allow once <span className="kbd" aria-hidden>A</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
