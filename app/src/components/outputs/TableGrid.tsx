import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ColumnProfile, TableData } from "../../rpc/types";
import { formatNumber } from "../../lib/format";
import { profileTable } from "../../lib/profile";
import { Icon } from "../common/Icon";
import { useApp } from "../../store/app";

const ROW_H = 24;
export const fmtPct = (v: number) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`;
const isNumeric = (dtype: string) => /int|float|double|decimal|number|uint/i.test(dtype);

type Sort = { col: number; dir: 1 | -1 } | null;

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

function colWidth(name: string, dtype: string, rows: unknown[][], i: number) {
  let w = Math.max(name.length, dtype.length * 0.85) * 7.4 + 30;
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

/** Profiles per (notebook, cell, run): data.profile records a run in the core, so ask once per cell run. */
const profileCache = new Map<string, Promise<{ cols: ColumnProfile[]; from: "core" | "sample"; sampleRows?: number }>>();

export interface TableGridProps {
  table: TableData;
  /** Notebook path + cell id (+ the run that produced it), when this table is a live cell output. */
  source?: { path: string; cell_id: string; run_id?: string };
  maxHeight?: number;
  compact?: boolean;
}

export function TableGrid({ table, source, maxHeight = 340, compact = false }: TableGridProps) {
  const [sort, setSort] = useState<Sort>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<Record<number, string>>({});
  const [profiles, setProfiles] = useState<{ cols: ColumnProfile[]; from: "core" | "rows" | "sample"; sampleRows?: number } | null>(null);
  const call = useApp((s) => s.call);
  const openDrawer = useApp((s) => s.openDrawer);
  const scroller = useRef<HTMLDivElement>(null);
  const cols = table.columns ?? [];
  const rows = table.rows ?? [];
  const widths = useMemo(() => cols.map((c, i) => colWidth(c.name, c.dtype, rows, i)), [cols, rows]);
  const ownIndex = cols.some((c) => c.index);
  const idxW = ownIndex ? 0 : Math.max(40, String(rows.length).length * 8 + 18);

  useEffect(() => {
    let live = true;
    const local = () => live && setProfiles({ cols: profileTable(table), from: "rows" });
    if (!source) { local(); return; }
    const key = `${source.path}|${source.cell_id}|${source.run_id ?? ""}|${table.shape?.join("x") ?? ""}`;
    let p = profileCache.get(key);
    if (!p) {
      p = call("data.profile", { path: source.path, cell_id: source.cell_id }).then((r) => ({ cols: r.columns, from: r.source === "output_sample" ? ("sample" as const) : ("core" as const), sampleRows: r.sample_rows }));
      profileCache.set(key, p);
      p.catch(() => profileCache.delete(key));
      if (profileCache.size > 300) profileCache.delete(profileCache.keys().next().value!);
    }
    p.then((r) => live && setProfiles(r)).catch(local);
    return () => { live = false; };
  }, [source?.path, source?.cell_id, source?.run_id, table, call]);

  const view = useMemo(() => {
    let idx = rows.map((_, i) => i);
    const fs = Object.entries(filters).map(([c, e]) => [Number(c), makeFilter(e, isNumeric(cols[Number(c)]?.dtype ?? ""))] as const).filter(([, f]) => f);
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
  }, [rows, filters, sort, cols]);

  const virt = useVirtualizer({ count: view.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 12 });
  const totalW = idxW + widths.reduce((a, b) => a + b, 0);
  const gridCols = `${idxW ? `${idxW}px ` : ""}${widths.map((w) => `${w}px`).join(" ")}`;
  const profileOf = (name: string) => profiles?.cols.find((p) => p.name === name);
  const headerH = compact ? 30 : 52;
  const filterH = filtersOpen ? 30 : 0;
  const shownRows = rows.length;
  // files.preview tables may omit shape; fall back to what was sent.
  const [rowsTotal, colsTotal] = Array.isArray(table.shape) ? table.shape : [rows.length, cols.length];

  return (
    <div className="grid-out" data-testid="table-grid">
      <div className="grid-bar">
        <Icon name="table" size={13} />
        {table.name && <b className="mono">{table.name}</b>}
        <span className="num">{rowsTotal.toLocaleString("en-US")} rows × {colsTotal} cols</span>
        {table.truncated && <span className="hint" title="Only the first rows travel with the output; the full frame stays in the kernel.">· first {shownRows.toLocaleString("en-US")} shown</span>}
        {view.length !== shownRows && <span className="pill s-running num">{view.length.toLocaleString("en-US")} match</span>}
        <span style={{ flex: 1 }} />
        {profiles?.from === "rows" && !compact && <span className="hint" title="Profiles computed in the browser from the rows shown, because the core profile was unavailable">profile: rows shown</span>}
        {profiles?.from === "sample" && !compact && <span className="hint" title="The kernel no longer has this frame (e.g. after a restart), so the stored output sample was profiled">profile: stored sample{profiles.sampleRows ? ` (${profiles.sampleRows} rows)` : ""}</span>}
        <button type="button" className={`icon-btn sm${filtersOpen ? " active" : ""}`} title="Filter rows (e.g. >100, =EMEA, null)" aria-label="Filter rows" aria-pressed={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}><Icon name="filter" size={13} /></button>
        {(sort || Object.values(filters).some(Boolean)) && (
          <button type="button" className="btn ghost sm" onClick={() => { setSort(null); setFilters({}); }}>Reset</button>
        )}
      </div>
      <div className="grid-scroll" ref={scroller} style={{ maxHeight: maxHeight + headerH + filterH }}>
        <div className="grid-inner" style={{ width: totalW, minWidth: "100%" }}>
          <div className="grid-head" style={{ gridTemplateColumns: gridCols, height: headerH }} role="row">
            {!ownIndex && <div className="gh idx" />}
            {cols.map((c, i) => {
              const p = profileOf(c.name);
              const num = isNumeric(c.dtype);
              const s = sort?.col === i ? sort.dir : 0;
              return (
                <div key={i} className={`gh${num ? " numc" : ""}${c.index ? " ixc" : ""}`} role="columnheader" title={c.index ? "DataFrame index" : undefined} aria-sort={s === 1 ? "ascending" : s === -1 ? "descending" : "none"}>
                  <button type="button" className="gh-name" title={`Sort by ${c.name}`}
                    onClick={() => setSort(s === 0 ? { col: i, dir: 1 } : s === 1 ? { col: i, dir: -1 } : null)}>
                    <span className="gh-label">{c.name || "\u00a0"}</span>
                    {s !== 0 && <Icon name={s === 1 ? "arrowUp" : "arrowDown"} size={11} />}
                  </button>
                  {!compact && (
                    <button type="button" className="gh-meta" disabled={!p}
                      title={p ? `${c.dtype} · ${fmtPct(p.null_pct)} null · ${p.distinct.toLocaleString()} distinct. Click for the full profile.` : c.dtype}
                      onClick={() => p && openDrawer({ kind: "profile", source, column: c.name, profile: p, tableName: table.name })}>
                      <span className="gh-dtype">{c.dtype}</span>
                      <Sparkline p={p} width={Math.max(28, widths[i] - 70)} height={14} />
                      {p && p.nulls > 0 && <span className="gh-null" title={`${p.nulls} nulls`}>{fmtPct(p.null_pct)}∅</span>}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {filtersOpen && (
            <div className="grid-filter" style={{ gridTemplateColumns: gridCols }}>
              {!ownIndex && <div />}
              {cols.map((c, i) => (
                <input key={i} className="input sm" aria-label={`Filter ${c.name}`} placeholder={isNumeric(c.dtype) ? ">0" : "contains"}
                  value={filters[i] ?? ""} onChange={(e) => setFilters({ ...filters, [i]: e.target.value })} />
              ))}
            </div>
          )}
          <div className="grid-body" style={{ height: virt.getTotalSize(), minHeight: view.length ? undefined : 32 }}>
            {view.length === 0 && <div className="grid-none">No rows match the filters.</div>}
            {virt.getVirtualItems().map((vr) => {
              const r = view[vr.index];
              const row = rows[r];
              return (
                <div key={vr.key} className={`grid-row${vr.index % 2 ? " odd" : ""}`} role="row" style={{ transform: `translateY(${vr.start}px)`, gridTemplateColumns: gridCols }}>
                  {!ownIndex && <div className="gc idx num">{r}</div>}
                  {cols.map((c, i) => {
                    const v = row[i];
                    const nul = v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
                    return (
                      <div key={i} className={`gc${isNumeric(c.dtype) ? " numc num" : ""}${nul ? " nul" : ""}${c.index ? " ixc" : ""}`} title={nul ? "null" : formatNumber(v)}>
                        {nul ? "null" : formatNumber(v)}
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
