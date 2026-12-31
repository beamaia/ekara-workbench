import { useEffect } from "react";
import { useApp, errorText, collapsedFor } from "../../store/app";
import { overlayOpen } from "../common/overlay";
import { deriveSections, hiddenCells, sectionOfCell } from "../../lib/sections";

function inTextField(el: Element | null): boolean {
  if (!el) return false;
  const h = el as HTMLElement;
  return h.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(h.tagName) || !!h.closest(".cm-editor");
}

/**
 * Places whose focus, or last click, must never drive notebook command mode (MLE-r5-02): the chat column and its
 * plan and proposal cards, the ghost blocks in the notebook, flyouts, dialogs, menus and toasts. A click on a
 * read-only code preview leaves focus on <body>, which used to count as "the notebook": typing then deleted cells.
 */
export const KEY_ISOLATED = ".col-right, .flyout, .plan, .proposal, .dialog, [role='dialog'], [role='menu'], .toasts, .titlebar, .rail";

/** Where the last pointer press landed: in the notebook proper, or somewhere isolated (or outside the notebook). */
let pressIsolated = false;
let tracking = false;
function trackPresses() {
  if (tracking) return;
  tracking = true;
  window.addEventListener("pointerdown", (e) => {
    const t = e.target as Element | null;
    pressIsolated = !t || !t.closest(".nb") || !!t.closest(KEY_ISOLATED);
  }, true);
  // Keyboard focus moving into a cell (Tab, Escape from the editor, a click) hands command mode back.
  document.addEventListener("focusin", (e) => {
    const t = e.target as Element | null;
    if (t?.closest?.("[data-cell-id]") && !t.closest(KEY_ISOLATED)) pressIsolated = false;
  });
}

/** Whether notebook command-mode shortcuts may act on this key press. */
export function commandModeAllowed(active: Element | null): boolean {
  if (active && active !== document.body) return !!active.closest(".nb") && !active.closest(KEY_ISOLATED);
  return !pressIsolated;
}

/** Jupyter-style command mode (UI-07): A/B insert, DD delete, M/Y/S kind, Enter edit, Shift+Enter run, J/K or arrows move. */
export function useGlobalKeys() {
  useEffect(() => {
    trackPresses();
    let lastD = 0;
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (overlayOpen() && !s.paletteOpen) return;
        s.setPalette(!s.paletteOpen);
        return;
      }
      // Notebook shortcuts are inert while any overlay is open (CV-rc-01): lightbox, drawer, dialog, palette,
      // menu or the files overlay. Their own keys are handled inside them.
      if (overlayOpen() || s.paletteOpen || s.settingsOpen || s.drawer || s.importOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (s.refuseReadOnly(s.activePath)) return;
        // Never a silent failure (MLE-rc-01): a refused save says why.
        void s.flushEdits().then(() => (s.activePath ? s.call("notebook.save", { path: s.activePath }) : null)).then(() => s.toast("Saved", "ok"), (err) => s.toast(`Save failed: ${errorText(err)}`, "error"));
        return;
      }
      const active = document.activeElement;
      if (inTextField(active)) return;
      // Command mode only when focus is in the notebook proper, or nowhere in particular after a press in it.
      if (!commandModeAllowed(active)) return;
      const nb = s.activePath ? s.notebooks[s.activePath] : undefined;
      if (!nb) return;
      const cells = nb.cells;
      const i = cells.findIndex((c) => c.id === s.selectedCell);
      const cur = cells[i];
      const focusSel = () => requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-cell-id="${useApp.getState().selectedCell}"]`);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: "nearest" });
      });
      if (e.altKey || e.metaKey || (e.ctrlKey && e.key !== "Enter")) return;
      const k = e.key;
      // Spec 15: on a section header, Shift+Enter runs the whole section; [ and ] collapse and expand.
      const secs = deriveSections(cells, nb.states);
      if (k === "Enter" && e.shiftKey && cur && secs.some((x) => x.id === cur.id && x.id !== "preamble")) {
        e.preventDefault();
        void s.runSection(cur.id);
        return;
      }
      if ((k === "[" || k === "]") && cur) {
        const sec = secs.find((x) => x.id === cur.id && x.id !== "preamble") ?? sectionOfCell(secs, cur.id);
        if (!sec) return;
        e.preventDefault();
        s.toggleCollapse(sec.id, k === "[");
        if (k === "[" && sec.id !== cur.id) { s.select(sec.id); focusSel(); }
        return;
      }
      if (k === "Enter" && e.shiftKey) {
        e.preventDefault();
        if (!cur) return;
        if (cur.kind !== "markdown") void s.runCells([cur.id]);
        if (i < cells.length - 1) s.select(cells[i + 1].id);
        else if (!nb.readOnly) void s.insertCell(cur.id, "python", "", true);
        focusSel();
      } else if (k === "Enter" && e.ctrlKey) {
        e.preventDefault();
        if (cur && cur.kind !== "markdown") void s.runCells([cur.id]);
      } else if (k === "Enter") {
        if (!cur) return;
        e.preventDefault();
        if (nb.readOnly && cur.kind === "markdown") return;
        s.select(cur.id, true);
      } else if (k === "ArrowDown" || k === "j") {
        // Cells inside a collapsed section are skipped.
        const hidden = hiddenCells(secs, new Set(collapsedFor(s, s.activePath)));
        const next = cells.slice(i + 1).find((c) => !hidden.has(c.id));
        if (next) { e.preventDefault(); s.select(next.id); focusSel(); }
      } else if (k === "ArrowUp" || k === "k") {
        const hidden = hiddenCells(secs, new Set(collapsedFor(s, s.activePath)));
        const prev = [...cells.slice(0, Math.max(0, i))].reverse().find((c) => !hidden.has(c.id));
        if (prev) { e.preventDefault(); s.select(prev.id); focusSel(); }
      } else if (k === "a") {
        e.preventDefault();
        void s.insertCell(i > 0 ? cells[i - 1].id : null, "python", "", false).then(focusSel);
      } else if (k === "b") {
        e.preventDefault();
        void s.insertCell(cur?.id ?? cells[cells.length - 1]?.id ?? null, "python", "", false).then(focusSel);
      } else if (k === "d" && cur) {
        const now = Date.now();
        if (now - lastD < 600) { e.preventDefault(); lastD = 0; void s.deleteCell(cur.id).then(focusSel); }
        else lastD = now;
      } else if (k === "m" && cur) { e.preventDefault(); void s.setKind(cur.id, "markdown"); }
      else if (k === "y" && cur) { e.preventDefault(); void s.setKind(cur.id, "python"); }
      else if (k === "s" && cur) { e.preventDefault(); void s.setKind(cur.id, "sql"); }
      else if (k === "i" && cur) {
        if (Date.now() - lastI < 600) { e.preventDefault(); void s.interrupt(); lastI = 0; } else lastI = Date.now();
      }
    };
    let lastI = 0;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
