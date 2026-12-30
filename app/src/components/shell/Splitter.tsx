import { useCallback, useRef, useState } from "react";

/** Persisted size for a resizable panel (per project). */
/**
 * A size the user can drag, persisted per key. Until the user sets one, it follows `initial`, so defaults
 * that depend on the window keep tracking it (DES-r1-01).
 */
export function usePersistedSize(key: string, initial: number): [number, (n: number) => void] {
  const [size, setSize] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : null;
  });
  const set = useCallback((n: number) => {
    setSize(n);
    try { localStorage.setItem(key, String(Math.round(n))); } catch { /* ignore */ }
  }, [key]);
  return [size ?? initial, set];
}

/**
 * A drag handle. `onDrag` receives the pointer delta since drag start (px) and the size at start.
 * Double-click resets via `onReset`. Arrow keys nudge for keyboard users.
 */
export function Splitter({ direction = "v", size, onChange, min, max, invert = false, onReset, label }: {
  direction?: "v" | "h"; size: number; onChange: (n: number) => void; min: number; max: number; invert?: boolean; onReset?: () => void; label: string;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ pos: 0, size: 0 });
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div
      className={`splitter${direction === "h" ? " h" : ""}${dragging ? " dragging" : ""}`}
      role="separator" aria-orientation={direction === "v" ? "vertical" : "horizontal"} aria-label={label} tabIndex={0}
      aria-valuenow={Math.round(size)} aria-valuemin={min} aria-valuemax={max}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        const dec = direction === "v" ? "ArrowLeft" : "ArrowUp";
        const inc = direction === "v" ? "ArrowRight" : "ArrowDown";
        if (e.key === dec || e.key === inc) {
          e.preventDefault();
          const d = (e.key === inc ? step : -step) * (invert ? -1 : 1);
          onChange(clamp(size + d));
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { pos: direction === "v" ? e.clientX : e.clientY, size };
        setDragging(true);
        document.body.classList.add(direction === "v" ? "resizing" : "resizing-h");
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const d = (direction === "v" ? e.clientX : e.clientY) - start.current.pos;
        onChange(clamp(start.current.size + (invert ? -d : d)));
      }}
      onPointerUp={() => {
        setDragging(false);
        document.body.classList.remove("resizing", "resizing-h");
      }}
    />
  );
}
