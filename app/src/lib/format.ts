import type { Actor } from "../rpc/types";

export function formatUsd(v: number | null | undefined, opts: { zero?: string } = {}): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (v === 0) return opts.zero ?? "$0.00";
  const a = Math.abs(v);
  if (a < 0.001) return "<$0.001";
  if (a < 0.1) return `$${v.toFixed(3)}`;
  if (a < 1000) return `$${v.toFixed(2)}`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

export function formatDuration(s: number | null | undefined): string {
  if (s === null || s === undefined) return "";
  if (s < 1) return `${Math.max(0.01, s).toFixed(2)}s`;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.round(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Raw-ish value formatting for grids: no thousands separators (ids and exact values stay verifiable). */
export function formatNumber(v: unknown): string {
  if (typeof v === "number") {
    if (Number.isInteger(v)) return String(v);
    const a = Math.abs(v);
    if (a !== 0 && (a < 0.0001 || a >= 1e15)) return v.toExponential(3);
    return String(Math.round(v * 1e6) / 1e6);
  }
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") {
    // ISO datetimes from pandas: midnight shows as the date; others drop the "T" and zero milliseconds (DA-r3-04).
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:?\d\d)?$/.exec(v);
    if (m) {
      const ms = m[3] && /[1-9]/.test(m[3]) ? m[3] : "";
      if (m[2] === "00:00:00" && !ms) return m[1] + (m[4] && m[4] !== "Z" ? ` ${m[4]}` : "");
      return `${m[1]} ${m[2]}${ms}${m[4] && m[4] !== "Z" ? ` ${m[4]}` : m[4] ? " UTC" : ""}`;
    }
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = (now - t) / 1000;
  if (d < 10) return "just now";
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function shortId(id: string, n = 7): string {
  return id.length > n ? id.slice(0, n) : id;
}

export function actorLabel(a: Actor | undefined): string {
  if (!a) return "unknown";
  if (a.kind === "user") return "you";
  // v0.8: a write by the user's own Claude Code reads as that, not as a bare alias ("default", "opus").
  if (a.kind === "agent" && a.provider === "claude-code") return `Claude Code${a.model ? ` · ${a.model}` : ""}`;
  if (a.kind === "agent") return a.model ? a.model : a.provider ?? "agent";
  return "external";
}

export function actorTitle(a: Actor | undefined): string {
  if (!a) return "unknown actor";
  if (a.kind === "user") return a.via ? `You (${a.via})` : "You";
  if (a.kind === "agent" && a.provider === "claude-code") return `Agent · Claude Code (your install)${a.model ? ` · ${a.model}` : ""}`;
  if (a.kind === "agent") return `Agent · ${[a.provider, a.model].filter(Boolean).join("/")}`;
  if (a.kind === "reviewer") return `Reviewer · ${[a.provider, a.model].filter(Boolean).join("/")}`;
  return "External program (editor, git, other tools)";
}

/** Detail views: "2026-12-29 20:20:44" in local time (DES-r1-22). Lists use clockTime (HH:mm). */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const GROUP = new Intl.NumberFormat("en-US", { useGrouping: "min2" } as Intl.NumberFormatOptions);

/** True when a column's numbers should be grouped: some value has five or more integer digits. */
export function columnGroups(values: unknown[]): boolean {
  return values.some((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 10_000);
}

/** How a grid column shows its numbers, decided once per column (DES-r2-04, DA-rc-01). */
export interface ColumnFormat {
  /** digit grouping for every number in the column */
  group: boolean;
  /** shared decimals, like pandas: the most any value needs, up to 6 */
  decimals: number;
  /** some value needs scientific notation: each value is then shown as formatNumber shows it */
  exp: boolean;
}

const decimalsOf = (v: number) => {
  const t = String(Math.round(v * 1e6) / 1e6);
  const dot = t.indexOf(".");
  return dot < 0 || t.includes("e") ? 0 : t.length - dot - 1;
};

export function columnFormat(values: unknown[]): ColumnFormat {
  let decimals = 0, group = false, exp = false;
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const a = Math.abs(v);
    if (a !== 0 && (a < 0.0001 || a >= 1e15)) exp = true;
    if (a >= 10_000) group = true;
    if (!Number.isInteger(v)) decimals = Math.max(decimals, decimalsOf(v));
  }
  return { group, decimals: Math.min(decimals, 6), exp };
}

const fmtCache = new Map<string, Intl.NumberFormat>();
const nf = (o: Intl.NumberFormatOptions) => {
  const k = JSON.stringify(o);
  let f = fmtCache.get(k);
  if (!f) fmtCache.set(k, (f = new Intl.NumberFormat("en-US", o)));
  return f;
};
const intDigits = (v: number) => (Math.abs(v) < 1 ? 0 : Math.floor(Math.log10(Math.abs(v))) + 1);

/**
 * A grid cell (DES-r1-22, DES-r2-04, DA-rc-01). Ekara never shows a rounded number as if it were the value:
 * - every number in a column has the column's decimals and grouping (`fmt`, from columnFormat);
 * - identifier columns (`id`) stay raw, so ids read and copy exactly;
 * - only a real describe() frame (`describe`) is compact: fewer decimals for large values (4 significant
 *   figures where that keeps every integer digit), never fewer integer digits. Its title has the full value.
 */
export function formatGridValue(v: unknown, opts: { id?: boolean; describe?: boolean; fmt?: ColumnFormat } = {}): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return formatNumber(v);
  const fmt = opts.fmt ?? columnFormat([v]);
  if (opts.id || fmt.exp) return formatNumber(v);
  if (opts.describe) {
    if (Number.isInteger(v)) return nf({ useGrouping: fmt.group, maximumFractionDigits: 0 }).format(v);
    if (Math.abs(v) < 1) return nf({ useGrouping: fmt.group, maximumSignificantDigits: 4 }).format(v);
    return nf({ useGrouping: fmt.group, maximumFractionDigits: Math.max(0, Math.min(fmt.decimals, 4 - intDigits(v))) }).format(v);
  }
  return nf({ useGrouping: fmt.group, minimumFractionDigits: fmt.decimals, maximumFractionDigits: fmt.decimals }).format(v);
}

/** The index labels of DataFrame.describe(); only such frames get the compact describe style. */
const DESCRIBE_LABELS = new Set(["count", "mean", "std", "min", "25%", "50%", "75%", "max", "unique", "top", "freq"]);
export function isDescribeIndex(labels: unknown[]): boolean {
  return labels.length >= 3 && labels.includes("count") && labels.every((l) => typeof l === "string" && (DESCRIBE_LABELS.has(l) || /^\d+(\.\d+)?%$/.test(l)));
}

/**
 * Statistics (profile drawer, histogram axis). Integer digits are never dropped (DA-rc-05): 1,234,567.89 reads in
 * full; smaller values keep at least 2 decimals and up to 4 significant figures.
 */
export function formatStat(v: unknown): string {
  if (typeof v === "number" && Number.isFinite(v)) {
    if (Number.isInteger(v)) return GROUP.format(v);
    if (Math.abs(v) < 1) return nf({ maximumSignificantDigits: 4 }).format(v);
    return nf({ useGrouping: "min2", maximumFractionDigits: Math.max(2, 4 - intDigits(v)) } as Intl.NumberFormatOptions).format(v);
  }
  return v === null || v === undefined ? "—" : formatNumber(v);
}

/** Lists: HH:mm today, "Dec 28 HH:mm" on other days. */
export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const t = clockTime(iso);
  return d.toDateString() === now.toDateString() ? t : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${t}`;
}

/** Why a move destination is refused before it is sent (DES-r1-20); null when it looks fine. */
export function movePathProblem(dst: string): string | null {
  const d = dst.trim();
  if (!d) return null;
  if (d.startsWith("/") || /^[A-Za-z]:[\\/]/.test(d) || d.startsWith("~")) return "Use a path relative to the project; absolute paths are refused.";
  let depth = 0;
  for (const part of d.split(/[\\/]+/)) {
    if (part === "..") depth--;
    else if (part && part !== ".") depth++;
    if (depth < 0) return "That path leaves the project folder; paths outside the project are refused.";
  }
  return null;
}
