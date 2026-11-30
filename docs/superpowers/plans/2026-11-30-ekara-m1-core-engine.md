# Ekara M1: Core Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A headless, pip-installable Python engine that reads and writes Ekara notebooks, runs Python and SQL cells on a Jupyter kernel, tracks which cells are stale, caches outputs and logs every run. It also provides `ekara run` and `ekara convert` on the command line.

**Architecture:** `ekara-core` is a library made of small modules: the notebook model and percent format, ipynb conversion, the cell dependency graph, SQL translation, the kernel session, the output store and run log, a runner that ties these together, and a CLI. There is no UI. The M2 desktop app will call this same API over JSON-RPC.

**Tech Stack:** Python ≥ 3.11, uv, pytest, ruff, jupyter_client ≥ 8, ipykernel ≥ 6.29, nbformat ≥ 5.10, duckdb ≥ 1.1, pandas ≥ 2.2, pip-licenses (dev).

**Spec:** `docs/spec/ekara-requirements.html`. Roadmap: `docs/superpowers/plans/2026-11-30-ekara-roadmap.md`. M1 covers NB-01–09, NB-11, NF-01, NF-04, NF-05.

## Global Constraints

- License is Apache-2.0. CI fails on any GPL or AGPL dependency (NF-01); LGPL is allowed.
- `ekara-core` installs with pip and imports no desktop or UI package (NF-04).
- No network calls and no telemetry anywhere in the core (NF-02, NF-03).
- Notebooks are percent-format `.py` files. A line beginning with `# %%` always starts a cell. The format is documented in `docs/spec/notebook-format.md`, version `0.1`, and any change to it needs an RFC (NF-05).
- CI runs on Ubuntu and macOS (APP-05).
- Text files are written with UTF-8 and LF line endings.
- New cell ids match `c[0-9a-f]{6}`. Any id matching `^[A-Za-z0-9_-]{1,64}$` is accepted on read.

## Review Focus

1. **Notebooks written by VS Code or Jupytext** have no ids, use `# %% Title` and `[md]`. They must open without losing anything, and ids are assigned once and then stay. Tested in Task 2.
2. **A kernel that dies mid-cell** (OOM, segfault, `os._exit`) must return status `died` within seconds, never hang. Tested in Task 6.
3. **Runaway output** (`print` in a loop) must be capped, not fill memory or disk. Tested in Task 6.
4. **A run log cut off by a crash mid-write** must still load, skipping the broken line. Tested in Task 7.
5. **A notebook changed on disk while open** (external editor, `git checkout`) must reload without errors: deleted cells drop out of the states and new cells show as never run. Tested in Task 8.

---

### Task 1: Repository scaffold, CI and license check

