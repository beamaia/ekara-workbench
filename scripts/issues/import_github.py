"""Create Ekara's labels, milestones and issues on GitHub from docs/issues/issues.json.

Idempotent: an issue whose title starts with the same "[ID]" is skipped, and existing
labels and milestones are reused. Uses the authenticated `gh` CLI.

    python3 scripts/issues/import_github.py --repo OWNER/NAME            # dry run
    python3 scripts/issues/import_github.py --repo OWNER/NAME --apply
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "docs/issues/issues.json"
COLORS = {"area": "1d76db", "priority": "d93f0b", "phase": "5319e7", "persona": "0e8a16", "mvp-blocker": "b60205"}


def gh(args: list[str], apply: bool) -> str:
    if not apply:
        print("would run: gh", " ".join(args))
        return ""
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--apply", action="store_true", help="actually create things (default: dry run)")
    a = ap.parse_args()
    data = json.loads(DATA.read_text(encoding="utf-8"))
    repo = ["--repo", a.repo]

    labels = sorted({lab for i in data["issues"] for lab in i["labels"]})
    for lab in labels:
        color = COLORS.get(lab.split("/")[0], "cccccc")
        gh(["label", "create", lab, "--color", color, "--force", *repo], a.apply)

    existing_ms = set()
    if a.apply:
        out = gh(["api", f"repos/{a.repo}/milestones?state=all&per_page=100", "--jq", ".[].title"], True)
        existing_ms = set(out.splitlines())
    for m in data["milestones"].values():
        if m["title"] not in existing_ms:
            gh(["api", f"repos/{a.repo}/milestones", "-f", f"title={m['title']}",
                "-f", f"description={m['acceptance'][:1000]}",
                "-f", f"state={'closed' if m['done'] else 'open'}"], a.apply)

    existing = set()
    if a.apply:
        out = gh(["issue", "list", "--state", "all", "--limit", "1000", "--json", "title",
                  "--jq", ".[].title", *repo], True)
        existing = {t.split("]")[0] + "]" for t in out.splitlines() if t.startswith("[")}
    for i in data["issues"]:
        if f"[{i['id']}]" in existing:
            continue
        ms_title = data["milestones"][i["milestone"]]["title"]
        body = i["body"].replace("](../design/", f"](https://github.com/{a.repo}/blob/main/docs/design/")
        args = ["issue", "create", "--title", i["title"], "--body", body, "--milestone", ms_title, *repo]
        for lab in i["labels"]:
            args += ["--label", lab]
        url = gh(args, a.apply).strip()
        if i["state"] == "closed" and url:
            gh(["issue", "close", url, "--reason", "completed", *repo], a.apply)
    print("done" if a.apply else "dry run complete; add --apply to create")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
