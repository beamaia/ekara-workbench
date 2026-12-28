import { useMemo, useState } from "react";
import { useApp } from "../../store/app";
import { ghostAnchors } from "../../store/reducers";
import { Cell } from "./Cell";
import { ProposalView } from "../chat/ProposalView";
import { Icon } from "../common/Icon";
import { Dialog } from "../common/bits";
import type { CellKind } from "../../rpc/types";

function AddBar({ after }: { after: string | null }) {
  const insertCell = useApp((s) => s.insertCell);
  const add = (k: CellKind) => void insertCell(after, k, "", true);
  return (
    <div className="add-bar">
      <button type="button" className="btn ghost sm" onClick={() => add("python")} data-testid="add-python"><Icon name="plus" size={12} /> Python</button>
      <button type="button" className="btn ghost sm" onClick={() => add("sql")}><Icon name="plus" size={12} /> SQL</button>
      <button type="button" className="btn ghost sm" onClick={() => add("markdown")}><Icon name="plus" size={12} /> Markdown</button>
    </div>
  );
}

export function NotebookPane() {
  const path = useApp((s) => s.activePath);
  const nb = useApp((s) => (s.activePath ? s.notebooks[s.activePath] : undefined));
  const selected = useApp((s) => s.selectedCell);
  const editing = useApp((s) => s.editingCell);
  const pending = useApp((s) => Object.keys(s.pendingEdits).length);
  const runAll = useApp((s) => s.runAll);
  const interrupt = useApp((s) => s.interrupt);
  const restart = useApp((s) => s.restart);
  const turns = useApp((s) => s.turns);
  const turnOrder = useApp((s) => s.turnOrder);
  const proposals = useApp((s) => s.proposals);
  const list = useApp((s) => s.notebookList);
  const createNotebook = useApp((s) => s.createNotebook);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const ghosts = useMemo(() => (nb && path ? ghostAnchors({ turns, turnOrder, proposals } as never, path, nb.cells) : {}), [nb, path, turns, turnOrder, proposals]);

  if (!path || !nb) {
    return (
      <div className="empty" style={{ height: "100%" }}>
        <Icon name="notebook" size={28} />
        <strong>{list.length ? "Pick a notebook on the left" : "No notebooks yet"}</strong>
        <span>Notebooks are plain <code>.py</code> files in the project folder, readable in any editor and in git.</span>
        {!list.length && <button type="button" className="btn primary" data-testid="create-first" onClick={() => void createNotebook("analysis.py")}><Icon name="plus" size={13} /> Create analysis.py</button>}
      </div>
    );
  }
  // Empty cells (like the one added after running the last cell) don't count as "never run" (CV-r1-11).
  const counts = nb.cells.reduce<Record<string, number>>((a, c) => {
    const st = nb.states[c.id] ?? "never_run";
    if (c.kind === "markdown" || (st === "never_run" && !c.source.trim())) return a;
    a[st] = (a[st] ?? 0) + 1;
    return a;
  }, {});
  const nWarn = Object.values(nb.warnings ?? {}).filter((w) => w.length).length;
  const busy = nb.kernel === "busy" || (counts.running ?? 0) > 0 || (counts.queued ?? 0) > 0;
  return (
    <div className="nb">
      <div className="nb-toolbar">
        <Icon name="notebook" size={15} />
        <span className="nb-path" data-testid="notebook-path">{path}</span>
        <span className="nb-saved hint" data-testid="save-state">{pending ? "saving…" : "saved"}</span>
        <span className="nb-counts">
          {(["dead", "error", "interrupted", "stale", "never_run"] as const).map((k) => counts[k] ? <span key={k} className={`pill s-${k}`} title={`${counts[k]} ${k.replace("_", " ")}`}><span className="dot" />{counts[k]} {k === "dead" ? "kernel died" : k.replace("_", " ")}</span> : null)}
          {nWarn > 0 && <span className="pill s-stale" title="Cells that use a name defined further down"><Icon name="alert" size={10} /> {nWarn === 1 ? "1 cell uses a name defined below" : `${nWarn} cells use names defined below`}</span>}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn sm" onClick={() => void runAll()} data-testid="run-all" title="Run all cells top to bottom"><Icon name="play" size={11} /> Run all</button>
        <button type="button" className="btn sm" onClick={() => void interrupt()} disabled={!busy} title="Interrupt the running cell (keeps kernel state)" data-testid="interrupt"><Icon name="stop" size={10} /> Interrupt</button>
        <button type="button" className="btn sm" onClick={() => setConfirmRestart(true)} title="Restart the kernel" data-testid="restart"><Icon name="restart" size={12} /> Restart</button>
      </div>
      {confirmRestart && (
        <Dialog title="Restart the kernel?" onClose={() => setConfirmRestart(false)}
          footer={<><button type="button" className="btn" onClick={() => setConfirmRestart(false)}>Cancel</button>
            <button type="button" className="btn primary" data-testid="confirm-restart" onClick={() => { setConfirmRestart(false); void restart(); }}>Restart</button></>}>
          <span>All variables in <code>{path}</code>'s kernel are lost and every cell becomes <b>never run</b>. Outputs stay visible, and past runs stay citable.</span>
        </Dialog>
      )}
      <div className="nb-scroll" id="nb-scroll">
        <div className="nb-cells">
          {nb.cells.length === 0 && <div className="empty"><strong>Empty notebook</strong><span>Add a cell to start.</span></div>}
          {nb.cells.map((c, i) => (
            <div key={c.id} className="cell-wrap">
              <Cell cell={c} index={i} count={nb.cells.length} path={path} state={nb.states[c.id] ?? "never_run"} outputs={nb.outputs[c.id] ?? []}
                lastRun={nb.lastRuns[c.id]} startedAt={nb.startedAt[c.id]} selected={selected === c.id} editing={editing === c.id} warnings={nb.warnings?.[c.id]} />
              {ghosts[c.id]?.map((p) => <ProposalView key={p.proposal_id} p={p} variant="ghost" />)}
            </div>
          ))}
          {ghosts.__end__?.map((p) => <ProposalView key={p.proposal_id} p={p} variant="ghost" />)}
          <AddBar after={nb.cells[nb.cells.length - 1]?.id ?? null} />
          <div className="nb-keys hint">
            <span><kbd>⇧</kbd><kbd>↵</kbd> run</span><span><kbd>Esc</kbd> command mode</span><span><kbd>A</kbd>/<kbd>B</kbd> insert</span><span><kbd>D</kbd><kbd>D</kbd> delete</span><span><kbd>M</kbd>/<kbd>Y</kbd>/<kbd>S</kbd> kind</span><span><kbd>Ctrl</kbd><kbd>K</kbd> commands</span>
          </div>
        </div>
      </div>
    </div>
  );
}