**Files:**
- Create: `LICENSE` (Apache-2.0 full text), `README.md`, `.gitignore`
- Create: `core/pyproject.toml`, `core/src/ekara_core/__init__.py`
- Create: `scripts/__init__.py`, `scripts/check_licenses.py`, `scripts/tests/__init__.py`, `scripts/tests/test_check_licenses.py`
- Create: `core/tests/__init__.py`, `core/tests/notebook/__init__.py` (so tests can import each other's fixtures, e.g. `tests.notebook.test_percent`)
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Produces: package `ekara_core` (`__version__ = "0.1.0.dev0"`); console script `ekara = "ekara_core.cli:main"` (implemented in Task 9); pytest marker `kernel` for tests that start a real kernel.
- Produces: `scripts/check_licenses.py: find_violations(packages: list[dict[str, str]]) -> list[str]`

- [ ] **Step 1: `git init`, then create `core/pyproject.toml`** with hatchling build, `requires-python = ">=3.11"`, the runtime deps listed under Tech Stack, dev group `pytest`, `ruff`, `pip-licenses`, the console script above, and `[tool.pytest.ini_options] markers = ["kernel: starts a real Jupyter kernel"]`.

- [ ] **Step 2: Write the failing test** `scripts/tests/test_check_licenses.py`

```python
from scripts.check_licenses import find_violations

def test_flags_gpl_and_agpl_but_not_lgpl_or_unknown():
    pkgs = [
        {"Name": "a", "Version": "1", "License": "GPL-3.0"},
        {"Name": "b", "Version": "2", "License": "GNU Affero General Public License v3"},
        {"Name": "c", "Version": "1", "License": "MIT"},
        {"Name": "d", "Version": "1", "License": "LGPL-2.1"},
        {"Name": "e", "Version": "1", "License": "GNU Lesser General Public License v3"},
        {"Name": "f", "Version": "1", "License": "UNKNOWN"},
    ]
    assert find_violations(pkgs) == ["a 1: GPL-3.0", "b 2: GNU Affero General Public License v3"]
```

- [ ] **Step 3: Run it** from the repo root: `uv run --project core pytest scripts/tests -v`. Expected: FAIL, `ModuleNotFoundError` or `ImportError`.

- [ ] **Step 4: Implement `find_violations` and `main() -> int`** in `scripts/check_licenses.py`. Match with `re.search(r"\bA?GPL|GNU (Affero )?General Public", license)`. `main` runs `pip-licenses --format=json --from=mixed`, prints each violation and returns 1 if there are any.

- [ ] **Step 5: Run it.** Expected: PASS.

- [ ] **Step 6: Write `.github/workflows/ci.yml`.** Matrix of `ubuntu-latest` and `macos-latest`. Steps, from the repo root: `uv sync --project core`, `uv run --project core ruff check`, `uv run --project core pytest core/tests scripts/tests`, `uv run --project core python scripts/check_licenses.py`.

- [ ] **Step 7: Commit.** `git add -A && git commit -m "chore: scaffold ekara-core, CI and license check"`

---

### Task 2: Notebook model and percent format

**Files:**
- Create: `core/src/ekara_core/notebook/__init__.py`, `model.py`, `percent.py`
- Create: `docs/spec/notebook-format.md`
- Test: `core/tests/notebook/test_percent.py`

**Interfaces:**
- Produces (`notebook/model.py`):
  - `CellKind = Literal["python", "markdown", "sql"]`
  - `@dataclass class Cell: id: str; kind: CellKind; source: str; meta: dict[str, str] = field(default_factory=dict)`
  - `@dataclass class Notebook: cells: list[Cell]; preamble: str = ""` with `cell(cell_id) -> Cell` and `index(cell_id) -> int` (both raise `KeyError` for an unknown id)
  - `new_cell_id(existing: set[str]) -> str` (returns `c` + 6 random hex characters, not in `existing`)
  - `class FormatError(ValueError)` (the message includes the 1-based line number)
- Produces (`notebook/percent.py`): `parse_percent(text: str) -> Notebook`, `serialize_percent(nb: Notebook) -> str`

**Format rules (also written into `notebook-format.md`, version 0.1):**
- Header line: `# %%`, then an optional `[kind]`, then `shlex` tokens. `key=value` tokens go into `meta`. Any other tokens are joined with spaces into `meta["title"]`. `id` is pulled out of `meta` into `Cell.id`.
- `[markdown]` and `[md]` mean markdown, `[sql]` means SQL, and no bracket means Python. Any other kind raises `FormatError`.
- Markdown and SQL bodies are written as comments (`# text`, with `#` alone for an empty line) so the file stays valid Python. Parsing strips `"# "` or `"#"`.
- `source` has no trailing blank lines. Text before the first header is the `preamble`, with trailing newlines stripped.
- Serializing writes: the preamble plus `\n\n` (if there is a preamble), then each cell as its header line plus body plus `\n`, with cells joined by `\n`. The header is written in the order `id`, then the other meta keys in insertion order. `title` is quoted with `shlex.quote`.
- CRLF is normalized to LF on parse.

- [ ] **Step 1: Write the failing tests**

```python
import re
import pytest
from ekara_core.notebook.percent import parse_percent, serialize_percent
from ekara_core.notebook.model import FormatError

CANONICAL = '''"""Churn analysis."""

# %% id=c1a2b3c author=user
import pandas as pd
orders = pd.read_parquet("orders.parquet")

# %% [markdown] id=c4d5e6f
# # Churn
#
# Rate is $r = c / n$.

# %% [sql] id=c7a8b9c as=monthly
# SELECT month, count(*) AS n FROM orders GROUP BY month
'''

def test_round_trip_is_byte_identical():
    assert serialize_percent(parse_percent(CANONICAL)) == CANONICAL

def test_parses_kinds_ids_meta_and_bodies():
    nb = parse_percent(CANONICAL)
    assert nb.preamble == '"""Churn analysis."""'
    assert [c.kind for c in nb.cells] == ["python", "markdown", "sql"]
    assert [c.id for c in nb.cells] == ["c1a2b3c", "c4d5e6f", "c7a8b9c"]
    assert nb.cells[0].meta == {"author": "user"}
    assert nb.cells[0].source == 'import pandas as pd\norders = pd.read_parquet("orders.parquet")'
    assert nb.cells[1].source == "# Churn\n\nRate is $r = c / n$."
    assert nb.cells[2].source == "SELECT month, count(*) AS n FROM orders GROUP BY month"
    assert nb.cells[2].meta == {"as": "monthly"}

def test_vscode_file_gets_stable_ids_and_keeps_titles():
    nb = parse_percent("# %% Load data\nx = 1\n\n# %% [md]\n# hi\n")
    assert all(re.fullmatch(r"c[0-9a-f]{6}", c.id) for c in nb.cells)
    assert len({c.id for c in nb.cells}) == 2
    assert nb.cells[0].meta["title"] == "Load data"
    assert nb.cells[1].kind == "markdown"
    again = parse_percent(serialize_percent(nb))
    assert [c.id for c in again.cells] == [c.id for c in nb.cells]
    assert again.cells[0].meta["title"] == "Load data"

def test_crlf_is_normalized():
    assert parse_percent("# %% id=c000001\r\nx = 1\r\n").cells[0].source == "x = 1"

def test_unknown_kind_reports_line():
    with pytest.raises(FormatError, match="line 3"):
        parse_percent("# %% id=a\nx = 1\n# %% [raw] id=b\n")

def test_lookup_by_id():
    nb = parse_percent(CANONICAL)
    assert nb.index("c4d5e6f") == 1 and nb.cell("c7a8b9c").kind == "sql"
    with pytest.raises(KeyError):
        nb.cell("nope")
```

- [ ] **Step 2: Run them.** `uv run pytest tests/notebook/test_percent.py -v`. Expected: FAIL (import error).
- [ ] **Step 3: Implement `model.py` and `percent.py`** following the rules above. Write `docs/spec/notebook-format.md` with the same rules, the CANONICAL example, and the note "version 0.1; changes require an RFC".
- [ ] **Step 4: Run them.** Expected: all PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): notebook model and percent format v0.1"`

