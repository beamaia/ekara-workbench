import { useMemo, useState } from "react";
import { joinCellRefs, parseAnsi, shortenKernelPaths } from "../../lib/ansi";

const MAX_LINES = 400;

/** Monospace text with ANSI colours (classes map to --ek-ansi-* tokens). Long text is clipped with a "show all". */
export function AnsiText({ text, className = "", cellId, cellNumber }: { text: string; className?: string; cellId?: string; cellNumber?: number }) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = useMemo(() => {
    const lines = text.split("\n");
    if (all || lines.length <= MAX_LINES) return { shown: text, hidden: 0 };
    return { shown: lines.slice(0, MAX_LINES).join("\n"), hidden: lines.length - MAX_LINES };
  }, [text, all]);
  const spans = useMemo(() => parseAnsi(joinCellRefs(shown)), [shown]);
  const label = cellId ? `cell ${cellId}${cellNumber ? ` (#${cellNumber})` : ""}` : undefined;
  return (
    <>
      <pre className={`ansi ${className}`}>
        {spans.map((s, i) => {
          const cls = [s.fg !== undefined && `fg-${s.fg}`, s.bg !== undefined && `bg-${s.bg}`, s.bold && "b", s.dim && "dim", s.italic && "i", s.underline && "u"].filter(Boolean).join(" ");
          const parts = shortenKernelPaths(s.text, label);
          const body = parts.length === 1 && typeof parts[0] === "string" ? s.text
            : parts.map((p, k) => typeof p === "string" ? p : <span key={k} className="path-tag" title={p.raw}>{p.tag}</span>);
          return cls ? <span key={i} className={cls}>{body}</span> : <span key={i}>{body}</span>;
        })}
      </pre>
      {hidden > 0 && <button type="button" className="btn sm ghost show-all" onClick={() => setAll(true)}>Show {hidden.toLocaleString()} more lines</button>}
    </>
  );
}
