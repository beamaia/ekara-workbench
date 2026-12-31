from scripts.check_cargo_licenses import crate_packages
from scripts.check_licenses import find_violations


def test_crates_are_checked_with_the_same_rule():
    metadata = {"packages": [
        {"name": "tauri", "version": "2.13.1", "license": "Apache-2.0 OR MIT"},
        {"name": "bad", "version": "0.1.0", "license": "GPL-3.0-only"},
        {"name": "glib-ish", "version": "1.0.0", "license": "LGPL-2.1-or-later"},
        {"name": "odd", "version": "1.0.0", "license": None, "license_file": "LICENSE.txt"},
    ]}
    pkgs = crate_packages(metadata)
    assert pkgs[3]["License"] == "license file: LICENSE.txt"
    assert find_violations(pkgs) == ["bad 0.1.0: GPL-3.0-only"]