---

### Task 3: `.ipynb` import and export, and file I/O

**Files:**
- Create: `core/src/ekara_core/notebook/ipynb.py`, `core/src/ekara_core/notebook/io.py`
- Test: `core/tests/notebook/test_ipynb.py`

**Interfaces:**
- Consumes: `Notebook`, `Cell`, `new_cell_id`, `parse_percent`, `serialize_percent` (Task 2)
- Produces:
  - `notebook_to_ipynb(nb: Notebook, outputs: Mapping[str, list[dict]] | None = None) -> nbformat.NotebookNode` (nbformat 4.5, cell ids kept)
  - `ipynb_to_notebook(node: nbformat.NotebookNode) -> tuple[Notebook, dict[str, list[dict]]]` (returns outputs keyed by cell id)
  - `load_notebook(path: Path) -> Notebook` and `save_notebook(nb: Notebook, path: Path) -> None`, which pick the format from the suffix (`.py` or `.ipynb`) and raise `FormatError` for any other suffix

**Mapping:** an SQL cell becomes a code cell with `metadata.ekara.kind = "sql"` and the raw SQL as its source. The other `Cell.meta` keys go to `metadata.ekara.meta`. A raw ipynb cell becomes a markdown cell with `meta["ipynb_kind"] = "raw"` and is exported back as raw. An ipynb id that doesn't match `^[A-Za-z0-9_-]{1,64}$` is replaced with `new_cell_id`. The notebook `preamble` goes to `metadata.ekara.preamble`.

- [ ] **Step 1: Write the failing tests**

