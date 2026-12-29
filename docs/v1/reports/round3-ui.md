# Round 3 report: UI developer

Branch `v1-app`, commits `a00710f` … `cc26ae9` plus this report. Inputs: `docs/v1/round3-triage.md` (binding), the r2 persona reports, and rpc.md v0.3. Tested against the real core with every backend round-3 commit in (`842d704`, `ef544e9`, `c4e0b67`, `1859bd3`, `410be7d`).

## My themes

| Theme | Status | What changed | Test |
|---|---|---|---|
| **T8** Proposal state (major) | Fixed | The draft lives in the store, one per proposal. The notebook ghost and the chat card are two views of it: editing either edits both, and "Accept & run" from either sends the draft as `proposal.accept {edits}`. Accepted cards say "Accepted with your edits" and offer "Compare with agent's code" (a diff). History restores this from `Proposal.edits`. | vitest `store/proposal.test.ts`; e2e `r3.spec.ts` T8 (edit on the ghost, accept on the chat card, check the edited code ran) |
| **T9** Run log duplicates (major) | Fixed | Root cause: the mock reuses tool-call ids (`mock_tool_1`) in every turn, so React keys collided and stale duplicate rows were left behind. The timeline is now a pure function keyed by `turn_id:tool_call_id` (runs by `run_id`, files by event id), each item once, sorted by time. Restored calls keep their own `started_at`. Boot loads agent history for every notebook, so tool calls are as project-wide as runs. | vitest `lib/runlog.test.ts`; e2e T9 (count stays the same after reload and after Run all; rows in time order) |
| **T3** Original index | Fixed | Sorted and filtered rows are labelled with `data.slice.index`. The index name heads the column. An older core without `index` shows italic `#n` positions with an explanation. | vitest (fake returns labels); e2e T3: after a descending sort, row label × 7919 mod 200003 equals the value, so the label is the real index |
| **T4** Honest profiles | Fixed (UI) | Sample profiles are never cached; they are asked again when the kernel goes idle (after Run all). The header sparklines are hatched with a "sample of N rows" tooltip. The bar says "profile: sample of 500 of 4,867 rows". The profile drawer opens with a "Sample of N rows" banner whenever `source` is `output_sample`. | vitest; e2e via the core (T4 backend in) |
| **T2** UI | Fixed | Cells whose run was truncated show `ok · truncated` (also in the run log). The truncation marker appears once, as the banner. Stale outputs are marked by the ribbon and an amber edge only; images keep their colours (CV-r2-05). | e2e T2: 200 images at 256×256 plus a print all kept; a 60,000-line output gets the truncated badge and banner |
| **T7** Open files | Fixed | The preview drawer has "Open in new tab" and "Download" (to `/raw/<path>?token=`), and the file menu has "Open in new tab". "Reveal in Finder" stays deferred to the desktop shell. | e2e T7: the link serves the file with the token and is refused without it |
| **T10** UI rows | Fixed | Details below the table. | e2e T10: a tempfile triggers the cleanup box; trash works |

T10 details:
- **Scratch cleanup prompt (FS-06).** Restart lists scratch files and offers Keep, Move into the project (`scratch-kept/`), or Trash.
- **Usage table.** Now four columns that fit the right column without horizontal scroll: when · call (feature over model) · tokens in · cached · out · cost with its source.
- **Thread picker.** A menu with full, wrapped titles; the button shows the title on hover.
- **Files.** Counts are of files that exist, with removed ones noted ("4 files · 1 removed"). There are no per-row event counts. Paths use a middle ellipsis that keeps the distinguishing end, with the full path on hover.

Also fixed while testing: a race that lost file rows. The boot `files.list` answers (raw and collapsed) replaced the live state, so on a busy core a checkpoint loop showed 4 or 10 of 13 files until reload. They now merge with live events: per path the newer event wins, and raw events merge by id. This was flaky in e2e; it has been green 6 times in a row since. The v0.3 final file re-send (`final: true`) now updates the row's size instead of being ignored.

## Every r2 finding in my area

### Data analyst

