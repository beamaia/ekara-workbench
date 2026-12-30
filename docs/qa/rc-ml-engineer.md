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