```python
from ekara_core.notebook.percent import parse_percent
from ekara_core.notebook.ipynb import notebook_to_ipynb, ipynb_to_notebook
from tests.notebook.test_percent import CANONICAL
import nbformat

def test_py_ipynb_py_preserves_cells():
    nb = parse_percent(CANONICAL)
    back, _ = ipynb_to_notebook(notebook_to_ipynb(nb))
    assert back == nb

def test_outputs_and_sql_metadata_survive():
    nb = parse_percent(CANONICAL)
    out = {"c1a2b3c": [{"output_type": "stream", "name": "stdout", "text": "hi\n"}]}
    node = notebook_to_ipynb(nb, out)
    nbformat.validate(node)
    assert node.cells[2].cell_type == "code"
    assert node.cells[2].metadata["ekara"]["kind"] == "sql"
    _, outputs = ipynb_to_notebook(node)
    assert outputs["c1a2b3c"][0]["text"] == "hi\n"

def test_raw_cells_round_trip_as_raw():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_raw_cell("x", id="r1")])
    nb, _ = ipynb_to_notebook(node)
    assert nb.cells[0].kind == "markdown" and nb.cells[0].meta["ipynb_kind"] == "raw"
    assert notebook_to_ipynb(nb).cells[0].cell_type == "raw"
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** using `nbformat.v4.new_*_cell` and `nbformat.from_dict` for outputs.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): ipynb import/export and notebook file I/O"`

---

### Task 4: Cell dependency graph and input hashes

**Files:**
- Create: `core/src/ekara_core/graph.py`
- Test: `core/tests/test_graph.py`

**Interfaces:**
- Consumes: `Notebook`, `Cell`; `sql_result_name` from Task 5. Implement Task 5 first, or temporarily inline `meta.get("as") or "df_" + id.replace("-", "_")`.
- Produces:
  - `defined_names(cell: Cell) -> set[str]`: module-level bindings of a Python cell (assignment targets, `for` and `with` targets, imports, `def` and `class` names, including inside top-level `if`/`for`/`while`/`try`/`with` blocks but not function or class bodies). An SQL cell defines `{sql_result_name(cell)}`. Markdown cells and cells with syntax errors define `set()`.
  - `used_names(cell: Cell, known: set[str]) -> set[str]`: for Python, every `ast.Name` in Load context, intersected with `known`. For SQL, identifiers matched by `\b[A-Za-z_]\w*\b`, intersected with `known`. Syntax error or markdown gives `set()`.
  - `@dataclass(frozen=True) class CellGraph: upstream_direct: dict[str, frozenset[str]]` with `upstream(cell_id) -> set[str]` and `downstream(cell_id) -> set[str]` (both transitive)
  - `build_graph(nb: Notebook) -> CellGraph`: each used name links to the **latest earlier** cell that defines it
  - `code_hash(cell: Cell) -> str`: sha256 hex of `kind + "\0" + source`
  - `input_hashes(nb: Notebook, graph: CellGraph) -> dict[str, str]`: `sha256(code_hash(c) + "".join(h[u] for u in sorted(upstream_direct[c])))`, computed in notebook order

- [ ] **Step 1: Write the failing tests**

```python
from ekara_core.notebook.model import Cell, Notebook
from ekara_core.graph import build_graph, input_hashes, defined_names

def nb_of(*specs):
    return Notebook([Cell(i, k, s) for i, (k, s) in zip("abcdefg", specs)])

def test_edges_follow_names():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "y = x + 1"), ("python", "z = 5"), ("python", "print(y, z)")))
    assert g.upstream_direct["b"] == {"a"}
    assert g.upstream_direct["d"] == {"b", "c"}
    assert g.downstream("a") == {"b", "d"}
    assert g.upstream("d") == {"a", "b", "c"}

def test_latest_definition_wins():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "x = 2"), ("python", "print(x)")))
    assert g.upstream_direct["c"] == {"b"}

def test_sql_cells_link_both_ways():
    nb = nb_of(("python", "orders = load()"), ("sql", "SELECT * FROM orders"), ("python", "print(df_b)"))
    g = build_graph(nb)
    assert g.upstream_direct["b"] == {"a"} and g.upstream_direct["c"] == {"b"}

def test_function_body_locals_are_not_definitions():
    assert defined_names(Cell("a", "python", "def f():\n    tmp = 1\n    return tmp")) == {"f"}

def test_syntax_error_cell_has_no_edges():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "y = (x +")))
    assert g.upstream_direct["b"] == frozenset()

def test_edit_changes_hash_downstream_only():
    nb = nb_of(("python", "x = 1"), ("python", "y = x"), ("python", "z = 3"))
    before = input_hashes(nb, build_graph(nb))
    nb.cells[0].source = "x = 2"
    after = input_hashes(nb, build_graph(nb))
    assert before["a"] != after["a"] and before["b"] != after["b"] and before["c"] == after["c"]
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `graph.py`.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): cell dependency graph and input hashes"`