| ID | Verdict |
|---|---|
| DA-r2-01 (major, both) | Fixed. Backend T4 (live frame, cache per run). UI as in T4: no sample caching, refetch on idle, "sample of N rows" in the header and drawer. |
| DA-r2-02 (major) | Fixed. See T9. |
| DA-r2-03 (minor, both) | Fixed. See T3. |
| DA-r2-04 (minor) | Fixed for the header and toolbar. The grid bar is one line: "first N sent" and the profile note are shortened and clip with ellipsis, with details on hover. The toolbar pill reads "1 defined below", with a full tooltip. Columns are about 25 px narrower. A frame wider than the column still scrolls horizontally; that's intended for a data grid. |
| DA-r2-05 (minor) | Fixed. "Accepted with your edits", with the comparison against the agent's code. |
| DA-r2-06 (minor) | Fixed. The SQL `as` field says why a name is refused ("can't start with a digit" / "letters, digits and _ only"). |
| DA-r2-07 (polish) | Mostly fixed; see below. |

DA-r2-07 items:
- The "defined below" text now says the cell either sees an old value or fails with NameError after a restart.
- The context meter shows "100 tokens".
- "×2" counts are gone.
- The `null` filter is spelled out in the badge tooltip ("country is null").
- **Backend:** Run all running empty cells (backend ask 1).
- **Deferred:** group-by strips reading as data loss. The strip shows the core's `change` and the UI must not reinterpret it; this needs a core marker (backend ask 2).

### ML engineer

| ID | Verdict |
|---|---|
| MLE-r2-01 (major, both) | Fixed. See T3. |
| MLE-r2-02 (major) | Backend T1 (free variables). Verified by our e2e: the "defined below" test still passes, and nothing false appeared in the screenshot notebooks. |
| MLE-r2-03 (major) | Fixed. See T8. |
| MLE-r2-04 (minor, both) | Fixed (UI side). When the kernel dies, the other cells' `ok` and `stale` states become `never run` at once, matching the card. |
| MLE-r2-05 (minor) | Fixed. File counts, no event counts. |
| MLE-r2-06 (minor) | Backend (thread writes credited as external). |
| MLE-r2-07 (minor) | Fixed. Invalid filters are red and say why ("“abc” is not a number; try >5, <5, =5, null or !null"). A line under the filter row says the filter is not applied. They never silently match nothing. |
| MLE-r2-08 (minor, both) | Fixed. Backend T6 drains output. The Kernel died card now says unflushed output may be missing. |
| MLE-r2-09 (polish) | Fixed. A kernel death or restart bumps a per-notebook epoch, the grid asks again, and the badge then reads "sample only (…)". |

### CV engineer

| ID | Verdict |
|---|---|
| CV-r2-01 (blocker) | Fixed by backend T2. Verified in our e2e: 200 images at 256×256 plus the final print, gallery "200 images", "Show all" shows all 200 thumbnails, no truncation banner. |
| CV-r2-02 (blocker) | Backend T1. |
| CV-r2-03 (major, both) | Fixed (UI side). No event counts. Final re-sends update size and operation. Group headers count only files that exist. Backend T5 merges writes. |
| CV-r2-04 (major) | Backend (`410be7d`, luminance-based label colour). The ramp tokens from round 2 remain. |
| CV-r2-05 (minor) | Fixed. No grayscale on stale outputs. |
| CV-r2-06 (minor) | Fixed. When a tool result reports images and the provider has no `vision`, the turn shows "This model can't see images…". Citation counts now say "numbers cited", not "figures". |
| CV-r2-07 (minor) | Fixed. See T8. |
| CV-r2-08 (polish) | Fixed. Run-log rows from other notebooks keep the notebook name. The truncation marker appears once. Truncated runs read "ok · truncated" in the run log. |

## Round-1 items that were partly or not fixed

