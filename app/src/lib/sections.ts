/**
 * Notebook sections (spec 15, NB-13): derived from headings, never stored.
 * - A section starts at a markdown cell whose first non-blank line is an ATX heading (# to ###).
 * - It runs until the next heading cell of the same or a higher level, or to the end.
 * - Cells before the first heading form the implicit "preamble" section, which has no header.
 * - Sections nest: a ## inside a # is a child.
 * The core sends the same list (v0.7 `sections`); the UI derives it too, so a local edit is reflected at once.
 */
import type { Cell, CellState } from "../rpc/types";

export interface SectionStates { ok: number; stale: number; error: number; never_run: number; running: number }
export interface Section {
  id: string;
  title: string;
  /** 1–3 for headings; 0 for the preamble (as the core, v0.7) */
  level: 0 | 1 | 2 | 3;
  cell_ids: string[];
  own_cell_ids: string[];
  children: string[];
  states: SectionStates;
  /** UI only: the parent section id, if any */
  parent?: string;
}

const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;

/** The heading of a markdown cell (level and text), or null. Only the first non-blank line counts. */
export function headingOf(cell: Pick<Cell, "kind" | "source">): { level: 1 | 2 | 3; title: string } | null {
  if (cell.kind !== "markdown") return null;
  const first = cell.source.split("\n").find((l) => l.trim() !== "");
  if (!first) return null;
  const m = HEADING.exec(first.trim());
  return m ? { level: m[1].length as 1 | 2 | 3, title: m[2].replace(/[*_`]/g, "") } : null;
}

/** The markdown body without its first heading line (the section header shows the title). */
export function bodyWithoutHeading(source: string): string {
  const lines = source.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  return i < 0 ? "" : lines.slice(i + 1).join("\n").replace(/^\s*\n/, "");
}

function bucket(states: Record<string, CellState | undefined>, cells: Cell[], ids: string[]): SectionStates {
  const out: SectionStates = { ok: 0, stale: 0, error: 0, never_run: 0, running: 0 };
  const byId = new Map(cells.map((c) => [c.id, c]));
  for (const id of ids) {
    const c = byId.get(id);
    if (!c || c.kind === "markdown") continue;
    const s = states[id] ?? "never_run";
    if (s === "ok") out.ok++;
    // As the core (v0.7): code cells only; interrupted and dead count as error, queued as running.
    else if (s === "stale") out.stale++;
    else if (s === "error" || s === "dead" || s === "interrupted") out.error++;
    else if (s === "running" || s === "queued") out.running++;
    else out.never_run++;
  }
  return out;
}

/** A flat list of sections in document order (preamble first when it has cells). */
export function deriveSections(cells: Cell[], states: Record<string, CellState | undefined> = {}): Section[] {
  const out: Section[] = [];
  const stack: Section[] = [];
  let preamble: Section | null = null;
  for (const c of cells) {
    const h = headingOf(c);
    if (h) {
      while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
      const parent = stack[stack.length - 1];
      const s: Section = { id: c.id, title: h.title, level: h.level, cell_ids: [c.id], own_cell_ids: [c.id], children: [], states: bucket({}, [], []), parent: parent?.id };
      for (const a of stack) a.cell_ids.push(c.id);
      parent?.children.push(s.id);
      stack.push(s);
      out.push(s);
      continue;
    }
    if (!stack.length) {
      if (!preamble) { preamble = { id: "preamble", title: "", level: 0, cell_ids: [], own_cell_ids: [], children: [], states: bucket({}, [], []) }; out.unshift(preamble); }
      preamble.cell_ids.push(c.id);
      preamble.own_cell_ids.push(c.id);
      continue;
    }
    for (const a of stack) a.cell_ids.push(c.id);
    stack[stack.length - 1].own_cell_ids.push(c.id);
  }
  for (const s of out) s.states = bucket(states, cells, s.cell_ids);
  return out;
}

/** "3 ok · 1 stale" (only the non-zero parts; "no code" when there is none). */
export function stateSummary(s: SectionStates): string {
  const parts: string[] = [];
  if (s.running) parts.push(`${s.running} running`);
  if (s.error) parts.push(`${s.error} error${s.error === 1 ? "" : "s"}`);
  if (s.stale) parts.push(`${s.stale} stale`);
  if (s.ok) parts.push(`${s.ok} ok`);
  if (s.never_run) parts.push(`${s.never_run} not run`);
  return parts.join(" · ") || "no code";
}

/** DES-r3-03: the worst state and its count ("1 err", "2 stale", "3 ok"), for narrow places; the full text goes in a title. */
export function compactSummary(s: SectionStates): string {
  if (s.running) return `${s.running} running`;
  if (s.error) return `${s.error} err`;
  if (s.stale) return `${s.stale} stale`;
  if (s.never_run) return `${s.never_run} not run`;
  if (s.ok) return `${s.ok} ok`;
  return "no code";
}

/** The dominant state, for a dot: running > error > stale > never_run > ok. */
export function stateTone(s: SectionStates): "running" | "error" | "stale" | "never_run" | "ok" | "empty" {
  if (s.running) return "running";
  if (s.error) return "error";
  if (s.stale) return "stale";
  if (s.never_run) return "never_run";
  if (s.ok) return "ok";
  return "empty";
}

/** The innermost section that contains a cell (not the preamble). */
export function sectionOfCell(sections: Section[], cellId: string | null): Section | undefined {
  if (!cellId) return undefined;
  let best: Section | undefined;
  for (const s of sections) if (s.id !== "preamble" && s.cell_ids.includes(cellId) && (!best || s.level > best.level || s.cell_ids.length < best.cell_ids.length)) best = s;
  return best;
}

/** Cells hidden because a section that contains them (not as its heading) is collapsed. */
export function hiddenCells(sections: Section[], collapsed: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const s of sections) if (collapsed.has(s.id)) for (const id of s.cell_ids) if (id !== s.id) out.add(id);
  return out;
}

/**
 * Where `section.move` should put a section to move it one place up or down among its siblings: the cell id it
 * goes after (null = the top), or undefined when it can't move.
 */
export function moveTarget(cells: Cell[], sections: Section[], s: Section, dir: -1 | 1): string | null | undefined {
  const sib = sections.filter((x) => x.id !== "preamble" && x.parent === s.parent);
  const i = sib.findIndex((x) => x.id === s.id);
  const other = sib[i + dir];
  if (!other) return undefined;
  const order = cells.map((c) => c.id);
  if (dir === 1) return other.cell_ids[other.cell_ids.length - 1];
  const at = order.indexOf(other.id);
  return at > 0 ? order[at - 1] : null;
}
