# Desktop app: report

Author: desktop packaging developer. Branch `desktop-app`, worktree `/home/user/ekara-desktop`.
Commits: `4074352` (the app), `1f6e4f5` (lockfile constraints, the update test, exit logging on
quit), and the commit that adds this report. Range `a87e410..desktop-app`.

**Status: done for Linux (built and verified end to end here). macOS and Windows are built only by
CI, which has not run yet.** The app is a Tauri 2 shell on the system web view. On first launch
it creates a managed Python environment with a bundled `uv`, and it runs one Ekara core per project
window.

## The runtime decision: bundle `uv` and the ekara-core wheel

**Choice.** The app bundles the `uv` binary, the `ekara-core` wheel and a `constraints.txt`
exported from `core/uv.lock`. On first launch, `uv` creates
`~/Library/Application Support/Ekara/runtime/venv` (on Linux, `~/.local/share/Ekara/runtime/venv`).
uv downloads a standalone CPython 3.12 into `runtime/python` (`--python-preference only-managed`,
with an installed Python as the fallback). It seeds pip, then installs the wheel with the
lockfile's versions. The welcome window and the project window show the progress in three steps.
Later launches reuse the environment. When the bundled wheel or constraints change (an app
update), the app runs `uv pip install --reinstall-package ekara-core`, so packages the user
installed stay.

**Why not PyInstaller:**

- **The kernel needs a real interpreter.** `KernelManager(kernel_name="python3")` launches the
  kernelspec's argv, `python -m ipykernel_launcher`, with `sys.executable`. In a frozen core,
  `sys.executable` is the frozen app binary. The kernel would need a second, hidden Python
  anyway.
- **A frozen bundle cannot be `pip install`ed into.** It is read-only, and on macOS it is
  signed. Users with `%pip install polars` would install into nothing or break the signature.
  Native wheels (torch, opencv) also need a normal site-packages folder.
- **Size and updates.** The `.deb` is 30 MB: the uv binary is most of it, and the wheel is
  2 MB. A frozen pandas/duckdb/ipykernel stack is hundreds of MB per platform and must be
  rebuilt for every dependency change. With uv, an app update only swaps the wheel.

**Costs, accepted:**

- **The first launch needs the internet:** PyPI, plus GitHub for the Python download. Here it
  took 6–8 s on a fast network; expect a minute or two on a normal one. Offline, the error
  screen says so and has **Try again**.
- **Disk.** The runtime takes about 500 MB: venv 364 MB, Python 109 MB, uv cache 29 MB, since
  uv hardlinks from its cache.

**Kernels use the managed environment.** The kernel inherits the core's interpreter. The app
sets `JUPYTER_PATH=<venv>/share/jupyter`, so the venv's own `python3` kernelspec wins over a
user-wide `~/Library/Jupyter/kernels/python3`, which `ipykernel install --user` creates under
that same name. The app also puts `<venv>/bin` first on `PATH`, so `!pip` and `!python` match
the kernel. It drops `PYTHONPATH`, `PYTHONHOME` and `VIRTUAL_ENV`. Verified here: the kernel's
`sys.prefix` is the managed venv, and its process is a child of the core.

## What was built

The shell (`desktop/`, Tauri 2.13, Rust):

- **The core** (`src-tauri/src/core.rs`).
  - It is started as `python -m ekara_core.cli serve --project DIR --port 0 --no-browser --ready --exit-on-stdin-close`.
  - The token is fresh for each start: 32 random bytes as 64 hex characters, in `EKARA_TOKEN`.
    It is never on argv, and it is redacted from the logs.
  - The readiness line must name `http://127.0.0.1:<port>/`, or it is refused.
  - To stop the core, the app closes its stdin, waits 10 s, sends SIGTERM, then kills it.
  - Crashes are reported with the exit code or the signal.
- **The runtime** (`runtime.rs`): its plan is Reuse, Upgrade or Create. It writes the marker
  `ekara-runtime.json`, logs to `runtime-setup.log`, and handles repair (rebuilding the venv).
