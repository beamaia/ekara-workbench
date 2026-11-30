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
