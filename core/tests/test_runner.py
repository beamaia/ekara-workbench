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
    (tmp_path / "nb.py").write_text(NB.replace("[1, 1, 2]", "[1, 2, 2]"))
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


MD_NB = "# %% [markdown] id=m\n# hi\n\n# %% id=a\nx = 1\n"


def test_markdown_and_unknown_cells(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text(MD_NB)
    with KernelSession(cwd=tmp_path) as k:
        r = NotebookRunner(p, k)
        with pytest.raises(ValueError):
            r.run_cell("m")
        with pytest.raises(KeyError):
            r.run_cell("zzz")
        assert [cid for cid, _ in r.run_all()] == ["a"]
        assert r.cell_states() == {"a": "ok"}


def test_invalid_sql_alias_returns_error_and_logs(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text("# %% [sql] id=q as=1bad\n# SELECT 1\n")
    with KernelSession(cwd=tmp_path) as k:
        r = NotebookRunner(p, k)
        res = r.run_cell("q")
        assert res.status == "error"
        assert res.error.ename == "FormatError"
        assert res.outputs[0]["ename"] == "FormatError"
        assert len(r.log.records("q")) == 1
        assert r.cell_states() == {"q": "error"}


def test_upstream_rerun_makes_downstream_stale(runner):
    runner.run_all()
    runner.run_cell("a")
    assert runner.cell_states() == {"a": "ok", "b": "stale", "c": "stale", "d": "ok"}


def test_on_result_is_called_after_each_cell(runner):
    seen = []

    def on_result(cell_id, result):
        seen.append((cell_id, result.status, len(runner.log.records())))

    results = runner.run_all(on_result=on_result)
    assert seen == [(cid, r.status, n) for n, (cid, r) in enumerate(results, start=1)]
    assert [cid for cid, *_ in seen] == ["a", "b", "c", "d"]


def test_run_above_and_below_take_run_options(runner, tmp_path):
    (tmp_path / "nb.py").write_text(NB.replace("int(df_b.n.sum())", "1/0"))
    runner.reload()
    seen = []
    res = runner.run_below("b", stop_on_error=False, timeout=30, on_result=lambda c, r: seen.append(c))
    assert [(cid, r.status) for cid, r in res] == [("b", "error"), ("c", "error"), ("d", "ok")]
    assert seen == ["b", "c", "d"]
    assert [cid for cid, _ in runner.run_below("b")] == ["b"]  # stops on error by default
    assert [cid for cid, _ in runner.run_above("d", timeout=30, on_result=lambda c, r: None)] == [
        "a",
        "b",
        "c",
    ]


def test_notebooks_sharing_a_folder_and_cell_id_are_independent(tmp_path):
    one, two = tmp_path / "one.py", tmp_path / "two.py"
    one.write_text("# %% id=a\nx = 1\n")
    two.write_text("# %% id=a\n1/0\n")
    with KernelSession(cwd=tmp_path) as k:
        r1, r2 = NotebookRunner(one, k), NotebookRunner(two, k)
        r1.run_all()
        r2.run_all()
        assert r1.cell_states() == {"a": "ok"}
        assert r2.cell_states() == {"a": "error"}
    assert [r.notebook for r in r1.log.records()] == ["one.py", "two.py"]


def test_notebook_path_is_relative_to_project_dir(tmp_path):
    sub = tmp_path / "sub"
    sub.mkdir()
    p = sub / "nb.py"
    p.write_text("# %% id=a\nx = 1\n")
    with KernelSession(cwd=sub) as k:
        r = NotebookRunner(p, k, project_dir=tmp_path)
        r.run_all()
        assert r.cell_states() == {"a": "ok"}
    assert [rec.notebook for rec in r.log.records()] == ["sub/nb.py"]


def test_comment_only_sql_cell_runs_ok(tmp_path):
    p = tmp_path / "nb.py"
    p.write_text("# %% [sql] id=q\n# -- nothing to run yet\n")
    with KernelSession(cwd=tmp_path) as k:
        res = NotebookRunner(p, k).run_cell("q")
    assert res.status == "ok" and res.outputs == []
