import type { UsageRecord } from "../../rpc/types";
import { formatTokens } from "../../lib/format";

/** Context windows Ekara knows when a provider doesn't report one (doc 09's example for claude-opus-5-5). */
const KNOWN_WINDOWS: Record<string, number> = { "anthropic/claude-opus-5-5": 1_000_000 };

export function contextOf(records: UsageRecord[], model?: string): { used: number; window?: number } | null {
  const last = records[records.length - 1];
  if (!last) return null;
  const used = last.context?.used ?? (last.tokens.input ?? 0) + (last.tokens.cache_read ?? 0) + (last.tokens.cache_write ?? 0);
  const window = last.context?.window ?? KNOWN_WINDOWS[`${last.provider}/${last.model}`] ?? (model ? KNOWN_WINDOWS[model] : undefined);
  return { used, window };
}

/** UC-06: a ring showing how much of the model's context the last request used; amber from 80%. */
export function ContextMeter({ records, model, compact = false }: { records: UsageRecord[]; model?: string; compact?: boolean }) {
  const c = contextOf(records, model);
  if (!c) return null;
  const pct = c.window ? Math.min(1, c.used / c.window) : 0;
  const warn = pct >= 0.8;
  const r = 7, len = 2 * Math.PI * r;
  const title = c.window
    ? `Context: ${c.used.toLocaleString()} of ${c.window.toLocaleString()} tokens (${Math.round(pct * 100)}%) in the last request${warn ? ". Near the limit: start a new thread or pin less." : ""}`
    : `Context: ${c.used.toLocaleString()} tokens in the last request (the model's window is not known)`;
  // Night shift: in the chat header the meter is mono text, "ctx 2% · opus-5-5".
  if (compact) {
    const short = (model ?? "").split("/").pop()?.replace(/^claude-/, "") ?? "";
    return (
      <span className={`ctx-meter compact${warn ? " warn" : ""}`} title={title} data-testid="context-meter" role="img" aria-label={title}>
        ctx {c.window ? `${Math.max(1, Math.round(pct * 100))}%` : formatTokens(c.used)}{short ? <span className="ctx-model"> · {short}</span> : null}
      </span>
    );
  }
  return (
    <span className={`ctx-meter${warn ? " warn" : ""}`} title={title} data-testid="context-meter" role="img" aria-label={title}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <circle cx="9" cy="9" r={r} className="ring-bg" />
        {c.window && <circle cx="9" cy="9" r={r} className="ring-fg" strokeDasharray={`${pct * len} ${len}`} transform="rotate(-90 9 9)" />}
      </svg>
      <span className="num">{formatTokens(c.used)}{c.window ? ` / ${formatTokens(c.window)}` : ""} tokens</span>
    </span>
  );
}
