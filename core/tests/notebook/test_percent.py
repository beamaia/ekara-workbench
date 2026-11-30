import re

import pytest
from ekara_core.notebook.model import FormatError
from ekara_core.notebook.percent import parse_percent, serialize_percent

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

def test_invalid_and_duplicate_ids_report_line():
    with pytest.raises(FormatError, match="line 1"):
        parse_percent("# %% id=bad/id\nx = 1\n")
    with pytest.raises(FormatError, match="line 3"):
        parse_percent("# %% id=a\nx = 1\n# %% id=a\ny = 2\n")

def test_generated_ids_avoid_ids_appearing_later(monkeypatch):
    from ekara_core.notebook import model
    seq = iter(["c000001", "c000002"])
    monkeypatch.setattr(model.secrets, "token_hex", lambda n: next(seq)[1:])
    nb = parse_percent("# %%\nx = 1\n\n# %% id=c000001\ny = 2\n")
    assert [c.id for c in nb.cells] == ["c000002", "c000001"]


def test_apostrophe_title_parses_and_round_trips():
    nb = parse_percent("# %% Don't panic\nx = 1\n")
    assert nb.cells[0].meta["title"] == "Don't panic"
    again = parse_percent(serialize_percent(nb))
    assert again.cells[0].meta["title"] == "Don't panic"
    assert again.cells[0].id == nb.cells[0].id


def test_jupytext_json_metadata_is_preserved_raw():
    text = '# %% id=c000001 title=\'Load data\' tags=["a","b"]\nx = 1\n'
    nb = parse_percent(text)
    assert nb.cells[0].meta["tags"] == '["a","b"]'
    assert serialize_percent(nb) == text
    text2 = '# %% id=c000001 tags=["a","b"]\nx = 1\n'
    assert serialize_percent(parse_percent(text2)) == text2


def test_quoted_title_value_is_unwrapped():
    nb = parse_percent("# %% id=c000001 title='Load data'\nx = 1\n")
    assert nb.cells[0].meta["title"] == "Load data"


# --- F1: header detection -------------------------------------------------


def test_spyder_header_without_space_is_a_header():
    nb = parse_percent("#%% id=a\nx = 1\n\n#%%\ny = 2\n")
    assert [c.source for c in nb.cells] == ["x = 1", "y = 2"]
    assert nb.cells[0].id == "a"
    assert serialize_percent(nb).startswith("# %% id=a\nx = 1\n\n# %% id=")


# --- F2: escaping body lines that look like headers -------------------------

ESCAPED = """# %% id=p
x = 1
# \\%% stale marker
#\\%%
# \\\\%% already escaped

# %% [markdown] id=m
# \\%%{init: {"theme": "dark"}}%%
# \\\\%% literal

# %% [sql] id=s
# \\%% not a header
# SELECT 1
"""


def test_header_like_body_lines_are_escaped_and_round_trip():
    nb = parse_percent(ESCAPED)
    assert [c.id for c in nb.cells] == ["p", "m", "s"]
    assert nb.cells[0].source == "x = 1\n# %% stale marker\n#%%\n# \\%% already escaped"
    assert nb.cells[1].source == '%%{init: {"theme": "dark"}}%%\n\\%% literal'
    assert nb.cells[2].source == "%% not a header\nSELECT 1"
    assert serialize_percent(nb) == ESCAPED


def test_serializer_escapes_header_like_lines():
    from ekara_core.notebook.model import Cell, Notebook

    nb = Notebook(
        [
            Cell("p", "python", "# %% x\n# \\%% y\n#%%"),
            Cell("m", "markdown", "%% mermaid\n \\%%"),
        ]
    )
    text = serialize_percent(nb)
    assert text == (
        "# %% id=p\n# \\%% x\n# \\\\%% y\n#\\%%\n\n"
        "# %% [markdown] id=m\n# \\%% mermaid\n#  \\\\%%\n"
    )
    assert parse_percent(text) == nb


def test_only_line_start_markers_are_escaped():
    text = '# %% id=p\ns = "# %% x"  # %% y\n#  x %%\n'
    nb = parse_percent(text)
    assert nb.cells[0].source == 's = "# %% x"  # %% y\n#  x %%'
    assert serialize_percent(nb) == text


# --- F3: Jupytext header grammar --------------------------------------------


def test_jupytext_json_values_with_spaces_round_trip():
    text = '# %% id=c000001 tags=["a", "b"] slideshow={"slide_type": "slide"}\nx = 1\n'
    nb = parse_percent(text)
    assert nb.cells[0].meta == {"tags": '["a", "b"]', "slideshow": '{"slide_type": "slide"}'}
    assert "title" not in nb.cells[0].meta
    assert serialize_percent(nb) == text


