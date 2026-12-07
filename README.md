# Ekara

Ekara is an open-source notebook engine for Python. Notebooks are plain percent-format `.py` files, executed on a Jupyter kernel with DuckDB built in.
The core engine lives in `core/` as the `ekara-core` package (Apache-2.0).

## Install

From a checkout of this repository, with Python 3.11 or later:

```sh
pip install -e core/
```

## Usage

```sh
ekara run analysis.py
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
