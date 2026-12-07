# 05 · Trust & review

Requirements: TR-01–15. This is the reason Ekara exists. Related: CX (doc 04), DOC (doc 06), FS (doc 07).

## 1. Citations (TR-01, TR-02)

**Claim.** A claim is a number the agent states in its final answer. Detection is deliberately simple: numeric tokens (with units or %) in the answer text that aren't in the user's own message.

**Citation format.** The agent's instructions require every computed figure to carry a marker, `⟦run:<run_id>⟧`, placed right after it. The UI renders the marker as a chip.

**Verifying the citations** happens after the turn ends:
1. Each marker must name a real run from this project. The run must be `ok`, and the figure must appear in that run's output, either as text or as a value in a dataframe digest, within a stated tolerance (exact for integers, 4 significant digits otherwise).
2. A figure without a valid citation gets an "estimate" badge in amber. The turn summary counts them: "3 figures cited · 1 uncited".
3. A citation chip opens the cell's code, inputs, raw output and run metadata. Because outputs are stored per run (doc 01), this keeps working after the cell is edited.

The rule lives in code, not only in the prompt, so it holds whichever model is speaking.

## 2. Run log (TR-03)

The run log panel shows one timeline of everything that ran:
- cell runs, by the user or an agent
- agent tool calls, including failed and discarded attempts
- reviews
- file events

Each item shows its actor badge and links to details. The data comes from `runlog.jsonl`, the turns and `events/*.jsonl`.

## 3. Proposals (TR-04)

The agent never edits the notebook directly. It creates a `Proposal`: a set of cell inserts or edits, with a diff.

- **Inline display:** proposals appear as ghost cells with Accept, Edit and Reject.
- **Accepting:** the change goes through the normal notebook mutation API, and the cells are marked `actor=agent:<model>`.
- **Review gate:** if cross-model review (§6) is on, a proposal shows "review pending" until its review finishes. The user can still accept before then, and the UI says so.

## 4. Context inspector (TR-05)

Doc 04, "Context assembly". Turn files store the exact request payload the model received. Secrets are never in it, because keys go in headers.

## 5. Checks & snapshots (TR-07–09, TR-15)

- **Check cells (TR-09).** A `check` cell kind holds assertions, for example `assert df.target.isna().sum() == 0`.
  - Check cells are re-run automatically when they become stale.
  - A failing check blocks the agent from reporting a turn as done: the turn ends with "blocked by check c…".
- **Verifier pass (TR-07).** After a turn, a second model recomputes each cited figure on its own. It gets only the question and the data handles, not the first model's code. It reports agree, disagree or couldn't compute. Disagreements show on the chip.
- **Snapshots (TR-08).** `ekara snapshot` writes `snapshot-<date>/` containing:
  - the notebook
  - `uv.lock`
  - data file hashes, with path, size and sha256
  - seeds
  - the run ids of the current outputs

  `ekara snapshot verify` re-runs the snapshot and diffs the outputs.
- **Model-free checks (TR-15).** These need no reviewer: config diff against the previous run, seed and env capture, and check cells. They are always on.

## 6. Cross-model review (TR-10–13)

**Trigger.** A review runs on every proposal, on Claude Code edits (CC-06), and on demand ("review this cell or branch").

**Reviewer selection (TR-11).** The first option that's available wins:
1. another configured provider from a different model family (the family comes from a static map: anthropic, openai, google, deepseek, mistral, qwen, meta…)
2. OpenRouter with a different family
3. a local Ollama model
4. the same family, labelled as such

**Independence label (TR-12).** Every review records `{reviewer_model, reviewer_family, author_family, independent: bool}`. The UI shows "independent review · gemini-4-neon" or "same-family review · not independent".

**The review prompt** is structured. The reviewer gets:
- the diff
- the cell's declared purpose
- any cited spec span (§7)
- a checklist: silent rule or filter additions, changed hyperparameters, removed or skipped steps, data leakage, seed handling, mismatches between docs and code, dead code paths

It returns strict JSON:

```json
{"verdict": "ok|concerns|reject",
 "findings": [{"severity": "high|medium|low", "line": 12, "kind": "silent_change", "text": "..."}]}
```

**Storage.** Reviews are stored in `.ekara/reviews/`, and findings appear on the proposal and in the run log.

**The local reviewer (TR-13):**
- At first use, Ekara detects RAM, GPU VRAM (via `nvidia-smi`, Metal, or ROCm) and CPU count.
- It recommends the largest model that fits, using a bundled table of open-weights coder models by memory footprint at Q4, for example ~8B for 16 GB RAM with no GPU, or ~30B for 24 GB VRAM.
- It shows the download size and installs through Ollama only after the user opts in.
- Reviews run as a low-priority background job (`nice` on Unix, below-normal priority on Windows). Concurrency is 1. The user can pause them or limit them to selected cells.

## 7. Spec-to-code consistency (TR-14)

**When it runs.** A cell is checked when it declares an implementation source:
- `meta: implements="@paper:x.pdf#p4:span12"`, or
- `implements="@notes:research.md#multi-resolution"`, or
- the agent wrote research notes and the code in the same turn, in which case the link is automatic.

**What it does.**
1. The checker extracts the claimed method steps from the cited span into a short structured list.
2. It maps each step to code lines.
3. It reports each step as matched, missing or divergent, quoting both sides.

**Model choice.** It uses the review routing, with a different family from the author when possible.

**Display.** Results appear as a "spec ↔ code" panel on the cell. A divergence at high severity blocks auto-accept.

## Open questions

- How to detect figures robustly in prose: dates and identifiers look numeric. Start with the citation-marker contract plus heuristics, and measure false positives.
- Should the verifier (TR-07) get the first model's code? No by default (independence), but the user can opt in.
