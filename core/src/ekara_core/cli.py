"""Command line interface: ``ekara run`` and ``ekara convert``."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import nbformat

from ekara_core.graph import build_graph, input_hashes
from ekara_core.kernel import ExecResult, KernelSession
from ekara_core.notebook.io import load_notebook, save_notebook
from ekara_core.notebook.ipynb import ipynb_to_notebook, notebook_to_ipynb
from ekara_core.notebook.model import FormatError
from ekara_core.runner import NotebookRunner
from ekara_core.store import OutputStore

_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def _report(cell_id: str, r: ExecResult) -> None:
    print(f"{r.status:<11} {cell_id}  {r.duration_s:.2f}s", flush=True)
    if r.status == "ok":
        return
    if r.error is not None:
        print(f"  {r.error.ename}: {r.error.evalue}", file=sys.stderr)
        for line in r.error.traceback:
            print(_ANSI.sub("", line), file=sys.stderr)
    elif r.status == "died":
        print("  kernel died", file=sys.stderr)
    sys.stderr.flush()


def _run(args: argparse.Namespace) -> int:
    path = Path(args.notebook)
    nb = load_notebook(path)  # fail fast, before starting a kernel
    if not any(c.kind != "markdown" for c in nb.cells):
        raise FormatError(f"no code cells in {path}")
    with KernelSession(cwd=path.resolve().parent) as kernel:
        runner = NotebookRunner(path, kernel)
        if runner.assigned_ids:
            print(
                f"ekara: assigned ids to {runner.assigned_ids} cell(s) in {path}",
                file=sys.stderr,
            )
        results = runner.run_all(
            stop_on_error=not args.continue_on_error,
            timeout=args.timeout,
            on_result=_report,
        )
    return 0 if all(r.status == "ok" for _, r in results) else 1


def _convert(args: argparse.Namespace) -> int:
    src, dst = Path(args.src), Path(args.dst)
    if dst.suffix != ".ipynb":
        save_notebook(load_notebook(src), dst)
        return 0
    if src.suffix == ".ipynb":
        try:
            node = nbformat.read(src, as_version=4)
        except OSError:
            raise
        except Exception as e:
            raise FormatError(f"{src}: not a valid notebook: {e}") from e
        nb, outputs = ipynb_to_notebook(node)
    else:
        nb = load_notebook(src)
        store = OutputStore(src.resolve().parent / ".ekara" / "outputs")
        hashes = input_hashes(nb, build_graph(nb))
        outputs = {}
        for cell in nb.cells:
            if cell.kind == "markdown":
                continue
            # Only outputs of the current code and inputs; stale ones are left out.
            saved = store.load(cell.id, hashes[cell.id])
            if saved is not None:
                outputs[cell.id] = saved
    nbformat.write(notebook_to_ipynb(nb, outputs), dst)  # nbformat writes UTF-8
    return 0


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="ekara")
    sub = p.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="run every code cell of a notebook")
    run.add_argument("notebook")
    run.add_argument("--continue-on-error", action="store_true")
    run.add_argument("--timeout", type=float, metavar="SECONDS")
    run.set_defaults(func=_run)
    conv = sub.add_parser("convert", help="convert between .py and .ipynb")
    conv.add_argument("src")
    conv.add_argument("dst")
    conv.set_defaults(func=_convert)
    return p


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return args.func(args)
    except (OSError, FormatError) as e:
        print(f"ekara: error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
