import pytest


@pytest.fixture(autouse=True)
def _isolated_config(tmp_path_factory, monkeypatch):
    """Keys and user price overrides go to a temp dir, never to the real home."""
    cfg = tmp_path_factory.mktemp("ekara-config")
    monkeypatch.setenv("EKARA_CONFIG_DIR", str(cfg))
    monkeypatch.setenv("EKARA_NO_KEYRING", "1")
    for var in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(var, raising=False)
