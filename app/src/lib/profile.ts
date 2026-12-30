import type { ColumnProfile, TableData } from "../rpc/types";

/** Column profile computed from the rows at hand (a fallback when data.profile is unavailable). */
export function profileTable(t: TableData): ColumnProfile[] {
  return t.columns.map((col, i) => {
    const vals = t.rows.map((r) => r[i]);
    const nonNull = vals.filter((v) => v !== null && v !== undefined);
    const nulls = vals.length - nonNull.length;
    const distinct = new Set(nonNull.map((v) => String(v))).size;
    const p: ColumnProfile = { name: col.name, dtype: col.dtype, nulls, null_pct: vals.length ? Math.round((nulls / vals.length) * 10000) / 100 : 0, distinct };
    if (/int|float/.test(col.dtype)) {
      const nums = nonNull.map(Number).filter((x) => !Number.isNaN(x));
      if (nums.length) {
        const min = Math.min(...nums), max = Math.max(...nums);
        const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
        p.min = min; p.max = max; p.mean = Math.round(mean * 1000) / 1000;
        p.std = Math.round(Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, nums.length - 1)) * 1000) / 1000;
        const nb = 20;
        const w = (max - min) / nb || 1;
        const counts = new Array(nb).fill(0);
        for (const x of nums) counts[Math.min(nb - 1, Math.floor((x - min) / w))]++;
        p.histogram = { bins: Array.from({ length: nb + 1 }, (_, k) => Math.round((min + k * w) * 100) / 100), counts };
      }
    } else {
      const freq = new Map<string, number>();
      for (const v of nonNull) freq.set(String(v), (freq.get(String(v)) ?? 0) + 1);
      p.top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      const sorted = [...freq.keys()].sort();
      p.min = sorted[0]; p.max = sorted[sorted.length - 1];
    }
    return p;
  });
}


/** Estimate a quantile from histogram bins by linear interpolation inside the bin that holds it. */
export function histQuantile(h: { bins: number[]; counts: number[] } | undefined, q: number): number | undefined {
  if (!h || !h.counts.length || h.bins.length !== h.counts.length + 1) return undefined;
  const total = h.counts.reduce((a, b) => a + b, 0);
  if (!total) return undefined;
  const target = q * total;
  let acc = 0;
  for (let i = 0; i < h.counts.length; i++) {
    const c = h.counts[i];
    if (acc + c >= target && c > 0) return h.bins[i] + ((target - acc) / c) * (h.bins[i + 1] - h.bins[i]);
    acc += c;
  }
  return h.bins[h.bins.length - 1];
}
