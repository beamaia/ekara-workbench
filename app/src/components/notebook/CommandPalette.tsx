import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { contained, containEvents, useOverlay } from "../common/overlay";
import { useApp, resolvedTheme } from "../../store/app";
import { Icon, type IconName } from "../common/Icon";

interface Command { id: string; label: string; icon: IconName; hint?: string; group: string; run: () => void }

/** Cmd/Ctrl+K. Fuzzy-ish filter over app commands and notebooks. */
export function CommandPalette() {
  const s = useApp();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const close = () => s.setPalette(false);
  const ref = useRef<HTMLDivElement>(null);
  useOverlay(ref, close, { initial: "input" });
  const cmds = useMemo<Command[]>(() => {
    const sel = s.selectedCell;
    const nb = s.activePath ? s.notebooks[s.activePath] : undefined;
    const list: Command[] = [
      { id: "run", group: "Notebook", label: "Run selected cell", icon: "play", hint: "⇧↵", run: () => sel && void s.runCells([sel]) },
      { id: "runall", group: "Notebook", label: "Run all cells", icon: "play", run: () => void s.runAll() },
      { id: "int", group: "Notebook", label: "Interrupt kernel", icon: "stop", hint: "I I", run: () => void s.interrupt() },
      { id: "restart", group: "Notebook", label: "Restart kernel", icon: "restart", run: () => void s.restart() },
      { id: "ins-py", group: "Notebook", label: "Insert Python cell below", icon: "plus", hint: "B", run: () => void s.insertCell(sel ?? nb?.cells.at(-1)?.id ?? null, "python") },
      { id: "ins-sql", group: "Notebook", label: "Insert SQL cell below", icon: "plus", run: () => void s.insertCell(sel ?? nb?.cells.at(-1)?.id ?? null, "sql") },
      { id: "ins-md", group: "Notebook", label: "Insert Markdown cell below", icon: "plus", run: () => void s.insertCell(sel ?? nb?.cells.at(-1)?.id ?? null, "markdown") },
      { id: "to-py", group: "Notebook", label: "Change cell to Python", icon: "code", hint: "Y", run: () => sel && void s.setKind(sel, "python") },
      { id: "to-sql", group: "Notebook", label: "Change cell to SQL", icon: "code", hint: "S", run: () => sel && void s.setKind(sel, "sql") },
      { id: "to-md", group: "Notebook", label: "Change cell to Markdown", icon: "code", hint: "M", run: () => sel && void s.setKind(sel, "markdown") },
      { id: "del", group: "Notebook", label: "Delete selected cell", icon: "trash", hint: "D D", run: () => sel && void s.deleteCell(sel) },
      { id: "new-nb", group: "Notebook", label: "New notebook…", icon: "notebook", run: () => { const p = prompt("New notebook path", "untitled.py"); if (p) void s.createNotebook(p); } },
      { id: "import-nb", group: "Notebook", label: "Import a Jupyter notebook (.ipynb)…", icon: "download", run: () => s.setImportOpen(true) },
      { id: "chat", group: "Agent", label: "Focus chat", icon: "spark", run: () => document.querySelector<HTMLTextAreaElement>("[data-testid=composer]")?.focus() },
      { id: "thread", group: "Agent", label: "New chat thread", icon: "plus", run: () => s.newThread() },
      { id: "runlog", group: "Panels", label: "Show run log", icon: "clock", run: () => s.setBottomTab("runlog") },
      { id: "ctx", group: "Panels", label: "Show context inspector", icon: "eye", run: () => s.setBottomTab("context") },
      { id: "usage", group: "Panels", label: "Show usage and cost", icon: "chart", run: () => s.setBottomTab("usage") },
      { id: "bottom", group: "Panels", label: "Toggle bottom panel", icon: "panel", run: () => s.toggleBottom() },
      { id: "left", group: "Panels", label: "Toggle notebooks and files column", icon: "sidebar", run: () => s.toggleColumn("left") },
      { id: "right", group: "Panels", label: "Toggle chat column", icon: "panel", run: () => s.toggleColumn("right") },
      { id: "theme", group: "App", label: `Switch to ${resolvedTheme(s.theme) === "dark" ? "light" : "dark"} theme`, icon: resolvedTheme(s.theme) === "dark" ? "sun" : "moon", run: () => s.setTheme(resolvedTheme(s.theme) === "dark" ? "light" : "dark") },
      { id: "theme-sys", group: "App", label: "Follow system theme", icon: "sun", run: () => s.setTheme("system") },
      { id: "settings", group: "App", label: "Settings: model, keys, budgets", icon: "gear", run: () => s.setSettingsOpen(true) },
      ...s.notebookList.map((p) => ({ id: `open-${p}`, group: "Open notebook", label: p, icon: "notebook" as IconName, run: () => void s.openNotebook(p) })),
    ];
    return list;
  }, [s]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = cmds.filter((c) => words.every((w) => `${c.group} ${c.label}`.toLowerCase().includes(w)));
  const run = (c?: Command) => {
    if (!c) return;
    close();
    setTimeout(c.run, 0);
  };
  return createPortal(
    <div className="overlay palette-overlay" {...containEvents} onMouseDown={contained((e) => { if (e.target === e.currentTarget) close(); })}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" ref={ref} tabIndex={-1}>
        <div className="palette-input">
          <Icon name="search" size={15} />
          <input autoFocus value={q} placeholder="Type a command or notebook…" aria-label="Command"
            onChange={(e) => { setQ(e.target.value); setActive(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); run(shown[active]); }
            }} />
        </div>
        <div className="palette-list" role="listbox" aria-label="Commands">
          {shown.length === 0 && <div className="empty">No matching command</div>}
          {shown.map((c, i) => (
            <div key={c.id}>
              {(i === 0 || shown[i - 1].group !== c.group) && <div className="menu-label">{c.group}</div>}
              <button type="button" role="option" aria-selected={i === active} className={`menu-item${i === active ? " active" : ""}`}
                onMouseEnter={() => setActive(i)} onClick={() => run(c)}>
                <Icon name={c.icon} size={14} />{c.label}{c.hint && <span className="menu-hint">{c.hint}</span>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
