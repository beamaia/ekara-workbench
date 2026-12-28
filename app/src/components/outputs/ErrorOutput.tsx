import { useState } from "react";
import { AnsiText } from "./Ansi";
import { Icon } from "../common/Icon";
import { stripAnsi } from "../../lib/ansi";
import { copyText } from "../common/bits";

export function ErrorOutput({ ename, evalue, traceback, onAskAgent }: { ename: string; evalue: string; traceback: string[]; onAskAgent?: () => void }) {
  const [open, setOpen] = useState(false);
  const frames = traceback.length;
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
      {open && <AnsiText text={traceback.join("\n")} className="tb" />}
    </div>
  );
}
