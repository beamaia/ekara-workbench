import { useMemo, useState } from "react";
import { useApp, errorText } from "../../store/app";
import { RpcError } from "../../rpc/client";
import { Dialog } from "../common/bits";
import { Icon } from "../common/Icon";
import { movePathProblem } from "../../lib/format";

/** Why an import source path is refused before it is sent; null when it looks fine. */
export function importPathProblem(src: string): string | null {
  const s = src.trim();
  if (!s) return null;
  if (!/\.ipynb$/i.test(s)) return "Pick a Jupyter notebook: the path must end in .ipynb.";
  return movePathProblem(s);
}

export function defaultImportDst(src: string): string {
  return src.trim().replace(/\.ipynb$/i, ".py");
}

/**
 * Import a Jupyter notebook from the project folder (notebook.import, v0.5; DES-r1-19). The .ipynb becomes a
 * percent-format .py next to it; its stored outputs show until the cells run here. An existing .py is never
 * overwritten without a confirm.
 */
export function ImportDialog() {
  const call = useApp((s) => s.call);
  const adopt = useApp((s) => s.adoptNotebook);
  const toast = useApp((s) => s.toast);
  const setOpen = useApp((s) => s.setImportOpen);
  const fileIndex = useApp((s) => s.fileIndex);
  const notebookList = useApp((s) => s.notebookList);
  const active = useApp((s) => s.activePath);
  // The core lists every .ipynb in the project as a notebook; file events add ones it has seen written.
  const known = useMemo(() => [...new Set([...notebookList, ...Object.keys(fileIndex)])].filter((p) => /\.ipynb$/i.test(p) && !p.startsWith(".ekara/")).sort(), [fileIndex, notebookList]);
  const preset = useApp((s) => s.importPreset);
  const [src, setSrc] = useState(preset?.src ?? (active && /\.ipynb$/i.test(active) ? active : known.length === 1 ? known[0] : ""));
  const [dst, setDst] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(preset?.confirm ? defaultImportDst(preset.src) : null);
  const close = () => setOpen(false);
  const target = dst.trim() || defaultImportDst(src);
  const srcProblem = importPathProblem(src);
  const dstProblem = dst.trim() ? (!/\.py$/i.test(dst.trim()) ? "Save as a .py file." : movePathProblem(dst)) : null;
  const problem = srcProblem ?? dstProblem;

  const run = async (overwrite: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const view = await call("notebook.import", { path: src.trim(), ...(dst.trim() ? { dst: dst.trim() } : {}), ...(overwrite ? { overwrite: true } : {}) });
      adopt(view.path ?? target, view, false);
      toast(`Imported ${src.trim()} as ${view.path ?? target}`, "ok");
      close();
    } catch (e) {
      if (e instanceof RpcError && e.data?.kind === "exists" && !overwrite) setConfirm(target);
      else setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (confirm) {
    return (
      <Dialog title="Replace the existing notebook?" onClose={() => setConfirm(null)}
        footer={<><button type="button" className="btn" onClick={() => setConfirm(null)}>Back</button>
          <button type="button" className="btn primary danger" disabled={busy} data-testid="import-overwrite" onClick={() => void run(true)}>Overwrite {confirm}</button></>}>
        <span><code>{confirm}</code> already exists. Overwriting replaces its cells with the ones from <code>{src.trim()}</code>. Its old version stays in git, if the project uses it.</span>
      </Dialog>
    );
  }
  return (
    <Dialog title="Import a Jupyter notebook" onClose={close}
      footer={<><button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="button" className="btn primary" data-testid="import-submit" disabled={busy || !src.trim() || !!problem} onClick={() => void run(false)}>
          {busy ? <Icon name="restart" size={12} className="spin" /> : <Icon name="download" size={12} />} Import</button></>}>
      <label className="field">Notebook in the project (.ipynb)
        <input className="input mono" value={src} list="ek-ipynb" placeholder="notebooks/analysis.ipynb" autoFocus data-testid="import-path"
          aria-invalid={!!srcProblem} aria-describedby="import-hint" onChange={(e) => { setSrc(e.target.value); setErr(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" && src.trim() && !problem && !busy) void run(false); }} />
      </label>
      <datalist id="ek-ipynb">{known.map((p) => <option key={p} value={p} />)}</datalist>
      <label className="field">Save as
        <input className="input mono" value={dst} placeholder={defaultImportDst(src) || "analysis.py"} data-testid="import-dst"
          aria-invalid={!!dstProblem} onChange={(e) => { setDst(e.target.value); setErr(null); }} />
      </label>
      {problem
        ? <span className="hint field-error" id="import-hint" role="alert">{problem}</span>
        : err
          ? <span className="hint field-error" id="import-hint" role="alert">Import failed: {err}</span>
          : <span className="hint" id="import-hint">{known.length ? null : <>Put the <code>.ipynb</code> in the project folder first. </>}It becomes a plain <code>.py</code> file next to it; its saved outputs show until you run the cells here, and the <code>.ipynb</code> stays as it is.</span>}
    </Dialog>
  );
}
