import os
import stat

import pytest
from ekara_core.agent.citations import figure_in_outputs, verify
from ekara_core.agent.keys import KeyStore
from ekara_core.errors import InvalidParams
from ekara_core.ids import turn_id, ulid
from ekara_core.project.settings import SettingsStore, dumps_toml
from ekara_core.usage.ledger import compute_cost, load_prices

RUNS = {
    "a" * 32: ({"status": "ok"}, [{"output_type": "stream", "name": "stdout",
                                   "text": "total revenue: 120,431.57\nrows 36\n"}]),
    "b" * 32: ({"status": "ok"}, [{"output_type": "execute_result", "data": {
        "text/plain": "...", "application/vnd.ekara.table+json": {
            "shape": [2, 2], "columns": [], "rows": [["x", 0.70710678], ["y", 0.125]]}}}]),
    "c" * 32: ({"status": "error"}, []),
}


def get(run_id):
    return RUNS.get(run_id)


def test_valid_and_invalid_citations():
    a, b, c = "a" * 32, "b" * 32, "c" * 32
    answer = (f"Revenue was 120,431.57 ⟦run:{a}⟧ over 36 ⟦run:{a}⟧ months; the ratio is "
              f"0.7071 ⟦run:{b}⟧ and the share 12.5% ⟦run:{b}⟧. A wrong one: 99 ⟦run:{a}⟧, "
              f"a failed run 5 ⟦run:{c}⟧, an unknown run 7 ⟦run:{'d' * 32}⟧, uncited 42.")
    cites, uncited = verify(answer, "", get)
    assert [(x["figure"], x["valid"]) for x in cites] == [
        ("120,431.57", True), ("36", True), ("0.7071", True), ("12.5%", True),
        ("99", False), ("5", False), ("7", False)]
    assert cites[4]["reason"] == "figure not found in the run's output"
    assert cites[5]["reason"] == "run status is error"
    assert cites[6]["reason"] == "unknown run"
    assert uncited == ["99", "5", "7", "42"]


def test_numbers_from_user_message_are_not_uncited():
    _, uncited = verify("Over the last 30 days there were 12 orders.", "the last 30 days", get)
    assert uncited == ["12"]


def test_figure_tolerance():
    outs = [{"output_type": "stream", "text": "3.14159 2.6 1000"}]
    assert figure_in_outputs("3.14", outs) and figure_in_outputs("3.1416", outs)
    assert figure_in_outputs("3", outs)  # 2.6 rounds to 3
    assert not figure_in_outputs("3.15", outs)
    assert figure_in_outputs("1,000", outs) and not figure_in_outputs("1,001", outs)
    assert not figure_in_outputs("abc", outs)


def test_markers_inside_identifiers_are_ignored():
    cites, uncited = verify("Cell c000001 has 2 rows ⟦run:" + "a" * 32 + "⟧", "", get)
    # c000001 is an identifier, not a figure; 2 is not in run a's output
    assert uncited == ["2"] and cites[0]["valid"] is False and cites[0]["figure"] == "2"


def test_ids():
    a, b = ulid(), ulid()
    assert len(a) == 26 and a < b
    assert turn_id().startswith("t-")


def test_keys_file_fallback_mode(tmp_path):
    ks = KeyStore()
    assert ks.backend() == "file"
    ks.set("anthropic", " sk-secret ")
    assert ks.get("anthropic") == "sk-secret" and ks.configured("anthropic")
    mode = stat.S_IMODE(os.stat(ks.path).st_mode)
    assert mode == 0o600
    assert str(tmp_path) not in str(ks.path)  # outside the project
    ks.delete("anthropic")
    assert not ks.configured("anthropic")
    with pytest.raises(InvalidParams):
        ks.set("anthropic", "")


def test_keys_env_fallback(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "from-env")
    assert KeyStore().get("anthropic") == "from-env"


def test_settings_roundtrip_and_validation(tmp_path):
    s = SettingsStore(tmp_path)
    assert s.get()["model"] == "mock/ekara-mock" and s.get()["local_only"] is False
    got = s.update({"model": "anthropic/claude-opus-5-5", "theme": "dark",
                    "budget": {"per_day_usd": 5}, "auto_run_accepted": True,
                    "providers": {"ollama": {"base_url": "http://localhost:11434/v1"}},
                    "review_model": "ollama/qwen3"})
    assert got["budget"] == {"per_day_usd": 5.0}
    assert got["providers"]["ollama"] == {"configured": True, "base_url": "http://localhost:11434/v1"}
    again = SettingsStore(tmp_path).get()
    assert again == got
    for bad in ({"theme": "pink"}, {"local_only": "yes"}, {"model": "nope"},
                {"budget": {"per_day_usd": -1}}, {"unknown": 1},
                {"providers": {"x": {"base_url": "ftp://x"}}}):
        with pytest.raises(InvalidParams):
            s.update(bad)
    assert "[providers.\"ollama\"]" in dumps_toml({"providers": {"ollama": {"base_url": "u"}}})


