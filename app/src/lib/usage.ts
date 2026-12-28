import type { GroupTokens, UsageRecord } from "../rpc/types";

export type CostLabel = "reported" | "estimated" | "unpriced" | "local" | "mixed" | "none";

export interface UsageTotals {
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  thinking: number;
  usd: number;
  label: CostLabel;
  models: string[];
  /** true when some token counts were missing (null) */
  partial: boolean;
}

/** Sums a turn's usage records. "computed" costs are labelled "estimated" (list price), per doc 09. */
export function sumUsage(records: UsageRecord[]): UsageTotals {
  const t: UsageTotals = { input: 0, cache_read: 0, cache_write: 0, output: 0, thinking: 0, usd: 0, label: "none", models: [], partial: false };
  const labels = new Set<CostLabel>();
  for (const r of records) {
    for (const k of ["input", "cache_read", "cache_write", "output", "thinking"] as const) {
      const v = r.tokens?.[k];
      if (v === null || v === undefined) { if (k !== "thinking" && k !== "cache_write") t.partial = true; }
      else t[k] += v;
    }
    t.usd += r.cost?.usd ?? 0;
    const src = r.cost?.source;
    labels.add(src === "computed" ? "estimated" : src === "reported" ? "reported" : src === "local" ? "local" : "unpriced");
    const m = `${r.provider}/${r.model}`;
    if (!t.models.includes(m)) t.models.push(m);
  }
  t.label = labels.size === 0 ? "none" : labels.size === 1 ? [...labels][0] : "mixed";
  return t;
}

export function usageCsv(records: UsageRecord[]): string {
  const head = ["ts", "feature", "turn_id", "provider", "model", "input", "cache_read", "cache_write", "output", "thinking", "usd", "cost_source"];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = records.map((r) => [r.ts, r.feature, r.turn_id, r.provider, r.model, r.tokens.input, r.tokens.cache_read, r.tokens.cache_write, r.tokens.output, r.tokens.thinking, r.cost.usd, r.cost.source].map(esc).join(","));
  return [head.join(","), ...rows].join("\n") + "\n";
}

/** Total tokens of a usage.summary group, whether the server sent a number or a token breakdown. */
export function groupTokens(t: GroupTokens | undefined): number | undefined {
  if (t === undefined || t === null) return undefined;
  if (typeof t === "number") return t;
  return (t.input ?? 0) + (t.cache_read ?? 0) + (t.cache_write ?? 0) + (t.output ?? 0);
}
