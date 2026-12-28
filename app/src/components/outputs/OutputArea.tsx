import { memo, useState } from "react";
import type { Output, RowCountData, TableData } from "../../rpc/types";
import { MIME_ROWCOUNT, MIME_TABLE, MIME_VEGALITE } from "../../rpc/types";
import { joinText } from "../../store/reducers";
import { renderMarkdown } from "../../lib/markdown";
import { AnsiText } from "./Ansi";
import { ErrorOutput } from "./ErrorOutput";
import { HtmlFrame } from "./HtmlFrame";
import { RowCountStrip } from "./RowCountStrip";
import { TableGrid } from "./TableGrid";
import { VegaView } from "./VegaView";
import { ErrorBoundary } from "../common/ErrorBoundary";

export interface OutputCtx {
  path?: string;
  cellId?: string;
  runId?: string;
  onAskAgent?: () => void;
}

const str = (v: unknown) => (Array.isArray(v) ? v.join("") : typeof v === "string" ? v : JSON.stringify(v, null, 2));

function ImageOut({ src, alt }: { src: string; alt: string }) {
  const [zoom, setZoom] = useState(false);
  return (
    <button type="button" className={`img-out${zoom ? " zoom" : ""}`} onClick={() => setZoom(!zoom)} title={zoom ? "Click to fit" : "Click to zoom"}>
      <img src={src} alt={alt} />
    </button>
  );
}

function Rich({ data, ctx, index }: { data: Record<string, unknown>; ctx: OutputCtx; index: number }) {
  if (data[MIME_ROWCOUNT]) return <RowCountStrip data={data[MIME_ROWCOUNT] as RowCountData} />;
  if (data[MIME_TABLE]) return <TableGrid table={data[MIME_TABLE] as TableData} source={ctx.path && ctx.cellId ? { path: ctx.path, cell_id: ctx.cellId, run_id: ctx.runId } : undefined} />;
  if (data[MIME_VEGALITE]) return <VegaView spec={data[MIME_VEGALITE] as Record<string, unknown>} cellId={ctx.cellId} />;
  if (data["text/html"]) return <HtmlFrame html={str(data["text/html"])} />;
  if (data["image/png"]) return <ImageOut src={`data:image/png;base64,${str(data["image/png"]).trim()}`} alt={`Output ${index + 1}`} />;
  if (data["image/jpeg"]) return <ImageOut src={`data:image/jpeg;base64,${str(data["image/jpeg"]).trim()}`} alt={`Output ${index + 1}`} />;
  if (data["image/svg+xml"]) return <ImageOut src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(str(data["image/svg+xml"]))}`} alt={`Output ${index + 1}`} />;
  if (data["text/markdown"]) return <div className="prose md-out" dangerouslySetInnerHTML={{ __html: renderMarkdown(str(data["text/markdown"])) }} />;
  if (data["text/latex"]) return <div className="prose md-out" dangerouslySetInnerHTML={{ __html: renderMarkdown(`$$${str(data["text/latex"]).replace(/^\$+|\$+$/g, "")}$$`) }} />;
  if (data["application/json"]) return <pre className="code-block">{JSON.stringify(data["application/json"], null, 2)}</pre>;
  if (data["text/plain"] !== undefined) return <AnsiText text={str(data["text/plain"])} className="plain" />;
  const types = Object.keys(data);
  return <div className="hint">No renderer for {types.join(", ") || "empty output"}.</div>;
}

export const OutputArea = memo(function OutputArea({ outputs, ctx }: { outputs: Output[]; ctx: OutputCtx }) {
  if (!outputs.length) return null;
  return (
    <div className="outputs" data-testid="cell-outputs">
      {outputs.map((o, i) => {
        if (o.output_type === "stream") return <AnsiText key={i} text={joinText(o.text)} className={o.name === "stderr" ? "stderr" : "stdout"} />;
        if (o.output_type === "error") return <ErrorOutput key={i} ename={o.ename} evalue={o.evalue} traceback={o.traceback ?? []} onAskAgent={ctx.onAskAgent} />;
        if (o.output_type === "display_data" || o.output_type === "execute_result")
          return <div key={i} className="out-item"><ErrorBoundary label={`Output ${i + 1} (${Object.keys(o.data ?? {})[0] ?? "empty"})`} compact><Rich data={o.data ?? {}} ctx={ctx} index={i} /></ErrorBoundary></div>;
        return <pre key={i} className="code-block">{JSON.stringify(o, null, 2)}</pre>;
      })}
    </div>
  );
});
