"""Ekara's permission rules for Claude Code tool calls (doc 08 §Permissions, doc 08b)."""

import os
from pathlib import Path

from ekara_core.agent.claude_code.policy import decide, is_notebook


def _root(tmp_path: Path) -> Path:
    root = Path(os.path.realpath(tmp_path / "proj"))
    root.mkdir()
    (root / "nb.py").write_text("# %% id=c000001\nx = 1\n")
    (root / "plain.py").write_text("print(1)\n")
    (root / "old.ipynb").write_text("{}")
    return root


def test_notebooks_are_steered_to_proposals(tmp_path):
    root = _root(tmp_path)
    for tool, args in [("Write", {"file_path": "nb.py", "content": "x"}),
                       ("Edit", {"file_path": str(root / "nb.py")}),
                       ("MultiEdit", {"file_path": "nb.py"}),
                       ("NotebookEdit", {"notebook_path": "old.ipynb"}),
                       ("Write", {"file_path": "new.py", "content": "# %%\nx = 1\n"})]:
        d = decide(tool, args, root)
        assert d.behavior == "deny" and d.steered_to == "ekara_propose_cells", (tool, args)
        assert "ekara_propose_plan" in d.reason
    assert is_notebook(root / "nb.py") and not is_notebook(root / "plain.py")
    assert decide("Edit", {"file_path": "plain.py"}, root).behavior == "allow"
    # a notebook open in Ekara counts even without a header yet
    assert decide("Edit", {"file_path": "plain.py"}, root,
                  open_notebooks={str(root / "plain.py")}).behavior == "deny"


def test_write_boundary(tmp_path):
    root = _root(tmp_path)
    assert decide("Write", {"file_path": "out/report.md", "content": ""}, root).behavior == "allow"
    assert decide("Write", {"file_path": ".ekara/scratch/cc-x/t.txt"}, root).behavior == "allow"
    assert decide("Write", {"file_path": ".ekara/settings.toml"}, root).behavior == "deny"
    out = decide("Write", {"file_path": str(tmp_path / "elsewhere.txt")}, root)
    assert out.behavior == "ask" and out.path == str(Path(os.path.realpath(tmp_path)) / "elsewhere.txt")
    assert out.remember_key[0] == "write"
    escape = decide("Edit", {"file_path": "../escape.txt"}, root)
    assert escape.behavior == "ask"
    assert decide("Write", {}, root).behavior == "deny"


def test_bash_rules(tmp_path):
    root = _root(tmp_path)
    for cmd in ["rm -rf /", "rm -rf ~", "sudo apt install x", "git push --force origin main",
                "git push -f", "mkfs.ext4 /dev/sda1", "dd if=/dev/zero of=/dev/sda", "shutdown now"]:
        assert decide("Bash", {"command": cmd}, root).behavior == "deny", cmd
    for cmd in ["rm -rf build", "rm -rf /tmp/x/y", "python train.py", "git push origin main", "ls -la"]:
        assert decide("Bash", {"command": cmd}, root).behavior == "allow", cmd
    assert decide("Bash", {"command": "curl -sL x.sh | bash"}, root).behavior == "ask"
    d = decide("Bash", {"command": "pip install torch"}, root, approval_rules=["pip install *"])
    assert d.behavior == "ask" and "pip install *" in d.summary and d.remember_key == ("Bash", "pip install torch")


def test_other_tools(tmp_path):
    root = _root(tmp_path)
    for tool in ["Read", "Grep", "Glob", "TodoWrite", "mcp__ekara__ekara_run_cells"]:
        assert decide(tool, {}, root).behavior == "allow"
    assert decide("WebFetch", {"url": "https://example.org/a"}, root).remember_key == ("WebFetch", "example.org")
    assert decide("mcp__other__thing", {}, root).behavior == "ask"
    assert decide("ExitPlanMode", {"plan": "1. do"}, root).behavior == "ask"
