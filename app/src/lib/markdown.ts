import markdownit from "markdown-it";
import type { MarkdownIt, StateBlock, StateCore, StateInline } from "markdown-it";
import katex from "katex";
import type { Citation } from "../rpc/types";
import { newCursor, segmentAnswer, skipMarkers } from "./citations";
import type { CiteCursor } from "./citations";

function renderTex(src: string, display: boolean): string {
  try {
    return katex.renderToString(src, { displayMode: display, throwOnError: false, output: "html", strict: "ignore" });
  } catch {
    return `<code>${escapeHtml(src)}</code>`;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// $...$ inline math. Rules: opening $ not followed by space, closing $ not preceded by space and not followed by a digit.
function mathInline(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const start = state.pos;
  if (src[start] !== "$" || src[start + 1] === "$") return false;
  if (/\s/.test(src[start + 1] ?? " ")) return false;
  let end = start + 1;
  while ((end = src.indexOf("$", end)) !== -1) {
    if (src[end - 1] === "\\") { end++; continue; }
    break;
  }
  if (end === -1 || /\s/.test(src[end - 1]) || /\d/.test(src[end + 1] ?? "")) return false;
  if (!silent) {
    const tok = state.push("math_inline", "math", 0);
    tok.content = src.slice(start + 1, end);
  }
  state.pos = end + 1;
  return true;
}

function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (state.src.slice(pos, pos + 2) !== "$$") return false;
  let first = state.src.slice(pos + 2, max);
  let content: string;
  let next = startLine;
  if (first.trim().endsWith("$$") && first.trim().length > 2) {
    content = first.trim().slice(0, -2);
  } else {
    const lines = [first];
    let found = false;
    while (++next < endLine) {
      const p = state.bMarks[next] + state.tShift[next];
      const line = state.src.slice(p, state.eMarks[next]);
      if (line.trim().endsWith("$$")) {
        lines.push(line.trim().slice(0, -2));
        found = true;
        break;
      }
      lines.push(line);
    }
    if (!found) return false;
    content = lines.join("\n");
  }
  if (silent) return true;
  state.line = next + 1;
  const tok = state.push("math_block", "math", 0);
  tok.block = true;
  tok.content = content;
  tok.map = [startLine, state.line];
  return true;
}

function base(): MarkdownIt {
  const md = markdownit({ html: false, linkify: true, breaks: false, typographer: false });
  md.inline.ruler.after("escape", "math_inline", mathInline);
  md.block.ruler.after("blockquote", "math_block", mathBlock, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.renderer.rules.math_inline = (t, i) => renderTex(t[i].content, false);
  md.renderer.rules.math_block = (t, i) => `<div class="ek-math-block">${renderTex(t[i].content, true)}</div>`;
  const defaultLink = md.renderer.rules.link_open ?? ((t, i, o, _e, s) => s.renderToken(t, i, o));
  md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer");
    return defaultLink(tokens, idx, opts, env, self);
  };
  return md;
}

const plain = base();
export function renderMarkdown(src: string): string {
  return plain.render(src);
}

export interface AnswerEnv {
  citations: Citation[];
  uncited: string[];
  verified: boolean;
  /** Set by renderAnswer: one per render, so markers match their own citations in order. */
  cursor?: CiteCursor;
}

/** Markdown for agent answers: citation markers become chips, uncited figures get an amber mark. */
const answerMd = (() => {
  const md = base();
  md.core.ruler.push("ekara_citations", (state: StateCore) => {
    const env = state.env as unknown as AnswerEnv;
    const cursor = env.cursor ?? newCursor();
    for (const block of state.tokens) {
      // Markers in code are shown as written, but the core counted them: count them too (DA-r6 M1).
      if (block.type !== "inline" || !block.children) { if (block.content) skipMarkers(block.content, cursor); continue; }
      const out: typeof block.children = [];
      for (const tok of block.children) {
        if (tok.type !== "text") {
          skipMarkers(tok.content ?? "", cursor);
          for (const ch of tok.children ?? []) skipMarkers(ch.content ?? "", cursor);
          out.push(tok);
          continue;
        }
        const segs = segmentAnswer(tok.content, env.citations ?? [], env.uncited ?? [], env.verified ?? true, cursor);
        if (segs.length === 1 && segs[0].type === "text") { out.push(tok); continue; }
        for (const s of segs) {
          if (s.type === "text") {
            const t = new state.Token("text", "", 0);
            t.content = s.text;
            out.push(t);
          } else {
            const t = new state.Token("html_inline", "", 0);
            t.content =
              s.type === "cite" && s.valid && s.runStatus
                ? `<button type="button" class="ek-cite is-ref" data-run="${escapeHtml(s.run_id)}" title="${escapeHtml(`Reference to run ${s.run_id}, which ended with status ${s.runStatus}. No figure is taken from it. Click to open the run.`)}"><span class="ek-cite-icon" aria-hidden="true">↗</span>run ${escapeHtml(s.run_id.slice(0, 8))} · ${escapeHtml(s.runStatus)}</button>`
                : s.type === "cite"
                ? `<button type="button" class="ek-cite ${s.valid ? "is-valid" : "is-invalid"}" data-run="${escapeHtml(s.run_id)}" title="${escapeHtml(s.valid ? `Verified: ${s.figure ?? "figure"} appears in run ${s.run_id}. Click to open the run.` : `Not verified: ${s.reason ?? "invalid citation"}. Click to open the run.`)}"><span class="ek-cite-icon" aria-hidden="true">${s.valid ? "✓" : "!"}</span>run ${escapeHtml(s.run_id.slice(0, 8))}</button>`
                : `<mark class="ek-uncited" title="Estimate: no valid run citation for this figure">${escapeHtml(s.text)}</mark>`;
            out.push(t);
          }
        }
      }
      block.children = out;
    }
  });
  return md;
})();

export function renderAnswer(src: string, env: AnswerEnv): string {
  return answerMd.render(src, { ...env, cursor: newCursor() });
}
