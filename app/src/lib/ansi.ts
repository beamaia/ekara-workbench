// Minimal ANSI SGR parser for stream and traceback output. Colours map to --ek-ansi-* tokens.
export interface AnsiSpan {
  text: string;
  fg?: number; // 0..15
  bg?: number;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

/** Applies carriage returns the way a terminal would: text after `\r` overwrites the line. */
export function applyCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      let out = "";
      for (const p of parts) out = p + out.slice(p.length);
      return out;
    })
    .join("\n");
}

// eslint-disable-next-line no-control-regex
const ESC = /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]/g;

export function parseAnsi(input: string): AnsiSpan[] {
  const text = applyCarriageReturns(input);
  const spans: AnsiSpan[] = [];
  let state: Omit<AnsiSpan, "text"> = {};
  let last = 0;
  const push = (s: string) => {
    if (!s) return;
    const prev = spans[spans.length - 1];
    if (prev && sameStyle(prev, state)) prev.text += s;
    else spans.push({ text: s, ...state });
  };
  for (const m of text.matchAll(ESC)) {
    push(text.slice(last, m.index));
    last = m.index! + m[0].length;
    if (m[2] !== "m") continue; // cursor movement etc: drop
    const codes = (m[1] || "0").split(";").map((x) => (x === "" ? 0 : Number(x)));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) state = {};
      else if (c === 1) state = { ...state, bold: true };
      else if (c === 2) state = { ...state, dim: true };
      else if (c === 3) state = { ...state, italic: true };
      else if (c === 4) state = { ...state, underline: true };
      else if (c === 22) state = { ...state, bold: false, dim: false };
      else if (c === 23) state = { ...state, italic: false };
      else if (c === 24) state = { ...state, underline: false };
      else if (c >= 30 && c <= 37) state = { ...state, fg: c - 30 };
      else if (c >= 90 && c <= 97) state = { ...state, fg: c - 90 + 8 };
      else if (c === 39) state = { ...state, fg: undefined };
      else if (c >= 40 && c <= 47) state = { ...state, bg: c - 40 };
      else if (c >= 100 && c <= 107) state = { ...state, bg: c - 100 + 8 };
      else if (c === 49) state = { ...state, bg: undefined };
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) {
        const n = codes[i + 2];
        if (n !== undefined && n < 16) state = { ...state, [c === 38 ? "fg" : "bg"]: n };
        i += 2;
      } else if ((c === 38 || c === 48) && codes[i + 1] === 2) i += 4;
    }
  }
  push(text.slice(last));
  return spans;
}

function sameStyle(a: Omit<AnsiSpan, "text">, b: Omit<AnsiSpan, "text">) {
  return a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.dim === !!b.dim && !!a.italic === !!b.italic && !!a.underline === !!b.underline;
}

export function stripAnsi(s: string): string {
  return applyCarriageReturns(s).replace(ESC, "");
}

/**
 * Kernel noise in stderr and tracebacks (DES-r1-21): the scratch file the kernel compiles a cell into, and
 * "Cell In[25]". Both are rewritten for display to "cell" references; copy keeps the raw text.
 */
export type PathPart = string | { tag: string; raw: string };
const SCRATCH = /(?:[^\s"'():]*\/)?(?:\.ekara\/scratch\/[^\s"':]*?\/)?ipykernel_\d+\/\d+\.py:(\d+)|Cell In\[\d+\], line (\d+)|(?:[^\s"'(]*\/)site-packages\//g;
export function shortenKernelPaths(text: string, cellId?: string): PathPart[] {
  const out: PathPart[] = [];
  let last = 0;
  for (const m of text.matchAll(SCRATCH)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    if (m[1]) out.push({ tag: `cell:${m[1]}`, raw: m[0] });
    else if (m[2]) out.push({ tag: cellId ? `${/^cell /.test(cellId) ? cellId : `cell ${cellId}`}, line ${m[2]}` : `this cell, line ${m[2]}`, raw: m[0] });
    else out.push({ tag: "site-packages/", raw: m[0] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * IPython colours "Cell" and "In[8], line 1" as separate ANSI runs, so the per-span rewrite never sees the
 * whole phrase (DES-r2-05). Drop the escape codes inside the phrase; the colour set before it still applies.
 */
const SGR = "(?:\\x1b\\[[\\d;]*m)*";
const CELL_REF = new RegExp(`Cell${SGR}\\s+${SGR}In\\[(\\d+)\\]${SGR},\\s*${SGR}line\\s+${SGR}(\\d+)`, "g");
export function joinCellRefs(text: string): string {
  return text.includes("\x1b") ? text.replace(CELL_REF, "Cell In[$1], line $2") : text;
}
