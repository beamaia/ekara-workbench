from scripts.check_licenses import find_violations


def test_flags_gpl_and_agpl_but_not_lgpl_or_unknown():
    pkgs = [
        {"Name": "a", "Version": "1", "License": "GPL-3.0"},
        {"Name": "b", "Version": "2", "License": "GNU Affero General Public License v3"},
        {"Name": "c", "Version": "1", "License": "MIT"},
        {"Name": "d", "Version": "1", "License": "LGPL-2.1"},
        {"Name": "e", "Version": "1", "License": "GNU Lesser General Public License v3"},
        {"Name": "f", "Version": "1", "License": "UNKNOWN"},
    ]
    assert find_violations(pkgs) == ["a 1: GPL-3.0", "b 2: GNU Affero General Public License v3"]
