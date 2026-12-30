import { useState } from "react";
import { AnsiText } from "./Ansi";
import { Icon } from "../common/Icon";
import { stripAnsi } from "../../lib/ansi";
import { copyText } from "../common/bits";

export function ErrorOutput({ ename, evalue, traceback, onAskAgent, cellId, cellNumber }: { ename: string; evalue: string; traceback: string[]; onAskAgent?: () => void; cellId?: string; cellNumber?: number }) {
  const [open, setOpen] = useState(false);
  const frames = traceback.length;
  if (ename === "KernelDied" || ename === "Interrupted" || ename === "KeyboardInterrupt") {
    const dead = ename === "KernelDied";
    return (
      <div className={`err-out ${dead ? "dead" : "interrupted"}`} data-testid={dead ? "kernel-died" : "interrupted"} role="status">
        <div className="err-head">
          <Icon name={dead ? "alert" : "stop"} size={14} />
          <span className="err-title">{dead ? "Kernel died" : "Interrupted"}</span>
        </div>
        <div className="err-msg">{dead ? "The kernel stopped. All variables are lost; the next run starts a fresh kernel." : stripAnsi(evalue) || "You stopped this run. Output above is partial."}</div>
        {dead && <div className="hint" title="Other cells show never run because their variables went with the kernel; their old outputs stay visible and citable. Output printed just before the crash may be missing if it wasn't flushed (print(..., flush=True)).">Run all to rebuild state.</div>}
      </div>
    );
  }
  return (
    <div className="err-out" data-testid="error-output">
      <div className="err-head">
        <Icon name="alert" size={14} />
        <span className="err-name">{ename}</span>
        {evalue && <span className="err-value">{stripAnsi(evalue)}</span>}
      </div>
      <div className="err-actions">
        {frames > 0 && (
          <button type="button" className="btn ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? "chevronDown" : "chevronRight"} size={12} /> Traceback ({frames} {frames === 1 ? "line" : "lines"})
          </button>
        )}
        {onAskAgent && <button type="button" className="btn ghost sm" onClick={onAskAgent}><Icon name="spark" size={12} /> Ask agent to fix</button>}
        <button type="button" className="btn ghost sm" onClick={() => void copyText(`${ename}: ${stripAnsi(evalue)}\n\n${traceback.map(stripAnsi).join("\n")}`)}><Icon name="copy" size={12} /> Copy</button>
      </div>
      {open && <AnsiText text={traceback.join("\n")} className="tb" cellId={cellId} cellNumber={cellNumber} />}
    </div>
  );
}