def test_kind_token_after_title():
    nb = parse_percent("# %% Intro [markdown]\n# hi\n")
    cell = nb.cells[0]
    assert cell.kind == "markdown" and cell.meta == {"title": "Intro"}
    assert re.fullmatch(r"c[0-9a-f]{6}", cell.id)
    text = serialize_percent(nb)
    assert text == f"# %% [markdown] id={cell.id} title=Intro\n# hi\n"
    assert parse_percent(text) == nb


def test_unknown_bracket_after_title_is_title_text():
    nb = parse_percent("# %% id=a Notes [raw] [md]\n# x\n")
    assert nb.cells[0].kind == "markdown"
    assert nb.cells[0].meta["title"] == "Notes [raw]"


def test_second_kind_token_is_title_text():
    nb = parse_percent("# %% [sql] id=a Totals [md]\n# SELECT 1\n")
    assert nb.cells[0].kind == "sql"
    assert nb.cells[0].meta["title"] == "Totals [md]"


def test_brackets_inside_json_strings_are_ignored():
    nb = parse_percent('# %% id=a x={"k": "]} ["} y=2\n')
    assert nb.cells[0].meta == {"x": '{"k": "]} ["}', "y": "2"}


def test_unbalanced_json_value_is_kept_raw():
    nb = parse_percent("# %% id=a tags=[1, 2\n")
    assert nb.cells[0].meta == {"tags": "[1,", "title": "2"}


def test_partially_quoted_value_stays_raw():
    nb = parse_percent("# %% id=a k=\"a\"b j='x'y\n")
    assert nb.cells[0].meta == {"k": '"a"b', "j": "'x'y"}


def test_whole_quoted_values_are_unwrapped():
    nb = parse_percent("# %% id=a k=\"a b\" j='c d'\n")
    assert nb.cells[0].meta == {"k": "a b", "j": "c d"}


def test_json_like_values_are_written_raw_or_quoted_when_unsafe():
    from ekara_core.notebook.model import Cell, Notebook

    meta = {"t": '["a", "b"]', "u": "[a b", "v": "[a]b", "w": "{}", "x": '["]'}
    nb = Notebook([Cell("a", "python", "", meta)])
    text = serialize_percent(nb)
    assert text == "# %% id=a t=[\"a\", \"b\"] u='[a b' v='[a]b' w={} x='[\"]'\n"
    assert parse_percent(text).cells[0].meta == meta


# --- F4: injection guard ----------------------------------------------------


@pytest.mark.parametrize(
    "meta",
    [
        {"bad key": "x"},
        {"9k": "x"},
        {"k": "a\n# %% id=evil"},
        {"k": "a\rb"},
        {"k": "a\x00b"},
        {"title": "T\n# %% id=evil"},
    ],
)
def test_serialize_rejects_unsafe_meta(meta):
    from ekara_core.notebook.model import Cell, Notebook

    with pytest.raises(FormatError):
        serialize_percent(Notebook([Cell("a", "python", "x", meta)]))


def test_serialize_allows_tab_in_values():
    from ekara_core.notebook.model import Cell, Notebook

    nb = Notebook([Cell("a", "python", "x", {"k": "a\tb"})])
    assert parse_percent(serialize_percent(nb)) == nb


@pytest.mark.parametrize("preamble", ["x\n# %% id=evil\ny = 1", "#%%", "a\r# %% id=evil"])
def test_serialize_rejects_header_in_preamble(preamble):
    from ekara_core.notebook.model import Cell, Notebook

    with pytest.raises(FormatError):
        serialize_percent(Notebook([Cell("a", "python", "x")], preamble=preamble))


def test_serialize_rejects_invalid_cell_id():
    from ekara_core.notebook.model import Cell, Notebook

    with pytest.raises(FormatError):
        serialize_percent(Notebook([Cell("a\n# %% id=evil", "python", "x")]))


def test_carriage_return_in_source_cannot_inject_a_header():
    from ekara_core.notebook.model import Cell, Notebook

    nb = Notebook([Cell("a", "python", "x = 1\r# %% id=evil\ry = 2")])
    back = parse_percent(serialize_percent(nb))
    assert [c.id for c in back.cells] == ["a"]
    assert back.cells[0].source == "x = 1\n# %% id=evil\ny = 2"


# --- C1: generated ids are tracked ------------------------------------------


def test_generated_ids_are_recorded():
    nb = parse_percent("# %% id=a\nx = 1\n\n# %%\ny = 2\n\n# %% [md]\n# hi\n")
    assert nb.generated_ids == {nb.cells[1].id, nb.cells[2].id}
    assert parse_percent(serialize_percent(nb)).generated_ids == set()
