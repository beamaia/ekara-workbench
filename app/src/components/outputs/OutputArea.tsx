import type React from "react";
import { memo, useEffect, useRef, useState } from "react";
import type { Output, RowCountData, TableData } from "../../rpc/types";
import { MIME_IMAGE_REF, MIME_ROWCOUNT, MIME_TABLE, MIME_VEGALITE, type ImageRef } from "../../rpc/types";
import { mediaUrl } from "../../rpc/client";
import { Lightbox, type ViewerImage } from "./ImageViewer";
import { useApp } from "../../store/app";
import { formatBytes } from "../../lib/format";
import { joinText } from "../../store/reducers";
import { renderMarkdown } from "../../lib/markdown";
import { AnsiText } from "./Ansi";
import { ErrorOutput } from "./ErrorOutput";
import { HtmlFrame } from "./HtmlFrame";
import { RowCountStrip } from "./RowCountStrip";
import { TableGrid } from "./TableGrid";
import { VegaView } from "./VegaView";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { Icon } from "../common/Icon";

export interface OutputCtx {
  path?: string;
  cellId?: string;
  /** 1-based position in the notebook, for "cell cerr001 (#9)" in tracebacks */
  cellNumber?: number;
  runId?: string;
  /** v0.2: the output budget cut this run's outputs */
  truncated?: boolean;
  onAskAgent?: () => void;
  openImage?: (img: ViewerImage) => void;
}

