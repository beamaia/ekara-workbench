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
  if (a.kind === "agent") return a.model ? a.model : a.provider ?? "agent";
  return "external";
}

export function actorTitle(a: Actor | undefined): string {
  if (!a) return "unknown actor";
  if (a.kind === "user") return a.via ? `You (${a.via})` : "You";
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
const SIG4 = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: "min2" } as Intl.NumberFormatOptions);
const SIG4_G = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: true });
const SIG4_RAW = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: false });
const FULL_G = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6, useGrouping: true });

/** True when a column's numbers should be grouped: some value has five or more integer digits. */
export function columnGroups(values: unknown[]): boolean {
  return values.some((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 10_000);
}

/**
 * Grid cells (DES-r1-22, DES-r2-04). The convention is decided once per column, never per value:
 * - identifier columns (`id: true`) stay raw, so ids read and copy exactly;
 * - summary (describe-style) frames show 4 significant figures, the full value is in the cell's title;
 * - a column is grouped (`group: true`, see columnGroups) when any value reaches 10,000, and then every
 *   number in it is grouped; otherwise none is.
 */
export function formatGridValue(v: unknown, opts: { id?: boolean; summary?: boolean; group?: boolean } = {}): string {
  if (typeof v === "number" && Number.isFinite(v)) {
    if (opts.id) return formatNumber(v);
    const a = Math.abs(v);
    if (a !== 0 && (a < 0.0001 || a >= 1e15)) return formatNumber(v);
    // Summary frames: integers in full (count, min, max of ids), other values to 4 significant figures.
    if (opts.summary) return Number.isInteger(v) ? (opts.group ? FULL_G.format(v) : String(v)) : (opts.group ? SIG4_G : SIG4_RAW).format(v);
    if (opts.group) return FULL_G.format(v);
  }
  return formatNumber(v);
}

/** Statistics (profile drawer): 4 significant figures, grouped. */
export function formatStat(v: unknown): string {
  if (typeof v === "number" && Number.isFinite(v)) return Number.isInteger(v) ? GROUP.format(v) : SIG4.format(v);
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
