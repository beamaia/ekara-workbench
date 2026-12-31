"""Code injected into every kernel Ekara starts (table and chart display, row counts,
profiles). The extension source is sent as text, so it works in any kernel
environment, even one where `ekara_core` is not installed."""

from __future__ import annotations

from functools import cache
from pathlib import Path

TABLE_MIME = "application/vnd.ekara.table+json"
ROWCOUNT_MIME = "application/vnd.ekara.rowcount+json"
VEGA_MIME = "application/vnd.vegalite.v5+json"
PROFILE_MIME = "application/vnd.ekara.profile+json"
FRAMES_MIME = "application/vnd.ekara.frames+json"


@cache
def loader_code() -> str:
    src = (Path(__file__).parent / "ext.py").read_text(encoding="utf-8")
    return (
        "def __ekara_load():\n"
        "    import sys, types\n"
        "    m = types.ModuleType('ekara_kernel_ext')\n"
        "    m.__file__ = '<ekara_kernel_ext>'\n"
        f"    exec(compile({src!r}, '<ekara_kernel_ext>', 'exec'), m.__dict__)\n"
        f"    m.FONT_DIR = {str(Path(__file__).parent / 'fonts')!r}\n"
        "    sys.modules['ekara_kernel_ext'] = m\n"
        "    m.install(get_ipython())\n"
        "__ekara_load()\n"
        "del __ekara_load\n"
    )
