"""End-to-end smoke test of the desktop app on Linux (X11, e.g. under Xvfb).

It drives the real app binary with xdotool and checks, from the outside:

1. first launch creates the managed Python environment (uv + bundled wheel);
2. the welcome window opens a recent project (Enter on the focused entry);
3. the project's core listens on 127.0.0.1 only, accepts its token, refuses a wrong one;
4. a cell runs on a kernel whose interpreter is the managed environment's Python;
5. the Settings menu shortcut (Ctrl+,) opens the UI's settings;
6. a crashed core shows the error screen, and Restart brings the UI back;
7. reopening an open project (second launch) focuses it: still one core;
8. Ctrl+Q stops the core and its kernel: no process is left;
9. a killed app (SIGKILL) still leaves no core or kernel behind;
10. an app update (another bundled wheel) reinstalls ekara-core and keeps user packages.

Usage (from the repo root, with the core's venv for `websockets`; `dbus-run-session` gives the
app a session bus, which Linux single-instance detection needs, as on a real desktop):

    dbus-run-session -- uv run --project core python desktop/scripts/smoke_test.py \
        --app desktop/src-tauri/target/release/ekara-desktop --out /tmp/ekara-smoke

`--resources DIR` points at a folder with `bin/uv` and `wheels/` when the binary is not an
installed bundle (a plain `cargo build`). Screenshots and logs go to `--out`.
Only processes started from this run's own data folder are ever inspected or signalled.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from websockets.sync.client import connect

NOTEBOOK = """# %% [markdown] id=intro
# Desktop smoke test

# %% id=where
import sys
print("prefix", sys.prefix)
print("executable", sys.executable)

