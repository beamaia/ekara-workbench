import nbformat
import pytest
from ekara_core.notebook.io import load_notebook, save_notebook
from ekara_core.notebook.ipynb import ipynb_to_notebook, notebook_to_ipynb
from ekara_core.notebook.model import FormatError
from ekara_core.notebook.percent import parse_percent, serialize_percent

from tests.notebook.test_percent import CANONICAL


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


def test_invalid_ipynb_id_is_replaced():
    node = nbformat.from_dict(
        {
            "nbformat": 4,
            "nbformat_minor": 5,
            "metadata": {},
            "cells": [
                {
                    "id": "bad id!",
                    "cell_type": "code",
                    "source": "x = 1",
                    "metadata": {},
                    "outputs": [],
                    "execution_count": None,
                }
            ],
        }
    )
    nb, _ = ipynb_to_notebook(node)
    assert nb.cells[0].id != "bad id!" and nb.cells[0].id.startswith("c")


def test_file_io_by_suffix(tmp_path):
    nb = parse_percent(CANONICAL)
    py, ipynb = tmp_path / "a.py", tmp_path / "a.ipynb"
    save_notebook(nb, py)
    save_notebook(nb, ipynb)
    assert py.read_bytes() == serialize_percent(nb).encode("utf-8")
    assert load_notebook(py) == nb
    assert load_notebook(ipynb) == nb
    nbformat.validate(nbformat.reads(ipynb.read_text("utf-8"), as_version=4))


def test_unknown_suffix_raises(tmp_path):
    with pytest.raises(FormatError):
        load_notebook(tmp_path / "a.txt")
    with pytest.raises(FormatError):
        save_notebook(parse_percent(CANONICAL), tmp_path / "a.txt")


def _rich_node():
    cell = nbformat.v4.new_markdown_cell("![i](attachment:a.png)", id="m1")
    cell["attachments"] = {"a.png": {"image/png": "iVBORw0KGgo="}}
    cell.metadata.update({"tags": ["x"], "collapsed": True})
    return nbformat.v4.new_notebook(cells=[cell])


def _check_rich(node):
    c = node.cells[0]
    assert c["attachments"] == {"a.png": {"image/png": "iVBORw0KGgo="}}
    assert c.metadata == {"tags": ["x"], "collapsed": True}


def test_attachments_and_cell_metadata_round_trip():
    nb, _ = ipynb_to_notebook(_rich_node())
    assert "ipynb" in nb.cells[0].meta and "ekara" not in nb.cells[0].meta["ipynb"]
    _check_rich(notebook_to_ipynb(nb))


def test_attachments_and_metadata_survive_ipynb_py_ipynb(tmp_path):
    first = tmp_path / "a.ipynb"
    first.write_text(nbformat.writes(_rich_node()), encoding="utf-8")
    py, second = tmp_path / "a.py", tmp_path / "b.ipynb"
    save_notebook(load_notebook(first), py)
    save_notebook(load_notebook(py), second)
    _check_rich(nbformat.reads(second.read_text("utf-8"), as_version=4))


def test_non_string_ekara_meta_is_json_encoded():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x", id="k1")])
    node.cells[0].metadata["ekara"] = {"meta": {"n": [1, 2], "s": "plain"}}
    nb, _ = ipynb_to_notebook(node)
    assert nb.cells[0].meta == {"n": "[1, 2]", "s": "plain"}


def test_malformed_ipynb_raises_format_error(tmp_path):
    bad = tmp_path / "bad.ipynb"
    bad.write_text("not json", encoding="utf-8")
    with pytest.raises(FormatError, match="bad.ipynb"):
        load_notebook(bad)
    bad.write_text('{"nbformat": 4, "nbformat_minor": 5, "cells": 3, "metadata": {}}')
    with pytest.raises(FormatError):
        load_notebook(bad)


def test_import_rejects_header_in_preamble():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x", id="k1")])
    node.metadata["ekara"] = {"preamble": '"""doc"""\n# %% id=evil\nimport os'}
    with pytest.raises(FormatError):
        ipynb_to_notebook(node)


def test_import_rejects_newline_in_ekara_meta():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x", id="k1")])
    node.cells[0].metadata["ekara"] = {"meta": {"title": "t\n# %% id=evil"}}
    with pytest.raises(FormatError):
        ipynb_to_notebook(node)


def test_import_rejects_bad_ekara_meta_key():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x", id="k1")])
    node.cells[0].metadata["ekara"] = {"meta": {"a b": "x"}}
    with pytest.raises(FormatError):
        ipynb_to_notebook(node)


def test_ipynb_id_with_trailing_newline_is_replaced():
    node = nbformat.v4.new_notebook(cells=[nbformat.v4.new_code_cell("x")])
    node.cells[0]["id"] = "abc\n"
    nb, _ = ipynb_to_notebook(node)
    assert nb.cells[0].id != "abc\n" and "\n" not in nb.cells[0].id


def test_save_py_is_atomic(tmp_path, monkeypatch):
    import os

    py = tmp_path / "a.py"
    py.write_text("old\n")
    os.chmod(py, 0o640)
    calls = []
    real_replace = os.replace

    def spy(src, dst):
        calls.append((os.path.dirname(src), os.fspath(dst)))
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", spy)
    save_notebook(parse_percent(CANONICAL), py)
    assert calls == [(str(tmp_path), str(py))]
    assert py.read_text("utf-8") == CANONICAL
    assert os.stat(py).st_mode & 0o777 == 0o640
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.py"]


def test_save_ipynb_passes_outputs_through(tmp_path):
    nb = parse_percent(CANONICAL)
    out = {"c1a2b3c": [{"output_type": "stream", "name": "stdout", "text": "hi\n"}]}
    dst = tmp_path / "a.ipynb"
    save_notebook(nb, dst, outputs=out)
    node = nbformat.read(dst, as_version=4)
    assert node.cells[0].outputs[0]["text"] == "hi\n"


def test_export_sets_kernelspec_and_language_info():
    node = notebook_to_ipynb(parse_percent(CANONICAL))
    assert node.metadata["kernelspec"] == {
        "name": "python3",
        "display_name": "Python 3",
        "language": "python",
    }
    assert node.metadata["language_info"] == {"name": "python"}
    nbformat.validate(node)
