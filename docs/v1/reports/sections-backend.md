# Sections and agent plans: backend report

Author: backend developer. Branch `sections-and-plans` in `/home/user/ekara-workbench`. Commit `46832ae`, plus this report. Spec: `docs/design/15-sections-and-plans.md` (binding). Nothing in `app/` or `core/src/ekara_core/web/` was staged.

**Session move.** The session moved to a new container. My uncommitted work was intact in the tree, so nothing had to be redone, and nothing is missing.

## Contract deviations (read first)

`docs/v1/rpc.md` is now **v0.7**, with the spec's shapes. Five small deviations or clarifications:

1. **`Section.level` is `0 | 1 | 2 | 3`.** The implicit preamble has `level: 0` and `title: ""`. The spec's type lists only 1–3 but defines the preamble section, so it needs a level. The preamble appears only when cells come before the first heading.
2. **`Section.states` counts code cells only.** `interrupted` and `dead` count as `error`, and `queued` as `running`. The spec's five buckets have no slot for the other states.
3. **Plans are stored with proposals.** Each plan record has `kind: "plan"` and `proposal_id == plan_id`. `proposal.updated` for a plan carries both `plan_id` and `proposal_id`, plus `cell_ids`. `review.finished` for a plan carries `plan_id`. `proposal.accept`/`proposal.reject` on a plan id fail with `conflict` ("use plan.accept").
4. **`plan.accept` accepts a plan once.** The result is `accepted` (all sections) or `partially_accepted` (some). Skipped sections are dropped, as the spec's UI text says, and a second accept is a `conflict`. The record also keeps `accepted_cell_ids` and `accepted_section_cells`. When the plan's `after` cell is gone at accept time, the sections go to the end of the notebook.
5. **The mock, when no DataFrame exists,** creates a small `df` in "Load and check" (`pd.DataFrame(...)`, then `df.info()`), so the plan still runs end to end. With a DataFrame it uses `df`, or the first named frame, exactly as specified.

## What was built

**Sections** (`ekara_core/sections.py`):
- `derive_sections(nb, states)` follows the spec: ATX `#`–`###` as the first non-blank line of a markdown cell, closing `#`s stripped, nesting through a stack, a `preamble`, and per-section state counts. A `#` line in a code cell is not a heading.
- `sections: Section[]` is in `NotebookView`, in every `cell.states` event (from the executor) and in every `notebook.changed`.

**Block edits** (`NotebookDocument`). Each is one revision, so there is one autosave and one undo step; all are refused on a read-only `.ipynb`.
- `insert_many(after, cells)`: validated, up to 500 cells.
- `move_block(ids, after)`: refuses to move a block into itself (`-32602`).
- `delete_block(ids)`: returns the deleted cells.

**RPC methods:**
- `section.run {path, section_id, stop_on_error?}`. The executor jobs gained `stop_on_error`, default `true`.
- `section.move`, `section.delete` (returns `deleted` for Undo through `cells.insert_many`), `cells.insert_many`.
- `templates.list`.

**Templates** (`ekara_core/templates/`). Six percent-format files: Load data, Clean & validate, Explore (EDA), Train a model, Evaluate, Report.
- Each starts with a `##` heading and has a `# description:` line.
- The Explore, Evaluate and Report templates use `ekara.chart`; Evaluate draws the labelled confusion heatmap.
- `# ruff: noqa` heads each file, because its cells use names from other sections.

**Agent plans** (`agent/manager.py`):
- **The `propose_plan` tool.** 1–12 sections, each up to 20 cells. Headings without `#` get `## `. It is refused on a read-only `.ipynb`.
- **The system prompt** tells real models to use `propose_plan` for multi-step work ("several stages", "train and evaluate", "plan or outline") and `propose_cells` for one-off cells.
- **`agent.plan`** is emitted with `after`.
- **`plan.accept`** validates `section_keys`, `cell_indexes` and `edits`, then inserts the accepted parts with one `insert_many`: in plan order, the heading, then the chosen cells.
  - Edited cells carry `meta.actor = "user (edited agent proposal)"`, and their runs carry `Actor.via`.
  - With `run` (default `auto_run_accepted`), one job runs the code cells in document order with `stop_on_error`, which runs them section by section and stops at the first error.
  - Then the continuation turn starts. Its message lists each accepted section's last run, or "not run (… stopped at an earlier error)".