- **Windows and commands** (`lib.rs`).
  - The welcome window (760×480).
  - One window per project, labelled by a hash of the path. Reopening an open project focuses
    its window. A second launch hands its folders to the running app (single-instance).
  - When the last project window closes, the welcome window comes back. macOS stays in the
    Dock, and `Reopen` shows the welcome window. Folders dropped on the Dock icon open as
    projects.
  - A navigation guard: the window shows only its own pages and its own core. Web links and
    `window.open` go to the browser, and downloads go to `~/Downloads`.
- **Menus** (`menu.rs`). macOS has the Ekara, File, Edit, View, Window and Help menus.
  - The items are About, Settings… ⌘,, New Project… ⇧⌘N, Open Project… ⌘O, Open Recent (with
    Clear), Close Window ⌘W, Quit ⌘Q, Show Logs, and Ekara on GitHub.
  - The Edit menu has Cut, Copy, Paste and Select All, but no Undo or Redo, so ⌘Z reaches
    CodeMirror's history directly.
  - Linux and Windows get only File and Help, because GTK and Win32 accelerators would take
    the editing keys away from the web view.
  - None of these shortcuts is one of the notebook's (⌘K, ⌘S, ⌘/Ctrl+Enter, CodeMirror's Mod-
    keys).
- **Supporting modules.** `recent.rs` keeps the recent projects (12, `recent.json`), `paths.rs`
  the OS folders, and `logging.rs` the logs (`desktop.log`, owner-only 0600, truncated at
  5 MB).
- **Pages** (`ui/`). The welcome, start-up/progress and error pages are plain HTML and JS,
  styled with a copy of `app/src/theme/tokens.css` and the bundled Geist fonts. They are dark
  first, like the app's default theme.
- **Security.** IPC is granted only to the app's own windows (`capabilities/default.json`).
  The Ekara UI from `127.0.0.1` is a remote origin and has no IPC. The menu's Settings item
  reaches it only through `eval` of one `CustomEvent`.

Core changes (minimal; `core/src/ekara_core/cli.py`):

- `ekara serve --ready` prints `EKARA_READY {"port", "url", "pid"}` after uvicorn's startup,
  so a ready line means connections are accepted.
- `--exit-on-stdin-close` makes a daemon thread set `server.should_exit` at EOF on stdin. The
  normal shutdown then runs `service.close()`, which also stops the kernels.
- The token defaults to `$EKARA_TOKEN`.
- `--port 0` already worked, and no notebook or agent code changed. The flags are documented in
  the main README's Command line section.

App change: `app/src/lib/desktop.ts` (plus a vitest). It listens for
`ekara:desktop {action: "open-settings"}` and opens the settings dialog. It is inert in a
browser. The web build was refreshed: only `index-*.js` changed.

Builds (`.github/workflows/desktop.yml`, on tags `v*` and `workflow_dispatch`):

- **Targets.** `macos-latest` builds both macOS arm64 and x64 (cross-compiled; the macos-13
  Intel image is retired). The other targets are `windows-latest` (msi) and `ubuntu-22.04`
  (AppImage, deb).
- **The bundled uv** is the uv release asset for each target (musl on Linux), checked against
  its published SHA-256.
- **Signing.** macOS builds are signed ad hoc (`"signingIdentity": "-"`; prepare-resources also
  signs the bundled uv ad hoc). The workflow checks the signature with `codesign --verify` and
  shows the architectures with `lipo -archs`. The hooks for Developer ID signing and
  notarization (macOS) and certificate signing (Windows) are marked and commented out. No
  secrets were added.
- **Tests in CI.** Rust unit tests run on the native targets, the Linux Xvfb smoke test runs
  with its screenshots uploaded, and the installers are uploaded as artifacts. Tags also get a
  draft release.

Licences:

- `scripts/check_cargo_licenses.py` (also added to `ci.yml`) applies the repo's no-GPL/AGPL rule
  to all 432 crates: 0 violations. The crates include 5 MPL-2.0 crates, which is file-level
  copyleft, allowed like LGPL.
