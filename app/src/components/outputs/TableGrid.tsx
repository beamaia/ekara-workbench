import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ColumnProfile, SliceFilter, SliceResult, TableData } from "../../rpc/types";
import { RpcError } from "../../rpc/client";
import { columnFormat, formatGridValue, formatNumber, isDescribeIndex } from "../../lib/format";
import { profileTable } from "../../lib/profile";
import { Icon } from "../common/Icon";
import { useApp } from "../../store/app";

const ROW_H = 24;
export const fmtPct = (v: number) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`;
const isNumeric = (dtype: string) => /int|float|double|decimal|number|uint/i.test(dtype);


/** Parses a column filter: `>5`, `<= 3`, `=x`, `!=x`, `null`, `!null`, or a case-insensitive substring. */
export function makeFilter(expr: string, numeric: boolean): ((v: unknown) => boolean) | null {
  const e = expr.trim();
  if (!e) return null;
  if (e === "null") return (v) => v === null || v === undefined;
  if (e === "!null") return (v) => v !== null && v !== undefined;
  const m = /^(>=|<=|!=|>|<|=)\s*(.+)$/.exec(e);
  if (m) {
    const [, op, raw] = m;
    const n = Number(raw);
    const useNum = numeric && !Number.isNaN(n);
    return (v) => {
      if (v === null || v === undefined) return false;
      const a: number | string = useNum ? Number(v) : String(v);
      const b: number | string = useNum ? n : raw;
      switch (op) {
        case ">": return a > b;
        case "<": return a < b;
        case ">=": return a >= b;
        case "<=": return a <= b;
        case "=": return useNum ? a === b : String(a).toLowerCase() === String(b).toLowerCase();
        case "!=": return useNum ? a !== b : String(a).toLowerCase() !== String(b).toLowerCase();
      }
      return true;
    };
  }
  const q = e.toLowerCase();
  return (v) => v !== null && v !== undefined && formatNumber(v).toLowerCase().includes(q);
}

/** Why a filter can't be used, or null when it can (MLE-r2-07, DA-r2-06). */
export function filterProblem(expr: string, numeric: boolean, server: boolean): string | null {
  const e = expr.trim();
  if (!e || e === "null" || e === "!null") return null;
  const m = /^(>=|<=|!=|>|<|=)\s*(.*)$/.exec(e);
  if (m) {
    if (!m[2].trim()) return `“${m[1]}” needs a value, e.g. ${m[1]}5`;
    if (server && (m[1] === ">=" || m[1] === "<=")) return "use > or < (≥ and ≤ aren't supported over the full frame)";
    if (numeric && m[1] !== "=" && m[1] !== "!=" && Number.isNaN(Number(m[2]))) return `“${m[2].trim()}” is not a number`;
    if (numeric && Number.isNaN(Number(m[2]))) return `“${m[2].trim()}” is not a number`;
    return null;
  }
  if (numeric && Number.isNaN(Number(e))) return `“${e}” is not a number; try >5, <5, =5, null or !null`;
  return null;
}

/** Translates a filter expression into a data.slice filter; null when empty, "invalid" when unusable. */
export function toSliceFilter(col: string, expr: string, numeric = false): SliceFilter | null | "invalid" {
  const e = expr.trim();
  if (!e) return null;
  if (filterProblem(e, numeric, true)) return "invalid";
  if (e === "null") return { col, op: "isnull" };
  if (e === "!null") return { col, op: "notnull" };
  const m = /^(>=|<=|!=|>|<|=)\s*(.+)$/.exec(e);
  if (!m) return { col, op: "contains", value: e };
  const [, op, raw] = m;
  const n = Number(raw);
  const value = raw.trim() !== "" && !Number.isNaN(n) ? n : raw;
  return { col, op: op === ">" ? "gt" : op === "<" ? "lt" : op === "=" ? "eq" : "ne", value };
}

/** "amount > 300, country is null" for the badge (DA-r2-07). */
function describeFilters(filters: Record<number, string>, cols: { name: string }[]): string {
  return Object.entries(filters).filter(([, e]) => e.trim()).map(([k, e]) => {
    const name = cols[Number(k)]?.name ?? "?";
    const t = e.trim();
    if (t === "null") return `${name} is null`;
    if (t === "!null") return `${name} is not null`;
    return /^(>=|<=|!=|>|<|=)/.test(t) ? `${name} ${t.replace(/^(>=|<=|!=|>|<|=)\s*/, "$1 ")}` : `${name} contains “${t}”`;
  }).join(", ");
}

/**
 * How a grid shows each cell, decided per column (DES-r2-04, DA-rc-01): the column's natural decimals and
 * grouping, identifier columns raw, and the compact style only for a real describe() frame. The profile's min and
 * max cover the whole frame, so sorted or filtered slices keep the same convention.
 */
export function gridFormatter(cols: TableData["columns"], rows: unknown[][], profiles?: ColumnProfile[]) {
  const ix = cols.findIndex((c) => c.index && !isNumeric(c.dtype));
  const summary = ix >= 0 && isDescribeIndex(rows.map((r) => r?.[ix]));
  const ids = cols.map((c) => /(^|_)id$|^id_|Id$/.test(c.name));
  const fmts = cols.map((c, i) => {
    const pr = profiles?.find((p) => p.name === c.name);
    return columnFormat([...rows.map((r) => r?.[i]), pr?.min, pr?.max]);
  });
  return { summary, cell: (v: unknown, i: number) => formatGridValue(v, { id: ids[i] && !summary, describe: summary, fmt: fmts[i] }) };
}

function colWidth(name: string, dtype: string, rows: unknown[][], i: number) {
  // Room for the name plus a sort arrow, and for dtype + sparkline + null badge on the second line.
  let w = Math.max(name.length * 7.4 + 40, dtype.length * 6.2 + 90);
  for (let r = 0; r < Math.min(rows.length, 60); r++) w = Math.max(w, formatNumber(rows[r][i]).length * 7.3 + 20);
  return Math.round(Math.max(72, Math.min(w, 300)));
}

export function Sparkline({ p, width = 80, height = 18 }: { p?: ColumnProfile; width?: number; height?: number }) {
  if (!p) return <span className="spark-empty" style={{ width, height }} />;
  if (p.histogram && p.histogram.counts.length) {
    const c = p.histogram.counts;
    const max = Math.max(...c, 1);
    const bw = width / c.length;
    return (
      <svg width={width} height={height} className="spark" aria-hidden>
        {c.map((v, i) => {
          const h = v ? Math.max(1.5, (v / max) * (height - 1)) : 0;
          return <rect key={i} x={i * bw + 0.5} y={height - h} width={Math.max(1, bw - 1)} height={h} />;
        })}
      </svg>
    );
  }
  if (p.top && p.top.length) {
    const total = p.top.reduce((a, [, n]) => a + n, 0) || 1;
    let x = 0;
    return (
      <svg width={width} height={height} className="spark cat" aria-hidden>
        {p.top.slice(0, 6).map(([, n], i) => {
          const w = (n / total) * width;
          const r = <rect key={i} x={x} y={height - 8} width={Math.max(1, w - 1.5)} height={8} className={i === 0 ? "strong" : undefined} />;
          x += w;
          return r;
        })}
      </svg>
    );
  }
  return <span className="spark-empty" style={{ width, height }} />;
}

/** Profiles per (notebook, cell, run): asked once per cell run (and v0.2 profiles don't record runs by default). */
const profileCache = new Map<string, Promise<{ cols: ColumnProfile[]; from: "core" | "sample"; sampleRows?: number; totalRows?: number }>>();
/** Drops cached profiles of a cell (its frame changed). */
export function forgetProfiles(path: string, cell_id: string) {
  for (const k of [...profileCache.keys()]) if (k.startsWith(`${path}|${cell_id}|`)) profileCache.delete(k);
}

export interface TableGridProps {
  table: TableData;
  /** Notebook path + cell id (+ the run that produced it), when this table is a live cell output. */
  source?: { path: string; cell_id: string; run_id?: string };
  maxHeight?: number;
  compact?: boolean;
}

const PAGE = 200;
type Sort = { col: number; dir: 1 | -1 } | null;
type Mode = "client" | "server" | "partial"; // partial: the core has no data.slice; sorting the rows shown only

export function TableGrid({ table, source, maxHeight = 340, compact = false }: TableGridProps) {
  const [sort, setSort] = useState<Sort>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<Record<number, string>>({});
  const [profiles, setProfiles] = useState<{ cols: ColumnProfile[]; from: "core" | "rows" | "sample"; sampleRows?: number; totalRows?: number } | null>(null);
  const call = useApp((s) => s.call);
  const openDrawer = useApp((s) => s.openDrawer);
  const scroller = useRef<HTMLDivElement>(null);
  const cols = table.columns ?? [];
  const rows = table.rows ?? [];
  const totalKnown = (Array.isArray(table.shape) && table.shape[0] !== null && table.shape[0] !== undefined) || !table.truncated;
  const rowsTotal = Array.isArray(table.shape) && typeof table.shape[0] === "number" ? table.shape[0] : rows.length;
  const colsTotal = Array.isArray(table.shape) ? table.shape[1] : cols.length;
  const canServer = !!source && (table.truncated || rows.length < rowsTotal);
  const [mode, setMode] = useState<Mode>(canServer ? "server" : "client");
  const widths = useMemo(() => cols.map((c, i) => colWidth(c.name, c.dtype, rows, i)), [cols, rows]);
  const ownIndex = cols.some((c) => c.index);
  // Numbers show at the column's natural precision, never rounded to significant figures (DA-rc-01). Only a
  // real describe() frame (its index labels are count, mean, std, …) gets the compact describe style.
  const { summary, cell: cellText } = useMemo(() => gridFormatter(cols, rows, profiles?.cols), [cols, rows, profiles]);

  // ----- profiles. A sample profile is never cached while the frame may be live: it is asked again when the
  // kernel goes idle (after Run all), so stats come from the full frame whenever it exists (T4, DA-r2-01).
  const kernel = useApp((s) => (source ? s.notebooks[source.path]?.kernel : undefined));
  useEffect(() => {
    let live = true;
    const local = () => live && setProfiles({ cols: profileTable({ ...table, rows }), from: "rows" });
    if (!source) { local(); return; }
    const key = `${source.path}|${source.cell_id}|${source.run_id ?? ""}|${rowsTotal}`;
    let p = profileCache.get(key);
    if (!p) {
      p = call("data.profile", { path: source.path, cell_id: source.cell_id }).then((r) => ({ cols: r.columns, from: r.source === "output_sample" ? ("sample" as const) : ("core" as const), sampleRows: r.sample_rows ?? r.rows, totalRows: r.total_rows }));
      profileCache.set(key, p);
      p.then((r) => { if (r.from === "sample") profileCache.delete(key); }, () => profileCache.delete(key));
      if (profileCache.size > 300) profileCache.delete(profileCache.keys().next().value!);
    }
    p.then((r) => live && setProfiles(r)).catch(local);
    return () => { live = false; };
    // Re-ask on kernel idle only while the last answer was a sample.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.path, source?.cell_id, source?.run_id, table, call, profiles?.from === "sample" ? kernel : "-"]);

  // ----- server mode (data.slice): pages of rows for the current sort + filter
  const sliceFilters = useMemo(() => {
    const out: SliceFilter[] = [];
    const invalid: number[] = [];
    for (const [k, e] of Object.entries(filters)) {
      const f = toSliceFilter(cols[Number(k)]?.name ?? "", e, isNumeric(cols[Number(k)]?.dtype ?? ""));
      if (f === "invalid") invalid.push(Number(k));
      else if (f) out.push(f);
    }
    return { out, invalid };
  }, [filters, cols]);
  // A kernel death or restart invalidates what the kernel answered before (MLE-r2-09): ask again.
  const kernelEpoch = useApp((s) => (source ? s.kernelEpoch[source.path] ?? 0 : 0));
  const queryKey = JSON.stringify([sort, sliceFilters.out, kernelEpoch]);
  const pristine = !sort && sliceFilters.out.length === 0;
  const [pages, setPages] = useState<Record<number, unknown[][]>>({});
  const [labels, setLabels] = useState<Record<number, unknown[] | undefined>>({});
  const [indexName, setIndexName] = useState<string | null | undefined>(undefined);
  const [meta, setMeta] = useState<{ filtered: number; total: number; source: SliceResult["source"]; reason?: string; complete?: boolean; sampleRows?: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const inflight = useRef(new Set<string>());
  useEffect(() => {
    inflight.current.clear();
    if (mode !== "server") return;
    if (pristine) {
      const pre: Record<number, unknown[][]> = {};
      for (let p = 0; p * PAGE < rows.length; p++) pre[p] = rows.slice(p * PAGE, (p + 1) * PAGE);
      setPages(pre);
      setLabels({});
      setMeta(null);
    } else {
      setPages({});
      setLabels({});
      setMeta(null);
    }
    if (scroller.current) scroller.current.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, mode]);
  const fetchPage = (p: number) => {
    if (!source || mode !== "server") return;
    const k = `${queryKey}|${p}`;
    if (inflight.current.has(k) || pages[p]) return;
    inflight.current.add(k);
    setLoading(true);
    call("data.slice", {
      path: source.path, cell_id: source.cell_id, name: table.name, offset: p * PAGE, limit: PAGE,
      sort: sort ? [{ col: cols[sort.col].name, desc: sort.dir === -1 }] : undefined,
      filter: sliceFilters.out.length ? sliceFilters.out : undefined,
    }).then((r) => {
      if (!inflight.current.has(k)) return; // stale answer for an older query
      setPages((cur) => ({ ...cur, [p]: r.rows }));
      setLabels((cur) => ({ ...cur, [p]: r.index }));
      if (r.index_name !== undefined) setIndexName(r.index_name);
      setMeta({ filtered: r.filtered_rows, total: r.total_rows, source: r.source, reason: r.reason, complete: r.complete, sampleRows: r.sample_rows });
    }, (e) => {
      // A core without data.slice: fall back to the rows shown, and say so.
      if (e instanceof RpcError && (e.code === -32601 || /method not found|unknown method/i.test(e.message))) setMode("partial");
    }).finally(() => { inflight.current.delete(k); setLoading(inflight.current.size > 0); });
  };

  // ----- client / partial mode: sort + filter in the browser over the rows at hand
  const clientView = useMemo(() => {
    if (mode === "server") return null;
    let idx = rows.map((_, i) => i);
    const fs = Object.entries(filters).filter(([c, e]) => !filterProblem(e, isNumeric(cols[Number(c)]?.dtype ?? ""), false)).map(([c, e]) => [Number(c), makeFilter(e, isNumeric(cols[Number(c)]?.dtype ?? ""))] as const).filter(([, f]) => f);
    if (fs.length) idx = idx.filter((r) => fs.every(([c, f]) => f!(rows[r][c])));
    if (sort) {
      const num = isNumeric(cols[sort.col].dtype);
      idx.sort((a, b) => {
        const x = rows[a][sort.col], y = rows[b][sort.col];
        if (x === null || x === undefined) return 1;
        if (y === null || y === undefined) return -1;
        const d = num ? Number(x) - Number(y) : String(x).localeCompare(String(y), undefined, { numeric: true });
        return d * sort.dir;
      });
    }
    return idx;
  }, [rows, filters, sort, cols, mode]);

  const count = mode === "server" ? (pristine ? rowsTotal : meta?.filtered ?? 0) : clientView!.length;
  const virt = useVirtualizer({ count, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 16 });
  const items = virt.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    if (mode !== "server") return;
    if (!pristine && !meta) { fetchPage(0); return; }
    for (let p = Math.floor(first / PAGE); p <= Math.floor(last / PAGE); p++) if (p * PAGE < count) fetchPage(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, last, queryKey, mode, count, meta, pristine]);
  // Row labels are the frame's own index, never positions in the sorted result (T3, MLE-r2-01, DA-r2-03).
  // Unsorted pages are in index order; sorted pages carry `index` from data.slice (v0.3).
  const rowAt = (i: number): { row: unknown[] | undefined; label: unknown; positional?: boolean } => {
    if (mode !== "server") { const r = clientView![i]; return { row: rows[r], label: r }; }
    const p = Math.floor(i / PAGE);
    const row = pages[p]?.[i % PAGE];
    if (pristine) return { row, label: i };
    const lab = labels[p];
    return lab ? { row, label: lab[i % PAGE] } : { row, label: i, positional: true };
  };

  const idxW = ownIndex ? 0 : Math.max(44, String(Math.max(rowsTotal, 1)).length * 8 + 20);
  const totalW = idxW + widths.reduce((a, b) => a + b, 0);
  const gridCols = `${idxW ? `${idxW}px ` : ""}${widths.map((w) => `${w}px`).join(" ")}`;
  const profileOf = (name: string) => profiles?.cols.find((p) => p.name === name);
  const headerH = compact ? 30 : 52;
  const filterH = filtersOpen ? 30 : 0;
  const problems = Object.entries(filters).map(([k, e]) => { const c = cols[Number(k)]; const pr = c ? filterProblem(e, isNumeric(c.dtype), mode === "server") : null; return pr ? `${c!.name}: ${pr}` : null; }).filter((x): x is string => !!x);
  const active = !!sort || Object.entries(filters).some(([k, f]) => f.trim() && !filterProblem(f, isNumeric(cols[Number(k)]?.dtype ?? ""), mode === "server"));
  const filterText = describeFilters(Object.fromEntries(Object.entries(filters).filter(([k, f]) => !filterProblem(f, isNumeric(cols[Number(k)]?.dtype ?? ""), mode === "server"))), cols);
  const n = (x: number) => x.toLocaleString("en-US");
  const sampleOnly = meta?.source === "output_sample" && !meta.complete;

  // The honesty badge (MLE-r1-01, DA-r1-04): what the sort/filter ran over.
  let badge: { text: string; cls: string; title: string } | null = null;
  if (active && mode === "server" && meta)
    badge = sampleOnly
      ? { text: `sample only (${meta.reason ?? "kernel restarted"}): ${sliceFilters.out.length ? `${n(meta.filtered)} match in ` : ""}${n(meta.sampleRows ?? rows.length)} of ${n(meta.total)} rows`, cls: "s-stale", title: "The kernel can't give the full frame now, so sort and filter ran over the stored sample of the output. Re-run the cell to query every row." }
      : { text: `${sort ? "sorted" : "filtered"} over ${meta.source === "output_sample" ? "all " : ""}${n(meta.total)} rows${sliceFilters.out.length ? ` · ${n(meta.filtered)} match` : ""}`, cls: "s-ok", title: `${meta.source === "kernel" ? "Sort and filter ran in the kernel over the full frame." : "The stored output holds every row, so sort and filter covered all of them."}${filterText ? ` Filter: ${filterText}.` : ""}` };
  else if (active && mode === "server") badge = { text: "querying the full frame…", cls: "s-running", title: "" };
  else if (active && mode === "partial") badge = { text: `only the ${n(rows.length)} rows shown, not all ${n(rowsTotal)}`, cls: "s-stale", title: "This core cannot sort or filter the full frame, so these results cover the rows sent with the output only." };
  else if (active && clientView && clientView.length !== rows.length) badge = { text: `${n(clientView.length)} of ${n(rows.length)} match`, cls: "s-running", title: filterText ? `Filter: ${filterText}` : "" };

  const sampleProfile = profiles?.from === "sample" || (profiles?.from === "rows" && (table.truncated || rows.length < rowsTotal));
  const profileLabel = (() => {
    if (!profiles || compact) return null;
    if (profiles.from === "sample")
      return { t: `profile: sample of ${n(profiles.sampleRows ?? rows.length)}${profiles.totalRows ? ` of ${n(profiles.totalRows)}` : ""} rows`, title: "The kernel doesn't have this frame right now, so the stored output sample was profiled. Null % and stats describe the sample, not the full frame; they refresh when the kernel is idle." };
    if (profiles.from === "rows" && (table.truncated || rows.length < rowsTotal))
      return { t: `profile: ${n(rows.length)} rows shown`, title: "Profiles computed in the browser from the rows sent, because the core profile was unavailable." };
    return null;
  })();

  return (
    <div className="grid-out" data-testid="table-grid" data-mode={mode}>
      <div className="grid-bar">
        <Icon name="table" size={13} />
        {table.name && <b className="mono">{table.name}</b>}
        <span className="num">{totalKnown ? n(rowsTotal) : `${n(rows.length)}+`} rows × {colsTotal} cols</span>
        {(table.truncated || rows.length < rowsTotal) && !active && <span className="hint grid-hint" title={`The first ${n(rows.length)} rows travel with the output${mode === "server" ? "; scrolling, sorting and filtering ask the kernel for the rest" : ""}.`}>· {n(rows.length)} sent</span>}
        {badge && <span className={`pill ${badge.cls} num`} title={badge.title} data-testid="grid-badge">{badge.text}</span>}
        {loading && <Icon name="restart" size={12} className="spin" />}
        <span style={{ flex: 1 }} />
        {profileLabel && <span className="hint grid-hint" title={profileLabel.title}>{profileLabel.t}</span>}
        <button type="button" className={`icon-btn sm${filtersOpen ? " active" : ""}`} title="Filter rows (e.g. >100, =EMEA, null, !null, or text)" aria-label="Filter rows" aria-pressed={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}><Icon name="filter" size={13} /></button>
        {active && <button type="button" className="btn ghost sm" onClick={() => { setSort(null); setFilters({}); }}>Reset</button>}
      </div>
      <div className="grid-scroll" ref={scroller} style={{ maxHeight: maxHeight + headerH + filterH }}>
        <div className="grid-inner" style={{ width: totalW, minWidth: "100%" }} role="grid" aria-label={`${table.name ?? "Table"}: ${n(rowsTotal)} rows`} aria-rowcount={count + 1} aria-colcount={cols.length + (ownIndex ? 0 : 1)}>
          <div className="grid-head" style={{ gridTemplateColumns: gridCols, height: headerH }} role="row" aria-rowindex={1}>
            {!ownIndex && <div className="gh idx" role="columnheader" aria-label={indexName ? `index ${indexName}` : "index"} title="The DataFrame's index label of each row (kept through sort and filter)">{indexName ?? ""}</div>}
            {cols.map((c, i) => {
              const p = profileOf(c.name);
              const num = isNumeric(c.dtype);
              const sd = sort?.col === i ? sort.dir : 0;
              return (
                <div key={i} className={`gh${num ? " numc" : ""}${c.index ? " ixc" : ""}`} role="columnheader" aria-sort={sd === 1 ? "ascending" : sd === -1 ? "descending" : "none"} title={c.index ? "DataFrame index" : undefined}>
                  <button type="button" className="gh-name" title={`Sort by ${c.name}${mode === "server" ? " (over the full frame)" : ""}`}
                    onClick={() => setSort(sd === 0 ? { col: i, dir: 1 } : sd === 1 ? { col: i, dir: -1 } : null)}>
                    <span className="gh-label">{c.name || "\u00a0"}</span>
                    {sd !== 0 && <Icon name={sd === 1 ? "arrowUp" : "arrowDown"} size={11} />}
                  </button>
                  {!compact && (
                    <button type="button" className="gh-meta" disabled={!p}
                      title={p ? `${c.dtype} · ${fmtPct(p.null_pct)} null · ${p.distinct?.toLocaleString() ?? "?"} distinct${sampleProfile ? ` (sample of ${n(profiles!.sampleRows ?? rows.length)} rows)` : ""}. Click for the full profile.` : c.dtype}
                      data-sample={sampleProfile || undefined}
                      onClick={() => p && openDrawer({ kind: "profile", source, column: c.name, profile: p, tableName: table.name, sample: sampleProfile ? { rows: profiles!.sampleRows ?? rows.length, total: profiles!.totalRows } : undefined })}>
                      <span className="gh-dtype">{c.dtype}</span>
                      {!summary && <Sparkline p={p} width={Math.max(20, widths[i] - (p && p.nulls > 0 ? 124 : 70))} height={14} />}
                      {p && p.nulls > 0 && <span className="gh-null" title={`${p.nulls} nulls`}>{fmtPct(p.null_pct)} null</span>}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {filtersOpen && (
            <div className="grid-filter" style={{ gridTemplateColumns: gridCols }} role="row">
              {!ownIndex && <div role="gridcell" />}
              {cols.map((c, i) => {
                const problem = filterProblem(filters[i] ?? "", isNumeric(c.dtype), mode === "server");
                return (
                  <div key={i} role="gridcell" className="gf-cell"><input className={`input sm${problem ? " invalid" : ""}`} aria-label={`Filter ${c.name}`} aria-invalid={!!problem || undefined}
                    title={problem ?? (isNumeric(c.dtype) ? ">5, <5, =5, !=5, null, !null" : "text to find, =exact, !=exact, null, !null")}
                    placeholder={isNumeric(c.dtype) ? ">0" : "contains"} value={filters[i] ?? ""} onChange={(e) => setFilters({ ...filters, [i]: e.target.value })} /></div>
                );
              })}
            </div>
          )}
          {filtersOpen && problems.length > 0 && (
            <div className="grid-problems" role="row" data-testid="filter-problem"><span role="gridcell"><Icon name="alert" size={12} /> {problems.join(" · ")} — this filter is not applied.</span></div>
          )}
          <div className="grid-body" style={{ height: virt.getTotalSize(), minHeight: count ? undefined : 32 }} role="rowgroup">
            {count === 0 && !(mode === "server" && !pristine && !meta) && <div className="grid-none" role="row"><span role="gridcell">No rows match the filters.</span></div>}
            {items.map((vr) => {
              const { row, label, positional } = rowAt(vr.index);
              return (
                <div key={vr.key} className={`grid-row${vr.index % 2 ? " odd" : ""}${row ? "" : " loading"}`} role="row" aria-rowindex={vr.index + 2} style={{ transform: `translateY(${vr.start}px)`, gridTemplateColumns: gridCols }}>
                  {!ownIndex && <div className={`gc idx num${positional ? " positional" : ""}`} role="rowheader" title={positional ? "Position in the sorted result: this core did not send index labels" : `index ${formatNumber(label)}`}>{positional ? `#${label}` : formatNumber(label)}</div>}
                  {cols.map((c, i) => {
                    if (!row) return <div key={i} className="gc skel" role="gridcell" aria-label="loading"><span /></div>;
                    const v = row[i];
                    const nul = v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
                    return (
                      <div key={i} role="gridcell" className={`gc${isNumeric(c.dtype) ? " numc num" : ""}${nul ? " nul" : ""}${c.index ? " ixc" : ""}`} title={nul ? "null" : formatNumber(v)}>
                        {nul ? "null" : cellText(v, i)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