| ID | Verdict |
|---|---|
| DA-r1-07 | Fixed. See T4: the drawer is labelled, and samples aren't used while the frame is live. |
| DA-r1-10 | Fixed. The usage table fits without horizontal scroll. |
| DA-r1-13 | Thread title fixed (menu with full titles). The trailing empty cell after running the last cell remains deferred: it's Jupyter behaviour, it is excluded from counts, and backend ask 1 stops Run all from running empty cells. |
| MLE-r1-05 | Fixed: Open in new tab and Download. "Reveal in file manager" is deferred to the desktop shell (a browser can't). |
| MLE-r1-07 | Fixed: counts are of files, with a middle ellipsis (Scratch list too). |
| MLE-r1-08 | UI part done ("hide scratch" plus the cleanup prompt). Backend T10 removes empty session dirs. |
| MLE-r1-10 | Backend T1. |
| CV-r1-01 | Backend T2, plus the UI badge. Verified with 200 images. |
| CV-r1-04 | Fixed: UI counts plus backend T5. |
| CV-r1-06 | Note added: the chat says when the model can't see images. The vision path itself is backend and untestable without keys. |
| CV-r1-08 | Deferred: next/previous in the preview drawer. The lightbox has it for output images; the drawer opens one file. |

## Tests

| Check | Command | Result |
|---|---|---|
| Typecheck | `cd app && npx tsc --noEmit -p .` | clean |
| Unit (vitest) | `cd app && npm test` | `Test Files 10 passed (10)`, `Tests 268 passed (268)` |
| e2e vs real core | `cd app && npx playwright test --trace off` | `14 passed (1.2m)`: a11y ×2 (axe, both themes, still zero violations), r2 ×4, r3 ×6, smoke ×2 |
| Build | `cd app && npm run build` | ok, assets committed |
| Licences | `cd app && npm run licenses` | all allowed (209 packages) |

New tests:
- vitest: `lib/runlog.test.ts` (history plus live duplicates, reused ids across turns, time order), `store/proposal.test.ts` (shared draft sent from either view, no edits when unchanged), `filterProblem`, the index labels from `data.slice`, `rawUrl`, and the boot merge of file lists.
- e2e: `e2e/r3.spec.ts` covers T8, T9, T2 (200 images and the truncated badge), T3, T10 and T7.

## Screenshots

All in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/r3/`, from the real core, in both themes (`light-*` and `dark-*`):
- `01-sorted-original-index` (f0 ascending, labels 169940, 21655, …)
- `02-invalid-filter`
- `03-gallery-200`, `04-gallery-200-expanded`
- `05-editing-shared-draft`
- `06-edited-proposal-accepted` (with the comparison)
- `07-run-log` (after reload and Run all, maximised)
- `08-usage-table`
- `09-restart-scratch`

e2e shots: `e2e-t2-gallery200.png`, `e2e-t3-sorted-index.png`, `e2e-t8-edited-accepted.png`, `e2e-t9-runlog.png`, `a11y-light.png`, `a11y-dark.png`.

## Backend asks

1. **Run all should skip empty cells.** It currently logs "ran … ok" for them (DA-r2-07).
2. **Mark aggregations in the row-count strip.** Add something like `outputs[].kind: "aggregate"` for group-by results, so "−4,988, −99.8%" isn't read as data loss. The UI shows the core's `change` as is and won't guess (DA-r2-07).

## Decisions

1. **A draft is shared, not locked.** Both views edit the same draft live, rather than disabling the other card. Either card's accept sends exactly what both show.
2. **The run log is project-wide for agent calls too.** Boot loads `agent.threads` for every notebook (one call each); chat still shows only the open notebook's turns.
3. **Positional fallback** (a core without `index`) is shown italic as `#n`, never plain numbers that could pass for labels.
4. **Stale outputs** get an amber left edge and the ribbon; there is no filter or opacity on outputs at all.
5. **Invalid filters are not applied,** and the reason is shown, rather than being sent and matching nothing.
6. **Per-row write counts are gone.** Even merged (T5), `count` counts raw watcher events, which the testers read as writes. The tooltip shows when the file was first seen.
7. **Scratch "move into project"** keeps folders under `scratch-kept/` to avoid name clashes between sessions.
