# Ekara

Ekara is an open-source, local-first notebook and AI-agent workspace for data and ML work. Notebooks are plain percent-format `.py` files, executed on a Jupyter kernel with DuckDB built in. The agent proposes cells, runs only what you accept, and cites the run behind every number it states; every file a cell writes is listed, and token use and cost are shown.
The core engine and server live in `core/` as the `ekara-core` package (Apache-2.0); the web UI source is in `app/`.

See [docs/v1/release-notes.md](docs/v1/release-notes.md) for what is in v1.0.0, how it was tested, and known issues.

## Quick start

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

Runs every code cell in order and prints one status line per cell as it finishes. It stops at the first failing cell and prints the error to stderr. Use `--continue-on-error` to keep going, and `--timeout SECONDS` to interrupt any cell that runs longer. Outputs and a run log are kept in `.ekara/` next to the notebook. Cells without an id get one, written back to the file. The exit code is 0 if every cell succeeded, 1 if one failed, and 2 for a usage or file error.

```sh
ekara convert analysis.py analysis.ipynb
ekara convert analysis.ipynb analysis.py
```

Converts between percent-format `.py` and Jupyter `.ipynb`, chosen by file suffix. Exporting to `.ipynb` includes the outputs of cells whose code and inputs are unchanged since they last ran. Importing from `.ipynb` keeps its outputs in `.ekara/` next to the new `.py` file.

The notebook format (cell headers, ids, Markdown and SQL cells) is specified in [docs/spec/notebook-format.md](docs/spec/notebook-format.md).

## Development

Run the tests from the repo root with `uv run --project core pytest`.
Lint with `uv run --project core ruff check`, and check dependency licenses with `uv run --project core python scripts/check_licenses.py`.

## Project docs

- Requirements: `docs/spec/ekara-requirements.html`
- Roadmap: `docs/superpowers/plans/2026-11-30-ekara-roadmap.md`
- Designs, one per feature area: `docs/design/` (start at `00-architecture.md`)
- Issues, one per requirement: `docs/issues/README.md`. Regenerate with `python3 scripts/issues/generate.py`; import to GitHub with `python3 scripts/issues/import_github.py --repo OWNER/NAME --apply`.
