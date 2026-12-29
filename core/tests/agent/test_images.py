"""CV-r1-06: the agent sees image outputs (vision providers), downscaled, counted."""

import base64
import io
import json

from ekara_core.agent.providers.openai_compat import wire_messages
from ekara_core.project.service import ProjectService
from PIL import Image

from .stubs import Scripted, anthropic_sse


def _png(w, h, color=(200, 30, 30)):
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, format="PNG")
    return buf.getvalue()


def _project(tmp_path):
    (tmp_path / "nb.py").write_text("# %% id=c000001\nshow()\n")
    svc = ProjectService(tmp_path, start_watcher=False)
    run_id = "ab" * 16
    media = svc.runs.dir / run_id / "media"
    media.mkdir(parents=True)
    (media / "1.png").write_bytes(_png(3136, 1000))
    outputs = [
        {"output_type": "display_data", "metadata": {}, "data": {
            "application/vnd.ekara.image-ref+json": {"url": f"/media/{run_id}/1.png", "mime": "image/png",
                                                      "width": 3136, "height": 1000, "bytes": 1},
            "text/plain": "<image>"}},
        {"output_type": "display_data", "metadata": {}, "data": {
            "image/png": base64.b64encode(_png(64, 32)).decode(), "text/plain": "<Figure>"}},
    ]
    svc.runs.record({"run_id": run_id, "cell_id": "c000001", "notebook": "nb.py", "status": "ok",
                     "started_at": "2026-12-28T00:00:00", "duration_s": 0.1,
                     "actor": {"kind": "user"}}, "show()", outputs)
    return svc, run_id


def test_anthropic_agent_receives_images(tmp_path):
    svc, _run_id = _project(tmp_path)
    try:
        stub = Scripted([
            anthropic_sse([{"type": "tool_use", "id": "toolu_1", "name": "cell_read_output",
                            "input": {"cell_id": "c000001"}}], "tool_use",
                          {"input_tokens": 10, "output_tokens": 5}),
            anthropic_sse([{"type": "text", "text": "Two images: a red band and a small red box."}],
                          "end_turn", {"input_tokens": 10, "output_tokens": 5}),
        ])
        svc.keys.set("anthropic", "k")
        svc.settings.update({"model": "anthropic/claude-opus-5-5"})
        svc.agent.http_client = stub.client()
        turn = svc.agent.wait(svc.agent.send("nb.py", "What do the figures show?")["turn_id"], 30)
        assert turn["status"] == "ok", turn.get("error")
        result = stub.json(1)["messages"][-1]["content"][0]
        assert result["type"] == "tool_result"
        images = [c for c in result["content"] if c["type"] == "image"]
        assert len(images) == 2
        big = Image.open(io.BytesIO(base64.b64decode(images[0]["source"]["data"])))
        assert max(big.size) == 1568 and big.size == (1568, 500)
        assert json.loads(result["content"][0]["text"])["images_attached"] == 2
        ctx = [b for b in svc.agent.turn_get(turn["turn_id"])["context"] if b["kind"] == "image"]
        assert len(ctx) == 2 and ctx[0]["tokens"] == -(-1568 * 500 // 750)
        # Logged payloads keep the text exact but not megabytes of base64.
        logged = json.dumps(turn["requests"][1])
        assert "<base64 image" in logged and images[0]["source"]["data"] not in logged
    finally:
        svc.close()


def test_mock_gets_count_only(tmp_path):
    svc, _run_id = _project(tmp_path)
    try:
        rt = type("RT", (), {"vision": False})()
        turn = {"notebook": "nb.py", "thread_id": "th-x"}
        out = svc.agent._tool_cell_read_output(turn, rt, {"cell_id": "c000001"})
        assert "_images" not in out and out["digest"]["images"] == 2
        assert out["digest"]["image_sizes"][0] == [3136, 1000]
        assert "cannot see images" in out["images_note"]
    finally:
        svc.close()


def test_openai_images_follow_tool_messages():
    msgs = [{"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": [
        {"type": "text", "text": "{}"},
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "QUJD"}}]}]}]
    wire = wire_messages("sys", msgs)
    assert wire[1] == {"role": "tool", "tool_call_id": "t1", "content": "{}"}
    assert wire[2]["role"] == "user"
    assert wire[2]["content"][1]["image_url"]["url"] == "data:image/png;base64,QUJD"


def test_tool_call_event_says_model_cannot_see_images(tmp_path):
    """CV-r2-06: a non-vision model's cell_read_output carries a visible note."""
    from ekara_core.events import Recorder

    svc, _run_id = _project(tmp_path)
    try:
        rec = Recorder(svc.bus)
        rt = type("RT", (), {"vision": False, "stop": None, "waiting_job": None})()
        turn = {"turn_id": "t-x", "notebook": "nb.py", "thread_id": "th-x", "tool_calls": [],
                "context": []}
        svc.agent._run_tool(turn, rt, {"id": "toolu_1", "name": "cell_read_output",
                                       "input": {"cell_id": "c000001"}})
        done = next(e for e in rec.of("agent.tool_call") if e["status"] == "done")
        assert done["images"] == {"count": 2, "seen": False,
                                  "note": "This model can't see images; it got their size and type only."}
        assert "2 image(s) not visible to this model" in done["result_summary"]
        assert turn["tool_calls"][0]["images"]["seen"] is False

        rt.vision = True
        svc.agent._run_tool(turn, rt, {"id": "toolu_2", "name": "cell_read_output",
                                       "input": {"cell_id": "c000001"}})
        done = [e for e in rec.of("agent.tool_call") if e["status"] == "done"][1]
        assert done["images"] == {"count": 2, "seen": True}
    finally:
        svc.close()
