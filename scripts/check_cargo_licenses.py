"""Fail if any Rust crate of the desktop app (desktop/src-tauri) is GPL or AGPL licensed.

The same rule as check_licenses.py (LGPL is allowed); crates on every platform are checked,
not only the one running the check. Needs cargo.
"""

import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:  # also runnable as `python scripts/check_cargo_licenses.py`
    sys.path.insert(0, str(REPO))

from scripts.check_licenses import find_violations

MANIFEST = REPO / "desktop" / "src-tauri" / "Cargo.toml"


def crate_packages(metadata: dict) -> list[dict[str, str]]:
    return [
        {"Name": p["name"], "Version": p["version"],
         "License": p.get("license") or ("license file: " + p["license_file"] if p.get("license_file") else "UNKNOWN")}
        for p in metadata["packages"]
    ]


def main() -> int:
    out = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--manifest-path", str(MANIFEST)],
        check=True, capture_output=True, text=True, encoding="utf-8",
    ).stdout
    packages = crate_packages(json.loads(out))
    violations = find_violations(packages)
    for v in violations:
        print(v)
    print(f"{len(packages)} crates checked, {len(violations)} violation(s)")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
