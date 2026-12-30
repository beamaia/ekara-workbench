# 15 · Sections and agent plans

Status: designed 2026-12-30, at the user's request. They want "various sections created at once instead of one by one". That means two features:

1. **Notebook sections**, which you can work on as a block.
2. **Agent plans**: the agent proposes a whole multi-section outline at once.

## 1. Notebook sections

**Definition. A section is derived from headings and is never stored.**
- A section starts at a markdown cell whose first non-blank line is an ATX heading (`#` to `###`).
- It runs until the next heading cell of the same or a higher level, or to the end of the notebook.
- Cells before the first heading belong to an implicit "preamble" section, which has no header.
- Because a section is derived, the notebook format does not change (v0.1 still holds and needs no RFC), and Jupyter, VS Code and git all keep working.
- Sections nest: a `##` inside a `#` is a child section.

**Contract.** rpc.md goes to v0.7, with additive changes only.

```ts
interface Section {
  id: string                 // the heading cell's id ("preamble" for the implicit one)
  title: string              // heading text without the #'s
  level: 1 | 2 | 3
  cell_ids: string[]         // every cell in the section, heading included, children included
  own_cell_ids: string[]     // cells in this section but not in a child section
  children: string[]         // child section ids
  states: { ok: number; stale: number; error: number; never_run: number; running: number }
}
```

`NotebookView`, `notebook.changed` and `cell.states` gain `sections: Section[]` (a flat list in document order; nesting is given by `children`).

**Methods:**

| Method | Params | Result |
|---|---|---|
| `section.run` | `{path, section_id, stop_on_error?: true}` | `{job_id}`. Runs the section's code cells, children included, in document order. |
| `section.move` | `{path, section_id, after: string \| null}` | `{revision}`. Moves the whole block, children included, after cell `after`, or to the top. It refuses to move a section into itself. |
| `section.delete` | `{path, section_id}` | `{revision, deleted: Cell[]}`. Removes every cell in the block. The UI keeps `deleted` for Undo. |
| `cells.insert_many` | `{path, after: string \| null, cells: {kind, source, meta?}[]}` | `{cells: Cell[], revision}`. One revision, one autosave and one undo step. Used for templates, the Undo of a section delete, and plan accept. |
| `templates.list` | – | `[{id, title, description, cells: {kind, source}[]}]` |

**Bundled templates** live in core, at `ekara_core/templates/*.py`. Each is a percent-format file:
- *Load data*
- *Clean & validate*: nulls, dtypes and duplicates
- *Explore (EDA)*: profile, distributions and correlations
- *Train a model*: split, baseline, model
- *Evaluate*: metrics, confusion matrix and errors
- *Report*: summary markdown and a chart

Each template starts with a `##` heading, so inserting one creates a section.

**UI:**
- **Section header.** It replaces the plain look of a heading cell. It has:
  - a collapse chevron
  - the title
  - a mono state summary (`3 ok · 1 stale`)
  - **Run section**
  - a menu: Move up, Move down, Collapse others, Delete section (undoable), Add section below
- **Collapsed state.** A collapsed section shows only its header, with a cell count. The collapsed state is kept per notebook in localStorage.
- **Outline.** A new "Outline" flyout in the icon rail shows the section tree, with state dots. A click scrolls to the section.
- **Adding sections.** "+ Section" between cells, and the empty-notebook state, open the template picker. A picked template inserts all of its cells at once.
- **Keyboard.** `Shift+Enter` on a section header runs the section. `[` and `]` collapse and expand the current section.

## 2. Agent plans

When a request implies several steps ("analyse churn by segment", "train and evaluate a model", or anything with "plan" or "outline"), the agent proposes the **whole outline at once**.

**Tool (model-facing):** `propose_plan`

```json
{"title": "Churn by segment",
 "sections": [
   {"heading": "## Load and check", "purpose": "…", "cells": [{"kind": "python", "source": "…"}]},
   {"heading": "## Explore", "purpose": "…", "cells": [...]},
   {"heading": "## Model", "purpose": "…", "cells": [...]}]}
```

The system prompt tells real models to use `propose_plan` for multi-step work and `propose_cells` for one-off cells.

**Contract:**
- Event `agent.plan`: `{turn_id, plan_id, path, title, sections: [{section_key, heading, purpose, cells: [{kind, source}]}], after: string | null}`
- `plan.accept`: `{plan_id, section_keys?: string[], cell_indexes?: {[section_key]: number[]}, edits?: {[section_key]: [{index, source}]}, run?: boolean}` → `{cells: Cell[], revision, job_id?}`
  - The accepted parts are inserted with one `cells.insert_many`: each section's heading cell, then its cells.
  - With `run`, it runs them section by section and stops on the first error. If `auto_run_accepted` is set, the agent then continues and summarises, citing each run (TR-01).
- `plan.reject`: `{plan_id}`
- `proposal.updated` also covers plans: `{plan_id, status: "pending" | "partially_accepted" | "accepted" | "rejected", accepted_section_keys}`.
- A plan is reviewed as one unit by the cross-model reviewer (TR-10), and the review is attached to the plan.
- `agent.threads` includes plans in turn history.

**Mock provider.** The behaviour is deterministic, for tests:
- If the message contains "plan", "outline" or "step by step", or names two or more of "load / clean / explore / model / evaluate / report", the mock calls `notebook_read`.
- It then calls `propose_plan` with three sections built on an existing DataFrame `df` (or `orders` …): "Load and check" (`df.info()`), "Explore" (`df.describe()`) and "Summarise" (`len(df)`).
- On continuation, it answers with one cited figure per section.

**UI:**
- **Plan card in chat.** It shows the title, then each section as a collapsible row: heading, purpose, cell count, and its cells as ghost code.
- **Actions:** Accept all & run, Accept all, and per section Accept / Skip. Each cell can be edited before acceptance. Reject plan.
- **Ghost preview.** The plan's sections appear in the notebook as one dashed ghost block, at the insertion point, with the same actions.
- **Partial accept.** Accepted sections turn into real sections. Skipped ones disappear from the ghost block, and the plan card shows "2 of 3 sections accepted".

## Requirements this adds
- **NB-13:** sections derived from headings, with collapse, run, move and delete as a block (undoable), plus an outline.
- **NB-14:** section templates, inserted as many cells at once.
- **AG-09:** agent plans, proposed as several sections at once, with accept all, per section or per cell, and section-by-section runs.

## Tests
- **Backend:**
  - section derivation: levels, nesting, preamble, and a heading inside a code cell, which doesn't count
  - `section.move` and `section.delete`, refusing to move a section into itself
  - `cells.insert_many` is one revision
  - templates parse
  - `propose_plan`, then `plan.accept` with partial sections, edits and run, which stops on error
  - plan review
  - the mock plan flow end to end, with citations
- **UI:**
  - collapse is kept across reload
  - Run section
  - Move section
  - Delete section, then Undo
  - template insert
  - Outline flyout
  - plan card: accept all & run, partial accept, a per-cell edit before accept
  - axe in both themes
