"""Command line interface: ``ekara run``, ``ekara convert`` and ``ekara serve``."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import nbformat

from ekara_core.graph import build_graph, input_hashes
from ekara_core.kernel import ExecResult, KernelSession
from ekara_core.notebook.io import load_notebook, save_notebook
from ekara_core.notebook.ipynb import ipynb_to_notebook
from ekara_core.notebook.model import FormatError, Notebook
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


def _read_ipynb(src: Path) -> tuple[Notebook, dict[str, list[dict]]]:
    try:
        node = nbformat.read(src, as_version=4)
    except OSError:
        raise
    except Exception as e:
        raise FormatError(f"{src}: not a valid notebook: {e}") from e
    return ipynb_to_notebook(node)


def _current_outputs(nb: Notebook, store: OutputStore) -> dict[str, list[dict]]:
    """Saved outputs of the current code and inputs; stale ones are left out."""
    hashes = input_hashes(nb, build_graph(nb))
    outputs: dict[str, list[dict]] = {}
    for cell in nb.cells:
        if cell.kind == "markdown":
            continue
        saved = store.load(cell.id, hashes[cell.id])
        if saved is not None:
            outputs[cell.id] = saved
    return outputs


def _store(notebook_path: Path) -> OutputStore:
    return OutputStore(notebook_path.resolve().parent / ".ekara" / "outputs")


def _convert(args: argparse.Namespace) -> int:
    src, dst = Path(args.src), Path(args.dst)
    if src.suffix == ".ipynb":
        nb, outputs = _read_ipynb(src)
    else:
        nb = load_notebook(src)
        outputs = _current_outputs(nb, _store(src)) if dst.suffix == ".ipynb" else {}
    save_notebook(nb, dst, outputs)
    if dst.suffix == ".py" and outputs:
        # Keep imported outputs: store them under the input hashes of the file as
        # written, so the next convert back to .ipynb finds them.
        written = load_notebook(dst)
        hashes = input_hashes(written, build_graph(written))
        store = _store(dst)
        for cell_id, cell_outputs in outputs.items():
            store.save(cell_id, hashes[cell_id], cell_outputs)
    return 0


DEFAULT_PORT = 8765


class PortInUse(OSError):
    pass


def _bind(port: int):
    import socket

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # A port left in TIME_WAIT by a server that just stopped can be reused at once;
    # a port with a live listener still refuses (EADDRINUSE).
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind(("127.0.0.1", port))
    except OSError:
        sock.close()
        raise
    return sock


def bind_server_socket(port: int | None):
    """The listening socket for `ekara serve`, bound before the server starts so
    nothing can take the port in between.

    An explicit `port` is used or refused (PortInUse), never replaced by another one.
    With no port, DEFAULT_PORT is tried first, then any free port."""
    if port is not None:
        try:
            return _bind(port)
        except OSError as e:
            raise PortInUse(f"port {port} is in use (another ekara serve?)") from e
    try:
        return _bind(DEFAULT_PORT)
    except OSError:
        return _bind(0)


def prepare_project(path: Path) -> Path:
    """The project folder for `ekara serve`: created (with its parents) if it does
    not exist yet, so a first run with a new folder just works. A path that exists
    but is not a folder is an error."""
    project = path.expanduser().resolve()
    if project.exists():
        if not project.is_dir():
            raise OSError(f"not a folder: {project} (pass a folder to --project)")
        return project
    project.mkdir(parents=True)
    print(f"Created project folder {project}", flush=True)
    return project


READY_PREFIX = "EKARA_READY "


def print_ready(port: int) -> None:
    """The readiness line for a parent process (the desktop app): printed once the
    server accepts connections, so the parent can load the UI without polling."""
    import json
    import os

    info = {"port": port, "url": f"http://127.0.0.1:{port}/", "pid": os.getpid()}
    print(READY_PREFIX + json.dumps(info), flush=True)


def watch_stdin(server, stream=None) -> None:
    """Stop `server` gracefully (kernels included) when stdin reaches end of file:
    the parent closed the pipe or exited, even if it was killed. A daemon thread."""
    import threading

    def run() -> None:
        src = stream if stream is not None else sys.stdin.buffer
        try:
            while src.read(4096):
                pass
        except (OSError, ValueError):
            pass
        server.should_exit = True

    threading.Thread(target=run, name="ekara-stdin-watch", daemon=True).start()


def make_server(config, on_ready=None):
    """A uvicorn server that calls `on_ready()` once it accepts connections."""
    import uvicorn

    class _ReadyServer(uvicorn.Server):
        async def startup(self, sockets=None) -> None:
            await super().startup(sockets=sockets)
            if self.started and on_ready is not None:
                on_ready()

    return _ReadyServer(config)


def _serve(args: argparse.Namespace) -> int:
    import json
    import logging
    import os
    import secrets
    import webbrowser

    import uvicorn

    from ekara_core.project.service import ProjectService
    from ekara_core.server.app import create_app

    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    project = prepare_project(Path(args.project))
    token = args.token or os.environ.get("EKARA_TOKEN") or secrets.token_urlsafe(24)
    sock = bind_server_socket(args.port)
    port = sock.getsockname()[1]
    try:
        service = ProjectService(project)
    except BaseException:
        sock.close()
        raise
    try:
        app = create_app(service, token)
        url = f"http://127.0.0.1:{port}/?token={token}"
        print(json.dumps({"port": port, "token": token}), flush=True)
        print(f"Ekara is serving {project}\n  {url}", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        server = make_server(config, on_ready=(lambda: print_ready(port)) if args.ready else None)
        if args.exit_on_stdin_close:
            watch_stdin(server)
        server.run(sockets=[sock])
    finally:
        sock.close()
        service.close()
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
    serve = sub.add_parser("serve", help="serve the Ekara app for a project folder")
    serve.add_argument("--project", default=".", metavar="DIR")
    serve.add_argument("--port", type=int, default=None,
                       help=f"port to use (default: {DEFAULT_PORT}, or any free port if taken)")
    serve.add_argument("--no-browser", action="store_true")
    serve.add_argument("--token", help="use this token instead of a random one "
                       "(default: $EKARA_TOKEN, else random)")
    serve.add_argument("--ready", action="store_true",
                       help=f"print '{READY_PREFIX.strip()} {{json}}' on stdout once the server "
                       "accepts connections (for the desktop app)")
    serve.add_argument("--exit-on-stdin-close", action="store_true",
                       help="shut down cleanly, kernels included, when stdin is closed "
                       "(the parent process exited)")
    serve.set_defaults(func=_serve)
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
