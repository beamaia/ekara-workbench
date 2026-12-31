"""Ekara's permission rules for Claude Code tool calls (doc 08 §Permissions, doc 08b).

One function, `decide`, is used both by the PreToolUse hook and by `can_use_tool`, so
the rules hold whatever permission rules the user's own Claude Code settings carry:

- read-only tools: allowed;
- Write, Edit, MultiEdit, NotebookEdit on an Ekara notebook: denied, and the model is
  steered to `ekara_propose_cells` / `ekara_propose_plan`;
- those tools inside the project: allowed (except Ekara's own state in `.ekara/`,
  where only the scratch folder is writable); outside the project: ask the user;
- Bash: a deny list, then the "requires approval" rules (built in plus the project's
  `claude_code.bash_approval` setting), otherwise allowed;
- anything else (WebFetch, WebSearch, other MCP servers' tools...): ask the user.
"""

from __future__ import annotations

import fnmatch
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

READ_TOOLS = frozenset({
    "Read", "Grep", "Glob", "LS", "NotebookRead", "TodoWrite", "Task", "Agent",
    "BashOutput", "KillShell", "KillBash", "ListMcpResourcesTool", "ReadMcpResourceTool",
    "ToolSearch",
})
WRITE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
MCP_PREFIX = "mcp__ekara__"
# The PreToolUse hook covers the tools whose rules must hold in every mode.
HOOK_MATCHER = "Write|Edit|MultiEdit|NotebookEdit|Bash"

STEER = ("Ekara notebooks are not edited directly: {path} is an Ekara notebook. "
         "Use ekara_propose_cells for one or a few cells, or ekara_propose_plan for "
         "multi-step work; the user reviews the proposal and accepts all or part of it.")

# Commands that are never run, whoever asks.
_DENY = [
    (re.compile(r"\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*\s+|-[a-zA-Z]*\s+)*(--no-preserve-root\s+)?"
                r"(/|/\*|~|~/|\$HOME|\$HOME/)(\s|$|;|&|\|)"), "deletes the filesystem root or home folder"),
    (re.compile(r"\bgit\s+push\b.*(\s--force(\s|$)|\s-f(\s|$)|\s\+\S)"), "force-pushes"),
    (re.compile(r"(^|[\s;&|])sudo\s"), "runs as root"),
    (re.compile(r"\bmkfs(\.\w+)?\b"), "formats a disk"),
    (re.compile(r"\bdd\b.*\bof=/dev/"), "writes to a raw device"),
    (re.compile(r">\s*/dev/(sd|nvme|disk|hd)"), "writes to a raw device"),
    (re.compile(r":\(\)\s*\{\s*:\|:&\s*\};:"), "is a fork bomb"),
    (re.compile(r"\bchmod\s+-R\s+0?777\s+/(\s|$)"), "opens up the whole filesystem"),
    (re.compile(r"(^|[\s;&|])(shutdown|reboot|halt)(\s|$)"), "shuts the machine down"),
]
# Built-in "requires approval" rules: piping a download into a shell.
_APPROVE = [
    (re.compile(r"\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|k)?sh\b"), "pipes a download into a shell"),
]


@dataclass
class Decision:
    """allow, deny, or ask (the user is asked through `agent.permission_request`)."""

    behavior: str
    reason: str = ""
    path: str | None = None
    steered_to: str | None = None
    remember_key: tuple[str, ...] = field(default_factory=tuple)
    summary: str = ""


def is_notebook(path: Path, content: str | None = None) -> bool:
    """An Ekara notebook: `.ipynb`, or a `.py` whose text has a `# %%` cell header."""
    if path.suffix == ".ipynb":
        return True
    if path.suffix != ".py":
        return False
    text = None
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(65536)
    except OSError:
        text = None
    for t in (text, content):
        if t and any(line.startswith("# %%") for line in t.splitlines()):
            return True
    return False


def _target(tool: str, args: dict[str, Any]) -> str | None:
    for key in ("file_path", "notebook_path", "path"):
        v = args.get(key)
        if isinstance(v, str) and v:
            return v
    return None


def _inside(root: Path, p: Path) -> bool:
    return p == root or root in p.parents


def decide(tool: str, args: Any, root: Path, *, approval_rules: list[str] | None = None,
           open_notebooks: set[str] | None = None) -> Decision:
    """The decision for one tool call. `root` is the resolved project root."""
    args = args if isinstance(args, dict) else {}
    if tool in READ_TOOLS or tool.startswith(MCP_PREFIX):
        return Decision("allow", "read-only or Ekara tool")
    if tool in WRITE_TOOLS:
        raw = _target(tool, args)
        if raw is None:
            return Decision("deny", f"{tool} needs a file path")
        p = Path(raw) if os.path.isabs(raw) else root / raw
        real = Path(os.path.realpath(p))
        content = args.get("content") if isinstance(args.get("content"), str) else None
        if (open_notebooks and str(real) in open_notebooks) or is_notebook(real, content):
            shown = real.relative_to(root).as_posix() if _inside(root, real) else str(real)
            steer = "ekara_propose_cells"
            return Decision("deny", STEER.format(path=shown), path=str(real), steered_to=steer)
        if _inside(root, real):
            parts = real.relative_to(root).parts
            if parts and parts[0] == ".ekara" and (len(parts) < 3 or parts[1] != "scratch"):
                return Decision("deny", "Ekara's own state in .ekara/ is not written by tools; "
                                        "temporary files go in $TMPDIR", path=str(real))
            return Decision("allow", "inside the project", path=str(real))
        return Decision("ask", "outside the project", path=str(real),
                        remember_key=("write", str(real.parent)),
                        summary=f"{tool} {real} (outside the project folder)")
    if tool == "Bash":
        cmd = args.get("command") if isinstance(args.get("command"), str) else ""
        for pat, why in _DENY:
            if pat.search(cmd):
                return Decision("deny", f"Ekara does not run this command: it {why}.")
        for pat, why in _APPROVE:
            if pat.search(cmd):
                return Decision("ask", f"it {why}", remember_key=("Bash", cmd),
                                summary=f"Bash: {cmd[:300]} (it {why})")
        for rule in approval_rules or []:
            if isinstance(rule, str) and rule and (fnmatch.fnmatchcase(cmd, rule) or
                                                  fnmatch.fnmatchcase(cmd.strip(), rule)):
                return Decision("ask", f"matches the approval rule {rule!r}",
                                remember_key=("Bash", cmd),
                                summary=f"Bash: {cmd[:300]} (matches your rule {rule!r})")
        return Decision("allow", "Bash inside the project")
    if tool == "ExitPlanMode":
        plan = args.get("plan") if isinstance(args.get("plan"), str) else ""
        return Decision("ask", "Claude Code finished planning", remember_key=("ExitPlanMode",),
                        summary="Claude Code finished planning and wants to start making changes"
                                + (f":\n{plan[:1500]}" if plan else ""))
    if tool in ("WebFetch", "WebSearch"):
        target = args.get("url") or args.get("query") or ""
        host = urlparse(target).hostname if tool == "WebFetch" else None
        return Decision("ask", "reaches the network", remember_key=(tool, host or ""),
                        summary=f"{tool}: {str(target)[:300]}")
    return Decision("ask", "not covered by Ekara's rules", remember_key=(tool,),
                    summary=f"{tool} (a tool Ekara has no rule for)")
