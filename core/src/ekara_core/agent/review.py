"""Cross-model review of proposals (TR-10 to TR-12), the v1 stretch.

Every proposal gets a review record. With `review_model` set, a second model reviews
the proposed cells against a checklist and returns strict JSON. Each review records
the reviewer's family, the author's family and whether the review is independent
(different families). With no usable reviewer the record says "no reviewer available".
Reviews are stored in `.ekara/reviews/<review_id>.json`, published as
`review.finished`, and attached to the proposal.
"""

from __future__ import annotations

import json
import logging
import re
import threading
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from ekara_core._fsutil import atomic_write_text
from ekara_core.agent.providers import ModelRequest, make_provider, split_model
from ekara_core.errors import EkaraError
from ekara_core.ids import review_id as new_review_id

if TYPE_CHECKING:
    from ekara_core.project.service import ProjectService

log = logging.getLogger(__name__)

# Model family by name prefix (TR-11's static map).
_FAMILIES = [
    ("claude", "anthropic"), ("gpt", "openai"), ("o1", "openai"), ("o3", "openai"),
    ("o4", "openai"), ("codex", "openai"), ("gemini", "google"), ("gemma", "google"),
    ("deepseek", "deepseek"), ("mistral", "mistral"), ("codestral", "mistral"),
    ("devstral", "mistral"), ("qwen", "qwen"), ("llama", "meta"), ("phi", "microsoft"),
    ("grok", "xai"), ("kimi", "moonshot"), ("glm", "zhipu"),
]
_PROVIDER_FAMILY = {"anthropic": "anthropic", "openai": "openai", "gemini": "google",
                    "deepseek": "deepseek", "mock": "mock",
                    "claude-code": "anthropic"}  # v0.8: the user's Claude Code (CC-06)

REVIEW_SYSTEM = """You review code that another AI model proposed for a data/ML notebook. \
Look for: silent rule or filter additions, dropped or skipped steps, changed \
hyperparameters, data leakage, seed handling, mismatches between the stated rationale and \
the code, dead code paths and plain bugs. Reply with JSON only, no prose, in this shape:
{"verdict": "ok|concerns|reject", "findings": [{"severity": "high|medium|low", "line": 1, \
"kind": "silent_change|leakage|seed|mismatch|bug|other", "text": "..."}]}"""

_SUSPICIOUS = [
    (re.compile(r"\.dropna\(|\.drop_duplicates\(|\.drop\("), "medium", "silent_change",
     "drops rows or columns; check that the rationale says so"),
    (re.compile(r"\.sample\((?![^)]*random_state)"), "medium", "seed",
     "samples without a fixed random_state"),
    (re.compile(r"\.query\(|\[\s*\w+\s*[<>=!]=?"), "low", "silent_change",
     "filters rows; check that the filter is intended"),
]


def family(model: str) -> str:
    """The model family of `<provider>/<model>` (unknown -> the provider name)."""
    provider, name = split_model(model)
    lowered = name.lower().rsplit("/", 1)[-1]
    if provider == "claude-code":
        return "anthropic"
    if provider == "openrouter" and "/" in name:
        vendor = name.split("/", 1)[0].lower()
        mapped = {"anthropic": "anthropic", "openai": "openai", "google": "google",
                  "deepseek": "deepseek", "mistralai": "mistral", "qwen": "qwen",
                  "meta-llama": "meta", "x-ai": "xai"}.get(vendor)
        if mapped:
            return mapped
    for prefix, fam in _FAMILIES:
        if lowered.startswith(prefix):
            return fam
    return _PROVIDER_FAMILY.get(provider, provider)


def mock_review(cells: list[dict[str, Any]]) -> dict[str, Any]:
    """Deterministic review used by the mock reviewer."""
    findings = []
    for c in cells:
        for i, line in enumerate(c["source"].splitlines(), start=1):
            for pattern, sev, kind, text in _SUSPICIOUS:
                if pattern.search(line):
                    f = {"severity": sev, "line": i, "kind": kind, "text": text}
                    if c.get("path"):
                        f["path"] = c["path"]
                    findings.append(f)
    return {"verdict": "concerns" if findings else "ok", "findings": findings}


def parse_review(text: str) -> dict[str, Any]:
    m = re.search(r"\{.*\}", text, re.DOTALL)
    if not m:
        raise ValueError("the reviewer did not return JSON")
    data = json.loads(m.group())
    verdict = data.get("verdict")
    if verdict not in ("ok", "concerns", "reject"):
        raise ValueError(f"bad verdict {verdict!r}")
    findings = []
    for f in data.get("findings", []) or []:
        if isinstance(f, dict) and isinstance(f.get("text"), str):
            findings.append({"severity": f.get("severity") if f.get("severity") in
                             ("high", "medium", "low") else "low",
                             "line": f.get("line") if isinstance(f.get("line"), int) else None,
                             "kind": str(f.get("kind") or "other"), "text": f["text"]})
    return {"verdict": verdict, "findings": findings}