def test_prices_and_user_override(tmp_path, monkeypatch):
    rows, date = load_prices()
    assert rows["anthropic/claude-opus-5-5"] == {"input": 4.0, "output": 20.0,
                                                "cache_read": 0.4, "cache_write": 5.0,
                                                "context_window": 1000000}
    assert rows["mock/ekara-mock"]["input"] == 0.0 and date
    assert compute_cost({"input": 4.0, "output": 20.0}, {"input": 1_000_000, "output": 0,
                                                         "cache_read": 1_000_000}) == 4.4
    cfg = tmp_path / "cfg"
    cfg.mkdir()
    (cfg / "prices.toml").write_text('["openai/gpt-x"]\ninput = 1.0\noutput = 2.0\n')
    monkeypatch.setenv("EKARA_CONFIG_DIR", str(cfg))
    rows, date = load_prices()
    assert rows["openai/gpt-x"]["output"] == 2.0 and date.endswith("+user")


def test_review_families_and_parsing():
    from ekara_core.agent.review import family, mock_review, parse_review

    assert family("anthropic/claude-opus-5-5") == "anthropic"
    assert family("openrouter/google/gemini-4-neon") == "google"
    assert family("ollama/qwen3-coder:14b") == "qwen"
    assert family("openai/gpt-6") == "openai"
    assert family("lab/custom") == "lab"
    r = parse_review('Sure: {"verdict": "concerns", "findings": [{"severity": "high", '
                     '"line": 3, "kind": "leakage", "text": "fits on test"}]}')
    assert r["verdict"] == "concerns" and r["findings"][0]["severity"] == "high"
    with pytest.raises(ValueError):
        parse_review('{"verdict": "maybe"}')
    m = mock_review([{"kind": "python", "source": "df = df.dropna()\ns = df.sample(5)"}])
    assert m["verdict"] == "concerns" and {f["kind"] for f in m["findings"]} == {"silent_change", "seed"}


def test_small_counts_of_app_objects_are_not_figures():
    _, uncited = verify("I proposed 1 cell and 2 new proposals; 3 files changed. "
                        "Revenue grew by 12 and 250 cells were dropped.", "", get)
    assert uncited == ["12", "250"]


def test_reference_to_a_failed_run_without_a_figure_is_neutral():
    """DA-r5 minor 2: "Explore finished (error) ⟦run:…⟧" claims no number, so it is a
    valid reference to that run, marked with its status, not an invalid citation."""
    c = "c" * 32
    cites, uncited = verify(f"Explore finished (error) ⟦run:{c}⟧.", "", get)
    assert cites == [{"marker": f"⟦run:{c}⟧", "run_id": c, "figure": "", "valid": True,
                      "run_status": "error"}]
    assert uncited == []
    # a number claimed from a failed run is still invalid
    cites, _ = verify(f"It found 5 ⟦run:{c}⟧.", "", get)
    assert cites[0]["valid"] is False and cites[0]["reason"] == "run status is error"


def test_scientific_notation_is_one_figure():
    """DA-r5 minor 3: 1.198e+06 is one figure, checked at its own precision."""
    runs = {"e" * 32: ({"status": "ok"}, [{"output_type": "stream", "text": "1198386.5\n"}])}
    cites, uncited = verify(f"The total is 1.198e+06 ⟦run:{'e' * 32}⟧, not 2.5E-3.", "", runs.get)
    assert [(x["figure"], x["valid"]) for x in cites] == [("1.198e+06", True)]
    assert uncited == ["2.5E-3"]
    assert not figure_in_outputs("1.21e+06", runs["e" * 32][1])


def test_class_ids_are_not_uncited_figures():
    """CV-r6 minor 4: "class 0" and "class 2" were counted as uncited and buried 93.5%."""
    _, uncited = verify(
        "Recall is lowest for class 0 and class 2; accuracy is 93.5%. Epoch 12 had the best "
        "loss, on fold 3, row #5 and column 4 look odd, label 1 is rarer, id 7, step 2, cell 3.",
        "", get)
    assert uncited == ["93.5%"]


def test_the_identifier_rule_stays_narrow():
    # A wrongly ignored figure is worse than a wrongly flagged one: only a plain whole number
    # up to 1000, right after one of the words, is left out.
    _, uncited = verify(
        "class 0.5 of the data; class -1; class 12% share; class 1,200 rows; class 1001; "
        "there are 3 classes; 4 rows; subclass 7; classes 8 and 9; the class has 400 rows; "
        "class: 6; epochs 10.", "", get)
    assert uncited == ["0.5", "-1", "12%", "1,200", "1001", "3", "4", "7", "8", "9", "400", "6",
                       "10"]
