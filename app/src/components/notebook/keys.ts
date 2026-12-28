import { useEffect } from "react";
import { useApp } from "../../store/app";

function inTextField(el: Element | null): boolean {
  if (!el) return false;
  const h = el as HTMLElement;
  return h.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(h.tagName) || !!h.closest(".cm-editor");
}

/** Jupyter-style command mode (UI-07): A/B insert, DD delete, M/Y/S kind, Enter edit, Shift+Enter run, J/K or arrows move. */
export function useGlobalKeys() {
  useEffect(() => {
    let lastD = 0;
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        s.setPalette(!s.paletteOpen);
        return;
      }
      if (s.paletteOpen || s.settingsOpen || s.drawer) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void s.flushEdits().then(() => (s.activePath ? s.call("notebook.save", { path: s.activePath }) : null)).then(() => s.toast("Saved", "ok"), () => {});
        return;
      }
      const active = document.activeElement;
      if (inTextField(active)) return;
      // Command mode only when focus is in the notebook (or nowhere in particular).
      if (active && active !== document.body && !active.closest(".nb")) return;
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
      if (k === "Enter" && e.shiftKey) {
        e.preventDefault();
        if (!cur) return;
        if (cur.kind !== "markdown") void s.runCells([cur.id]);
        if (i < cells.length - 1) s.select(cells[i + 1].id);
        else void s.insertCell(cur.id, "python", "", true);
        focusSel();
      } else if (k === "Enter" && e.ctrlKey) {
        e.preventDefault();
        if (cur && cur.kind !== "markdown") void s.runCells([cur.id]);
      } else if (k === "Enter") {
        if (!cur) return;
        e.preventDefault();
        s.select(cur.id, true);
      } else if (k === "ArrowDown" || k === "j") {
        if (i < cells.length - 1) { e.preventDefault(); s.select(cells[i + 1].id); focusSel(); }
      } else if (k === "ArrowUp" || k === "k") {
        if (i > 0) { e.preventDefault(); s.select(cells[i - 1].id); focusSel(); }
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
