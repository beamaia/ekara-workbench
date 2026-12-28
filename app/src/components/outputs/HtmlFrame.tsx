import { useEffect, useRef, useState } from "react";

const TOKEN_NAMES = ["--ek-text", "--ek-text-muted", "--ek-surface", "--ek-surface-2", "--ek-border", "--ek-font-sans", "--ek-font-mono", "--ek-accent-text"];

function tokenCss(): string {
  const cs = getComputedStyle(document.documentElement);
  return `:root{${TOKEN_NAMES.map((n) => `${n}:${cs.getPropertyValue(n)}`).join(";")}}`;
}

/**
 * HTML output in a sandboxed iframe with no scripts (sandbox="allow-same-origin" only, so the
 * parent can measure height; without allow-scripts nothing in the frame executes).
 * Theme tokens are passed in as CSS variables so outputs can follow the theme.
 */
export function HtmlFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const on = () => setTheme((x) => x + 1);
    window.addEventListener("ekara-theme", on);
    return () => window.removeEventListener("ekara-theme", on);
  }, []);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>${tokenCss()}
html,body{margin:0;background:transparent;color:var(--ek-text);font:13px/1.5 var(--ek-font-sans)}
body{padding:6px 2px}table{border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
th,td{border:1px solid var(--ek-border);padding:3px 8px;text-align:left}th{background:var(--ek-surface-2)}
a{color:var(--ek-accent-text)}code,pre{font-family:var(--ek-font-mono)}</style></head><body>${html}</body></html>`;
  void theme;
  return (
    <iframe
      ref={ref}
      className="html-frame"
      title="HTML output"
      sandbox="allow-same-origin"
      srcDoc={doc}
      style={{ height }}
      onLoad={() => {
        const d = ref.current?.contentDocument;
        if (d) setHeight(Math.min(640, Math.max(24, d.documentElement.scrollHeight + 2)));
      }}
    />
  );
}
