"""Output collection rules, driven with synthetic iopub messages (no kernel)."""

from ekara_core.kernel import _Collector


def msg(msg_type, **content):
    return {"header": {"msg_type": msg_type}, "parent_header": {}, "content": content}


def stream(text):
    return msg("stream", name="stdout", text=text)


def display(text):
    return msg("display_data", data={"text/plain": text}, metadata={})


def test_clear_output_wait_clears_before_next_output():
    c = _Collector(1000)
    c.add(stream("a"))
    c.add(msg("clear_output", wait=True))
    assert [o["text"] for o in c.outputs] == ["a"]
    c.add(display("b"))
    assert [o["output_type"] for o in c.outputs] == ["display_data"]


def test_clear_output_resets_budget_and_truncation():
    c = _Collector(100)
    c.add(stream("x" * 150))
    assert c.outputs[-1]["text"].startswith("[ekara] output truncated")
    c.add(msg("clear_output", wait=False))
    assert c.outputs == []
    c.add(stream("y" * 50))
    assert c.outputs == [{"output_type": "stream", "name": "stdout", "text": "y" * 50}]


def test_outputs_after_budget_are_dropped_but_error_is_kept():
    c = _Collector(100)
    c.add(display("z" * 200))
    c.add(stream("more"))
    c.add(msg("error", ename="E", evalue="v", traceback=["tb"]))
    # Errors are always kept, after the marker; the dropped outputs are counted.
    assert [o["output_type"] for o in c.outputs] == ["stream", "error"]
    assert c.outputs[0]["text"] == "[ekara] output truncated after 100 bytes\n"
    assert c.error is not None and c.error.ename == "E"
    assert c.truncated and c.dropped_outputs == 2
    c.finish()
    assert "in 2 more output(s) were not kept" in c.outputs[0]["text"]


def test_update_display_data_is_ignored():
    c = _Collector(1000)
    c.add(msg("update_display_data", data={"text/plain": "u"}, metadata={}, transient={}))
    assert c.outputs == []
