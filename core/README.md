# ekara-core

The headless engine of Ekara, an open-source notebook tool for Python.

- Notebooks are plain percent-format `.py` files (`# %%` cells), with Python, Markdown and SQL cells. The format is specified in `docs/spec/notebook-format.md` in the Ekara repository.
- Cells run on a Jupyter kernel. SQL cells run on DuckDB and can query pandas DataFrames by name.
- The engine tracks which cells are stale, caches outputs by input hash and keeps an append-only run log in `.ekara/` next to the notebook.

## Quick start

Prerequisites: Python 3.11 or later and [uv](https://docs.astral.sh/uv/).

```sh
git clone -b v1-app https://github.com/beamaia/ekara-workbench
cd ekara-workbench
uv run --project core ekara serve --project ~/my-analysis   # a new or an existing folder
```

A missing project folder is created. The server prints and opens `http://127.0.0.1:8765/?token=…`; `--no-browser`, `--port N` and `--token T` change that.

## Charts and figures

- `ekara.chart(df, mark="bar", x=…, y=…, color=…, text=…)` returns a Vega-Lite chart with inline data. Bars of unordered categories (regions, products) are sorted by value. Categories that already have an order keep the data order: dates and periods (`2026-01`, `2026-Q1`), month and weekday names, numbers in strings, ordered Categoricals, and columns already sorted. Pass `sort=None` to always keep the data order, or any Vega-Lite sort (`"-y"`, `"x"`, a list) to force one.
- `.ipynb` files can be opened and run but are read-only: Ekara never rewrites them, so their saved outputs and metadata stay intact. Import one as a `.py` to edit it.
- matplotlib gets a theme-neutral "ekara" style in every kernel: transparent backgrounds, mid-grey text, ticks and spines that read on light and dark, no top or right spine, a light y grid and the app's chart palette. It is applied only when you have not configured matplotlib yourself (no `MATPLOTLIBRC` environment variable and no `matplotlibrc` of your own, in the working folder or in `~/.config/matplotlib/`). To opt out, set `EKARA_MPL_STYLE=off` before `ekara serve`, or run `matplotlib.rcdefaults()` (or `plt.style.use(...)`) in a cell.

## Command line

```sh
ekara serve --project DIR              # the app
ekara run analysis.py                  # run every code cell, stop at the first error
ekara run analysis.py --continue-on-error --timeout 60
ekara convert analysis.py analysis.ipynb   # export, with the outputs of the last run
ekara convert analysis.ipynb analysis.py   # import, keeping the .ipynb outputs
```

Licensed under the Apache License 2.0.