- `desktop/scripts/check-licenses.mjs` checks the desktop npm packages (only the Tauri CLI).
- The uv licence (MIT OR Apache-2.0) is recorded in `desktop/licenses/` (texts from the uv
  0.11.32 tag) and bundled in the app's `licenses/` folder with its version.

Docs:

- `desktop/README.md` covers download (Releases and Actions artifacts), the unsigned macOS
  first run (right-click → Open, `xattr -dr com.apple.quarantine /Applications/Ekara.app`),
  Windows and Linux notes, where files live, shortcuts, a local build (`npm ci && npm run build`
  or `cargo tauri build`), dev variables and how it works.
- The main README's quick start now leads with the desktop app and keeps `ekara serve` as the
  developer/server mode.

## Verified here (Linux container: Ubuntu 24.04, webkit2gtk 4.1 from apt, Xvfb)

**Builds:**

- `cargo build`, `cargo test` (24 Rust tests, across `core.rs`, `runtime.rs`, `recent.rs`, `lib.rs`, `menu.rs` and `logging.rs`) and `cargo clippy --all-targets` pass, with 0
  warnings, and the code is formatted with `cargo fmt`.
- The Rust tests cover:
  - tokens: length, charset, freshness;
  - ready-line parsing and the refusal of non-loopback, wrong-port or https URLs;
  - the UI URL and the core-URL guard;
  - a fake core: it gets its token via env and not argv, stops on stdin close, a crash is
    reported as unexpected, and start-up failure and timeout are errors;
  - the runtime plan;
  - recent projects, labels, download names, exit descriptions, log truncation and log tails.
- `npx tauri build --bundles deb,appimage` produced `Ekara_0.1.0_amd64.deb` (30 MB; depends
  on `libwebkit2gtk-4.1-0, libgtk-3-0`) and `Ekara_0.1.0_amd64.AppImage` (102 MB).

**End to end.** `desktop/scripts/smoke_test.py` drives the real app with xdotool under Xvfb and
`dbus-run-session`. It inspects only processes started from its own temp data folder. Results, all on the final code:

- debug binary: **21/21**;
- the release `.deb`, extracted and run with its own bundled `usr/lib/Ekara` resources:
  **21/21**;
- the AppImage (`APPIMAGE_EXTRACT_AND_RUN=1`): **21/21**.

| # | Check | Result |
|---|---|---|
| 1 | First launch creates the managed runtime (Python 3.12.13, ekara-core 0.1.0.dev0) with pip | pass |
| 2 | Enter on the welcome window's recent project opens it; the core becomes ready and the UI loads | pass |
| 3 | The core listens on 127.0.0.1 only (`/proc/net/tcp`); the token is 64 hex and not in argv; a wrong token is refused | pass |
| 4 | Cells run over RPC; the kernel's `sys.prefix` is the managed venv; one kernel, a child of the core | pass |
| 5 | Ctrl+, opens the UI's Settings dialog (screenshot) | pass |
| 6 | SIGKILL of the core: the kernel exits by itself, the error screen shows, and Enter (Restart) brings up a new core and the UI | pass |
| 7 | A second launch with the same folder focuses it: still one core | pass |
| 8 | Ctrl+Q: the app exits 0, no core or kernel is left, and the core log shows a requested exit with code 0 | pass |
| 9 | A second launch reuses the runtime (no setup run); SIGKILL of the app: the core and kernel exit by themselves | pass |
| 10 | `pip install` into the runtime; a changed bundle hash upgrades ekara-core only (1 package reinstalled), and the user package is kept | pass |
| 11 | Quit after the update leaves nothing behind | pass |

**By hand (scripted):**

- Ctrl+O opens the native folder picker.
- Ctrl+Shift+N opens the native "Create a project folder" save dialog, pre-filled with
  `my-analysis`.
- Ctrl+W on a project window stops its core and brings the welcome window back.

**Existing suites:**

- `uv run --project core pytest core/tests scripts/tests -q`: **297 passed.**
  `test_mpl_style.py` needs `matplotlib`, which is not in `uv.lock` and not in this worktree's
  venv. The reviewers' venv has it installed by hand. I installed it temporarily for the run and
  then restored the venv with `uv sync`. The failure is pre-existing and comes from the
  environment.
