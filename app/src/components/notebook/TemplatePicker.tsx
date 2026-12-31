import { useApp } from "../../store/app";
import { Dialog, InlineCode } from "../common/bits";
import { Icon } from "../common/Icon";

/**
 * "+ Section" (spec 15, NB-14): pick a bundled template, or a blank section. A template's cells go in with one
 * cells.insert_many (one revision, one autosave, one undo step). Each template starts with a ## heading.
 */
export function TemplatePicker() {
  const picker = useApp((s) => s.templatePicker);
  const close = () => useApp.getState().setTemplatePicker(null);
  const templates = useApp((s) => s.templates);
  const insertMany = useApp((s) => s.insertMany);
  if (!picker) return null;
  const add = (cells: { kind: "python" | "sql" | "markdown"; source: string }[]) => { close(); void addTo(picker.after, cells); };
  // DA-r5 minor 7: on a new notebook, whose only cell is the empty starter, the section replaces that cell
  // rather than leaving an empty cell above it. Checked after the insert (which saves pending typing first).
  const addTo = async (after: string | null, cells: { kind: "python" | "sql" | "markdown"; source: string }[]) => {
    const before = useApp.getState();
    const p = before.activePath;
    const only = p ? before.notebooks[p]?.cells : undefined;
    const starterId = only?.length === 1 ? only[0].id : null;
    const made = await insertMany(after, cells);
    if (!made || !p || !starterId) return;
    const s = useApp.getState();
    const n = s.notebooks[p];
    const starter = n?.cells.find((c) => c.id === starterId);
    if (!n || !starter || starter.kind === "markdown" || starter.source.trim() || (n.outputs[starterId]?.length ?? 0) > 0 || n.cells.length !== made.length + 1) return;
    try {
      await s.call("cell.delete", { path: p, id: starterId });
      await s.reloadNotebook(p);
      if (useApp.getState().activePath === p) useApp.setState({ selectedCell: made[0].id, editingCell: null });
    } catch { /* the starter stays; nothing lost */ }
  };
  return (
    <Dialog title="Add a section" onClose={close} width={640}>
      <div className="template-grid picker" data-testid="template-picker">
        <button type="button" className="template-card blank" data-testid="template-blank" onClick={() => add([{ kind: "markdown", source: "## New section" }, { kind: "python", source: "" }])}>
          <span className="template-title"><Icon name="plus" size={12} /> Blank section</span>
          <span className="template-desc">A heading and an empty code cell.</span>
          <span className="template-meta">2 cells</span>
        </button>
        {(templates ?? []).map((t) => (
          <button key={t.id} type="button" className="template-card" data-testid="template" onClick={() => add(t.cells)}>
            <span className="template-title">{t.title}</span>
            <span className="template-desc"><InlineCode text={t.description} /></span>
            <span className="template-meta">{t.cells.length} cells</span>
          </button>
        ))}
        {!templates && <span className="hint">Loading templates…</span>}
      </div>
    </Dialog>
  );
}
