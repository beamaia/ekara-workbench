# Sections and plans: UI report

Author: UI developer. Branch `sections-and-plans` in `/home/user/ekara-workbench`, on top of the Night-shift redesign (531f4ea) and the backend's v0.7 (46832ae, 17c0f4f).

- Spec (binding): `docs/design/15-sections-and-plans.md` (NB-13, NB-14, AG-09).
- Contract: `docs/v1/rpc.md` v0.7.
- Staged: only `app/`, `core/src/ekara_core/web/` (the rebuilt assets) and this report.

## What was built

### NB-13 Sections

Sections are derived from markdown headings in `app/src/lib/sections.ts`, using the core's rules:

- A heading is `#` to `###` on a markdown cell's first non-blank line.
- A section runs until the next heading of the same or a higher level.
- Cells before the first heading form the preamble (`level: 0`), which has no header.
- State counts cover code cells only. Interrupted and dead count as error, and queued counts as running.

The UI derives sections from the cells it holds, so it doesn't depend on the `sections` field of `cell.states`. That field matches this derivation.

Each heading cell renders as a section bar, with:

- a collapse chevron;
- the title (22/17/14.5 px by level; double-click to edit);
- a mono state summary with a dot, for example "1 stale · 1 ok";
- a "N cells hidden" pill when collapsed;
- Run section (`section.run`, `stop_on_error`);
- a menu: Move section up or down (`section.move`, among siblings), Collapse others, Add section below…, and Delete section.

Delete calls `section.delete`. The toast's Undo re-inserts the returned cells with `cells.insert_many`.

Collapse is stored per notebook in localStorage (`ekara.collapsed.<path>`). Hidden cells are skipped by ArrowUp/Down and j/k.

Keyboard: Shift+Enter on a selected header runs the section. `[` collapses the current section and selects its heading; `]` expands it. Both keys are inert while an overlay is open.

The Outline flyout in the rail (`rail-outline`) lists every section with its state dot and summary. A click expands collapsed ancestors, then selects and scrolls to the heading. It floats, pins or goes modal like the other flyouts.

### NB-14 Templates

- "+ Section" is in the add bar and in a hover gap between cells.
- It opens the "Add a section" dialog: Blank section plus `templates.list`.
- An empty notebook (no cells, or one empty cell) shows the "Start from a template" strip.
- Picking a template inserts the whole section with one `cells.insert_many` and selects its first cell.

### AG-09 Agent plans

The chat card (`plan-card`) and the dashed ghost block in the notebook (`plan-ghost`, at the plan's `after` cell or the end) are one component, `components/chat/PlanView.tsx`. They share the selection and the drafts.

**Selection model, deviation 4 in the coordinator's note.** The v0.7 core accepts a plan once, so the card is a selection, not per-section accept calls:

- Every section and every cell starts selected.
- A checkbox per section (`plan-section-check`) and per cell (`plan-cell-check`, shown when a section has more than one cell) leaves things out.
- A section with some cells left out shows the indeterminate state and "k of n cells".
- Turning off the last cell leaves the section out.
- Turning a cell on in a left-out section keeps that cell only.

Each kept cell can be edited before accepting. The section then shows "edited".

One footer sends everything in one `plan.accept {section_keys, cell_indexes?, edits?, run}`. Its buttons:

- "Accept all & run" / "Accept all", which become "Accept 2 of 3 & run" or "Accept selected…" when something is left out;
- "Reject plan" (`plan.reject`).

Edits are sent only for kept cells whose text changed.

The status reads:

- before accepting: "not accepted yet", "2 of 3 sections selected" or "nothing selected";
- after accepting, from `proposal.updated` with `plan_id`: "all sections accepted", "2 of 3 sections accepted" or "rejected".

After the accept the checkboxes and buttons go. Each section shows "accepted" or "skipped", and the ghost disappears.

The review badge (`review.finished` with `plan_id`) shows on the card. Plans are restored from `TurnSummary.plans`.

Plans always use `plan.accept` and `plan.reject`, never `proposal.*`.

### Fake backend

`app/src/rpc/fake.ts` follows v0.7:

- `section.run/move/delete`, `cells.insert_many`, `templates.list` (6 templates) and the mock plan trigger.
- `plan.accept` with `cell_indexes` and `edits`. A second accept or reject is a `conflict`, and a missing insertion point falls back to the end.
- The fake's Explore section has two cells, so per-cell selection is exercised in unit tests.

### Also fixed

The add bar faded to 0.8 opacity. Its muted text then measured 3.88:1 on the light page, which the new axe scan of an empty notebook caught. The fade is gone; hover now raises the text colour instead.

## Tests

- `npx vitest run`: 302 passed (14 files). New:
  - `lib/sections.test.ts`: levels, nesting, preamble, summaries, collapse, move targets.
  - `store/plan.test.ts`: the selection model; one `plan.accept` with `section_keys`, `cell_indexes` and edits of kept cells only; no second accept; no empty accept.
- Playwright, full suite against the real core: 43 passed, including overlay isolation and the extended a11y spec. `e2e/r9.spec.ts` and `e2e/a11y.spec.ts` were rerun after the last CSS change: 9 passed.
  - `e2e/r9.spec.ts`, five tests:
    - headers and Run section;
    - Shift+Enter on a header;
    - collapse kept across reload, plus `[` and `]`;
    - move up as a block (checked in the file), delete and Undo;
    - template insert and the Outline jump;
    - a plan: leave a section out in the ghost (the card follows), edit a cell, then one Accept & run. This ends at "2 of 3 sections accepted", with the edit in the file and the section "1 ok".
  - `e2e/a11y.spec.ts`: new "sections and plans" scans in light and dark, covering the template strip, the template picker, section headers with one collapsed, the Outline flyout, and the plan card and ghost with checkboxes, before and after accepting. Axe found zero violations in both themes.
- `npx tsc --noEmit`: clean. `npm run build`: assets committed to `core/src/ekara_core/web/`. `npm run licenses`: all allowed.

## Screenshots

All are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/sections/`, as `-dark` and `-light`. I looked at both themes.

- `01-template-strip`: an empty notebook.
- `02-template-picker`
- `03-sections`: headers with states, Part A collapsed with "1 cell hidden", and the "+ Section" gap.
- `04-section-menu`
- `05-outline`
- `06-plan-selection`: the card and ghost, with Summarise left out and Explore open.
- `07-plan-accepted`: partial status, accepted and skipped rows, the inserted sections run.
- From the e2e runs: `e2e-*.png` and `a11y-plan-{light,dark}.png`.

## Deviations from the spec

1. Plans use a selection model, not per-section Accept/Skip calls, because v0.7 accepts a plan once (coordinator note, item 4). The spec's per-section Accept and Skip are the section checkboxes.
2. Per-cell checkboxes are hidden for one-cell sections, where they would duplicate the section checkbox. The real core's mock plan has one cell per section, so with the real core only the section checkboxes show.
3. Sections are derived client-side with the core's rules, as above. They are not read from `cell.states.sections`.

## Backend asks

None blocking.

- Optional: a plan card restored from `TurnSummary.plans` after accept could show which cells were left out if `Plan` carried `accepted_section_cells` (the backend report says the record keeps it). The card currently shows only accepted or skipped per section.
