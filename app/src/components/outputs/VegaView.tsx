import { useEffect, useRef, useState } from "react";
import { Icon } from "../common/Icon";
import { copyText } from "../common/bits";
import { useApp } from "../../store/app";
import { TableGrid } from "./TableGrid";
import type { TableData } from "../../rpc/types";

type Spec = Record<string, unknown> & { data?: { values?: Record<string, unknown>[] }; title?: unknown };

/** Vega config built from the theme tokens, so charts follow light/dark (UI-04). */
export function vegaConfig() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  const palette = Array.from({ length: 8 }, (_, i) => v(`--ek-chart-${i + 1}`));
  const font = v("--ek-font-sans");
  return {
    background: "transparent",
    font,
    padding: 4,
    view: { stroke: "transparent" },
    range: { category: palette, ramp: [v("--ek-ramp-lo"), v("--ek-ramp-hi")], heatmap: [v("--ek-ramp-lo"), v("--ek-ramp-hi")] },
    mark: { color: palette[0] },
    line: { strokeWidth: 2 },
    point: { size: 28, filled: true },
    axis: {
      domainColor: v("--ek-chart-grid"), gridColor: v("--ek-chart-grid"), tickColor: v("--ek-chart-grid"),
      labelColor: v("--ek-chart-axis"), titleColor: v("--ek-text-muted"), labelFont: font, titleFont: font,
      labelFontSize: 11, titleFontSize: 11, titleFontWeight: 600,
    },
    legend: { labelColor: v("--ek-chart-axis"), titleColor: v("--ek-text-muted"), labelFont: font, titleFont: font },
    title: { color: v("--ek-text"), font, fontSize: 13, fontWeight: 600, anchor: "start" },
    header: { labelColor: v("--ek-chart-axis"), titleColor: v("--ek-text-muted") },
  };
}

export function specToTable(spec: Spec): TableData | null {
  const values = spec.data?.values;
  if (!Array.isArray(values) || !values.length) return null;
  const names = [...new Set(values.flatMap((r) => Object.keys(r)))];
  return {
    shape: [values.length, names.length],
    columns: names.map((n) => ({ name: n, dtype: values.every((r) => r[n] === null || typeof r[n] === "number") ? "float64" : "object" })),
    rows: values.map((r) => names.map((n) => r[n] ?? null)),
    truncated: false,
  };
}

/** Show code: the cell that made the chart, then the full, copyable Vega-Lite spec (DA-r1-13, CV-r1-07). */
function ChartCode({ spec, cellId }: { spec: Spec; cellId?: string }) {
  const source = useApp((s) => {
    if (!cellId) return undefined;
    for (const n of Object.values(s.notebooks)) { const c = n.cells.find((x) => x.id === cellId); if (c) return c.source; }
    return undefined;
  });
  const toast = useApp((s) => s.toast);
  const [full, setFull] = useState(false);
  const json = JSON.stringify(spec, null, 2);
  const shown = full || !spec.data?.values ? json : JSON.stringify({ ...spec, data: { values: `[${spec.data.values.length} rows; "Show full spec" or Copy includes them]` } }, null, 2);
  return (
    <div className="vega-code">
      {source !== undefined && (<><div className="hint">Made by cell <code>{cellId}</code>:</div><pre className="code-block">{source}</pre></>)}
      <div className="vega-code-bar">
        <span className="hint">Vega-Lite spec{spec.data?.values ? ` with ${spec.data.values.length} rows inline` : ""}; paste it into any Vega editor.</span>
        <span style={{ flex: 1 }} />
        {spec.data?.values && <button type="button" className="btn ghost sm" onClick={() => setFull(!full)}>{full ? "Collapse data" : "Show full spec"}</button>}
        <button type="button" className="btn sm" onClick={() => void copyText(json).then(() => toast("Vega-Lite spec copied", "ok"))}><Icon name="copy" size={12} /> Copy spec</button>
      </div>
      <pre className="code-block">{shown}</pre>
    </div>
  );
}

export function VegaView({ spec, cellId }: { spec: Spec; cellId?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"none" | "data" | "code">("none");
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const on = () => setTheme((x) => x + 1);
    window.addEventListener("ekara-theme", on);
    return () => window.removeEventListener("ekara-theme", on);
  }, []);
  useEffect(() => {
    let finalize: (() => void) | undefined;
    let live = true;
    import("vega-embed")
      .then(({ default: embed }) => {
        if (!live || !host.current) return;
        const s = { width: "container", autosize: { type: "fit-x", contains: "padding" }, height: 220, ...spec };
        return embed(host.current, s as never, { actions: false, renderer: "svg", config: vegaConfig() as never, tooltip: true }).then((r) => {
          finalize = () => r.finalize();
          if (!live) r.finalize();
        });
      })
      .catch((e) => live && setError(String(e?.message ?? e)));
    return () => {
      live = false;
      finalize?.();
    };
  }, [spec, theme]);
  const table = specToTable(spec);
  return (
    <div className="vega-out" data-testid="vega-chart">
      {error ? <div className="hint">Chart failed to render: {error}</div> : <div ref={host} className="vega-host" />}
      <div className="vega-actions">
        <button type="button" className={`btn ghost sm${panel === "data" ? " on" : ""}`} aria-pressed={panel === "data"} disabled={!table} onClick={() => setPanel(panel === "data" ? "none" : "data")} title="The exact rows this chart encodes">
          <Icon name="table" size={12} /> Show data{table ? ` (${table.rows.length})` : ""}
        </button>
        <button type="button" className={`btn ghost sm${panel === "code" ? " on" : ""}`} aria-pressed={panel === "code"} onClick={() => setPanel(panel === "code" ? "none" : "code")} title="The Vega-Lite spec">
          <Icon name="code" size={12} /> Show code
        </button>
      </div>
      {panel === "data" && table && <TableGrid table={table} maxHeight={240} compact />}
      {panel === "code" && <ChartCode spec={spec} cellId={cellId} />}
    </div>
  );
}
