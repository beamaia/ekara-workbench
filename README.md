# Ekara

Ekara is an open-source notebook engine for Python. Notebooks are plain percent-format `.py` files, executed on a Jupyter kernel with DuckDB built in.
The core engine lives in `core/` as the `ekara-core` package (Apache-2.0).

Run the tests from the repo root with `uv run --project core pytest`.
Lint with `uv run --project core ruff check`, and check dependency licenses with `uv run --project core python scripts/check_licenses.py`.