- `ruff check`: clean.
- `npm test` (vitest): **304 passed.**
- Playwright, on port 8791: **43 passed.** In the first run `r2 files: one row per file` failed
  once; it passed alone and in a full rerun, so it is flaky and unrelated.
- Licences: the Python, Rust and desktop npm checks pass.

**Screenshots** are in `docs/v1/reports/desktop/`, taken from the release `.deb` run:

- `welcome-first-run.png`: setup step 2/3 in progress;
- `welcome-ready.png`;
- `project-window.png`: cells run on the managed kernel, with the prefix shown;
- `settings-from-menu.png`;
- `core-crashed.png`: the error screen after `kill -9` of the core, with the tail of the log
  and the token redacted;
- `after-restart.png`.

Raw artifacts and logs:

- `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/desktop/smoke-debug/`
- `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/desktop/smoke-deb/`
- `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/desktop/smoke-appimage/`
- `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/desktop/adhoc/`

## Needs CI or a Mac (not verified here)

- **The workflow itself** has never run: no push from here. Expect first-run fixes: action
  versions, WiX and dmg tooling, the uv asset names.
- **macOS:**
  - the `.app` and `.dmg` build;
  - the ad-hoc signature on Apple Silicon (`codesign --verify --deep --strict` is in the
    workflow) and the Gatekeeper first run;
  - the x64 cross build;
  - `~/Library/...` paths;
  - WKWebView behaviour: Cut, Copy and Paste through the Edit menu, ⌘Z reaching CodeMirror
    without an Undo item, Select All in CodeMirror;
  - the menu layout and the About panel;
  - Dock Reopen and folder drop, and the app staying alive with no windows.
- **Windows:**
  - the `.msi` and WebView2;
  - `CREATE_NO_WINDOW`;
  - the venv's `python.exe` launcher (the ready-line pid check is skipped on Windows for this
    reason);
  - shutdown by stdin close (there is no SIGTERM on Windows, so after 10 s the core is killed);
  - the single instance;
  - kernel clean-up on a killed app, which relies on ipykernel's Windows parent handle.
- **Linux on a real desktop:** single-instance needs a session D-Bus. A normal desktop has one,
  but this container had none until `dbus-run-session`.

## Known gaps and follow-ups

1. **Project `.venv` (not done, the core cannot do it yet).** `ProjectExecutor` always uses
   `KernelSession(cwd=service.root, env=None)` (`core/src/ekara_core/project/executor.py:85`),
   with the default `python3` kernelspec. There is no setting for another interpreter.
   - **Proposal:** a per-project setting `kernel.python`. When it is set, the core writes a
     private kernelspec for that interpreter and passes its name. The desktop app would
     detect `.venv/bin/python` with ipykernel and offer it.
   - **Why it could work:** `kernel_ext` is injected as source (`loader_code()`), so the
     project env needs ipykernel but not ekara-core.
   - **Caveat:** SQL cells need duckdb and pandas in that env.
2. **Real signing and notarization.** The hooks are in the workflow. For notarization, the
   bundled `uv` must be signed with the Developer ID and the hardened runtime. The
   Pythons uv downloads at runtime are not in the bundle, so they are not affected.
3. **Versioning.** `tauri.conf.json` says `0.1.0` and ekara-core is `0.1.0.dev0`. CI should
   set the app version from the tag. MSI needs a numeric version.
4. **No auto-update** (tauri-plugin-updater) and **no offline first launch** (a bundled
   wheelhouse would make air-gapped installs possible).
5. **`ekara serve` has the kernelspec-shadowing issue too:** a user-wide `python3` kernelspec
   overrides the venv's. The desktop works around it with `JUPYTER_PATH`. The core could pass
   the native kernelspec explicitly.
6. **No window size or position memory**, and no project switcher inside a window.
7. **Settings with no project window open** shows a short message, since settings are per
   project.
8. **Not tested:** quitting while a native file dialog is open; a disk full during setup.
9. **`matplotlib`** is used by `test_mpl_style.py` but is not a locked dependency. Add it to
   the dev group or skip the test without it.
