import type { Cell } from "../rpc/types";

export const PIN_RE = /@((?:run:[\w\-.]+)|(?:c[0-9a-zA-Z]{3,}(?:\.output)?))/g;

/** Extracts pins (`@c1a2b3c`, `@c1a2b3c.output`, `@run:<id>`) from a message, deduplicated. */
export function extractPins(message: string): string[] {
  return [...new Set([...message.matchAll(PIN_RE)].map((m) => m[1]))];
}

/** The `@query` being typed at the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\w.:-]*)$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

export interface MentionOption {
  value: string; // without @
  label: string;
  detail: string;
}

export function mentionOptions(cells: Cell[], hasOutput: (id: string) => boolean, query: string): MentionOption[] {
  const q = query.toLowerCase();
  const opts: MentionOption[] = [];
  cells.forEach((c, i) => {
    const first = c.source.split("\n").find((l) => l.trim()) ?? "(empty)";
    opts.push({ value: c.id, label: `@${c.id}`, detail: `cell ${i + 1} · ${c.kind} · ${first.slice(0, 48)}` });
    if (hasOutput(c.id)) opts.push({ value: `${c.id}.output`, label: `@${c.id}.output`, detail: `output digest of cell ${i + 1} · ${c.kind}` });
  });
  return opts.filter((o) => !q || o.value.toLowerCase().includes(q) || o.detail.toLowerCase().includes(q)).slice(0, 12);
}

export function insertMention(text: string, start: number, caret: number, value: string): { text: string; caret: number } {
  const ins = `@${value} `;
  return { text: text.slice(0, start) + ins + text.slice(caret), caret: start + ins.length };
}
