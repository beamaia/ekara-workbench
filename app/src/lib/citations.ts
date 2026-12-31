import type { Citation } from "../rpc/types";

/** The core's marker pattern (core/src/ekara_core/agent/citations.py `MARKER`), so both count the same markers. */
export const MARKER_RE = /⟦run:([^⟧\s]*)⟧/g;

export type AnswerSegment =
  | { type: "text"; text: string }
  | { type: "cite"; run_id: string; marker: string; valid: boolean; reason?: string; figure?: string; runStatus?: string }
  | { type: "uncited"; text: string };

/**
 * Where an answer is up to, across the pieces it is rendered in (markdown splits it into many text runs).
 * The core returns one citation per marker, in the order the markers appear in the answer. Markers to the
 * same run are the same string, so a marker is matched by occurrence: the n-th `⟦run:x⟧` in the answer is
 * the n-th citation whose marker is `⟦run:x⟧` (DA-r6 M1, MLE-r6-02: matching by string gave every chip the
 * first verdict, and a wrong number the green check of a right one).
 */
export interface CiteCursor { seen: Map<string, number> }
export const newCursor = (): CiteCursor => ({ seen: new Map() });

function nextCitation(marker: string, citations: Citation[], cursor: CiteCursor): Citation | undefined {
  const n = cursor.seen.get(marker) ?? 0;
  cursor.seen.set(marker, n + 1);
  return citations.filter((c) => c.marker === marker)[n];
}

/** Counts the markers in text that is shown without chips (code), so later chips keep their place. */
export function skipMarkers(text: string, cursor: CiteCursor): void {
  for (const m of text.matchAll(MARKER_RE)) cursor.seen.set(m[0], (cursor.seen.get(m[0]) ?? 0) + 1);
}

/**
 * Splits an agent answer into text, citation chips and uncited figures.
 * - A marker takes the verdict of its own citation (by occurrence, see `CiteCursor`); pass one cursor to
 *   every piece of one answer, in order.
 * - A marker with no citation of its own is shown as invalid ("not verified"): never another marker's verdict.
 * - Each string in `uncited` is highlighted wherever it appears outside markers, except the figure that a
 *   valid chip right after it verifies.
 * - v0.7.1: a valid marker with `run_status` is a reference to a run that did not finish ok (no figure is claimed
 *   from it): it renders as a neutral chip, neither verified nor invalid (CV-r5 minor 4).
 */
export function segmentAnswer(text: string, citations: Citation[] = [], uncited: string[] = [], verified = true, cursor: CiteCursor = newCursor()): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER_RE)) {
    const c = nextCitation(m[0], citations, cursor);
    if (m.index! > last) out.push(...splitUncited(text.slice(last, m.index), uncited, c?.valid && !c.run_status ? c.figure : undefined));
    out.push(
      c
        ? { type: "cite", run_id: m[1], marker: m[0], valid: c.valid, reason: c.reason, figure: c.figure, ...(c.run_status ? { runStatus: c.run_status } : {}) }
        : { type: "cite", run_id: m[1], marker: m[0], valid: false, reason: verified ? "not verified by the core" : "pending verification" },
    );
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(...splitUncited(text.slice(last), uncited));
  return mergeText(out);
}

function mergeText(segs: AnswerSegment[]): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (s.type === "text" && prev?.type === "text") out[out.length - 1] = { type: "text", text: prev.text + s.text };
    else out.push(s);
  }
  return out;
}

/** The core allows this many characters between a figure and its marker (`_MAX_GAP`). */
const MAX_GAP = 24;

function splitUncited(text: string, uncited: string[], verifiedFigure?: string): AnswerSegment[] {
  if (verifiedFigure) {
    // The figure this chunk ends with is the one the next chip verifies: never mark it uncited, even when
    // the same string is uncited elsewhere in the answer.
    const at = text.lastIndexOf(verifiedFigure);
    if (at !== -1 && text.length - (at + verifiedFigure.length) <= MAX_GAP) {
      const end = at + verifiedFigure.length;
      return [
        ...(at > 0 ? splitUncited(text.slice(0, at), uncited) : []),
        { type: "text", text: verifiedFigure },
        ...(end < text.length ? splitUncited(text.slice(end), uncited) : []),
      ];
    }
  }
  const figs = [...new Set(uncited.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!figs.length) return [{ type: "text", text }];
  const re = new RegExp(`(?<![\\w.])(${figs.map(escapeRe).join("|")})(?![\\w])`, "g");
  const out: AnswerSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ type: "text", text: text.slice(last, m.index) });
    out.push({ type: "uncited", text: m[0] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A figure-less reference to a run that did not finish ok (v0.7.1): neither a cited number nor a fault. */
export const isReference = (c: Pick<Citation, "valid" | "run_status">) => c.valid && !!c.run_status;

export function citationSummary(citations: Citation[], uncited: string[]): string {
  const refs = citations.filter(isReference).length;
  const numbers = citations.filter((c) => !isReference(c));
  const valid = numbers.filter((c) => c.valid).length;
  const invalid = numbers.length - valid;
  const parts: string[] = [];
  if (numbers.length) parts.push(`${valid} number${valid === 1 ? "" : "s"} cited`);
  if (invalid) parts.push(`${invalid} invalid`);
  if (refs) parts.push(`${refs} failed-run reference${refs === 1 ? "" : "s"}`);
  if (uncited.length) parts.push(citations.length ? `${uncited.length} uncited` : `${uncited.length} uncited number${uncited.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

export function copyCitation(run_id: string): string {
  return `⟦run:${run_id}⟧`;
}
