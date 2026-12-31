import { useMemo } from "react";
import { useApp, useCollapsed } from "../../store/app";
import { compactSummary, deriveSections, stateSummary, stateTone } from "../../lib/sections";
import { Icon } from "../common/Icon";

/** The Outline flyout (spec 15): the section tree with state dots; a click scrolls to the section. */
export function Outline() {
  const path = useApp((s) => s.activePath);
  const nb = useApp((s) => (s.activePath ? s.notebooks[s.activePath] : undefined));
  const collapsed = useCollapsed(path);
  const select = useApp((s) => s.select);
  const toggle = useApp((s) => s.toggleCollapse);
  const sections = useMemo(() => (nb ? deriveSections(nb.cells, nb.states).filter((x) => x.id !== "preamble") : []), [nb]);
  if (!path || !nb) return <div className="empty">Open a notebook to see its outline.</div>;
  if (!sections.length) return <div className="empty"><strong>No sections yet</strong><span>A markdown cell that starts with a <code>#</code>, <code>##</code> or <code>###</code> heading starts a section.</span></div>;
  const go = (id: string) => {
    // Ancestors of a collapsed target open, so the section can be seen.
    for (const s of sections) if (s.id !== id && s.cell_ids.includes(id) && collapsed.includes(s.id)) toggle(s.id, false);
    select(id);
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-cell-id="${id}"]`);
      el?.scrollIntoView({ block: "start", behavior: "smooth" });
      el?.focus({ preventScroll: true });
    });
  };
  return (
    <nav className="outline" aria-label="Notebook outline" data-testid="outline">
      {sections.map((s) => (
        <button key={s.id} type="button" className={`outline-row lvl-${s.level}`} data-testid="outline-item" onClick={() => go(s.id)} title={`${s.title} · ${stateSummary(s.states)}`}>
          <span className={`outline-dot t-${stateTone(s.states)}`} aria-hidden />
          <span className="outline-title">{s.title}</span>
          {collapsed.includes(s.id) && <Icon name="chevronRight" size={11} />}
          <span className="outline-sum">{compactSummary(s.states)}</span>
        </button>
      ))}
    </nav>
  );
}
