"""Cross-boundary (DA-r6 M1, MLE-r6-02): the chip the app draws for each citation marker
is the core's verdict for that same citation. The core's `verify` checks an answer, then
the app's own renderer (app/src/lib/markdown.ts, run by node) draws it, and every chip is
compared with its citation, in order. Skipped when node, its TypeScript support or the
app's node_modules are missing."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from ekara_core.agent.citations import verify

APP = Path(__file__).resolve().parents[2] / "app"
MARKDOWN = APP / "src" / "lib" / "markdown.ts"

# Lets node import the app's extensionless relative imports ("./citations").
HOOK = """
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (e) {
    if ((spec.startsWith("./") || spec.startsWith("../")) && !/\\.\\w+$/.test(spec)) return next(spec + ".ts", ctx);
    throw e;
  }
}
"""
RENDER = """
import { register } from "node:module";
import { readFileSync } from "node:fs";
register(%(hook)s);
const { renderAnswer } = await import(%(markdown)s);
const cases = JSON.parse(readFileSync(0, "utf8"));
const out = cases.map(([answer, citations, uncited]) => {
  const html = renderAnswer(answer, { citations, uncited, verified: true });
  return [...html.matchAll(/<button type="button" class="ek-cite ([^"]+)" data-run="([^"]*)" title="([^"]*)"/g)]
    .map((m) => [m[1], m[2], m[3]]);
});
process.stdout.write(JSON.stringify(out));
"""

A, B, F = "a1" * 16, "b2" * 16, "f3" * 16
RUNS = {
    A: ({"status": "ok"}, [{"output_type": "stream", "name": "stdout",
                            "text": "country revenue\nUS 356,048.28\nDE 120,431.57\n"}]),
    B: ({"status": "ok"}, [{"output_type": "stream", "name": "stdout",
                            "text": "[[440, 113], [260, 188]] 1001\n"}]),
    F: ({"status": "error"}, []),
}

ANSWERS = [
    # DA-r6 M1: one run cited five times, three of them wrong
    (f"US has 356,048.28 ⟦run:{A}⟧, Germany 120,431.57 ⟦run:{A}⟧. France is 999,999.00 ⟦run:{A}⟧, "
     f"the total is 476,479.85 ⟦run:{A}⟧ and clean revenue 1,195,000.00 ⟦run:{A}⟧."),
    # MLE-r6-02, both orders
    f"over 1001 test rows ⟦run:{B}⟧. True negatives: 999 ⟦run:{B}⟧",
    f"True negatives: 999 ⟦run:{B}⟧, over 1001 test rows ⟦run:{B}⟧",
    # markdown pieces, two runs interleaved, and a reference to a failed run
    (f"- **US**: 356,048.28 ⟦run:{A}⟧\n- *TN*: 440 ⟦run:{B}⟧, *FP*: 114 ⟦run:{B}⟧\n\n"
     f"The retry failed ⟦run:{F}⟧. Rows: 1001 ⟦run:{B}⟧"),
]
# A marker the answer shows as code is counted by the core but drawn as text.
IN_CODE = (f"Cite as `⟦run:{B}⟧`. Rows: 999 ⟦run:{B}⟧, then 1001 ⟦run:{B}⟧", 1)


def _node_render(tmp_path, cases):
    node = shutil.which("node")
    if node is None or not (APP / "node_modules" / "markdown-it").is_dir():
        pytest.skip("node or app/node_modules is not available")
    hook = tmp_path / "hook.mjs"
    hook.write_text(HOOK)
    script = tmp_path / "render.mjs"
    script.write_text(RENDER % {"hook": json.dumps(hook.as_uri()),
                                "markdown": json.dumps(MARKDOWN.as_uri())})
    r = subprocess.run([node, str(script)], check=False, input=json.dumps(cases), capture_output=True,
                       text=True, timeout=60)
    if r.returncode != 0 and ("ERR_UNKNOWN_FILE_EXTENSION" in r.stderr
                              or "strip-types" in r.stderr):
        pytest.skip("this node cannot run TypeScript")
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _state(c):
    if c["valid"] and c.get("run_status"):
        return "is-ref"
    return "is-valid" if c["valid"] else "is-invalid"


def test_each_chip_shows_its_own_citations_verdict(tmp_path):
    cases, verdicts = [], []
    for answer in ANSWERS + [IN_CODE[0]]:
        cites, uncited = verify(answer, "", lambda rid: RUNS.get(rid))
        cases.append([answer, cites, uncited])
        verdicts.append(cites)
    drawn = _node_render(tmp_path, cases)
    for i, (cites, chips) in enumerate(zip(verdicts, drawn, strict=True)):
        if i == len(ANSWERS):
            cites = cites[IN_CODE[1]:]  # the first marker is in code: no chip
        assert [(c["run_id"], _state(c)) for c in cites] == [(ch[1], ch[0]) for ch in chips], i
        for c, (_, _, title) in zip(cites, chips, strict=True):
            if _state(c) == "is-valid":
                assert title.startswith(f"Verified: {c['figure']} appears in run"), (i, title)
            elif _state(c) == "is-invalid":
                assert title.startswith("Not verified:") and "Verified:" not in title, (i, title)
    # the cases do test something: the core has right and wrong figures cited to one run
    assert [c["valid"] for c in verdicts[0]] == [True, True, False, False, False]
    assert [c["valid"] for c in verdicts[1]] == [True, False]
