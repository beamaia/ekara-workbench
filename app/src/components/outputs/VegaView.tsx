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
  const mono = v("--ek-font-mono");
  const grid = v("--ek-chart-grid");
  const axisInk = v("--ek-chart-axis");
  // Night shift: single-colour bars use the accent ramp (accent at the top, fading down); colour encodings
  // still take the categorical palette, which starts with the accent.
  const accentRamp = { gradient: "linear", x1: 0, y1: 0, x2: 0, y2: 1, stops: [{ offset: 0, color: palette[0] }, { offset: 1, color: v("--ek-chart-fade") }] };
  return {
    background: "transparent",
    font,
    padding: 4,
    // Ekara's chart look (DES-r1-03): no domain lines or ticks, a soft dashed y grid, horizontal category
    // labels, rounded value-sorted bars, and heatmap tiles separated by the surface colour.
    view: { stroke: "transparent", continuousWidth: 560, continuousHeight: 240 },
    range: { category: palette, ramp: [v("--ek-ramp-lo"), v("--ek-ramp-hi")], heatmap: [v("--ek-ramp-lo"), v("--ek-ramp-hi")] },
    mark: { color: palette[0] },
    line: { strokeWidth: 2 },
    point: { size: 28, filled: true },
    bar: { color: accentRamp, cornerRadiusEnd: 4, discreteBandSize: { band: 0.78 } },
    rect: { stroke: v("--ek-surface"), strokeWidth: 1.5, cornerRadius: 2 },
    axis: {
      domain: false, ticks: false,
      domainColor: grid, gridColor: grid, tickColor: grid,
      labelColor: axisInk, titleColor: v("--ek-text-muted"), labelFont: mono, titleFont: font,
      labelFontSize: 11, titleFontSize: 11, titleFontWeight: 500, labelPadding: 6, titlePadding: 10,
    },
    axisBand: { labelAngle: 0, labelLimit: 140, labelOverlap: "greedy", labelPadding: 6, grid: false },
    axisX: { grid: false },
    axisY: { gridDash: [2, 3] },
    legend: { labelColor: axisInk, titleColor: v("--ek-text-muted"), labelFont: mono, titleFont: font, labelFontSize: 11, titleFontSize: 11, titleFontWeight: 500 },
    title: { color: v("--ek-text"), font, fontSize: 13, fontWeight: 600, anchor: "start", offset: 10 },
    header: { labelColor: axisInk, titleColor: v("--ek-text-muted") },
    text: { font: mono, fontSize: 11 },
  };
}

export function specToTable(spec: Spec): TableData | null {
  const values = spec.data?.values;
  if (!Array.isArray(values) || !values.length) return null;
  // Fields Ekara adds for drawing (e.g. `__ekara_text_color`, the heatmap label ink) are not data (CV-r5b).
  const names = [...new Set(values.flatMap((r) => Object.keys(r)))].filter((n) => !n.startsWith("__ekara"));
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

/**
 * Compiles and draws a spec into `el`. Resolves with a finalizer; rejects with vega-lite's or vega's
 * message when the spec can't be compiled or run.
 */
export async function renderChart(el: HTMLElement | null, spec: Spec, logger: object): Promise<(() => void) | undefined> {
  if (!el) return undefined;
  const { default: embed } = await import("vega-embed");
  const s = { width: "container", autosize: { type: "fit-x", contains: "padding" }, height: 220, ...spec };
  const r = await embed(el, s as never, { actions: false, renderer: "svg", config: vegaConfig() as never, tooltip: true, logger: logger as never });
  return () => r.finalize();
}

/** A chart that failed to render says so, with the message and the spec (the cell itself ran fine). */
function ChartError({ message, spec }: { message: string; spec: Spec }) {
  const [show, setShow] = useState(false);
  const toast = useApp((s) => s.toast);
  const json = JSON.stringify(spec, null, 2);
  return (
    <div className="err-out chart-err" role="alert" data-testid="chart-error">
      <div className="err-head"><Icon name="alert" size={14} /><span className="err-title">Chart failed to render</span></div>
      <div className="err-msg mono">{message}</div>
      <div className="hint">The cell ran; the Vega-Lite spec it produced could not be drawn. The data is under Show data.</div>
      <div className="err-actions">
        <button type="button" className="btn ghost sm" aria-expanded={show} onClick={() => setShow(!show)} data-testid="chart-error-spec">
          <Icon name={show ? "chevronDown" : "chevronRight"} size={12} /> {show ? "Hide spec" : "Show spec"}
        </button>
        <button type="button" className="btn ghost sm" onClick={() => void copyText(json).then(() => toast("Vega-Lite spec copied", "ok"))}><Icon name="copy" size={12} /> Copy spec</button>
      </div>
      {show && <pre className="code-block">{json}</pre>}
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
    setError(null);
    // vega reports some runtime failures through its logger instead of throwing: catch both, so a broken
    // chart always says so instead of leaving a blank output (round 4).
    const fail = (e: unknown) => live && setError(String((e as Error)?.message ?? e));
    const logger = {
      level(...a: unknown[]) { return a.length ? logger : 2; },
      error: (...a: unknown[]) => fail(a.map((x) => (x as Error)?.message ?? String(x)).join(" ")),
      warn: () => logger,
      info: () => logger,
      debug: () => logger,
    };
    renderChart(host.current, spec, logger)
      .then((r) => {
        if (!r) return;
        finalize = r;
        if (!live) r();
      })
      .catch(fail);
    return () => {
      live = false;
      finalize?.();
    };
  }, [spec, theme]);
  const table = specToTable(spec);
  return (
    <div className="vega-out" data-testid="vega-chart">
      {error && <ChartError message={error} spec={spec} />}
      <div ref={host} className="vega-host" hidden={!!error} />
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
