import threading
import time

import pytest
from ekara_core.kernel import KernelSession

pytestmark = pytest.mark.kernel


@pytest.fixture
def k():
    with KernelSession() as s:
        yield s


def test_result_stream_and_state(k):
    assert k.execute("x = 41").status == "ok"
    r = k.execute("print('hi'); x + 1")
    assert r.outputs[0] == {"output_type": "stream", "name": "stdout", "text": "hi\n"}
    assert r.outputs[1]["data"]["text/plain"] == "42"


def test_error(k):
    r = k.execute("1/0")
    assert r.status == "error" and r.error.ename == "ZeroDivisionError"


def test_interrupt_from_other_thread_keeps_kernel(k):
    threading.Timer(0.5, k.interrupt).start()
    r = k.execute("import time\nwhile True: time.sleep(0.05)", timeout=30)
    assert r.status == "interrupted"
    assert k.execute("1").status == "ok"


def test_timeout_interrupts(k):
    r = k.execute("import time; time.sleep(5)", timeout=0.5)
    assert r.status == "interrupted"
    assert r.duration_s < 3
    assert k.execute("1").status == "ok"


def test_death_is_detected_and_restart_recovers(k):
    first = k.session_id
    assert k.execute("import os; os._exit(1)", timeout=20).status == "died"
    assert not k.is_alive()
    k.restart()
    assert k.session_id != first and k.execute("1").status == "ok"


def test_output_is_capped():
    with KernelSession(max_output_bytes=1000) as s:
        r = s.execute("for _ in range(100): print('x' * 100)")
    text = "".join(o["text"] for o in r.outputs if o["output_type"] == "stream")
    assert len(text.encode()) <= 1000 + 120
    assert r.outputs[-1]["text"].startswith("[ekara] output truncated after 1000 bytes:")
    assert "were not kept" in r.outputs[-1]["text"] and r.truncated


def test_cwd_sets_kernel_working_directory(tmp_path):
    with KernelSession(cwd=tmp_path) as s:
        r = s.execute("import os; os.getcwd()")
    assert r.outputs[0]["data"]["text/plain"] == repr(str(tmp_path.resolve()))


def test_timeout_fires_despite_continuous_output():
    with KernelSession(max_output_bytes=1000) as s:
        t0 = time.monotonic()
        r = s.execute("while True: print('x' * 100, flush=True)", timeout=1)
        assert time.monotonic() - t0 < 7
        assert r.status == "interrupted"
        assert s.execute("1").status == "ok"


def test_rich_outputs_are_capped():
    import json

    with KernelSession(max_output_bytes=2000) as s:
        r = s.execute(
            "from IPython.display import HTML, display\n"
            "for i in range(500): display(HTML('<b>x</b>'))"
        )
    marker = r.outputs[-1]
    assert marker["text"].startswith("[ekara] output truncated after 2000 bytes")
    assert sum(o.get("text", "").startswith("[ekara] output truncated") for o in r.outputs) == 1
    total = sum(len(json.dumps(o).encode()) for o in r.outputs)
    assert total <= 2000 + len(json.dumps(marker).encode())


def test_clear_output_clears_collected_outputs():
    with KernelSession() as s:
        r = s.execute(
            "from IPython.display import clear_output\n"
            "for i in range(5):\n    clear_output()\n    print(i)"
        )
    assert r.outputs == [{"output_type": "stream", "name": "stdout", "text": "4\n"}]
