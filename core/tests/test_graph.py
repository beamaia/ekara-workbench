from ekara_core.graph import build_graph, defined_names, input_hashes
from ekara_core.notebook.model import Cell, Notebook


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


def test_self_redefinition_depends_on_earlier_definer():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "x = x + 1")))
    assert g.upstream_direct["b"] == {"a"}


def test_markdown_cells_have_entries_and_hashes():
    nb = nb_of(("markdown", "# hi"), ("python", "x = 1"))
    g = build_graph(nb)
    assert g.upstream_direct["a"] == frozenset()
    assert set(input_hashes(nb, g)) == {"a", "b"}


def test_invalid_sql_alias_defines_nothing():
    nb = Notebook([Cell("a", "sql", "SELECT 1", {"as": "not valid"}), Cell("b", "python", "print(x)")])
    g = build_graph(nb)
    assert defined_names(nb.cells[0]) == set()
    assert g.upstream_direct["b"] == frozenset()


def test_defined_names_nested_blocks_and_imports():
    src = "import os, numpy as np\nfor i in range(3):\n    a = i\nwith open('f') as fh:\n    pass\nclass K:\n    z = 1\ntry:\n    b = 1\nexcept Exception:\n    c = 2"
    assert defined_names(Cell("a", "python", src)) == {"os", "np", "i", "a", "fh", "K", "b", "c"}


def test_augassign_target_counts_as_use():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "x += 1")))
    assert g.upstream_direct["b"] == {"a"}


def test_del_counts_as_use():
    g = build_graph(nb_of(("python", "x = 1"), ("python", "del x")))
    assert g.upstream_direct["b"] == {"a"}


def test_line_magic_cell_still_defines_names():
    nb = nb_of(("python", "%matplotlib inline\nx = 1"), ("python", "print(x)"))
    assert "x" in defined_names(nb.cells[0])
    assert build_graph(nb).upstream_direct["b"] == {"a"}


def test_shell_escape_cell_still_defines_names():
    nb = nb_of(("python", "!pip list\nx = 1"), ("python", "print(x)"))
    assert "x" in defined_names(nb.cells[0])
    assert build_graph(nb).upstream_direct["b"] == {"a"}


def test_graph_falls_back_without_ipython(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def no_ipython(name, *args, **kwargs):
        if name.startswith("IPython"):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    from ekara_core import graph

    monkeypatch.setattr(builtins, "__import__", no_ipython)
    monkeypatch.setattr(graph, "_transformer", None)
    assert defined_names(Cell("a", "python", "x = 1")) == {"x"}
    assert defined_names(Cell("a", "python", "%matplotlib inline\nx = 1")) == set()


def test_renaming_sql_result_changes_input_hash():
    nb = Notebook([Cell("a", "sql", "SELECT 1", {"as": "one"})])
    before = input_hashes(nb, build_graph(nb))
    nb.cells[0].meta["as"] = "uno"
    assert input_hashes(nb, build_graph(nb))["a"] != before["a"]
