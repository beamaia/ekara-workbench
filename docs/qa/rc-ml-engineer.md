# Release regression pass: ML engineer

Build: `v1-app` at 849d842 (HEAD had moved to df946f3, a QA report only, by the time I finished). Port 8772, mock provider, server run with `env -u MATPLOTLIBRC`, Chromium 1440x900. Projects: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-rc/project` and `project2`. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-rc/shots/` (`shots/` below).

## Verdict: DON'T SHIP

My own ML flow passes on this build: training over several cells with Run all, the labelled confusion matrix, matplotlib in both themes, interrupt, kernel death, file attribution, the edited agent proposal with its citation, and state after a server restart. One thing must be fixed first. An `.ipynb` in the project folder is listed as a notebook, and editing it rewrites the file in place. Saved outputs and notebook metadata are destroyed, with no warning and no copy kept (MLE-rc-01). ML project folders are full of `.ipynb` files whose outputs are the only record of a long training run. Once that is closed, I would ship.

## Round-3 findings

| ID | Status | Evidence | Screenshot |
|---|---|---|---|
| MLE-r3-01 labelled heatmap fails | **Fixed** | The confusion matrix renders with counts, in light and dark, before and after a server restart | `02-heatmap.png`, `05-heatmap-dark.png` |
| MLE-r3-02 confusion table reported as row loss | **Not fixed** | The strip still reads "Xte 2,000 → cmdf 4 rows (−1,996, −99.8%)" | `02-heatmap.png` |
| MLE-r3-03 index scrolls out of view | **Not fixed** | Row labels still leave the screen. The "filter not applied" line, scrolled sideways, is now an empty pink bar with no text at all | `07-sorted-scrolled.png` |
| MLE-r3-04 preview header squeezes the path | **Fixed** | One-line path with a leading ellipsis, two buttons and a "..." menu (Copy path, Move, Delete) | `09-preview.png` |

## Regression flow

| Step | Result |
|---|---|
| Train and evaluate with Run all | All cells "ok", no false "stale" or "defined below" |
| matplotlib ROC figure | Readable in both themes (`03-mpl.png`, `06-mpl-dark.png`) |
| Sorted grid, column profile | Real row labels; the profile drawer reads well (`08-profile.png`) |
| Interrupt | Amber "interrupted" card, partial output kept (`10-interrupted.png`) |
| `os._exit` and a segfault | Announced once: the card when the cell is in view, plus one toast when it is not. The line printed before `os._exit` survives (`12-death-later.png`, `13-death-offscreen.png`) |
| Files panel | Models, metrics and checkpoints are credited to the writing cell, including during a live loop |
| Agent: ask, edit, accept and run, cite | The edited code ran; the citation opens a run marked "You (edited agent proposal)" with 0.6839 (`18-citation.png`, `19-agent-cited.png`) |
| Restart on the same port | Same port; outputs, run log and agent thread are all there on the new URL (`23-new-url.png`). See rc-02 |
| Import a .ipynb | Writes a clean `.py`, leaves the source alone and runs (`28-imported-run.png`) |
| Missing project folder | `serve` creates it and says so |

I did not exercise the image lightbox, so I did not hit CV-rc-01.

## New findings

### MLE-rc-01: Editing an .ipynb from the sidebar destroys its saved outputs and metadata (blocker, both)
Repro:
1. Put a notebook with saved outputs in the project folder: a printed result, a PNG, cell tags, a custom `metadata` key and a kernelspec named `myenv`.
2. Start Ekara and click `experiment.ipynb` under Notebooks. The saved outputs are not shown, and every cell reads "never run".
3. Type one character in any cell.

Expected: the `.ipynb` is read-only, or opening it goes to Import, or at least nothing is lost. The import dialog says "the .ipynb stays as it is".
Actual: the file is rewritten within seconds. All outputs and execution counts are gone, the custom metadata is gone, and the kernelspec is replaced with `python3`. The header says "saved". There is nothing in `.ekara/trash`, and the Files panel says "No files yet". Cell tags survive.
Variant: after Run all and then "+ Python", the saved PNG was replaced by the `NameError` that `fig` raised in the fresh kernel.
Opening alone, and Run all alone, did not change the file.
Screenshots: `shots/31-ipynb-outputs-open.png`, `shots/32-ipynb-after-keystroke.png`.
I did not check whether this predates this round; earlier rounds never tried it. The docstring in `core/src/ekara_core/runner.py` says `.ipynb` files are never written back, which is not what the app does.
Smallest fix: do not list `.ipynb` as an editable notebook (offer Import), or refuse writes to it in the core. Add a test that edits through the RPC and compares the file's bytes.

