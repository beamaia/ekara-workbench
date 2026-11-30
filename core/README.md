# ekara-core

The headless engine of Ekara, an open-source notebook tool for Python.

- Notebooks are plain percent-format `.py` files (`# %%` cells), with Python, Markdown and SQL cells. The format is specified in `docs/spec/notebook-format.md` in the Ekara repository.
- Cells run on a Jupyter kernel. SQL cells run on DuckDB and can query pandas DataFrames by name.
- The engine tracks which cells are stale, caches outputs by input hash and keeps an append-only run log in `.ekara/` next to the notebook.

## Command line

```sh
ekara run analysis.py                  # run every code cell, stop at the first error
ekara run analysis.py --continue-on-error --timeout 60
ekara convert analysis.py analysis.ipynb   # export, with the outputs of the last run
ekara convert analysis.ipynb analysis.py   # import, keeping the .ipynb outputs
```

Licensed under the Apache License 2.0.
