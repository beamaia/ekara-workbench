# Ekara desktop app

A native app around Ekara, built with [Tauri 2](https://tauri.app) and the system web view
(WebKit on macOS and Linux, WebView2 on Windows), not Electron. Each project folder opens in its
own window, with its own Ekara core on `127.0.0.1`.

The `ekara serve` command still works the same way. It is the developer and server mode: see
the main [README](../README.md#quick-start).

## Download

- **Releases:** tagged versions (`v*`) have a draft GitHub Release with the installers attached
  once a maintainer publishes it.
- **GitHub Actions artifacts:** go to *Actions → Desktop*, open a run, and download the
  artifact for your system from the *Artifacts* section (you must be signed in to GitHub).
  Run the workflow yourself with *Run workflow* (`workflow_dispatch`).

| System | Artifact | File |
|---|---|---|
| macOS, Apple Silicon (M1 and later) | `ekara-macos-arm64` | `Ekara_<version>_aarch64.dmg` |
| macOS, Intel | `ekara-macos-x64` | `Ekara_<version>_x64.dmg` |
| Windows 10/11 | `ekara-windows-x64` | `Ekara_<version>_x64_en-US.msi` |
| Linux | `ekara-linux-x64` | `Ekara_<version>_amd64.AppImage` or `.deb` |

### macOS: first launch of an unsigned app

The builds are not signed with an Apple Developer ID yet. They only have an ad-hoc signature, which
is enough for Apple Silicon to run them. Gatekeeper still stops them the first time:

1. Open the `.dmg` and drag **Ekara** to **Applications**.
2. In Applications, **right-click (or Control-click) Ekara → Open**, then click **Open** in the
   dialog. You only need to do this once. On macOS 15 and later, if there is no Open button, go
   to *System Settings → Privacy & Security* and click **Open Anyway**.
3. If macOS says the app **"is damaged and can't be opened"**, the download's quarantine flag is
   the cause, not real damage. Remove the flag:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Ekara.app
   ```

### Windows

SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.

### Linux

To run the AppImage, use `chmod +x Ekara_*.AppImage && ./Ekara_*.AppImage`. To install the
package, use `sudo apt install ./Ekara_*_amd64.deb`. The system needs WebKitGTK 4.1
(`libwebkit2gtk-4.1-0`), which the `.deb` declares as a dependency.

## First launch: the Python environment

Notebook kernels run in a real Python environment, so `%pip install` and `!pip install` work,
and they install into the same environment as the kernel.

- **First launch.** The app creates this environment with the bundled [uv](https://github.com/astral-sh/uv).
  uv downloads a standalone Python 3.12 if needed, then installs the bundled `ekara-core`
  wheel and its packages, at the versions pinned in `core/uv.lock` (bundled as
  `constraints.txt`). The welcome window shows the progress. This needs an internet
  connection and usually takes under a minute or two.
- **Later launches.** The app reuses the environment.
- **App updates.** When an update brings a different `ekara-core`, only that package is
  reinstalled. Packages you installed stay.
- **Repairs.** If the environment is broken, the error screen has **Rebuild Python
  environment**. You can also delete the `runtime` folder below; the app rebuilds it on the next
  launch.

| | macOS | Windows | Linux |
|---|---|---|---|
| Environment | `~/Library/Application Support/Ekara/runtime/venv` | `%LOCALAPPDATA%\Ekara\runtime\venv` | `~/.local/share/Ekara/runtime/venv` |
| Logs | `~/Library/Logs/Ekara` | `%LOCALAPPDATA%\Ekara\logs` | `~/.local/state/Ekara/logs` |
| Recent projects | `…/Ekara/recent.json` | same folder | same folder |

The `runtime` folder also holds uv's downloaded Python (`python/`) and package cache (`cache/`).

To use the environment from a terminal, run, for example,
`~/Library/Application\ Support/Ekara/runtime/venv/bin/python -m pip install polars`.

**Logs.** The log folder holds:

- `desktop.log`: the app;
- `runtime-setup.log`: the environment setup;
- `core-<project>-<id>.log`: one per project, the core and its kernels.

*Help → Show Logs* opens the folder. Tokens are never written to the logs.

## Using the app

- **Welcome window.** Use **Open folder…** to open a project, a **recent project** (Enter opens
  the selected one, Delete removes it from the list), or **New project…**, which creates a
  folder.
- **Project windows.** Each project opens in its own window. Opening a project that is already
  open brings its window to the front. A folder dropped on the Dock icon (macOS) or passed on
  the command line (`ekara-desktop ~/my-analysis`) opens too.
- **Closing.** Closing a window stops that project's core and its kernels. Quitting stops all
  of them. If the app itself is killed, each core notices that its stdin has closed and shuts
  down cleanly, so no process is left behind.
- **Crashes.** If a core crashes, the window shows an error screen with the log path, the end
  of the log, **Restart**, **Rebuild Python environment** and **Show log**.

**Menus and shortcuts.** They are chosen so they do not take keys from the notebook (⌘K, ⌘S,
⌘/Ctrl+Enter, Shift+Enter and the editor's keys):

| Menu item | macOS | Linux / Windows |
|---|---|---|
| About Ekara | Ekara menu | Help menu |
| Settings… (opens the UI's settings) | ⌘, | Ctrl+, |
| New Project… | ⇧⌘N | Ctrl+Shift+N |
| Open Project… | ⌘O | Ctrl+O |
| Open Recent | File menu | File menu |
| Close Window | ⌘W | Ctrl+W |
| Quit | ⌘Q | Ctrl+Q |

On macOS, the Edit menu has Cut, Copy, Paste and Select All. It has no Undo or Redo items:
⌘Z and ⇧⌘Z go straight to the notebook editor's own undo history.

## Build locally

You need:

- [Rust](https://rustup.rs) (stable);
- Node 22;
- [uv](https://docs.astral.sh/uv/);
- the [Tauri system dependencies](https://tauri.app/start/prerequisites/): Xcode Command Line
  Tools on macOS; WebView2 and the MSVC build tools on Windows;
  `libwebkit2gtk-4.1-dev librsvg2-dev patchelf libxdo-dev libayatana-appindicator3-dev` on
  Debian or Ubuntu.

```sh
cd desktop
npm ci                      # the Tauri CLI
npm run build               # = node scripts/prepare-resources.mjs && tauri build
```

`prepare-resources` does the following:

- copies `uv` from your `PATH`, or from `EKARA_UV_BIN`, into `src-tauri/resources/bin/`;
- builds the `ekara-core` wheel from `../core` into `src-tauri/resources/wheels/`, next to a
  `constraints.txt` exported from `core/uv.lock`;
- copies the licence texts.

The installers end up in `src-tauri/target/release/bundle/`. To build some formats only, run
`npx tauri build --bundles dmg` (or `app`, `msi`, `appimage`, `deb`). If you use `cargo` directly,
`cargo tauri build` does the same as `npx tauri build`, once you have run
`cargo install tauri-cli --version '^2'`.

**Development.** You can skip the managed environment and use the repo's own venv. The web UI
then comes from the wheel built into `core/`; rebuild it with `npm run build` in `app/`.

```sh
uv sync --project core
cd desktop/src-tauri
EKARA_DESKTOP_PYTHON=../../core/.venv/bin/python cargo run
```

| Variable | Effect |
|---|---|
| `EKARA_DESKTOP_PYTHON` | Use this interpreter (it must have `ekara-core`) instead of the managed environment. |
| `EKARA_DESKTOP_UV`, `EKARA_DESKTOP_WHEEL` | Use this uv and wheel (a file or a folder) instead of the bundled ones. |
| `EKARA_DESKTOP_DATA_DIR`, `EKARA_DESKTOP_LOG_DIR` | Move the data folder (runtime, recent list) and the logs. |

**Tests.**

- `cargo test` in `src-tauri/` runs the unit tests: port, token and ready-line handling, the
  runtime plan, recent projects, and a fake core started, stopped and crashed.
- `desktop/scripts/smoke_test.py` drives the real app on Linux under Xvfb. It runs first-run
  setup, opens a project from the welcome window, runs cells on the managed kernel, opens
  Settings from the menu, recovers from a crash, quits, and checks that no processes are left.
  See its docstring for how to run it.

## How it works

The app starts the core like this, once per project:

```
<runtime>/venv/bin/python -m ekara_core.cli serve --project DIR \
    --port 0 --no-browser --ready --exit-on-stdin-close
```

- **`--port 0`.** The OS picks a free port, and the core binds `127.0.0.1` only.
- **The token.** It is fresh and random for each start (32 bytes) and goes in the environment
  (`EKARA_TOKEN`), not on the command line.
- **`--ready`.** The core prints `EKARA_READY {"port": …, "url": …, "pid": …}` once it accepts
  connections. The app checks that the line points at `127.0.0.1` on that port, then loads
  `http://127.0.0.1:<port>/?token=…` in the window.
- **`--exit-on-stdin-close`.** Closing the core's stdin makes it shut down cleanly, kernels
  included. The app does this on window close and on quit. The OS does it if the app dies.
  After 10 s the app sends SIGTERM, then kills the core.
- **Kernels.** They start from the environment's own `python3` kernelspec (`JUPYTER_PATH`), not
  from one that a user-wide Jupyter may have registered under the same name.
- **The window.** It only ever shows the app's own pages and its core. Other links open in the
  browser, and downloads go to the Downloads folder. The core's page has no access to the
  app's IPC.

Source map:

- `src-tauri/src/core.rs`: the core process;
- `runtime.rs`: the managed environment;
- `lib.rs`: windows, menus and commands;
- `menu.rs`, `recent.rs`, `paths.rs`, `logging.rs`;
- `ui/`: the welcome, start-up and error pages.

## Licences

The app is Apache-2.0. It bundles the uv binary (MIT OR Apache-2.0); the licence texts are in
`licenses/` and in the app's resources. Rust crates are checked by
`scripts/check_cargo_licenses.py`, with the same no-GPL/AGPL rule as the Python check. See
[licenses/README.md](licenses/README.md).
