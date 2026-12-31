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
  const insertSection = useApp((s) => s.insertSection);
  if (!picker) return null;
  const add = (cells: { kind: "python" | "sql" | "markdown"; source: string }[]) => { close(); void insertSection(picker.after, cells); };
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
