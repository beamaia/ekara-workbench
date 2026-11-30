import json

import pytest
from ekara_core.store import OutputStore, RunLog, RunRecord


def rec(cell, sess="s1", t="2026-01-01T00:00:00.000000+00:00"):
    return RunRecord("r-" + cell + t, cell, sess, "user", "ch", "ih", t, 0.1, "ok")


def test_output_store(tmp_path):
    s = OutputStore(tmp_path)
    s.save("a", "h1", [{"output_type": "stream", "name": "stdout", "text": "1\n"}])
    s.save("a", "h2", [])
    assert s.load("a", "h1")[0]["text"] == "1\n"
    assert s.load("a", "nope") is None
    assert s.latest("a") == ("h2", [])
    assert s.latest("zzz") is None


def test_output_store_lazy_dirs(tmp_path):
    root = tmp_path / "missing" / "store"
    s = OutputStore(root)
    assert s.load("a", "h") is None
    assert s.latest("a") is None
    assert not root.exists()


@pytest.mark.parametrize("bad", ["../x", "a/b", "a\\b", ".", ".."])
def test_output_store_rejects_unsafe_names(tmp_path, bad):
    s = OutputStore(tmp_path)
    with pytest.raises(ValueError):
        s.save(bad, "h", [])
    with pytest.raises(ValueError):
        s.save("a", bad, [])
    with pytest.raises(ValueError):
        s.load(bad, "h")
    with pytest.raises(ValueError):
        s.latest(bad)


def test_run_log_filters_and_survives_torn_line(tmp_path):
    log = RunLog(tmp_path / "runlog.jsonl")
    log.append(rec("a", t="2026-01-01T00:00:00.000000+00:00"))
    log.append(rec("a", sess="s2", t="2026-01-01T00:00:01.000000+00:00"))
    log.append(rec("b"))
    with open(tmp_path / "runlog.jsonl", "a") as f:
        f.write('{"run_id": "torn')
    assert len(log.records()) == 3
    assert len(log.records("a")) == 2
    assert log.last_for("a").session_id == "s2"
    assert log.last_for("a", session_id="s1").session_id == "s1"


def test_run_log_missing_file(tmp_path):
    log = RunLog(tmp_path / "sub" / "runlog.jsonl")
    assert log.records() == []
    assert log.last_for("a") is None


def test_run_log_skips_missing_fields_keeps_extra_keys_and_order(tmp_path):
    p = tmp_path / "sub" / "runlog.jsonl"
    log = RunLog(p)
    log.append(rec("a", t="t1"))
    first = json.loads(p.read_text().splitlines()[0])
    with open(p, "a", encoding="utf-8") as f:
        f.write(json.dumps({"run_id": "x"}) + "\n")
        f.write(json.dumps({**first, "started_at": "t1b", "extra": 1}) + "\n")
        f.write("[1, 2]\n")
        f.write("\n")
    log.append(rec("a", t="t2"))
    got = log.records()
    assert [r.started_at for r in got] == ["t1", "t1b", "t2"]
    assert got[0].error_name is None


def test_run_record_versions_and_notebook_default():
    r = rec("a")
    assert r.v == 1 and r.notebook == ""


def test_run_log_line_from_older_writer_is_kept(tmp_path):
    p = tmp_path / "runlog.jsonl"
    old = {k: v for k, v in rec("a").__dict__.items() if k not in ("v", "notebook")}
    p.write_text(json.dumps(old) + "\n")
    (got,) = RunLog(p).records()
    assert got.v == 1 and got.notebook == ""


def test_run_log_survives_invalid_utf8(tmp_path):
    p = tmp_path / "runlog.jsonl"
    log = RunLog(p)
    log.append(rec("a", t="t1"))
    with open(p, "ab") as f:
        f.write(b'{"run_id": "\xff\xfe broken\n')
    log.append(rec("a", t="t2"))
    assert [r.started_at for r in log.records()] == ["t1", "t2"]


def test_last_for_filters_by_notebook(tmp_path):
    log = RunLog(tmp_path / "runlog.jsonl")
    one = rec("a", t="t1")
    one.notebook = "one.py"
    two = rec("a", t="t2")
    two.notebook = "two.py"
    log.append(one)
    log.append(two)
    assert log.last_for("a").notebook == "two.py"
    assert log.last_for("a", notebook="one.py").started_at == "t1"
    assert log.last_for("a", session_id="s1", notebook="two.py").started_at == "t2"
    assert log.last_for("a", notebook="three.py") is None


def test_run_log_append_after_torn_line(tmp_path):
    p = tmp_path / "runlog.jsonl"
    log = RunLog(p)
    log.append(rec("a", t="t1"))
    with open(p, "a", encoding="utf-8") as f:
        f.write('{"run_id": "torn')
    log.append(rec("a", t="t2"))
    assert [r.started_at for r in log.records()] == ["t1", "t2"]
