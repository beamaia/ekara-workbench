/**
 * One stack for every overlay (lightbox, drawers, dialogs, palette, menus, the files overlay) — CV-rc-01.
 *
 * While an overlay is open:
 * - keyboard focus stays inside the topmost one (Tab cycles; focus that escapes, e.g. to <body> after a click on a
 *   non-focusable image, is pulled back);
 * - Escape closes the topmost one, and nothing else sees that Escape;
 * - notebook command-mode shortcuts are inert (`overlayOpen()`);
 * - its React pointer and key events don't bubble to the component tree it was rendered from (`containEvents`).
 *   Portals still bubble through React, which is how a click in the lightbox used to focus the cell behind it.
 * When it closes, focus returns to where it was when it opened.
 */
import { useEffect, useRef, type RefObject, type SyntheticEvent } from "react";

interface Entry { el: () => HTMLElement | null; close: () => void; restore: HTMLElement | null; trap: boolean }
const stack: Entry[] = [];
let installed = false;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function overlayOpen(): boolean {
  return stack.length > 0;
}

function top(): Entry | undefined {
  return stack[stack.length - 1];
}

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.offsetParent !== null || e === document.activeElement);
}

function pullFocus(root: HTMLElement) {
  if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
  root.focus({ preventScroll: true });
}

function install() {
  if (installed) return;
  installed = true;
  // Capture phase on window: runs before any element's own handler, including the notebook's.
  window.addEventListener("keydown", (e) => {
    const t = top();
    const root = t?.el();
    if (!t || !root) return;
    if (t.trap && !root.contains(document.activeElement) && !(document.activeElement as HTMLElement | null)?.closest(".toasts")) pullFocus(root);
    if (e.key === "Escape") {
      // A CodeMirror completion list inside an overlay gets its Escape first.
      if ((document.activeElement as HTMLElement | null)?.closest(".cm-editor") && document.querySelector(".cm-tooltip-autocomplete")) return;
      e.preventDefault();
      e.stopPropagation();
      t.close();
      return;
    }
    if (e.key === "Tab" && t.trap) {
      const f = focusables(root);
      if (!f.length) { e.preventDefault(); pullFocus(root); return; }
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    }
  }, true);
  document.addEventListener("focusin", (e) => {
    const t = top();
    const root = t?.trap ? t.el() : null;
    const target = e.target as HTMLElement | null;
    // Toasts sit above every overlay and stay usable (their Undo button), so they may take focus.
    if (root && target && !root.contains(target) && !target.closest(".toasts")) pullFocus(root);
  });
}

/**
 * Register an overlay while it is mounted (or while `open`). `ref` is its outermost element, `onClose` what Escape
 * does. Focus moves to `initial` (a selector inside it), else its first focusable, else the root.
 */
export function useOverlay(ref: RefObject<HTMLElement | null>, onClose: () => void,
  opts: { open?: boolean; initial?: string; focus?: boolean; trap?: boolean; restore?: HTMLElement | null } = {}) {
  const close = useRef(onClose);
  close.current = onClose;
  const open = opts.open ?? true;
  useEffect(() => {
    if (!open) return;
    install();
    // Menus don't trap focus (an outside click closes them), but Escape and inert shortcuts still apply.
    const entry: Entry = { el: () => ref.current, close: () => close.current(), restore: opts.restore ?? (document.activeElement as HTMLElement | null), trap: opts.trap ?? true };
    stack.push(entry);
    const root = ref.current;
    if (root && opts.focus !== false && !root.contains(document.activeElement)) {
      const first = (opts.initial && root.querySelector<HTMLElement>(opts.initial)) || focusables(root).find((e) => !e.classList.contains("dialog-close") && !e.classList.contains("drawer-close"));
      if (first) first.focus({ preventScroll: true }); else pullFocus(root);
    }
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      // Give focus back only if it is still in the overlay or was lost; never steal it from where the user went.
      const now = document.activeElement;
      const node = ref.current;
      const back = () => {
        const cur = document.activeElement;
        if (!cur || cur === document.body || (node && node.contains(cur)) || !cur.isConnected) entry.restore?.focus?.({ preventScroll: true });
      };
      if (!now || now === document.body || (node && node.contains(now))) queueMicrotask(back);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

const stop = (e: SyntheticEvent) => e.stopPropagation();
/** Spread on an overlay's outermost element: its events stay inside it in the React tree. */
export const containEvents = {
  onMouseDown: stop, onMouseUp: stop, onPointerDown: stop, onPointerUp: stop, onClick: stop, onDoubleClick: stop,
  onContextMenu: stop, onKeyDown: stop, onKeyUp: stop, onWheel: stop, onFocus: stop, onBlur: stop,
};
/** Call from an overlay root's own handler, which then also keeps the event inside the overlay. */
export function contained<E extends SyntheticEvent>(fn?: (e: E) => void) {
  return (e: E) => { fn?.(e); e.stopPropagation(); };
}
