import type { Citation } from "../rpc/types";

export const MARKER_RE = /⟦run:([A-Za-z0-9_\-.:]+)⟧/g;

export type AnswerSegment =
  | { type: "text"; text: string }
  | { type: "cite"; run_id: string; marker: string; valid: boolean; reason?: string; figure?: string; runStatus?: string }
  | { type: "uncited"; text: string };

/**
 * Splits an agent answer into text, citation chips and uncited figures.
 * - A marker matching a citation uses that citation's verdict.
 * - A marker with no matching citation is shown as invalid ("not verified").
 * - Each string in `uncited` is highlighted wherever it appears outside markers.
 * - v0.7.1: a valid marker with `run_status` is a reference to a run that did not finish ok (no figure is claimed
 *   from it): it renders as a neutral chip, neither verified nor invalid (CV-r5 minor 4).
 */
export function segmentAnswer(text: string, citations: Citation[] = [], uncited: string[] = [], verified = true): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER_RE)) {
    if (m.index! > last) out.push(...splitUncited(text.slice(last, m.index), uncited));
    const c = citations.find((x) => x.marker === m[0]) ?? citations.find((x) => x.run_id === m[1]);
    out.push(
      c
        ? { type: "cite", run_id: m[1], marker: m[0], valid: c.valid, reason: c.reason, figure: c.figure, ...(c.run_status ? { runStatus: c.run_status } : {}) }
        : { type: "cite", run_id: m[1], marker: m[0], valid: false, reason: verified ? "not verified by the core" : "pending verification" },
    );
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(...splitUncited(text.slice(last), uncited));
  return out;
}

function splitUncited(text: string, uncited: string[]): AnswerSegment[] {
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
