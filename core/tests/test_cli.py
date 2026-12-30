import nbformat
import pytest
from ekara_core.cli import main

pytestmark = pytest.mark.kernel


def test_run_ok_and_failing(tmp_path, capsys):
    ok = tmp_path / "ok.py"
    ok.write_text("# %% id=a\nx = 1\n\n# %% id=b\nprint(x)\n")
    assert main(["run", str(ok)]) == 0
    assert (tmp_path / ".ekara" / "runlog.jsonl").exists()
    capsys.readouterr()
    bad = tmp_path / "bad.py"
    bad.write_text("# %% id=a\n1/0\n\n# %% id=b\nx = 2\n")
    assert main(["run", str(bad)]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert [line.split()[:2] for line in lines] == [["error", "a"]]


def test_run_continue_on_error(tmp_path, capsys):
    bad = tmp_path / "bad.py"
    bad.write_text("# %% id=a\n1/0\n\n# %% id=b\nx = 2\n")
    assert main(["run", str(bad), "--continue-on-error"]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert [line.split()[:2] for line in lines] == [["error", "a"], ["ok", "b"]]


def test_run_timeout_interrupts(tmp_path, capsys):
    nb = tmp_path / "slow.py"
    nb.write_text("# %% id=a\nimport time\ntime.sleep(5)\n")
    assert main(["run", str(nb), "--timeout", "0.5"]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert [line.split()[:2] for line in lines] == [["interrupted", "a"]]


def test_convert_round_trip_with_outputs(tmp_path):
    src = tmp_path / "nb.py"
    src.write_text("# %% id=a\nprint('hi')\n")
    main(["run", str(src)])
    assert main(["convert", str(src), str(tmp_path / "nb.ipynb")]) == 0
    node = nbformat.read(tmp_path / "nb.ipynb", as_version=4)
    assert node.cells[0].outputs[0]["text"] == "hi\n"
    assert main(["convert", str(tmp_path / "nb.ipynb"), str(tmp_path / "back.py")]) == 0
    assert (tmp_path / "back.py").read_text() == src.read_text()


def test_convert_ipynb_to_ipynb_keeps_outputs(tmp_path):
    src = tmp_path / "nb.py"
    src.write_text("# %% id=a\nprint('hi')\n")
    main(["run", str(src)])
    a = tmp_path / "a.ipynb"
    b = tmp_path / "b.ipynb"
    main(["convert", str(src), str(a)])
    assert main(["convert", str(a), str(b)]) == 0
    node = nbformat.read(b, as_version=4)
    assert node.cells[0].outputs[0]["text"] == "hi\n"


def test_convert_py_to_py(tmp_path):
    src = tmp_path / "nb.py"
    src.write_text("# %% id=a\nx = 1\n")
    dst = tmp_path / "copy.py"
    assert main(["convert", str(src), str(dst)]) == 0
    assert dst.read_text() == src.read_text()


def test_missing_file_is_clean_error(tmp_path, capsys):
    assert main(["run", str(tmp_path / "nope.py")]) == 2
    err = capsys.readouterr().err
    assert err.startswith("ekara: error: ")
    assert "Traceback" not in err
    assert main(["convert", str(tmp_path / "nope.py"), str(tmp_path / "x.ipynb")]) == 2


def test_format_error_is_clean_error(tmp_path, capsys):
    bad = tmp_path / "x.txt"
    bad.write_text("hi")
    assert main(["run", str(bad)]) == 2
    err = capsys.readouterr().err
    assert err.startswith("ekara: error: ")
    assert "Traceback" not in err


def test_usage_error_exit_code(capsys):
    with pytest.raises(SystemExit) as e:
        main(["bogus"])
    assert e.value.code == 2


def test_idless_notebook_gets_stable_ids(tmp_path, capsys):
    import json

    src = tmp_path / "nb.py"
    src.write_text("# %% Load\nx = 1\n\n# %%\nprint(x)\n")
    assert main(["run", str(src)]) == 0
    assert f"ekara: assigned ids to 2 cell(s) in {src}" in capsys.readouterr().err
    assert main(["run", str(src)]) == 0
    assert "assigned ids" not in capsys.readouterr().err
    log = (tmp_path / ".ekara" / "runlog.jsonl").read_text().splitlines()
    ids = [json.loads(line)["cell_id"] for line in log]
    assert ids[:2] == ids[2:] and len(set(ids)) == 2
    assert src.read_text().count("id=") == 2
    assert main(["convert", str(src), str(tmp_path / "nb.ipynb")]) == 0
    node = nbformat.read(tmp_path / "nb.ipynb", as_version=4)
    assert [c.id for c in node.cells] == ids[:2]
    assert node.cells[1].outputs[0]["text"] == "1\n"


def test_convert_exports_only_current_outputs(tmp_path):
    src = tmp_path / "nb.py"
    src.write_text(
        "# %% id=a\nx = 1\nprint('a')\n\n# %% id=b\nprint(x)\n\n# %% id=c\nprint('c')\n"
    )
    assert main(["run", str(src)]) == 0
    src.write_text(src.read_text().replace("x = 1", "x = 2"))
    assert main(["convert", str(src), str(tmp_path / "nb.ipynb")]) == 0
    node = nbformat.read(tmp_path / "nb.ipynb", as_version=4)
    assert [len(c.outputs) for c in node.cells] == [0, 0, 1]
    assert node.cells[2].outputs[0]["text"] == "c\n"


def test_failing_cell_is_diagnosed_on_stderr(tmp_path, capsys):
    bad = tmp_path / "bad.py"
    bad.write_text("# %% id=a\ndef f():\n    return 1/0\nf()\n")
    assert main(["run", str(bad)]) == 1
    out, err = capsys.readouterr()
    assert out.split()[:2] == ["error", "a"]
    assert "  ZeroDivisionError: division by zero" in err
    assert "return 1/0" in err
    assert "\x1b[" not in err


def test_dead_kernel_is_reported(tmp_path, capsys):
    nb = tmp_path / "die.py"
    nb.write_text("# %% id=a\nimport os\nos._exit(1)\n")
    assert main(["run", str(nb), "--timeout", "20"]) == 1
    out, err = capsys.readouterr()
    assert out.split()[:2] == ["died", "a"]
    assert "  KernelDied: The kernel stopped" in err


def test_markdown_only_notebook_is_an_error(tmp_path, capsys):
    nb = tmp_path / "md.py"
    nb.write_text("# %% [md] id=m\n# hi\n")
    assert main(["run", str(nb)]) == 2
    assert capsys.readouterr().err == f"ekara: error: no code cells in {nb}\n"


def test_spyder_headers_run(tmp_path, capsys):
    nb = tmp_path / "spyder.py"
    nb.write_text("#%% id=a\nx = 1\n\n#%% id=b\nprint(x)\n")
    assert main(["run", str(nb)]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert [line.split()[:2] for line in lines] == [["ok", "a"], ["ok", "b"]]


def _ipynb_with_outputs(path):
    code = nbformat.v4.new_code_cell("print('hi')\n", id="a")
    code.outputs = [nbformat.v4.new_output("stream", name="stdout", text="hi\n")]
    shown = nbformat.v4.new_code_cell("x = 1\nx", id="b")
    shown.outputs = [
        nbformat.v4.new_output("execute_result", data={"text/plain": "1"}, execution_count=1)
    ]
    md = nbformat.v4.new_markdown_cell("# T", id="m")
    nbformat.write(nbformat.v4.new_notebook(cells=[md, code, shown]), path)


def test_convert_ipynb_to_py_keeps_outputs(tmp_path):
    first = tmp_path / "in" / "nb.ipynb"
    first.parent.mkdir()
    _ipynb_with_outputs(first)
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    assert main(["convert", str(first), str(out_dir / "nb.py")]) == 0
    assert (out_dir / ".ekara" / "outputs" / "a").is_dir()
    assert main(["convert", str(out_dir / "nb.py"), str(out_dir / "nb.ipynb")]) == 0
    node = nbformat.read(out_dir / "nb.ipynb", as_version=4)
    assert node.cells[1].outputs[0]["text"] == "hi\n"
    assert node.cells[2].outputs[0]["data"] == {"text/plain": "1"}


def test_convert_ipynb_to_ipynb_keeps_imported_outputs(tmp_path):
    first = tmp_path / "a.ipynb"
    _ipynb_with_outputs(first)
    assert main(["convert", str(first), str(tmp_path / "b.ipynb")]) == 0
    node = nbformat.read(tmp_path / "b.ipynb", as_version=4)
    assert node.cells[1].outputs[0]["text"] == "hi\n"


def test_serve_creates_a_missing_project_folder(tmp_path, capsys):
    from ekara_core.cli import prepare_project

    new = tmp_path / "my-analysis" / "nested"
    assert prepare_project(new) == new.resolve() and new.is_dir()
    assert f"Created project folder {new.resolve()}" in capsys.readouterr().out
    # an existing folder is used as is, silently
    assert prepare_project(new) == new.resolve()
    assert capsys.readouterr().out == ""


def test_serve_refuses_a_file_as_project(tmp_path, capsys):
    f = tmp_path / "notes.txt"
    f.write_text("x")
    assert main(["serve", "--project", str(f), "--no-browser"]) == 2
    assert "not a folder" in capsys.readouterr().err