const str = (v: unknown) => (Array.isArray(v) ? v.join("") : typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** True when a base64 PNG's IHDR colour type carries alpha (4 = grey+alpha, 6 = RGBA). */
export function pngHasAlpha(b64: string): boolean {
  try {
    const head = atob(b64.slice(0, 40));
    return head.charCodeAt(25) === 4 || head.charCodeAt(25) === 6;
  } catch {
    return false;
  }
}

/** The image carried by an output, if any (PNG, JPEG, SVG, or a v0.2 image-ref to a stored file). */
export function imageOf(o: Output, i: number): ViewerImage | null {
  if (o.output_type !== "display_data" && o.output_type !== "execute_result") return null;
  const d = o.data ?? {};
  const alt = `Output ${i + 1}`;
  if (d[MIME_IMAGE_REF]) {
    const r = d[MIME_IMAGE_REF] as ImageRef;
    const m = /^\/media\/([^/]+)\/(.+)$/.exec(r.url);
    return { src: mediaUrl(r.url), alt, width: r.width ?? undefined, height: r.height ?? undefined, bytes: r.bytes, mime: r.mime, path: m ? `.ekara/runs/${m[1]}/media/${m[2]}` : undefined };
  }
  if (d["image/png"]) {
    const b64 = str(d["image/png"]).trim();
    const figure = /^<(Figure|matplotlib)/.test(str(d["text/plain"] ?? ""));
    return { src: `data:image/png;base64,${b64}`, alt, mime: "image/png", transparent: figure || pngHasAlpha(b64) };
  }
  if (d["image/jpeg"]) return { src: `data:image/jpeg;base64,${str(d["image/jpeg"]).trim()}`, alt, mime: "image/jpeg" };
  if (d["image/svg+xml"]) return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(str(d["image/svg+xml"]))}`, alt, mime: "image/svg+xml" };
  return null;
}

function ImageOut({ img, onOpen }: { img: ViewerImage; onOpen: () => void }) {
  return (
    <div className="img-wrap">
      <button type="button" className={`img-out${img.mime === "image/svg+xml" ? "" : " raster"}${img.transparent ? "" : " opaque"}`} onClick={onOpen} title="Open in the viewer (zoom, pan, download)" data-testid="image-output">
        <img src={img.src} alt={img.alt} width={img.width} height={img.height} />
      </button>
      {img.bytes !== undefined && <div className="img-ref-meta hint num" title={img.path}>{img.width ? `${img.width} × ${img.height} · ` : ""}{formatBytes(img.bytes)} · stored as a file</div>}
    </div>
  );
}

/** More than 4 images in one output: a thumbnail grid, collapsed after two rows (CV-r1-03). */
function Gallery({ images, onOpen }: { images: ViewerImage[]; onOpen: (i: number) => void }) {
  const [all, setAll] = useState(false);
  // "Show all" only when two rows can't hold every thumbnail (CV-r3-04).
  // Tiles fill the row (no ragged edge, DES-r1-13): columns of at least 96 px share the width; the
  // measured tile size keeps them square and the collapsed view exactly two rows.
  const [grid, setGrid] = useState({ perRow: 6, size: 104 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const perRow = Math.max(1, Math.floor((w + 6) / 102));
      setGrid({ perRow, size: Math.floor((w - (perRow - 1) * 6) / perRow) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const perRow = grid.perRow;
  const hidden = images.length > perRow * 2;
  return (
    <div className="gallery-wrap" data-testid="image-gallery">
      <div className="gallery-head hint">{images.length} images · click one to zoom; ← → in the viewer to step through</div>
      <div className={`gallery${all ? " all" : ""}`} ref={ref} style={{ "--thumb": `${grid.size}px` } as React.CSSProperties}>
        {images.map((img, i) => (
          <button key={i} type="button" className="thumb" onClick={() => onOpen(i)} title={`${img.alt}${img.width ? ` · ${img.width}×${img.height}` : ""}`}>
            <img src={img.src} alt={img.alt} loading="lazy" />
            <span className="thumb-cap" aria-hidden>#{i + 1}{img.width ? ` · ${img.width}×${img.height}` : ""}</span>
          </button>
        ))}
      </div>
      {(hidden || all) && <button type="button" className="btn sm" onClick={() => setAll(!all)} data-testid="gallery-toggle"><Icon name={all ? "chevronUp" : "chevronDown"} size={11} /> {all ? "Show fewer" : `Show all ${images.length}`}</button>}
    </div>
  );
}

function Rich({ data, ctx, index }: { data: Record<string, unknown>; ctx: OutputCtx; index: number }) {
  if (data[MIME_ROWCOUNT]) return <RowCountStrip data={data[MIME_ROWCOUNT] as RowCountData} />;
  if (data[MIME_TABLE]) return <TableGrid table={data[MIME_TABLE] as TableData} source={ctx.path && ctx.cellId ? { path: ctx.path, cell_id: ctx.cellId, run_id: ctx.runId } : undefined} />;
  if (data[MIME_VEGALITE]) return <VegaView spec={data[MIME_VEGALITE] as Record<string, unknown>} cellId={ctx.cellId} />;
  if (data["text/html"]) return <HtmlFrame html={str(data["text/html"])} />;
  const img = imageOf({ output_type: "display_data", data }, index);
  if (img) return <ImageOut img={img} onOpen={() => ctx.openImage?.(img)} />;
  if (data["text/markdown"]) return <div className="prose md-out" dangerouslySetInnerHTML={{ __html: renderMarkdown(str(data["text/markdown"])) }} />;
  if (data["text/latex"]) return <div className="prose md-out" dangerouslySetInnerHTML={{ __html: renderMarkdown(`$$${str(data["text/latex"]).replace(/^\$+|\$+$/g, "")}$$`) }} />;
  if (data["application/json"]) return <pre className="code-block">{JSON.stringify(data["application/json"], null, 2)}</pre>;
  if (data["text/plain"] !== undefined) return <AnsiText text={str(data["text/plain"])} className="plain" />;
  const types = Object.keys(data);
  return <div className="hint">No renderer for {types.join(", ") || "empty output"}.</div>;
}

const TRUNC_RE = /\[ekara\] output truncated[^\n]*/;

export const OutputArea = memo(function OutputArea({ outputs, ctx }: { outputs: Output[]; ctx: OutputCtx }) {
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const openDrawer = useApp((s) => s.openDrawer);
  if (!outputs.length) return null;
  const images = outputs.map(imageOf);
  const imgList = images.filter((x): x is ViewerImage => !!x);
  const asGallery = imgList.length > 4;
  const firstImg = images.findIndex(Boolean);
  const openImage = (img: ViewerImage) => setViewer({ images: imgList, index: Math.max(0, imgList.findIndex((x) => x.src === img.src)) });
  const c2: OutputCtx = { ...ctx, openImage };
  const markerText = outputs.map((o) => (o.output_type === "stream" ? joinText(o.text) : o.output_type !== "error" ? str((o as { data?: Record<string, unknown> }).data?.["text/plain"] ?? "") : "")).join("\n").match(TRUNC_RE)?.[0];
  return (
    <div className="outputs" data-testid="cell-outputs">
      {(ctx.truncated || markerText) && (
        <div className="trunc-banner" role="note" data-testid="truncated-banner">
          <Icon name="alert" size={13} />
          <span><b>Output truncated.</b> {markerText ? markerText.replace("[ekara] ", "").replace(/^output truncated/, "The output budget was reached") : "The output budget was reached"}. Some output was not kept (images have their own budget); write large results to a file instead.</span>
        </div>
      )}
      {outputs.map((o, i) => {
        if (asGallery && images[i]) return i === firstImg ? <Gallery key="gallery" images={imgList} onOpen={(k) => setViewer({ images: imgList, index: k })} /> : null;
        if (o.output_type === "stream") {
          // The banner above already says what was truncated; don't print the marker a second time (CV-r2-08).
          const text = markerText ? joinText(o.text).replace(/\n?\[ekara\] output truncated[^\n]*\n?/, "\n").replace(/^\n$/, "") : joinText(o.text);
          return text ? <AnsiText key={i} text={text} className={o.name === "stderr" ? "stderr" : "stdout"} cellId={ctx.cellId} cellNumber={ctx.cellNumber} /> : null;
        }
        if (o.output_type === "error") return <ErrorOutput key={i} ename={o.ename} evalue={o.evalue} traceback={o.traceback ?? []} onAskAgent={ctx.onAskAgent} cellId={ctx.cellId} cellNumber={ctx.cellNumber} />;
        if (o.output_type === "display_data" || o.output_type === "execute_result")
          return <div key={i} className="out-item"><ErrorBoundary label={`Output ${i + 1} (${Object.keys(o.data ?? {})[0] ?? "empty"})`} compact><Rich data={o.data ?? {}} ctx={c2} index={i} /></ErrorBoundary></div>;
        return <pre key={i} className="code-block">{JSON.stringify(o, null, 2)}</pre>;
      })}
      {viewer && <Lightbox images={viewer.images} index={viewer.index} onClose={() => setViewer(null)} onOpenFile={(path) => openDrawer({ kind: "file", path })} />}
    </div>
  );
});
