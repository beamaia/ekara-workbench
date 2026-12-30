import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { contained, containEvents, useOverlay } from "../common/overlay";
import { Icon } from "../common/Icon";
import { formatBytes } from "../../lib/format";

export interface ViewerImage {
  src: string;
  alt: string;
  /** Natural size when known up front (image-ref); otherwise read on load. */
  width?: number;
  height?: number;
  bytes?: number;
  mime?: string;
  /** Project-relative path when the image is a file (image-ref media, file preview). */
  path?: string;
  filename?: string;
  /** has an alpha channel (matplotlib figures): drawn without a card edge */
  transparent?: boolean;
}

/** Zoomable, pannable image surface (CV-r1-02). Used by the lightbox and the file preview drawer. */
export function ZoomSurface({ img, onInfo, height = "100%" }: { img: ViewerImage; onInfo?: (s: { w: number; h: number; zoom: number }) => void; height?: string | number }) {
  const box = useRef<HTMLDivElement>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(img.width && img.height ? { w: img.width, h: img.height } : null);
  const [view, setView] = useState<{ zoom: number; x: number; y: number; fit: boolean }>({ zoom: 1, x: 0, y: 0, fit: true });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  const fitZoom = useCallback(() => {
    const b = box.current?.getBoundingClientRect();
    if (!b || !nat) return 1;
    // Fit fills the view; small images (CV crops, thumbnails) are enlarged up to 8×, drawn pixelated.
    return Math.min(8, (b.width - 24) / nat.w, (b.height - 24) / nat.h);
  }, [nat]);
  const center = useCallback((zoom: number) => {
    const b = box.current?.getBoundingClientRect();
    if (!b || !nat) return { x: 0, y: 0 };
    return { x: (b.width - nat.w * zoom) / 2, y: (b.height - nat.h * zoom) / 2 };
  }, [nat]);
  const fit = useCallback(() => { const z = fitZoom(); setView({ zoom: z, ...center(z), fit: true }); }, [fitZoom, center]);
  const actual = useCallback(() => setView({ zoom: 1, ...center(1), fit: false }), [center]);
  useLayoutEffect(() => { if (nat) fit(); }, [nat, img.src, fit]);
  useEffect(() => {
    const ro = new ResizeObserver(() => setView((v) => (v.fit ? { zoom: fitZoom(), ...center(fitZoom()), fit: true } : v)));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [fitZoom, center]);
  useEffect(() => { onInfo?.({ w: nat?.w ?? 0, h: nat?.h ?? 0, zoom: view.zoom }); }, [nat, view.zoom, onInfo]);

  const zoomAt = (factor: number, cx?: number, cy?: number) => {
    const b = box.current!.getBoundingClientRect();
    const px = cx ?? b.width / 2, py = cy ?? b.height / 2;
    setView((v) => {
      const zoom = Math.max(0.05, Math.min(32, v.zoom * factor));
      const k = zoom / v.zoom;
      return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k, fit: false };
    });
  };
  // Wheel zooms the image, so it must not scroll the drawer or page behind (React wheel listeners are passive).
  useEffect(() => {
    const el = box.current!;
    const stop = (e: WheelEvent) => e.preventDefault();
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);
  // Expose controls to the parent toolbar through a custom event on the element.
  useEffect(() => {
    const el = box.current!;
    const on = (e: Event) => {
      const a = (e as CustomEvent).detail as string;
      if (a === "fit") fit(); else if (a === "100") actual(); else if (a === "in") zoomAt(1.25); else if (a === "out") zoomAt(0.8);
    };
    el.addEventListener("ek-zoom", on);
    return () => el.removeEventListener("ek-zoom", on);
  });

  return (
    <div className="zoom-surface" ref={box} style={{ height }} data-testid="zoom-surface"
      onWheel={(e) => { const b = box.current!.getBoundingClientRect(); zoomAt(Math.exp(-Math.max(-600, Math.min(600, e.deltaY)) * 0.0025), e.clientX - b.left, e.clientY - b.top); }}
      onDoubleClick={() => (view.fit ? actual() : fit())}
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; }}
      onPointerMove={(e) => { const d = drag.current; if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y, fit: false })); }}
      onPointerUp={() => (drag.current = null)}
    >
      <img src={img.src} alt={img.alt} draggable={false}
        className={view.zoom >= 2 ? "pixelated" : undefined}
        onLoad={(e) => { const t = e.currentTarget; if (!nat || nat.w !== t.naturalWidth) setNat({ w: t.naturalWidth || img.width || 1, h: t.naturalHeight || img.height || 1 }); }}
        style={{ width: nat ? nat.w * view.zoom : undefined, height: nat ? nat.h * view.zoom : undefined, transform: `translate(${view.x}px, ${view.y}px)` }} />
    </div>
  );
}

