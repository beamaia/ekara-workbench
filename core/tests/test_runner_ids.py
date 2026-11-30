"""Id write-back on load. No kernel is started: loading needs none."""

from ekara_core.kernel import KernelSession
from ekara_core.notebook.percent import parse_percent
from ekara_core.runner import NotebookRunner

IDLESS = "# %% Load\nx = 1\n\n# %% [md]\n# hi\n\n# %% id=keep\ny = x\n"


def test_runner_writes_generated_ids_back(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text(IDLESS)
    r = NotebookRunner(p, KernelSession())
    assert r.assigned_ids == 2
    assert r.notebook.generated_ids == set()
    on_disk = parse_percent(p.read_text())
    assert [c.id for c in on_disk.cells] == [c.id for c in r.notebook.cells]
    assert on_disk.generated_ids == set()
    assert "id=" in p.read_text().splitlines()[0]
    again = NotebookRunner(p, KernelSession())
    assert again.assigned_ids == 0
    assert [c.id for c in again.notebook.cells] == [c.id for c in r.notebook.cells]


def test_reload_writes_generated_ids_back(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text("# %% id=a\nx = 1\n")
    r = NotebookRunner(p, KernelSession())
    assert r.assigned_ids == 0
    p.write_text("# %% id=a\nx = 1\n\n# %%\ny = 2\n")
    r.reload()
    assert r.assigned_ids == 1
    assert parse_percent(p.read_text()).cells[1].id == r.notebook.cells[1].id
    r.reload()
    assert r.assigned_ids == 0


def test_ipynb_is_not_written_back(tmp_path):
    import nbformat

    p = tmp_path / "nb.ipynb"
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x = 1")])
    del node.cells[0]["id"]
    node.nbformat_minor = 4
    text = nbformat.writes(node)
    p.write_text(text)
    r = NotebookRunner(p, KernelSession())
    assert r.assigned_ids == 0
    assert p.read_text() == text
