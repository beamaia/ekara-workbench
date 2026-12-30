"""Sections derived from headings (NB-13, design doc 15), and block edits."""

import pytest
from ekara_core.errors import InvalidParams
from ekara_core.notebook.percent import parse_percent
from ekara_core.project.document import NotebookDocument
from ekara_core.sections import derive_sections, heading
from ekara_core.templates import list_templates

NB = """# %% id=c000001
import pandas as pd

# %% [markdown] id=h000001
# # Analysis
#
# intro text

# %% id=c000002
df = pd.DataFrame({"x": [1]})

# %% [markdown] id=h000002
# ## Load ##

# %% id=c000003
# # not a heading: this is a code cell
loaded = df

# %% [markdown] id=h000003
# ### Detail

# %% id=c000004
detail = 1

# %% [markdown] id=m000001
# Just prose, no heading.

# %% [markdown] id=h000004
# ## Explore

# %% id=c000005
df.describe()

# %% [markdown] id=h000005
# # Appendix
"""


def test_derivation_levels_nesting_preamble():
    nb = parse_percent(NB)
    states = {"c000001": "ok", "c000002": "ok", "c000003": "stale", "c000004": "error",
              "c000005": "never_run"}
    secs = {s["id"]: s for s in derive_sections(nb, states)}
    assert list(secs) == ["preamble", "h000001", "h000002", "h000003", "h000004", "h000005"]
    pre = secs["preamble"]
    assert pre["level"] == 0 and pre["title"] == "" and pre["cell_ids"] == ["c000001"]
    top = secs["h000001"]
    assert top["title"] == "Analysis" and top["level"] == 1
    assert top["children"] == ["h000002", "h000004"]
    assert top["own_cell_ids"] == ["h000001", "c000002"]
    assert top["cell_ids"] == ["h000001", "c000002", "h000002", "c000003", "h000003", "c000004",
                               "m000001", "h000004", "c000005"]
    load = secs["h000002"]
    assert load["title"] == "Load" and load["children"] == ["h000003"]
    # the "# ..." line inside a code cell is not a heading
    assert load["own_cell_ids"] == ["h000002", "c000003"]
    assert secs["h000003"]["cell_ids"] == ["h000003", "c000004", "m000001"]
    assert top["states"] == {"ok": 1, "stale": 1, "error": 1, "never_run": 1, "running": 0}
    assert load["states"] == {"ok": 0, "stale": 1, "error": 1, "never_run": 0, "running": 0}
    assert secs["h000005"]["cell_ids"] == ["h000005"] and secs["h000005"]["children"] == []


def test_heading_rules():
    cell = parse_percent("# %% [markdown] id=a000001\n#\n# ## Title\n").cells[0]
    assert heading(cell) == (2, "Title")
    for src in ("# %% [markdown] id=a000002\n# #### Too deep\n",
                "# %% [markdown] id=a000003\n# #NoSpace\n",
                "# %% [markdown] id=a000004\n# text first\n# ## later\n"):
        assert heading(parse_percent(src).cells[0]) is None
    assert [s["id"] for s in derive_sections(parse_percent("# %% id=c1\nx = 1\n"))] == ["preamble"]


@pytest.fixture
def doc(tmp_path):
    (tmp_path / "nb.py").write_text(NB)
    return NotebookDocument(tmp_path / "nb.py", "nb.py")


def test_insert_many_is_one_revision(doc):
    rev = doc.revision
    cells = doc.insert_many("c000001", [{"kind": "markdown", "source": "## New"},
                                         {"kind": "python", "source": "a = 1"},
                                         {"kind": "sql", "source": "SELECT 1", "meta": {"as": "one"}}])
    assert doc.revision == rev + 1 and len(cells) == 3
    ids = [c.id for c in doc.cells]
    assert ids[1:4] == [c.id for c in cells] and cells[2].meta == {"as": "one"}
    with pytest.raises(InvalidParams):
        doc.insert_many(None, [])
    with pytest.raises(InvalidParams):
        doc.insert_many(None, [{"kind": "bogus", "source": ""}])


def test_move_and_delete_block(doc):
    load = next(s for s in derive_sections(doc.notebook) if s["id"] == "h000002")
    with pytest.raises(InvalidParams):
        doc.move_block(load["cell_ids"], "c000004")  # into itself
    rev = doc.revision
    doc.move_block(load["cell_ids"], "c000005")
    assert doc.revision == rev + 1
    order = [c.id for c in doc.cells]
    assert order[order.index("c000005") + 1:order.index("c000005") + 6] == load["cell_ids"]
    doc.move_block(load["cell_ids"], None)
    assert [c.id for c in doc.cells][:5] == load["cell_ids"]
    rev, deleted = doc.delete_block(load["cell_ids"])
    assert [c.id for c in deleted] == load["cell_ids"]
    assert not set(load["cell_ids"]) & {c.id for c in doc.cells}


def test_templates_parse():
    templates = list_templates()
    assert [t["id"] for t in templates] == ["load-data", "clean-validate", "explore",
                                           "train-model", "evaluate", "report"]
    for t in templates:
        assert t["title"] and t["description"]
        first = t["cells"][0]
        assert first["kind"] == "markdown" and first["source"].startswith("## ")
        assert any(c["kind"] == "python" for c in t["cells"])
        compile("\n".join(c["source"] for c in t["cells"] if c["kind"] == "python"), t["id"], "exec")
