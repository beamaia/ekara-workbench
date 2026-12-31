"""Citation verification (TR-01), in code, whichever model is speaking.

A citation is a marker `⟦run:<run_id>⟧` placed right after a figure. It is valid when
the run exists, finished `ok`, and the figure appears in that run's output (as text or
as a value in a table, profile or other JSON output) at the precision the figure was
written with. Integers must match exactly (after rounding the output to whole
numbers); a figure with d decimals matches an output value that rounds to it at d
decimals, or agrees to 4 significant digits. A percentage also matches the fraction
(12.5% matches 0.125). Scientific notation is one figure at its own precision
(1.198e+06 matches 1198386.5). A marker with no figure before it is a reference: valid
whenever the run exists, whatever its status; a citation of a run that did not finish
`ok` carries `run_status`.

Figures without a valid citation are listed as uncited, except numbers that already
appear in the user's own message, small counts of app objects ("1 cell",
"2 proposals", "3 files"; DA-r1-05), and small whole numbers that name something
rather than measure it: "class 0", "epoch 12", "fold 3", "row 5" (CV-r6 minor 4). That
rule is kept narrow on purpose, because a figure wrongly left out is worse than one
wrongly flagged: the word comes right before the number, the number is a plain whole
number up to 1000 (no sign, separator, decimals or %), and only these words count.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from typing import Any

MARKER = re.compile(r"⟦run:([^⟧\s]*)⟧")
# 1,234,567.89 | 1234.5 | -3 | 12.5% | 1.198e+06 (not part of a word or identifier)
NUMBER = re.compile(
    r"(?<![\w.⟦:])[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?%?(?![\w⟧])"
)
_TEXT_NUMBER = re.compile(r"[-−]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?")
_MAX_GAP = 24  # characters allowed between a figure and its marker
# "1 cell", "2 proposals", "3 new files": small counts of app objects, not data figures.
_UI_COUNT = re.compile(
    r"\s+(?:[A-Za-z]+\s+)?(?:cells?|proposals?|files?|tools?|tool calls?|turns?|steps?|threads?|"
    r"charts?|notebooks?|options?|suggestions?|edits?|changes?|messages?|questions?|"
    r"citations?|runs?|kernels?)\b",
    re.IGNORECASE,
)
UI_COUNT_MAX = 100
# "class 0", "epoch #12", "fold 3": the word right before, then a plain whole number.
_IDENT_BEFORE = re.compile(
    r"\b(?:class|label|id|cell|step|epoch|fold|row|column)\s+#?$", re.IGNORECASE
)
IDENT_MAX = 1000


def parse_figure(token: str) -> tuple[float, int, bool] | None:
    t = token.replace("−", "-").replace(",", "")
    pct = t.endswith("%")
    if pct:
        t = t[:-1]
    try:
        value = float(t)
    except ValueError:
        return None
    mantissa, _, exp = t.lower().partition("e")
    decimals = len(mantissa.split(".", 1)[1]) if "." in mantissa else 0
    if exp:
        # 1.198e+06 is written to the thousands: it matches values that round to it there.
        decimals -= int(exp)
    return value, decimals, pct


def output_numbers(outputs: list[dict[str, Any]]) -> list[float]:
    nums: list[float] = []

    def walk(v: Any) -> None:
        if isinstance(v, bool) or v is None:
            return
        if isinstance(v, (int, float)):
            if not (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
                nums.append(float(v))
        elif isinstance(v, str):
            for m in _TEXT_NUMBER.finditer(v.replace(",", "")):
                try:
                    nums.append(float(m.group().replace("−", "-")))
                except ValueError:
                    pass
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)

    for out in outputs:
        kind = out.get("output_type")
        if kind == "stream":
            walk(out.get("text", ""))
        elif kind == "error":
            walk(out.get("evalue", ""))
        else:
            data = out.get("data", {})
            for mime, value in data.items():
                if mime in ("text/html", "image/png", "image/jpeg", "image/svg+xml"):
                    continue
                walk(value)
    return nums


def _matches(value: float, decimals: int, candidates: list[float]) -> bool:
    for c in candidates:
        if decimals == 0:
            if c == value or (abs(c) >= 1 and round(c) == value):
                return True
            continue
        if round(c, decimals) == round(value, decimals):
            return True
        if value != 0 and abs(c - value) / abs(value) <= 5e-4:
            return True
    return False


def figure_in_outputs(token: str, outputs: list[dict[str, Any]]) -> bool:
    parsed = parse_figure(token)
    if parsed is None:
        return False
    value, decimals, pct = parsed
    nums = output_numbers(outputs)
    if _matches(value, decimals, nums):
        return True
    return pct and _matches(value / 100.0, decimals + 2, nums)


def verify(
    answer: str,
    user_message: str,
    get_run: Callable[[str], tuple[dict, list[dict]] | None],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Return (citations, uncited figures) for a final answer.

    `get_run(run_id)` returns `(meta, outputs)` or None.
    """
    citations: list[dict[str, Any]] = []
    cited_spans: list[tuple[int, int]] = []
    numbers = [m for m in NUMBER.finditer(answer) if not _inside_marker(answer, m.start())]
    markers = list(MARKER.finditer(answer))
    prev_end = 0
    for mk in markers:
        run_id = mk.group(1)
        figure_m = None
        for m in numbers:
            if prev_end <= m.start() and m.end() <= mk.start() and mk.start() - m.end() <= _MAX_GAP:
                figure_m = m
        prev_end = mk.end()
        figure = figure_m.group() if figure_m else ""
        entry: dict[str, Any] = {"marker": mk.group(), "run_id": run_id, "figure": figure}
        got = get_run(run_id) if re.fullmatch(r"[0-9a-f]{8,64}", run_id) else None
        if got is None:
            entry.update(valid=False, reason="unknown run")
        else:
            meta, outputs = got
            if meta.get("status") != "ok":
                entry["run_status"] = meta.get("status")
            if meta.get("status") != "ok" and not figure:
                # A reference to a run that failed, with no number claimed from it (DA-r5):
                # valid, and the status says what it points at.
                entry["valid"] = True
            elif meta.get("status") != "ok":
                entry.update(valid=False, reason=f"run status is {meta.get('status')}")
            elif figure and not figure_in_outputs(figure, outputs):
                entry.update(valid=False, reason="figure not found in the run's output")
            else:
                entry["valid"] = True
        if figure_m is not None and entry["valid"]:
            cited_spans.append((figure_m.start(), figure_m.end()))
        citations.append(entry)
    user_figs = {_norm(m.group()) for m in NUMBER.finditer(user_message or "")}
    uncited = []
    for m in numbers:
        if (m.start(), m.end()) in cited_spans:
            continue
        if _norm(m.group()) in user_figs:
            continue
        if is_ui_count(answer, m) or is_identifier(answer, m):
            continue
        uncited.append(m.group())
    return citations, uncited


def is_ui_count(text: str, m: re.Match) -> bool:
    """A small whole number that counts app objects ("1 cell", "3 files")."""
    token = m.group()
    if not token.isdigit() or int(token) > UI_COUNT_MAX:
        return False
    return bool(_UI_COUNT.match(text, m.end()))


def is_identifier(text: str, m: re.Match) -> bool:
    """A small whole number that names a class, label, row, fold... ("class 0", "epoch 12")."""
    token = m.group()
    if not token.isdigit() or int(token) > IDENT_MAX:
        return False
    return bool(_IDENT_BEFORE.search(text, max(0, m.start() - 12), m.start()))


def _norm(token: str) -> str:
    return token.replace(",", "").replace("−", "-")


def _inside_marker(text: str, pos: int) -> bool:
    open_ = text.rfind("⟦", 0, pos)
    return open_ != -1 and text.find("⟧", open_) >= pos