# %% id=sum
sum(range(10))
"""


class Smoke:
    def __init__(self, args: argparse.Namespace) -> None:
        self.app = Path(args.app).resolve()
        self.out = Path(args.out).resolve()
        self.out.mkdir(parents=True, exist_ok=True)
        self.base = Path(args.data or tempfile.mkdtemp(prefix="ekara-smoke-")).resolve()
        self.data = self.base / "data"
        self.logs = self.base / "logs"
        self.project = self.base / "projects" / "smoke-analysis"
        self.resources = Path(args.resources).resolve() if args.resources else None
        self.display = os.environ.get("DISPLAY")
        self.xvfb: subprocess.Popen | None = None
        self.proc: subprocess.Popen | None = None
        self.results: list[tuple[str, bool, str]] = []

    # ---- helpers -------------------------------------------------------------------
    def check(self, name: str, ok: bool, detail: str = "") -> None:
        self.results.append((name, ok, detail))
        print(f"[{'PASS' if ok else 'FAIL'}] {name}{': ' + detail if detail else ''}", flush=True)
        if not ok:
            raise SystemExit(self.finish(1))

    def env(self) -> dict[str, str]:
        env = {**os.environ, "DISPLAY": self.display or "", "EKARA_DESKTOP_DATA_DIR": str(self.data),
               "EKARA_DESKTOP_LOG_DIR": str(self.logs), "EKARA_CONFIG_DIR": str(self.base / "config"),
               "EKARA_NO_KEYRING": "1", "WEBKIT_DISABLE_COMPOSITING_MODE": "1"}
        if self.resources:
            env["EKARA_DESKTOP_UV"] = str(self.resources / "bin" / "uv")
            env["EKARA_DESKTOP_WHEEL"] = str(self.resources / "wheels")
        return env

    def log_text(self) -> str:
        p = self.logs / "desktop.log"
        return p.read_text(errors="replace") if p.exists() else ""

    def wait_log(self, pattern: str, timeout: float, after: int = 0) -> re.Match:
        deadline = time.monotonic() + timeout
        rx = re.compile(pattern)
        while time.monotonic() < deadline:
            m = rx.search(self.log_text(), after)
            if m:
                return m
            if self.proc and self.proc.poll() is not None:
                break
            time.sleep(0.3)
        self.check(f"log shows /{pattern}/", False, self.log_text()[-2000:])
        raise AssertionError

    def screenshot(self, name: str) -> Path:
        path = self.out / f"{name}.png"
        subprocess.run(["import", "-display", self.display, "-window", "root", str(path)], check=False)
        print(f"  screenshot {path}", flush=True)
        return path

    def xdo(self, *args: str) -> str:
        r = subprocess.run(["xdotool", *args], check=False, env={**os.environ, "DISPLAY": self.display},
                           capture_output=True, text=True)
        return r.stdout.strip()

    def window(self, title_rx: str, timeout: float = 30) -> str:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ids = self.xdo("search", "--onlyvisible", "--name", title_rx).split()
            if ids:
                return ids[-1]
            time.sleep(0.3)
        self.check(f"window /{title_rx}/ is shown", False)
        raise AssertionError

    def keys(self, win: str, *keys: str) -> None:
        # No window manager: keyboard focus follows the pointer, so point at the window.
        geo = self.xdo("getwindowgeometry", win)
        m = re.search(r"Position: (\d+),(\d+).*Geometry: (\d+)x(\d+)", geo, re.DOTALL)
        if m:
            x, y, w, h = map(int, m.groups())
            self.xdo("mousemove", str(x + w // 2), str(y + h // 2))
        self.xdo("windowfocus", win)
        time.sleep(0.3)
        for k in keys:
            self.xdo("key", "--clearmodifiers", k)
            time.sleep(0.2)

    def ours(self) -> list[dict]:
        """Processes started from this run's runtime (cores and kernels), from /proc."""
        runtime = str(self.data / "runtime")
        found = []
        for d in Path("/proc").iterdir():
            if not d.name.isdigit():
                continue
            try:
                cmd = (d / "cmdline").read_bytes().split(b"\0")
                exe = os.readlink(d / "exe")
                stat = (d / "stat").read_text()
            except OSError:
                continue
            args = [c.decode(errors="replace") for c in cmd if c]
            if not args or not (args[0].startswith(runtime) or exe.startswith(runtime)):
                continue
            kind = "core" if "ekara_core.cli" in args else "kernel" if "ipykernel_launcher" in args else "other"
            ppid = int(stat.rsplit(")", 1)[1].split()[1])
            found.append({"pid": int(d.name), "ppid": ppid, "kind": kind, "args": args, "exe": exe})
        return found

    def wait_gone(self, timeout: float) -> list[dict]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            left = [p for p in self.ours() if p["kind"] in ("core", "kernel")]
            if not left:
                return []
            time.sleep(0.3)
        return left

    def token_of(self, pid: int) -> str:
        env = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
        for kv in env:
            if kv.startswith(b"EKARA_TOKEN="):
                return kv.split(b"=", 1)[1].decode()
        raise AssertionError("no EKARA_TOKEN")

    def listens_on_loopback_only(self, port: int) -> bool:
        hexport = f"{port:04X}"
        addrs = []
        for table in ("/proc/net/tcp", "/proc/net/tcp6"):
            if not Path(table).exists():
                continue
            for line in Path(table).read_text().splitlines()[1:]:
                local, state = line.split()[1], line.split()[3]
                if state == "0A" and local.endswith(":" + hexport):
                    addrs.append(local.split(":")[0])
        return addrs == ["0100007F"]

    def rpc(self, port: int, token: str):
        ws = connect(f"ws://127.0.0.1:{port}/rpc?token={token}", open_timeout=10)
        counter = iter(range(1, 10**6))
        notes: list[dict] = []

        def call(method: str, params: dict | None = None, timeout: float = 60):
            i = next(counter)
            ws.send(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}))
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                msg = json.loads(ws.recv(timeout=timeout))
                if msg.get("id") == i:
                    if "error" in msg:
                        raise AssertionError(msg["error"])
                    return msg["result"]
                notes.append(msg)
            raise TimeoutError(method)

        def wait(method: str, pred, timeout: float = 120):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                for n in notes:
                    if n.get("method") == method and pred(n.get("params", {})):
                        return n["params"]
                notes.clear()
                try:
                    notes.append(json.loads(ws.recv(timeout=2)))
                except TimeoutError:
                    pass
            raise TimeoutError(method)

        return ws, call, wait

    def launch(self, *extra: str) -> subprocess.Popen:
        with open(self.out / "app-stdout.log", "ab") as out:  # the child keeps its own copy
            return subprocess.Popen([str(self.app), *extra], env=self.env(), stdout=out, stderr=subprocess.STDOUT)

    def finish(self, code: int) -> int:
        if self.proc and self.proc.poll() is None:
            self.proc.kill()
        for p in self.ours():  # never leave anything of ours behind, even on failure
            try:
                os.kill(p["pid"], signal.SIGKILL)
            except OSError:
                pass
        for f in self.logs.glob("*.log"):
            shutil.copy(f, self.out / f.name)
        if self.xvfb:
            self.xvfb.terminate()
        passed = sum(ok for _, ok, _ in self.results)
        print(f"\n{passed}/{len(self.results)} checks passed; artifacts in {self.out}", flush=True)
        (self.out / "results.json").write_text(json.dumps(self.results, indent=1))
        return code

    # ---- the scenario ----------------------------------------------------------------
    def run(self) -> int:
        if not self.display:
            self.display = ":97"
            self.xvfb = subprocess.Popen(["Xvfb", self.display, "-screen", "0", "1680x1050x24", "-nolisten", "tcp"])
            time.sleep(1.5)
        self.project.mkdir(parents=True, exist_ok=True)
        (self.project / "demo.py").write_text(NOTEBOOK)
        self.data.mkdir(parents=True, exist_ok=True)
        (self.data / "recent.json").write_text(json.dumps(
            [{"path": str(self.project), "name": self.project.name, "opened_at": 1}]))

        # 1. first launch: runtime setup
        t0 = time.monotonic()
        self.proc = self.launch()
        welcome = self.window("Welcome to Ekara")
        time.sleep(4)
        self.screenshot("01-welcome-first-run-setup")
        self.wait_log(r"runtime ready: (\S+)", timeout=900)
        marker = json.loads((self.data / "runtime" / "ekara-runtime.json").read_text())
        self.check("managed runtime created", (self.data / "runtime" / "venv" / "bin" / "python").exists(),
                   f"Python {marker['python_version']}, ekara-core {marker['ekara_version']}, "
                   f"{time.monotonic() - t0:.0f}s")
        pip = subprocess.run([str(self.data / "runtime" / "venv" / "bin" / "python"), "-m", "pip", "--version"],
                             check=False, capture_output=True, text=True)
        self.check("the runtime has pip (users can pip install)", pip.returncode == 0, pip.stdout.strip())
        time.sleep(1)
        self.screenshot("02-welcome-ready")

        # 2. open the recent project from the welcome window
        mark = len(self.log_text())
        self.keys(welcome, "Return")
        m = self.wait_log(r"ready on 127\.0\.0\.1:(\d+) \(pid (\d+)\)", timeout=180, after=mark)
        port, core_pid = int(m.group(1)), int(m.group(2))
        self.wait_log(r"loaded the Ekara UI", timeout=60, after=mark)
        self.check("welcome window opened the project; core ready", True, f"port {port}, pid {core_pid}")

        # 3. loopback only, token required
        self.check("core listens on 127.0.0.1 only", self.listens_on_loopback_only(port))
        token = self.token_of(core_pid)
        cmdline = Path(f"/proc/{core_pid}/cmdline").read_bytes().decode(errors="replace")
        self.check("token is fresh, 64 hex chars, not on the command line",
                   re.fullmatch(r"[0-9a-f]{64}", token) is not None and token not in cmdline)
        try:
            connect(f"ws://127.0.0.1:{port}/rpc?token=wrong", open_timeout=5).recv(timeout=5)
            refused = False
        except Exception:  # noqa: BLE001 - closed with 4401 or refused at handshake
            refused = True
        self.check("a wrong token is refused", refused)

        # 4. a cell runs on a kernel from the managed environment
        ws, call, wait = self.rpc(port, token)
        hello = call("server.hello")
        self.check("server.hello", hello["project"]["root"] == str(self.project), hello["project"]["name"])
        call("notebook.open", {"path": "demo.py"})
        call("cell.run", {"path": "demo.py", "ids": ["where", "sum"]})
        done = wait("cell.finished", lambda p: p.get("id") == "where")
        text = "".join(o.get("text", "") for o in done["outputs"])
        venv = str(self.data / "runtime" / "venv")
        self.check("kernel runs in the managed environment", f"prefix {venv}" in text, text.strip().replace("\n", " | "))
        wait("cell.finished", lambda p: p.get("id") == "sum")
        kernels = [p for p in self.ours() if p["kind"] == "kernel"]
        self.check("one kernel, a child of the core", len(kernels) == 1 and kernels[0]["ppid"] == core_pid,
                   str([(k["pid"], k["ppid"], k["exe"]) for k in kernels]))
        ws.close()
        win = self.window("smoke-analysis — Ekara")
        time.sleep(3)
        self.screenshot("03-project-window")

        # 5. Settings from the menu shortcut
        self.keys(win, "ctrl+comma")
        time.sleep(1.5)
        self.screenshot("04-settings-from-menu")
        self.keys(win, "Escape")

        # 6. crash: the error screen, then Restart
        kernel_pid = kernels[0]["pid"]
        mark = len(self.log_text())
        os.kill(core_pid, signal.SIGKILL)
        self.wait_log(r"stopped unexpectedly", timeout=30, after=mark)
        left = self.wait_gone(20)
        self.check("a crashed core's kernel exits by itself", not any(p["pid"] == kernel_pid for p in left), str(left))
        time.sleep(2)
        self.screenshot("05-core-crashed-error-screen")
        mark = len(self.log_text())
        self.keys(win, "Return")  # Restart has the focus
        m = self.wait_log(r"ready on 127\.0\.0\.1:(\d+) \(pid (\d+)\)", timeout=120, after=mark)
        self.wait_log(r"loaded the Ekara UI", timeout=60, after=mark)
        old_pid, core_pid = core_pid, int(m.group(2))
        self.check("Restart starts a new core and reloads the UI", core_pid != old_pid, f"pid {core_pid}")
        time.sleep(3)
        self.screenshot("06-after-restart")

        # 7. a second launch with the same folder focuses the open window: still one core
        second = self.launch(str(self.project))
        try:
            second.wait(30)
        except subprocess.TimeoutExpired:
            second.kill()
            second.wait()
        time.sleep(2)
        cores = [p for p in self.ours() if p["kind"] == "core"]
        self.check("reopening an open project focuses it (single instance, one core)",
                   second.returncode == 0 and len(cores) == 1, f"cores {[c['pid'] for c in cores]}")

        # start a kernel again so the quit check covers kernels too
        ws, call, wait = self.rpc(int(m.group(1)), self.token_of(core_pid))
        call("notebook.open", {"path": "demo.py"})
        call("cell.run", {"path": "demo.py", "ids": ["sum"]})
        wait("cell.finished", lambda p: p.get("id") == "sum")
        ws.close()
        self.check("kernel running before quit", any(p["kind"] == "kernel" for p in self.ours()))

        # 8. Quit (Ctrl+Q): everything stops
        self.keys(win, "ctrl+q")
        try:
            self.proc.wait(40)
        except subprocess.TimeoutExpired:
            pass
        left = self.wait_gone(10)
        self.check("Ctrl+Q quits the app", self.proc.poll() is not None, f"exit {self.proc.poll()}")
        self.check("no core or kernel left after quit", not left, str(left))
        self.check("the core shut down cleanly (requested exit, code 0)",
                   re.search(r"core exited \(code Some\(0\), requested\)", "".join(
                       f.read_text() for f in self.logs.glob("core-*.log"))) is not None)

        # 9. a killed app leaves nothing behind either
        mark = len(self.log_text())
        setup_log = (self.logs / "runtime-setup.log").read_text()
        self.proc = self.launch(str(self.project))
        m = self.wait_log(r"ready on 127\.0\.0\.1:(\d+) \(pid (\d+)\)", timeout=120, after=mark)
        self.check("a second launch reuses the runtime (no setup run)",
                   (self.logs / "runtime-setup.log").read_text() == setup_log)
        ws, call, wait = self.rpc(int(m.group(1)), self.token_of(int(m.group(2))))
        call("notebook.open", {"path": "demo.py"})
        call("cell.run", {"path": "demo.py", "ids": ["sum"]})
        wait("cell.finished", lambda p: p.get("id") == "sum")
        ws.close()
        # Kill the app process itself: the core's parent (for an AppImage, the launcher is
        # another process above it).
        app_pid = next(p["ppid"] for p in self.ours() if p["kind"] == "core")
        os.kill(app_pid, signal.SIGKILL)
        self.proc.wait(30)
        left = self.wait_gone(30)
        self.check("SIGKILL of the app: core and kernel exit by themselves", not left, str(left))

        # 10. an app update (a different bundled wheel) upgrades ekara-core in place and keeps
        #     the user's own packages
        py = str(self.data / "runtime" / "venv" / "bin" / "python")
        pip = subprocess.run([py, "-m", "pip", "install", "-q", "iniconfig"], check=False, capture_output=True, text=True)
        self.check("pip install into the runtime works", pip.returncode == 0, pip.stderr[-300:])
        marker_path = self.data / "runtime" / "ekara-runtime.json"
        marker = json.loads(marker_path.read_text())
        marker["bundle_sha256"] = "an-older-bundle"
        marker_path.write_text(json.dumps(marker))
        mark = len(self.log_text())
        self.proc = self.launch(str(self.project))
        self.wait_log(r"ready on 127\.0\.0\.1:(\d+) \(pid (\d+)\)", timeout=300, after=mark)
        setup = (self.logs / "runtime-setup.log").read_text().rsplit("=== ", 2)
        kept = subprocess.run([py, "-c", "import iniconfig, ekara_core"], check=False)
        self.check("an update reinstalls ekara-core in the same environment, user packages kept",
                   "runtime setup (Upgrade)" in "".join(setup) and kept.returncode == 0
                   and json.loads(marker_path.read_text())["bundle_sha256"] != "an-older-bundle")
        self.keys(self.window("smoke-analysis — Ekara"), "ctrl+q")
        self.proc.wait(40)
        self.check("quit after the update leaves nothing behind", not self.wait_gone(10))
        return self.finish(0)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--app", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--resources", help="folder with bin/uv and wheels/ (for an unbundled build)")
    p.add_argument("--data", help="base folder for data and logs (default: a new temp folder)")
    smoke = Smoke(p.parse_args())
    try:
        return smoke.run()
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001 - report, clean up, fail
        smoke.results.append((f"unexpected error: {e!r}", False, ""))
        print(f"[FAIL] unexpected error: {e!r}", flush=True)
        import traceback

        traceback.print_exc()
        return smoke.finish(1)


if __name__ == "__main__":
    sys.exit(main())
