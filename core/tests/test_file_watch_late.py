"""CI flakes (test_own_saves_do_not_reload, test_ipynb_is_read_only): on macOS and slow
runners the watcher reports a file written just before it started seconds later, as a
create. Driven by hand here, so the order is the slow runner's every time."""

import time

from ekara_core.project.service import ProjectService


def _started(tmp_path):
    svc = ProjectService(tmp_path, start_watcher=False)
    fa = svc.files
    fa._watch_t0_ns = time.time_ns()
    getattr(fa, "_snapshot_existing", lambda: None)()  # what the watcher thread does first
    return svc, fa


def test_a_late_report_of_a_file_from_before_the_watch_is_not_an_event(tmp_path):
    nb = tmp_path / "nb.py"
    nb.write_text("# %%\na = 1\n")
    time.sleep(0.01)
    svc, fa = _started(tmp_path)
    try:
        fa._handle({(1, str(nb))})  # the late "added" for the fixture's own write
        assert fa.events() == []
        # FSEvents keeps the created flag: a real later write is a modify, not a create.
        nb.write_text("# %%\na = 2\n")
        fa._handle({(1, str(nb))})
        assert [e["op"] for e in fa.events()] == ["modify"]
        # a file made after the watch started is still a create
        new = tmp_path / "new.csv"
        new.write_text("x\n1\n")
        fa._handle({(1, str(new))})
        assert (fa.events()[0]["op"], fa.events()[0]["path"]) == ("create", "new.csv")  # newest first
    finally:
        svc.close()


def test_a_file_deleted_and_made_again_is_a_create(tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("one")
    time.sleep(0.01)
    svc, fa = _started(tmp_path)
    try:
        f.unlink()
        fa._handle({(3, str(f))})
        f.write_text("two")
        fa._handle({(1, str(f))})
        assert [e["op"] for e in fa.events()] == ["create", "delete"]  # newest first
    finally:
        svc.close()


def test_a_file_made_and_removed_between_two_looks_is_not_logged(tmp_path):
    """test_kernel_tmpdir_is_scratch flaked: tempfile's probe file in the kernel's TMPDIR was
    created and deleted in one batch, and logged as a delete with no run."""
    svc, fa = _started(tmp_path)
    try:
        probe = tmp_path / "tmpab12cd"
        fa._handle({(3, str(probe))})  # what "latest change wins" leaves of add + delete
        assert fa.events() == []
    finally:
        svc.close()