- **`plan.reject`.**
- **`proposal.updated` for plans:** `{plan_id, status, accepted_section_keys}`.
- **`TurnSummary.plans`** in `agent.threads`.
- **Run tools:** accepted plan cells count as accepted for `run_cells` and for the "Accepted cells" context block.

**Plan review** (`agent/review.py`). `review_material` turns a plan into one review unit: title, each section's heading and purpose, and all its cells. The review is attached to the plan, and `review.finished` carries `plan_id`.

**Mock** (`agent/providers/mock.py`). Plan intent is a message containing "plan", "outline" or "step by step", or one naming two or more of load / clean / explore / model / evaluate / report.
- It calls `notebook_read`, then `propose_plan` with three sections: "Load and check" (`df.info()`), "Explore" (`df.describe()`) and "Summarise" (`len(df)`).
- It answers "I proposed a plan with three sections. Accept all or part of it to run."
- On the continuation it calls `cell_read_output` for every section in one response, then answers with one cited figure per section: `Load and check: 3 ⟦run:…⟧. Explore: 3 ⟦run:…⟧. Summarise: 3 ⟦run:…⟧.`
- One-off requests still get `propose_cells`.

**matplotlib** (Night shift):
- The colour cycle is accent `#8b7bff`, info `#5ec8ff`, ok `#3ddc97`, warn `#f5b74f`, error `#ff6b7a`, then `#ff7ab6`, `#4dd4c6` and the neutral grey.
- The neutral ink is `#787b8a`: 4.2:1 on white and 4.45:1 on `#111217`. One grey can't reach 4.5:1 on both, and this is the closest balance.
- Geist comes first in the sans-serif list.
- The title weight stays 600 (semi-bold), as asked; it was already 600.

## Tests

```
$ uv run --project core pytest core/tests scripts/tests -q
292 passed in 126.83s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

| Spec test | Where |
|---|---|
| Section derivation: levels, nesting, preamble, a heading inside a code cell | `test_sections.py::test_derivation_levels_nesting_preamble`, `test_heading_rules` |
| `section.move` and `section.delete`, refusing to move into itself | `test_sections.py::test_move_and_delete_block`; over RPC in `test_sections_plans.py::test_section_rpc` (also Undo through `insert_many`) |
| `cells.insert_many` is one revision | `test_sections.py::test_insert_many_is_one_revision`; RPC in `test_section_rpc` |
| Templates parse | `test_sections.py::test_templates_parse` (six, each starting with `##`, Python compiles); insertion creates a section in `test_section_rpc` |
| `section.run`, with and without stop on error | `test_section_rpc` |
| `propose_plan`, then `plan.accept` with partial sections, edits and run, stopping on error | `test_sections_plans.py::test_plan_partial_accept_edits_and_stop_on_error` |
| Plan review | `test_mock_plan_end_to_end` (review as one unit, attached to the plan in `agent.threads`) |
| The mock plan flow end to end, with citations | `test_mock_plan_end_to_end`: 3 sections inserted as real sections, `proposal.updated` accepted, and the continuation has 3 valid citations and no uncited figures |
| `plan.reject`, wrong-method guards, one-off requests still get `propose_cells` | `test_plan_reject_and_wrong_methods` |
| matplotlib palette | `test_mpl_style.py` (the Night-shift accent is first in the cycle; ink `#787b8a`) |

The contract drift test passes: rpc.md lists `section.run`, `section.move`, `section.delete`, `cells.insert_many`, `templates.list`, `plan.accept` and `plan.reject`, and they match the server.
