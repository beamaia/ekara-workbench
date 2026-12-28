import { useMemo, useState } from "react";
import { parseAnsi } from "../../lib/ansi";

const MAX_LINES = 400;

/** Monospace text with ANSI colours (classes map to --ek-ansi-* tokens). Long text is clipped with a "show all". */
export function AnsiText({ text, className = "" }: { text: string; className?: string }) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = useMemo(() => {
    const lines = text.split("\n");
    if (all || lines.length <= MAX_LINES) return { shown: text, hidden: 0 };
    return { shown: lines.slice(0, MAX_LINES).join("\n"), hidden: lines.length - MAX_LINES };
  }, [text, all]);
  const spans = useMemo(() => parseAnsi(shown), [shown]);
  return (
    <>
      <pre className={`ansi ${className}`}>
        {spans.map((s, i) => {
          const cls = [s.fg !== undefined && `fg-${s.fg}`, s.bg !== undefined && `bg-${s.bg}`, s.bold && "b", s.dim && "dim", s.italic && "i", s.underline && "u"].filter(Boolean).join(" ");
          return cls ? <span key={i} className={cls}>{s.text}</span> : s.text;
        })}
      </pre>
      {hidden > 0 && <button type="button" className="btn sm ghost show-all" onClick={() => setAll(true)}>Show {hidden.toLocaleString()} more lines</button>}
    </>
  );
}