def review_material(proposal: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    """The cells and the review message for a proposal, or for a whole plan, which is
    reviewed as one unit: every section's heading, purpose and cells. A Claude Code
    turn's file edits (kind "files") are reviewed as their diffs; the review checklist
    then reads the added lines."""
    if proposal.get("kind") == "files":
        cells = []
        parts = ["Files the author changed in one turn (unified diffs):"]
        for f in proposal["files"]:
            added = [ln[1:] for ln in f["diff"].splitlines()
                     if ln.startswith("+") and not ln.startswith("+++")]
            cells.append({"kind": "python", "source": "\n".join(added), "path": f["path"]})
            parts.append(f"### {f['path']} ({f['op']})\n```diff\n{f['diff']}\n```")
        return cells, "\n\n".join(parts)
    if proposal.get("kind") == "plan":
        cells: list[dict[str, Any]] = []
        parts = [f"Plan: {proposal.get('title', '')}"]
        n = 0
        for sec in proposal["sections"]:
            parts.append(f"## Section {sec['section_key']}: {sec['heading'].lstrip('#').strip()}\n"
                         f"Purpose: {sec.get('purpose', '')}")
            for c in sec["cells"]:
                n += 1
                cells.append(c)
                parts.append(f"### Proposed cell {n} ({c['kind']})\n{c['source']}")
        return cells, "\n\n".join(parts)
    lines = [f"### Proposed cell {i} ({c['kind']})\n{c['source']}"
             for i, c in enumerate(proposal["cells"], start=1)]
    return proposal["cells"], (f"Rationale given by the author:\n{proposal.get('rationale', '')}\n\n"
                               + "\n\n".join(lines))


class Reviewer:
    def __init__(self, service: ProjectService) -> None:
        self.service = service
        self.dir = service.state_dir / "reviews"
        self._threads: list[threading.Thread] = []

    def _now(self) -> str:
        return datetime.now(UTC).isoformat(timespec="milliseconds")

    def start(self, proposal: dict[str, Any]) -> dict[str, Any]:
        """Record a pending (or unavailable) review and run it in the background."""
        settings = self.service.settings.raw()
        actor = proposal["actor"]
        author_model = f"{actor['provider']}/{actor['model']}"
        review = {
            "v": 1, "review_id": new_review_id(), "proposal_id": proposal["proposal_id"],
            "turn_id": proposal["turn_id"], "author_model": author_model,
            "author_family": family(author_model), "created_at": self._now(),
        }
        model = settings.get("review_model") or ""
        provider = None
        reason = None
        if not model:
            reason = "no review_model is configured"
        else:
            try:
                provider = make_provider(model, settings, self.service.keys,
                                         http_client=self.service.agent.http_client)
            except EkaraError as e:
                reason = e.message
        if provider is None:
            review.update(status="unavailable", reason=reason, independent=False)
            self._finish(proposal, review)
            return review
        review.update(status="pending", reviewer_model=model, reviewer_family=family(model))
        review["independent"] = review["reviewer_family"] != review["author_family"]
        t = threading.Thread(target=self._run, args=(proposal, review, provider),
                             name="ekara-review", daemon=True)
        self._threads.append(t)
        t.start()
        return review

    def _run(self, proposal: dict[str, Any], review: dict[str, Any], provider: Any) -> None:
        cells, message = review_material(proposal)
        try:
            if provider.name == "mock":
                result = mock_review(cells)
                tokens = {"input": 100, "cache_read": 0, "cache_write": 0, "output": 20, "thinking": 0}
                payload = {"model": f"mock/{provider.model}", "system": REVIEW_SYSTEM,
                           "messages": [{"role": "user", "content": message}]}
                reported = None
            else:
                req = ModelRequest(system=REVIEW_SYSTEM, messages=[
                    {"role": "user", "content": [{"type": "text", "text": message}]}], tools=[],
                    max_tokens=8000)
                resp = provider.complete(req, lambda t: None, lambda: False)
                if resp.stop_reason == "refusal":
                    raise ValueError("the reviewer refused")
                result = parse_review(resp.text())
                tokens, payload, reported = resp.tokens, resp.request_payload, resp.reported_usd
            rec = self.service.usage.record(
                feature="review", provider=provider.name, model=provider.model, tokens=tokens,
                actor={"kind": "reviewer", "provider": provider.name, "model": provider.model},
                turn_id=proposal["turn_id"], notebook=proposal["notebook"],
                reported_usd=reported, local=provider.local,
            )
            review.update(status="done", **result, usage=rec, request_payload=payload)
        except Exception as e:  # noqa: BLE001 - a failed review must not break anything
            review.update(status="error", reason=f"{type(e).__name__}: {e}")
        self._finish(proposal, review)

    def _finish(self, proposal: dict[str, Any], review: dict[str, Any]) -> None:
        review["finished_at"] = self._now()
        atomic_write_text(self.dir / f"{review['review_id']}.json", json.dumps(review, default=str))
        summary = {k: review.get(k) for k in (
            "review_id", "status", "reason", "verdict", "findings", "reviewer_model",
            "reviewer_family", "author_family", "independent") if review.get(k) is not None}
        self.service.agent.attach_review(proposal["proposal_id"], summary)
        event = {"proposal_id": proposal["proposal_id"], "review": summary}
        if proposal.get("kind") == "plan":
            event["plan_id"] = proposal["plan_id"]
        if proposal.get("kind") == "files":
            event.update(kind="files", turn_id=proposal["turn_id"],
                         paths=[f["path"] for f in proposal["files"]])
        self.service.bus.emit("review.finished", event)

    def get(self, review_id: str) -> dict[str, Any] | None:
        if not re.fullmatch(r"r-[0-9A-Z]{26}", review_id or ""):
            return None
        try:
            return json.loads((self.dir / f"{review_id}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def join(self, timeout: float = 10) -> None:
        for t in list(self._threads):
            t.join(timeout)