---

### Task 5: SQL cells

**Files:**
- Create: `core/src/ekara_core/sql.py`
- Test: `core/tests/test_sql.py`

**Interfaces:**
- Produces:
  - `sql_result_name(cell: Cell) -> str`: `meta["as"]` if set, else `"df_" + cell.id.replace("-", "_")`. Raises `FormatError` if the result is not `str.isidentifier()` or is a keyword.
  - `sql_to_python(cell: Cell) -> str`: Python code that runs the SQL with `duckdb.sql(<repr(source)>).df()`, assigns the result to `sql_result_name(cell)`, and ends with that name as an expression so the kernel displays it. Import duckdb as `__ekara_duckdb` so the user's namespace isn't polluted.

- [ ] **Step 1: Write the failing tests**

```python
import pandas as pd, pytest
from ekara_core.notebook.model import Cell, FormatError
from ekara_core.sql import sql_to_python, sql_result_name

def run(cell, ns):
    exec(sql_to_python(cell), ns)
    return ns

def test_queries_dataframe_in_namespace():
    ns = run(Cell("s", "sql", "SELECT m, count(*) AS n FROM orders GROUP BY m ORDER BY m"),
             {"orders": pd.DataFrame({"m": [1, 1, 2]})})
    assert ns["df_s"].to_dict("list") == {"m": [1, 2], "n": [2, 1]}

def test_quotes_survive():
    ns = run(Cell("q", "sql", "SELECT '\"\"\"' AS a, '''' AS b"), {})
    assert ns["df_q"].iloc[0].tolist() == ['"""', "'"]

def test_result_name_override_and_validation():
    assert sql_result_name(Cell("x-1", "sql", "", {"as": "monthly"})) == "monthly"
    assert sql_result_name(Cell("x-1", "sql", "")) == "df_x_1"
    with pytest.raises(FormatError):
        sql_result_name(Cell("x", "sql", "", {"as": "class"}))
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `sql.py`.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): SQL cells on DuckDB"`

---

### Task 6: Kernel session

**Files:**
- Create: `core/src/ekara_core/kernel.py`
- Test: `core/tests/test_kernel.py` (every test marked `@pytest.mark.kernel`)

**Interfaces:**
- Produces:
  - `@dataclass class ErrorInfo: ename: str; evalue: str; traceback: list[str]`
  - `@dataclass class ExecResult: status: Literal["ok", "error", "interrupted", "died"]; outputs: list[dict]; duration_s: float; error: ErrorInfo | None = None`. `outputs` are nbformat v4 output dicts.
  - `class KernelSession(kernel_name: str = "python3", cwd: Path | None = None, max_output_bytes: int = 1_000_000)` with `session_id: str` (a new uuid4 hex on every `start` and `restart`), `start()`, `execute(code: str, timeout: float | None = None) -> ExecResult`, `interrupt()`, `restart()`, `shutdown()` and `is_alive() -> bool`. It is also a context manager (start on enter, shutdown on exit).

**Behavior:**
- Use `jupyter_client.KernelManager` and a blocking client. Convert iopub messages with `nbformat.v4.output_from_msg`.
- Poll iopub in 0.2 s slices and check `km.is_alive()` each time. A dead kernel returns `died`.
- A `KeyboardInterrupt` error maps to `interrupted`. When `timeout` is reached, call `interrupt()` and return `interrupted`.
- Once stream text reaches `max_output_bytes`, drop the rest and append one stream output: `"[ekara] output truncated after {max_output_bytes} bytes\n"`.
- `interrupt()` must be safe to call from another thread.

