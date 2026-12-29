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
