"""Generate Ekara's issue tracker from the requirements spec and the roadmap.

Source of truth: docs/spec/ekara-requirements.html (requirement data) and
docs/superpowers/plans/2026-11-30-ekara-roadmap.md (milestone acceptance tests).
Output: docs/issues/issues.json, docs/issues/README.md, docs/issues/<milestone>.md.

Run from the repo root:  python3 scripts/issues/generate.py
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / "docs/spec/ekara-requirements.html"
ROADMAP = ROOT / "docs/superpowers/plans/2026-11-30-ekara-roadmap.md"
OUT = ROOT / "docs/issues"

MILESTONES: dict[str, tuple[str, str]] = {
    "M1": ("Core engine (headless)", "NB-01..09 NB-11 NF-01 NF-04 NF-05"),
    "M2": ("Desktop shell", "APP-01..05 UI-01..03 UI-05 UI-06 FS-03"),
    "M3": ("Data viewing", "DV-01..03 TR-06 UI-04"),
    "M4": ("Agent & trust", "AG-01..05 TR-01..05 CX-01..03 INT-01 NF-02 NF-03 FS-01 FS-02 FS-04..06 UC-01..03"),
    "M5": ("Documents", "DOC-01 DOC-02"),
    "M6": ("Plugin platform, Claude Code & cross-model review", "INT-02..04 CC-01..08 UC-04 TR-10..15"),
    "M7": ("Data analyst pack", "DA-01..08"),
    "M8": ("ML engineer pack", "ML-01..11 ML-17"),
    "M9": ("Computer vision pack", "CV-01..06"),
    "M10": ("v1 general", "APP-06 APP-07 NB-10 NB-12 TR-07..09 CX-04 CX-05 DV-04 DV-05 DOC-03..06 AG-06..08 UI-07 NF-06 NF-07 UC-05..07 FS-07"),
    "Backlog": ("v2 backlog", "DOC-07 DA-09 DA-10 ML-12..16 CV-07..09 FS-08 UC-08"),
}
DONE = {"M1"}

AREAS: dict[str, tuple[str, str]] = {
    "APP": ("app", "02-desktop-app-and-ui.md"),
    "NB": ("notebook", "01-notebook-and-execution.md"),
    "TR": ("trust", "05-trust-and-review.md"),
    "CX": ("agent", "04-agent-and-models.md"),
    "DV": ("data-viewing", "03-data-viewing.md"),
    "DOC": ("documents", "06-documents-and-papers.md"),
    "AG": ("agent", "04-agent-and-models.md"),
    "INT": ("plugins", "10-plugins-and-integrations.md"),
    "UI": ("ui", "02-desktop-app-and-ui.md"),
    "NF": ("open-source", "14-open-source-and-quality.md"),
    "FS": ("files", "07-files-and-scratch.md"),
    "CC": ("claude-code", "08-claude-code.md"),
    "UC": ("usage", "09-usage-and-cost.md"),
    "DA": ("pack-analyst", "11-pack-data-analyst.md"),
    "ML": ("pack-mle", "12-pack-ml-engineer.md"),
    "CV": ("pack-cv", "13-pack-computer-vision.md"),
}
OVERRIDES = {"APP-03": ("notebook", "01-notebook-and-execution.md"),
             "TR-06": ("data-viewing", "03-data-viewing.md")}
PERSONA = {"DA": "analyst", "ML": "mle", "CV": "cv"}
PRIORITY = {"M": "must", "S": "should", "C": "could"}


def expand(spec: str) -> list[str]:
    ids: list[str] = []
    for tok in spec.split():
        m = re.fullmatch(r"([A-Z]+)-(\d+)\.\.(\d+)", tok)
        if m:
            p, a, b = m.group(1), int(m.group(2)), int(m.group(3))
            ids += [f"{p}-{i:02d}" for i in range(a, b + 1)]
        else:
            ids.append(tok)
    return ids


def load_requirements() -> list[dict]:
    html = SPEC.read_text(encoding="utf-8")
    m = re.search(r"const G=\[(.*?)\];\s*const PN", html, re.DOTALL)
    if not m:
        sys.exit("could not find requirement data (const G=[...]) in the spec")
    js = "[" + m.group(1) + "]"
    js = re.sub(r"([{,])(k|n|w|r):", r'\1"\2":', js)
    groups = json.loads(js)
    reqs = []
    for g in groups:
        for rid, text, pri, phase in g["r"]:
            reqs.append({"id": rid, "text": text, "priority": pri, "phase": phase,
                         "section": g["n"], "section_intro": g["w"]})
    return reqs


def load_acceptance() -> dict[str, str]:
    acc = {}
    for line in ROADMAP.read_text(encoding="utf-8").splitlines():
        m = re.match(r"\| \*\*(M\d+)\*\* \| [^|]+ \| [^|]+ \| (.+) \|$", line)
        if m:
            acc[m.group(1)] = m.group(2).strip()
    return acc


def main() -> int:
    reqs = load_requirements()
    by_id = {r["id"]: r for r in reqs}
    if len(by_id) != len(reqs):
        sys.exit("duplicate requirement ids in the spec")

    assigned: dict[str, str] = {}
    for ms, (_, spec) in MILESTONES.items():
        for rid in expand(spec):
            if rid not in by_id:
                sys.exit(f"{ms} lists {rid}, which is not in the spec")
            if rid in assigned:
                sys.exit(f"{rid} is in both {assigned[rid]} and {ms}")
            assigned[rid] = ms
    missing = sorted(set(by_id) - set(assigned))
    if missing:
        sys.exit(f"requirements with no milestone: {', '.join(missing)}")

    acceptance = load_acceptance()
    issues = []
    for r in reqs:
        rid, ms = r["id"], assigned[r["id"]]
        prefix = rid.split("-")[0]
        area, doc = OVERRIDES.get(rid, AREAS[prefix])
        labels = [f"area/{area}", f"priority/{PRIORITY[r['priority']]}", f"phase/{r['phase'].lower()}"]
        if prefix in PERSONA:
            labels.append(f"persona/{PERSONA[prefix]}")
        if r["phase"] == "MVP" and r["priority"] == "M" and ms not in DONE:
            labels.append("mvp-blocker")
        title_text = r["text"] if len(r["text"]) <= 90 else r["text"][:87].rstrip() + "..."
        state = "closed" if ms in DONE else "open"
        body = "\n".join([
            f"**Requirement {rid}** ({r['section']})",
            "",
            r["text"],
            "",
            "| Priority | Phase | Milestone |",
            "|---|---|---|",
            f"| {PRIORITY[r['priority']].title()} | {r['phase']} | {ms} · {MILESTONES[ms][0]} |",
            "",
            f"**Design:** [docs/design/{doc}](../design/{doc}). Look for `{rid}`.",
            "",
            "**Done when**",
            "- [ ] Behaviour above implemented in `ekara-core` (and the app, if it has UI), behind tests that pin it",
            "- [ ] Design doc updated if the implementation diverged from it",
            f"- [ ] {ms} acceptance test still passes" if ms in acceptance else "- [ ] Reviewed against the spec",
            "",
            "Implemented in M1 on branch `m1-core-engine`." if state == "closed" else "",
        ]).rstrip() + "\n"
        issues.append({"id": rid, "title": f"[{rid}] {title_text}", "body": body, "labels": labels,
                       "milestone": ms, "state": state, "area": area, "design": doc})

    OUT.mkdir(parents=True, exist_ok=True)
    meta = {ms: {"title": f"{ms} · {t}" if ms != "Backlog" else t,
                 "acceptance": acceptance.get(ms, ""), "done": ms in DONE}
            for ms, (t, _) in MILESTONES.items()}
    (OUT / "issues.json").write_text(
        json.dumps({"milestones": meta, "issues": issues}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8")

    index = ["# Ekara issues", "",
             "Generated by `scripts/issues/generate.py` from the spec and roadmap. Do not edit by hand:",
             "change the spec or the roadmap, then re-run the script. `scripts/issues/import_github.py`",
             "creates these as GitHub labels, milestones and issues once the repo has a GitHub remote.", "",
             "| Milestone | Open | Done | Must | File |", "|---|---|---|---|---|"]
    for ms in MILESTONES:
        mine = [i for i in issues if i["milestone"] == ms]
        open_ = sum(i["state"] == "open" for i in mine)
        must = sum("priority/must" in i["labels"] for i in mine)
        index.append(f"| {meta[ms]['title']} | {open_} | {len(mine) - open_} | {must} | [{ms}.md]({ms}.md) |")
    index += ["", f"Total: {len(issues)} issues, {sum(i['state'] == 'open' for i in issues)} open.", ""]
    (OUT / "README.md").write_text("\n".join(index), encoding="utf-8")

    for ms in MILESTONES:
        mine = [i for i in issues if i["milestone"] == ms]
        lines = [f"# {meta[ms]['title']}", ""]
        if meta[ms]["acceptance"]:
            lines += [f"**Acceptance test:** {meta[ms]['acceptance']}", ""]
        for i in mine:
            box = "x" if i["state"] == "closed" else " "
            lines.append(f"- [{box}] **{i['id']}** {i['title'].split('] ', 1)[1]}  "
                         f"`{'` `'.join(i['labels'])}` · [design](../design/{i['design']})")
        (OUT / f"{ms}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"{len(issues)} issues across {len(MILESTONES)} milestones -> {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