- [ ] **Step 1: Write the failing tests**

```python
import threading, pytest
from ekara_core.kernel import KernelSession
pytestmark = pytest.mark.kernel

@pytest.fixture
def k():
    with KernelSession() as s:
        yield s

def test_result_stream_and_state(k):
    assert k.execute("x = 41").status == "ok"
    r = k.execute("print('hi'); x + 1")
    assert r.outputs[0] == {"output_type": "stream", "name": "stdout", "text": "hi\n"}
    assert r.outputs[1]["data"]["text/plain"] == "42"

def test_error(k):
    r = k.execute("1/0")
    assert r.status == "error" and r.error.ename == "ZeroDivisionError"

def test_interrupt_from_other_thread_keeps_kernel(k):
    threading.Timer(0.5, k.interrupt).start()
    assert k.execute("import time\nwhile True: time.sleep(0.05)").status == "interrupted"
    assert k.execute("1").status == "ok"

def test_timeout_interrupts(k):
    assert k.execute("import time; time.sleep(5)", timeout=0.5).status == "interrupted"

def test_death_is_detected_and_restart_recovers(k):
    first = k.session_id
    assert k.execute("import os; os._exit(1)", timeout=20).status == "died"
    k.restart()
    assert k.session_id != first and k.execute("1").status == "ok"

def test_output_is_capped():
    with KernelSession(max_output_bytes=1000) as s:
        r = s.execute("for _ in range(100): print('x' * 100)")
    text = "".join(o["text"] for o in r.outputs if o["output_type"] == "stream")
    assert len(text.encode()) <= 1000 + 60
    assert r.outputs[-1]["text"] == "[ekara] output truncated after 1000 bytes\n"
```

- [ ] **Step 2: Run them.** `uv run pytest -m kernel tests/test_kernel.py -v`. Expected: FAIL.
- [ ] **Step 3: Implement `kernel.py`.**
- [ ] **Step 4: Run them.** Expected: PASS within 60 s total.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): kernel session with interrupt, death detection and output cap"`

---

### Task 7: Output store and run log

**Files:**
- Create: `core/src/ekara_core/store.py`
- Test: `core/tests/test_store.py`

**Interfaces:**
- Produces:
  - `class OutputStore(root: Path)` with `save(cell_id: str, input_hash: str, outputs: list[dict]) -> None`, `load(cell_id: str, input_hash: str) -> list[dict] | None` and `latest(cell_id: str) -> tuple[str, list[dict]] | None`. Outputs are stored as `root/<cell_id>/<input_hash>.json`, and `root/<cell_id>/latest` holds the latest hash. Write to a temp file and `os.replace` it into place.
  - `@dataclass class RunRecord: run_id: str; cell_id: str; session_id: str; author: str; code_hash: str; input_hash: str; started_at: str; duration_s: float; status: str; error_name: str | None = None`. `started_at` is ISO 8601 UTC with microseconds.
  - `class RunLog(path: Path)` with `append(rec: RunRecord) -> None` (one JSON line, flushed and fsynced), `records(cell_id: str | None = None) -> list[RunRecord]` and `last_for(cell_id: str, session_id: str | None = None) -> RunRecord | None`. Lines that fail to parse are skipped.

- [ ] **Step 1: Write the failing tests**

```python
from ekara_core.store import OutputStore, RunLog, RunRecord

def rec(cell, sess="s1", t="2026-01-01T00:00:00.000000+00:00"):
    return RunRecord("r-" + cell + t, cell, sess, "user", "ch", "ih", t, 0.1, "ok")

def test_output_store(tmp_path):
    s = OutputStore(tmp_path)
    s.save("a", "h1", [{"output_type": "stream", "name": "stdout", "text": "1\n"}])
    s.save("a", "h2", [])
    assert s.load("a", "h1")[0]["text"] == "1\n"
    assert s.load("a", "nope") is None
    assert s.latest("a") == ("h2", [])
    assert s.latest("zzz") is None

def test_run_log_filters_and_survives_torn_line(tmp_path):
    log = RunLog(tmp_path / "runlog.jsonl")
    log.append(rec("a", t="2026-01-01T00:00:00.000000+00:00"))
    log.append(rec("a", sess="s2", t="2026-01-01T00:00:01.000000+00:00"))
    log.append(rec("b"))
    with open(tmp_path / "runlog.jsonl", "a") as f:
        f.write('{"run_id": "torn')
    assert len(log.records()) == 3
    assert len(log.records("a")) == 2
    assert log.last_for("a").session_id == "s2"
    assert log.last_for("a", session_id="s1").session_id == "s1"
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `store.py`.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): output store and append-only run log"`