export function downloadImage(img: ViewerImage) {
  const a = document.createElement("a");
  a.href = img.src;
  a.download = img.filename ?? img.path?.split("/").pop() ?? `image.${(img.mime ?? "image/png").split("/")[1]?.replace("svg+xml", "svg") ?? "png"}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Toolbar actions shared by the lightbox and the preview drawer. */
export function ZoomToolbar({ surface, info, img, onOpenFile }: { surface: () => HTMLElement | null; info: { w: number; h: number; zoom: number }; img: ViewerImage; onOpenFile?: () => void }) {
  const send = (a: string) => surface()?.dispatchEvent(new CustomEvent("ek-zoom", { detail: a }));
  return (
    <div className="zoom-bar">
      {/* [Fit | 1:1]  −  zoom%  +  (DES-r1-14) */}
      <span className="seg seg-sm" role="group" aria-label="Zoom presets">
        <button type="button" className="seg-btn" onClick={() => send("fit")} title="Fit (0)">Fit</button>
        <button type="button" className="seg-btn" onClick={() => send("100")} title="Actual size (1)">1:1</button>
      </span>
      <button type="button" className="icon-btn sm" onClick={() => send("out")} aria-label="Zoom out" title="Zoom out (−)"><Icon name="minus" size={13} /></button>
      <span className="zoom-pct num" aria-live="polite">{Math.round(info.zoom * 100)}%</span>
      <button type="button" className="icon-btn sm" onClick={() => send("in")} aria-label="Zoom in" title="Zoom in (+)"><Icon name="plus" size={13} /></button>
      {img.bytes ? <span className="zoom-meta num">{formatBytes(img.bytes)}</span> : null}
      <span style={{ flex: 1 }} />
      <button type="button" className="btn sm" onClick={() => downloadImage(img)}><Icon name="download" size={12} /> Download</button>
      {onOpenFile && <button type="button" className="btn sm" onClick={onOpenFile}><Icon name="folder" size={12} /> Show in files</button>}
    </div>
  );
}

/** Full-window lightbox with zoom, pan, download and next/previous through a gallery. */
export function Lightbox({ images, index, onClose, onOpenFile }: { images: ViewerImage[]; index: number; onClose: () => void; onOpenFile?: (path: string) => void }) {
  const [i, setI] = useState(index);
  const [info, setInfo] = useState({ w: 0, h: 0, zoom: 1 });
  const wrap = useRef<HTMLDivElement>(null);
  const img = images[i];
  const surface = () => wrap.current?.querySelector<HTMLElement>(".zoom-surface") ?? null;
  // The lightbox root holds focus (clicks and drags on the image land on it), so its keys keep working, and
  // nothing it receives reaches the cell it was opened from (CV-rc-01).
  useOverlay(wrap, onClose, { initial: ".lightbox" });
  const onKey = (e: React.KeyboardEvent) => {
    const send = (a: string) => surface()?.dispatchEvent(new CustomEvent("ek-zoom", { detail: a }));
    if (e.key === "ArrowRight" && i < images.length - 1) setI(i + 1);
    else if (e.key === "ArrowLeft" && i > 0) setI(i - 1);
    else if (e.key === "+" || e.key === "=") send("in");
    else if (e.key === "-") send("out");
    else if (e.key === "0") send("fit");
    else if (e.key === "1") send("100");
    else return;
    e.preventDefault();
  };
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={`Image viewer: ${img.alt}`} ref={wrap} tabIndex={-1} {...containEvents} onKeyDown={contained(onKey)} data-testid="lightbox">
      <div className="lightbox-head">
        <span className="lightbox-title">{images.length > 1 ? `Image ${i + 1} of ${images.length}` : img.alt}</span>
        {info.w > 0 && <span className="zoom-meta num">{info.w} × {info.h} px</span>}
        <ZoomToolbar surface={surface} info={info} img={img} onOpenFile={img.path && onOpenFile ? () => { onOpenFile(img.path!); onClose(); } : undefined} />
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close viewer"><Icon name="x" /></button>
      </div>
      <div className="lightbox-body">
        {images.length > 1 && <button type="button" className="lb-nav prev" disabled={i === 0} onClick={() => setI(i - 1)} aria-label="Previous image"><Icon name="chevronRight" size={18} className="flip" /></button>}
        <ZoomSurface key={img.src} img={img} onInfo={setInfo} />
        {images.length > 1 && <button type="button" className="lb-nav next" disabled={i === images.length - 1} onClick={() => setI(i + 1)} aria-label="Next image"><Icon name="chevronRight" size={18} /></button>}
      </div>
      <div className="lightbox-hint hint fade-out">Scroll to zoom · drag to pan · double-click toggles fit / 1:1 · ← → for other images · Esc closes</div>
    </div>,
    document.body,
  );
}
