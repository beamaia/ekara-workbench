# Ekara

Ekara is an open-source, local-first notebook and AI-agent workspace for data and ML work. Notebooks are plain percent-format `.py` files, executed on a Jupyter kernel with DuckDB built in. The agent proposes cells, runs only what you accept, and cites the run behind every number it states; every file a cell writes is listed, and token use and cost are shown.
The core engine and server live in `core/` as the `ekara-core` package (Apache-2.0); the web UI source is in `app/`.

See [docs/v1/release-notes.md](docs/v1/release-notes.md) for what is in v1.0.0, how it was tested, and known issues.

## Quick start

### Desktop app (macOS, Windows, Linux)

Download the installer for your system:

- from the project's GitHub **Releases** (tagged versions), or
- from **GitHub Actions**: *Actions → Desktop →* a run *→ Artifacts*.

The files are `ekara-macos-arm64` (Apple Silicon), `ekara-macos-x64`, `ekara-windows-x64`
(`.msi`) and `ekara-linux-x64` (`.AppImage`, `.deb`).

- **Projects.** Open the app, then open a folder or create a new project. Each project gets
  its own window.
- **First launch.** The app sets up its own Python environment, which needs an internet
  connection once. Notebook kernels run in that environment, so `%pip install` works.
- **macOS, unsigned builds.** The first time, right-click **Ekara → Open**. If macOS says the
  app is damaged, run `xattr -dr com.apple.quarantine /Applications/Ekara.app`.

To build it yourself, run `cd desktop && npm ci && npm run build` (needs Rust, Node and uv).
[desktop/README.md](desktop/README.md) covers the details: downloads, first run, where files
live, shortcuts and building.

### From source: `ekara serve` (developer and server mode)

This runs the same app as a page on localhost, in your browser.

**Prerequisites:** Python 3.11 or later, and [uv](https://docs.astral.sh/uv/) (`curl -LsSf https://astral.sh/uv/install.sh | sh`, or `brew install uv`). Node is not needed: the built web UI is committed.

```sh
git clone https://github.com/beamaia/ekara-workbench
cd ekara-workbench
uv run --project core ekara serve --project ~/my-analysis
```

- The first `uv run` creates `core/.venv` and installs the dependencies.
- `--project` takes a new or an existing folder. A folder that does not exist yet is created ("Created project folder …"); an existing folder with notebooks or data is opened as is.
- The server prints a URL (`http://127.0.0.1:8765/?token=…`) and opens it in your browser. Use `--no-browser` to skip that and Ctrl-C to stop. Without `--port` it uses 8765, or any free port if 8765 is taken; with `--port N` it uses N, or stops with "port N is in use" if another program holds it. Restarting on the same port right after stopping works.
- No API key is needed to try it: the default model is the built-in `mock` agent. Add a key for Anthropic, OpenAI, OpenRouter, DeepSeek or Gemini in Settings, or point it at a local Ollama.

Everything Ekara records for a project (runs, outputs, file activity, usage, agent turns) lives in `.ekara/` inside the project folder. API keys are stored outside it.

## Install as a package

From a checkout of this repository, with Python 3.11 or later:

```sh
pip install -e core/
ekara serve --project ~/my-analysis
```

## Command line

```sh
ekara serve --project DIR       # the app (see Quick start)
ekara run analysis.py           # run a notebook headless
```

`ekara serve` also has flags for programs that embed it, which the desktop app uses:

- `--ready` prints `EKARA_READY {"port": …, "url": …, "pid": …}` once the server accepts connections;
- `--exit-on-stdin-close` shuts it down cleanly, kernels included, when its stdin closes;
- `--port 0` picks any free port.

The token can come from `$EKARA_TOKEN`, so it stays off the command line.

Runs every code cell in order and prints one status line per cell as it finishes. It stops at the first failing cell and prints the error to stderr. Use `--continue-on-error` to keep going, and `--timeout SECONDS` to interrupt any cell that runs longer. Outputs and a run log are kept in `.ekara/` next to the notebook. Cells without an id get one, written back to the file. The exit code is 0 if every cell succeeded, 1 if one failed, and 2 for a usage or file error.

```sh
ekara convert analysis.py analysis.ipynb
ekara convert analysis.ipynb analysis.py
```

Converts between percent-format `.py` and Jupyter `.ipynb`, chosen by file suffix. Exporting to `.ipynb` includes the outputs of cells whose code and inputs are unchanged since they last ran. Importing from `.ipynb` keeps its outputs in `.ekara/` next to the new `.py` file.

The notebook format (cell headers, ids, Markdown and SQL cells) is specified in [docs/spec/notebook-format.md](docs/spec/notebook-format.md).

## Development

Run the tests from the repo root with `uv run --project core pytest`.
Lint with `uv run --project core ruff check`, and check dependency licenses with `uv run --project core python scripts/check_licenses.py` (and `scripts/check_cargo_licenses.py` for the desktop app's Rust crates).

The desktop app is in `desktop/`: Tauri 2, see [desktop/README.md](desktop/README.md). Its builds run in `.github/workflows/desktop.yml` on tags `v*` and on demand.

## Project docs

- Requirements: `docs/spec/ekara-requirements.html`
- Roadmap: `docs/superpowers/plans/2026-11-30-ekara-roadmap.md`
- Designs, one per feature area: `docs/design/` (start at `00-architecture.md`)
- Issues, one per requirement: `docs/issues/README.md`. Regenerate with `python3 scripts/issues/generate.py`; import to GitHub with `python3 scripts/issues/import_github.py --repo OWNER/NAME --apply`.