---

### Task 8: Notebook runner and cell states

**Files:**
- Create: `core/src/ekara_core/runner.py`
- Test: `core/tests/test_runner.py` (marked `kernel`)

**Interfaces:**
- Consumes: `load_notebook` (Task 3), `build_graph`, `input_hashes`, `code_hash` (Task 4), `sql_to_python` (Task 5), `KernelSession`, `ExecResult` (Task 6), `OutputStore`, `RunLog`, `RunRecord` (Task 7)
- Produces:
  - `CellState = Literal["never_run", "ok", "error", "stale"]`
  - `class NotebookRunner(path: Path, kernel: KernelSession, project_dir: Path | None = None)`. `project_dir` defaults to `path.parent`. The store lives at `project_dir/.ekara/outputs` and the log at `project_dir/.ekara/runlog.jsonl`.
  - Attribute `notebook: Notebook`; methods `reload() -> None`, `run_cell(cell_id: str) -> ExecResult`, `run_all(stop_on_error: bool = True) -> list[tuple[str, ExecResult]]`, `run_above(cell_id: str) -> list[tuple[str, ExecResult]]` (cells strictly before it), `run_below(cell_id: str) -> list[tuple[str, ExecResult]]` (the cell and everything after it), `cell_states() -> dict[str, CellState]`, `interrupt()`, `restart()`
  - The run methods skip markdown cells and leave them out of `cell_states()`.

**State rule for a code cell `c`:** take `rec = log.last_for(c, kernel.session_id)`.
- `never_run` if `rec` is `None`.
- `error` if `rec.status != "ok"` (this includes interrupted and died).
- `stale` if `rec.input_hash` differs from the current input hash, or any direct upstream's latest record started after `rec.started_at`, or any upstream cell is not `ok`.
- `ok` otherwise.

Every run appends a `RunRecord` (`author = cell.meta.get("author", "user")`) and saves its outputs under the cell's current input hash.

- [ ] **Step 1: Write the failing tests**

```python
import pytest
from ekara_core.kernel import KernelSession
from ekara_core.runner import NotebookRunner
pytestmark = pytest.mark.kernel

NB = """# %% id=a
import pandas as pd
orders = pd.DataFrame({"m": [1, 1, 2]})

# %% [sql] id=b
# SELECT m, count(*) AS n FROM orders GROUP BY m ORDER BY m

# %% id=c
total = int(df_b.n.sum())

# %% id=d
other = 5
"""

@pytest.fixture
def runner(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text(NB)
    with KernelSession(cwd=tmp_path) as k:
        yield NotebookRunner(p, k)

def test_run_all_sql_and_logging(runner, tmp_path):
    assert [s.status for _, s in runner.run_all()] == ["ok"] * 4
    assert runner.cell_states() == {"a": "ok", "b": "ok", "c": "ok", "d": "ok"}
    assert len(runner.log.records()) == 4
    assert (tmp_path / ".ekara" / "outputs" / "b").is_dir()

def test_edit_marks_downstream_stale(runner, tmp_path):
    runner.run_all()
    (tmp_path / "nb.py").write_text(NB.replace('[1, 1, 2]', '[1, 2, 2]'))
    runner.reload()
    assert runner.cell_states() == {"a": "stale", "b": "stale", "c": "stale", "d": "ok"}
    runner.run_cell("a")
    assert runner.cell_states() == {"a": "ok", "b": "stale", "c": "stale", "d": "ok"}

def test_stop_on_error_and_restart(runner, tmp_path):
    (tmp_path / "nb.py").write_text(NB.replace("int(df_b.n.sum())", "1/0"))
    runner.reload()
    runner.run_all()
    assert runner.cell_states() == {"a": "ok", "b": "ok", "c": "error", "d": "never_run"}
    runner.restart()
    assert set(runner.cell_states().values()) == {"never_run"}

def test_run_above_and_below(runner):
    assert [cid for cid, _ in runner.run_above("c")] == ["a", "b"]
    assert [cid for cid, _ in runner.run_below("c")] == ["c", "d"]

def test_reload_after_external_delete(runner, tmp_path):
    runner.run_all()
    (tmp_path / "nb.py").write_text(NB.split("# %% id=d")[0] + "# %% id=e\nnew = 1\n")
    runner.reload()
    assert runner.cell_states() == {"a": "ok", "b": "ok", "c": "ok", "e": "never_run"}
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `runner.py`.** Expose `log: RunLog` and `store: OutputStore` as attributes.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): notebook runner with staleness tracking"`