### MLE-rc-02: After a server restart the old tab says "reconnecting…" forever (minor, both)
The port is reused but the token is new, so the old tab gets 403 on every retry. After a reload it shows "Could not reach the Ekara core / connection lost during server.hello". Expected: "the server restarted, open the new link it printed".
Screenshots: `shots/21-server-back.png`, `shots/22-reload-old-tab.png`.

### MLE-rc-03: The unflushed-output warning is now only a tooltip (minor, UI)
The kernel-death card no longer says that output may be missing. The sentence is in the hover title of "Run all to rebuild state". A line printed just before a segfault disappears with nothing visible to explain it.
Screenshot: `shots/14-segfault-card.png`.

Totals: 1 blocker, 0 major, 2 minor, 0 polish. MLE-r3-02 and r3-03 (both minor) stay open.

## Before shipping

1. MLE-rc-01.

Everything else can wait for v1.1.

## Final check (d44e78d)

Port 8772, `env -u MATPLOTLIBRC`, new project under `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-final/`. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/mle-final/shots/` (`shots/` below).

### Verdict: SHIP

The blocker is closed. I found no new blocker. Two major problems appear only when another program writes a notebook at nearly the same moment I type in it. They should go in the release notes and be fixed first after release.

| Check | Result |
|---|---|
| MLE-rc-01: rich `.ipynb` (outputs, image, cell tags, custom metadata, `myenv` kernelspec) | **Fixed.** I opened it, typed in every cell, used command-mode shortcuts, tried add and delete, ran the cells, waited and closed. sha256 `633a5570…` was the same before and after, and still the same at the end of the session. The banner and "Import as .py" are clear, and saved outputs now show (`02-after-typing.png`, `03-runall.png`) |
| Import as .py, then edit | **Works.** Cell tags are carried over, edits save, the source is untouched |
| External edit, then edit in Ekara, a few seconds apart | **Works.** "changed outside Ekara and reloaded", and both changes are in the file |
| External version goes to trash | **Not seen for external edits** (see final-01). Overwriting with a re-import did put the old `.py` in `.ekara/trash/`, intact |
| Core ML flow | **Passes:** Run all, labelled confusion matrix, matplotlib, interrupt, `os._exit`, recovery with Run all, model credited to its cell, agent proposal accepted and cited |

### MLE-final-01: An external change that collides with typing is lost and does not reach trash (major, both)
Repro: open a `.py`. Have another program change cell 1 (`a = 1` to `a = 999`) and, at once, type a new line in cell 1 in Ekara.
Expected: the external version is in `.ekara/trash/` and I am told about the conflict.
Actual, with no delay: the file ends with my version, `a = 999` is gone, trash is empty, and the editor shows `a = 999`, which is not what is on disk. The only message is "changed outside Ekara and reloaded". When the external write landed 500ms after my typing, the opposite happened once: the external version stayed and my line was dropped, also with no copy. From about 900ms apart, nothing was lost. I never got an external edit into trash in any timing I tried.

### MLE-final-02: After such a collision the editor shows old text, and the next keystroke deletes the saved line (major, UI)
Repro: type `u1 = 1` in cell 1 and, before it saves, have another program change cell 2. Then type `u2 = 2` in cell 1. Repeat.
Actual: the file has `u1`, but the editor no longer shows it. Saving `u2` removes `u1` from the file. Over six rounds, every other line was lost. The same test without external writes, or with the external write after the save, lost nothing.
Screenshot: `shots/11-race-other.png`.

### Smaller notes (minor)
- The trashed copy from a re-import has no "Restore from trash" in the Files panel, grouped by folder or by time, because the row shows a modify event. It has to be copied back by hand.
- The overwrite dialog says the old version "stays in git, if the project uses it" and does not mention trash.

MLE-rc-02, rc-03, r3-02 and r3-03 were not rechecked.
