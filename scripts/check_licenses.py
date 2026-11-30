"""Fail if any installed dependency is licensed under GPL or AGPL (LGPL is allowed)."""

import json
import re
import subprocess
import sys

_COPYLEFT = re.compile(r"\bA?GPL|GNU (Affero )?General Public")


def find_violations(packages: list[dict[str, str]]) -> list[str]:
    return [
        f"{p['Name']} {p['Version']}: {p['License']}"
        for p in packages
        if _COPYLEFT.search(p["License"])
    ]


def main() -> int:
    out = subprocess.run(
        ["pip-licenses", "--format=json", "--from=mixed"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    violations = find_violations(json.loads(out))
    for v in violations:
        print(v)
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
