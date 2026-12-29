"""Starlette app: `/rpc` WebSocket (token auth), the built UI, a placeholder page."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import mimetypes
import re
import secrets
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
)
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocket, WebSocketDisconnect

from ekara_core.errors import EkaraError
from ekara_core.project.paths import resolve_in_root
from ekara_core.server.rpc import Dispatcher

log = logging.getLogger(__name__)

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
_RUN_ID = re.compile(r"[0-9a-f]{8,64}")
_MEDIA_NAME = re.compile(r"[0-9]{1,6}\.(png|jpg|gif|webp|svg)")
_TEXT_SUFFIXES = {".py", ".md", ".txt", ".csv", ".tsv", ".json", ".jsonl", ".toml", ".yaml",
                  ".yml", ".log", ".ipynb", ".sql", ".cfg", ".ini"}
_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}

PLACEHOLDER = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ekara</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem}
code{background:#8882;padding:.1rem .3rem;border-radius:4px}</style></head>
<body><h1>Ekara core is running</h1>
<p>Project: <code>%(project)s</code></p>
<p>The web UI has not been built into <code>ekara_core/web/</code> yet.
Build it with <code>npm run build</code> in <code>app/</code>.</p>
<p>The JSON-RPC endpoint is <code>/rpc?token=…</code> (see <code>docs/v1/rpc.md</code>).</p>
</body></html>
"""


def _origin_ok(origin: str | None) -> bool:
    if not origin or origin == "null":
        return True
    host = urlparse(origin).hostname or ""
    return host in _LOCAL_HOSTS or host.startswith("127.")


def create_app(service: Any, token: str, web_dir: Path | None = None) -> Starlette:
    dispatcher = Dispatcher(service)
    web = web_dir if web_dir is not None else WEB_DIR

    async def rpc_ws(ws: WebSocket) -> None:
        given = ws.query_params.get("token", "")
        if not secrets.compare_digest(given.encode(), token.encode()) or not _origin_ok(
            ws.headers.get("origin")
        ):
            await ws.close(code=4401)
            return
        await ws.accept()
        loop = asyncio.get_running_loop()
        outbox: asyncio.Queue[str] = asyncio.Queue()

        def on_event(method: str, params: dict) -> None:
            text = json.dumps({"jsonrpc": "2.0", "method": method, "params": params}, default=str)
            loop.call_soon_threadsafe(outbox.put_nowait, text)

        unsubscribe = service.bus.subscribe(on_event)

        async def sender() -> None:
            while True:
                text = await outbox.get()
                await ws.send_text(text)

        async def answer(text: str) -> None:
            reply = await dispatcher.handle_text(text)
            if reply is not None:
                outbox.put_nowait(reply)

        send_task = asyncio.create_task(sender())
        tasks: set[asyncio.Task] = set()
        try:
            while True:
                text = await ws.receive_text()
                t = asyncio.create_task(answer(text))
                tasks.add(t)
                t.add_done_callback(tasks.discard)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            unsubscribe()
            send_task.cancel()
            for t in list(tasks):
                t.cancel()
            with contextlib.suppress(BaseException):
                await send_task

    async def media(request: Request) -> Response:
        given = request.query_params.get("token", "")
        if not secrets.compare_digest(given.encode(), token.encode()):
            return PlainTextResponse("forbidden", status_code=403)
        run_id = request.path_params["run_id"]
        name = request.path_params["name"]
        if not _RUN_ID.fullmatch(run_id) or not _MEDIA_NAME.fullmatch(name):
            return PlainTextResponse("not found", status_code=404)
        path = service.runs.dir / run_id / "media" / name
        if not path.is_file():
            return PlainTextResponse("not found", status_code=404)
        # Images (an SVG can carry script) never run code in the app's origin.
        return FileResponse(path, headers={
            "Cache-Control": "private, max-age=31536000, immutable",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "X-Content-Type-Options": "nosniff",
        })

    async def raw(request: Request) -> Response:
        """A project file, for "Open in new tab" and "Download" (T7)."""
        given = request.query_params.get("token", "")
        if not secrets.compare_digest(given.encode(), token.encode()):
            return PlainTextResponse("forbidden", status_code=403)
        rel = request.path_params["path"]
        try:
            path = resolve_in_root(service.root, rel)
        except EkaraError:
            return PlainTextResponse("not found", status_code=404)
        if not path.is_file():
            return PlainTextResponse("not found", status_code=404)
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if path.suffix.lower() in _TEXT_SUFFIXES and not mime.startswith("text/"):
            mime = "text/plain"
        inline = mime.startswith(("image/", "text/")) or mime == "application/pdf"
        if mime.startswith("text/"):
            mime += "; charset=utf-8"
        return FileResponse(
            path, media_type=mime, filename=path.name,
            content_disposition_type="inline" if inline else "attachment",
            headers={
                # Never run a project file's script in the app's origin.
                "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; "
                                           "style-src 'unsafe-inline'; sandbox",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
            },
        )

    async def placeholder(request: Request) -> HTMLResponse:
        return HTMLResponse(PLACEHOLDER % {"project": service.root})

    async def health(request: Request) -> JSONResponse:
        return JSONResponse({"ok": True})

    routes: list = [
        WebSocketRoute("/rpc", rpc_ws),
        Route("/healthz", health),
        Route("/media/{run_id}/{name}", media),
        Route("/raw/{path:path}", raw),
    ]
    if (web / "index.html").is_file():
        routes.append(Mount("/", StaticFiles(directory=web, html=True), name="web"))
    else:
        routes.append(Route("/", placeholder))
    return Starlette(routes=routes)