---

### Task 9: CLI, `ekara run` and `ekara convert`

**Files:**
- Create: `core/src/ekara_core/cli.py`
- Test: `core/tests/test_cli.py` (marked `kernel`)

**Interfaces:**
- Consumes: `NotebookRunner` (Task 8), `KernelSession` (Task 6), `load_notebook` and `save_notebook` (Task 3)
- Produces: `main(argv: list[str] | None = None) -> int` (argparse, no extra dependency)
  - `ekara run NOTEBOOK [--continue-on-error] [--timeout SECONDS]` prints one line per code cell, `f"{status:<11} {cell_id}  {duration_s:.2f}s"`. Returns 0 if every cell is `ok` and 1 otherwise. The kernel's cwd is the notebook's folder.
  - `ekara convert SRC DST` converts between `.py` and `.ipynb`, carrying outputs from `.ipynb` and from the latest saved outputs in the `.ekara` store. Returns 0.

- [ ] **Step 1: Write the failing tests**

```python
import pytest, nbformat
from ekara_core.cli import main
pytestmark = pytest.mark.kernel

def test_run_ok_and_failing(tmp_path, capsys):
    ok = tmp_path / "ok.py"; ok.write_text("# %% id=a\nx = 1\n\n# %% id=b\nprint(x)\n")
    assert main(["run", str(ok)]) == 0
    assert (tmp_path / ".ekara" / "runlog.jsonl").exists()
    capsys.readouterr()
    bad = tmp_path / "bad.py"; bad.write_text("# %% id=a\n1/0\n\n# %% id=b\nx = 2\n")
    assert main(["run", str(bad)]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert [l.split()[:2] for l in lines] == [["error", "a"]]

def test_convert_round_trip_with_outputs(tmp_path):
    src = tmp_path / "nb.py"; src.write_text("# %% id=a\nprint('hi')\n")
    main(["run", str(src)])
    assert main(["convert", str(src), str(tmp_path / "nb.ipynb")]) == 0
    node = nbformat.read(tmp_path / "nb.ipynb", as_version=4)
    assert node.cells[0].outputs[0]["text"] == "hi\n"
    assert main(["convert", str(tmp_path / "nb.ipynb"), str(tmp_path / "back.py")]) == 0
    assert (tmp_path / "back.py").read_text() == src.read_text()
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `cli.py`.**
- [ ] **Step 4: Run the whole suite** from the repo root: `uv run --project core pytest core/tests scripts/tests -v && uv run --project core ruff check && uv run --project core python scripts/check_licenses.py`. Expected: all PASS, no license violations.
- [ ] **Step 5: Commit.** `git commit -am "feat(core): ekara run and ekara convert"`

---

## M1 acceptance (you, as data analyst)

1. Run `pip install -e core/` in a fresh venv.
2. In any editor, write `analysis.py` with a Python cell that loads a CSV of yours, an SQL cell that aggregates it, and a Python cell that prints a figure.
3. Run `ekara run analysis.py`. Expected: every line shows `ok`, and `.ekara/runlog.jsonl` has one line per cell.
4. Break a cell and run it again. Expected: exit code 1, and the cells after the broken one don't run.
5. Run `ekara convert analysis.py analysis.ipynb` and open the result in Jupyter. Expected: the cells and outputs are there.
