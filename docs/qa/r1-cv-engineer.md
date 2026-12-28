# QA round 1: computer vision engineer

Tester persona: CV engineer. Port 8773, project `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r1/project`, mock agent provider, Chromium 1440x900 at deviceScaleFactor 1. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r1/shots/`. Notebook cells I ran are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r1/cells/`.

## Verdict: not ready for v1 as a CV tool (yes for a data/ML notebook)

The shell is solid: cells run, state badges are clear, the files panel attributes every write to the right cell, and the trust features (run log, proposals, citation chips) work. For image work it is not usable yet. A realistic photo output (about 1 MB or more as PNG) is silently dropped, the cell still says "ok", and the rest of that cell's output is lost with it. There is no real zoom: "zoom" only grows an image to the 664 px column. Many images stack in one tall column. A loop that writes checkpoints floods the files panel. Dark theme works, and I could not reproduce "the toggle does nothing".

## What worked

- Cell 1 wrote 60 PIL images plus a labels CSV. The files panel grouped them under the cell ("cell c8502b9, 61 files") with +created, size and age. Attribution is right.
- A matplotlib 3x4 grid renders as a crisp PNG (1538 px natural, shown at 547 px). It is readable at dpr 1 and sharp when downscaled.
- `display()` of PIL images renders at native size. NEAREST-upscaled 192/384 px images stay pixel-crisp.
- The crosstab DataFrame shows in the grid with dtype and sparkline headers. `ekara.chart` draws a rect heatmap with a legend and a hover tooltip (y_pred / y_true / count). "Show data (9)" and "Show code" work, and the code view says "Produced by cell c47f34f".
- Checkpoint loop: all 40 `epoch_NNN.ckpt` files and `metrics.json` are attributed to the cell. The Preview, Copy absolute path, Move or rename and Delete to trash menu exists. The path filter works. The image file preview opens in a drawer. A binary file gets a clear "No preview, copy the path" message.
- Dark theme: the toggle changes the page, chart, code and table colours. It persists as `ekara.theme`. It cycles light and dark correctly, and also starts correctly when the OS prefers dark.
- Agent: the proposal card (Accept & run, Accept, Edit, Reject), "no reviewer available", and the Context inspector (exact request payload, per-block tokens) work. After accepting, a cited run chip "run aa161757" is shown with a check mark. The Usage panel shows 600 tokens and $0.00.
- Errors: a typo (`labels.pth`) gives an AttributeError, the cell goes red, and the header shows "1 error" with a badge on the notebook. The run log row says AttributeError.

## Findings

### CV-r1-01 (blocker, both) Image outputs over about 1 MB are silently dropped, along with everything after them
- Repro: run a cell that does `display(Image.fromarray(np.random.randint(0,255,(1024,1024,3),dtype='uint8')))` (a 3.15 MB PNG). It also happens with any real photo or segmentation overlay.
- Expected: the image renders, or at least the user gets an actionable message about the limit and a way to raise it.
- Actual: the output area shows only `[ekara] output truncated after 1000000 bytes`. The next `print` and the next image in the same cell were also lost (I never saw "noise 640x480"). The cell badge is **ok**, and the agent's digest would say ok.
- A 640x480 noise image is about 0.9 MB as PNG, so ordinary 480p photos already hit this.
- Screenshots: `shots/10-noise.png`, `shots/03-c9.png`, `shots/18-broken.png`

### CV-r1-02 (major, UI) No real zoom for images or figures
- Repro: click a matplotlib figure. Title toggles "Click to zoom" to "Click to fit".
- Expected: zoom to 100% or more, with pan, a lightbox or an open-in-tab option. Ideally pixel coordinates and values.
- Actual: the click only widens the image from 547 px to the 664 px cell column (about 1.2x). Images are also capped at 420 px high. A 14x10 in figure shows at 411x420 and a 2000x1500 image at 560x420. Zoom does not go beyond that. Ctrl+wheel, double-click and right-click do nothing. There is no copy, save or open at full size.
- Screenshots: `shots/05-b-click.png`, `shots/06-zoomed.png`, `shots/03-c11.png`

### CV-r1-03 (major, UI) Many images in one output are one 6000 px tall column
- Repro: `for p in labels.path: display(Image.open(p))` with 60 images of 96x96.
- Expected: a wrapped grid or gallery, or a collapsed output with "show all".
- Actual: 60 images stacked one per row at the left, 6114 px of scroll, with no output max-height or collapse. Each `plt.show()` in a loop (12 figures) also stacks full-width. The cell is hard to scan, and one image cannot be compared with another.
- Screenshots: `shots/03-c8.png`, `shots/03-c7.png`

### CV-r1-04 (major, UI) Files panel is noisy for a checkpoint loop
- Repro: write 40 checkpoints and rewrite `metrics.json` each epoch.
- Expected: the cell's writes grouped per folder and collapsed, with "40 checkpoints, 1 metrics.json (rewritten 40x)".
- Actual:
  - 40 `+ created` rows plus 13 separate `~ modified metrics.json` rows are interleaved, and the long path is middle-truncated ("checkpoint… metrics.json").
  - The group header says "53 files", but only 41 files exist, so it counts events.
  - The tab label "Activity 115" also counts events.
  - "by folder" still lists every file expanded, and there is no collapse arrow.
  - There is no multi-select or delete-folder to clean up 40 checkpoints (one menu per file).
  - Attribution itself is good.
- Screenshots: `shots/03-c6.png`, `shots/11-byfolder.png`

### CV-r1-05 (major, both) False "fan-out" warning on a reshape
- Repro: `cmlong = cm.stack().reset_index(name="count")` (3 rows to 9 rows), then show it or chart it.
- Expected: no join warning for a reshape.
- Actual: the strip under the chart says "cm 3 -> cmlong 9 rows +6 (+200.0%) fan-out 3.00x: check join keys". Showing this on a plain unpivot trains users to ignore the trust warning.
- Screenshot: `shots/03-c6.png` (top)

### CV-r1-06 (major, backend) The agent cannot read image or figure outputs
- Observed: the `cell_read_output` tool description lists "tables as schema/shape/20 rows; charts as spec and data; errors". `notebook_read` summarises "DataFrame variables". Images and matplotlib figures have no digest. Nothing is said about whether a vision-capable model gets pixels.
- A CV user asking "why are the circles misclassified?" will get an agent that cannot see its own figures, and cannot cite them.
- Screenshot: `shots/16-ctx.png`

### CV-r1-07 (minor, UI) Heatmap cannot show cell values; code view is Vega JSON
- A confusion matrix needs counts or percentages in each cell. `ekara.chart(mark="rect")` only offers the colour scale and a hover tooltip. I could see no text-overlay or normalise option, and the default yellow-to-blue ramp has pale cells that glare on dark.
- "Show code" shows the Vega-Lite spec with `"values": "[9 rows, see Show data]"`. The Python line that made it is visible only in the cell itself.
- Screenshots: `shots/07-showcode.png`, `shots/08-theme2-chart.png`

### CV-r1-08 (minor, UI) Image file preview is tiny and has no actions
- The drawer shows a 96 px thumbnail in a 700 px panel, with no scaling, no next/previous image, and only "Copy path". There is no "reveal in folder" or "open".
- Screenshot: `shots/12-click-img.png`

### CV-r1-09 (minor, UI) Dark theme: toggle works, but figures stay white and "system" is unreachable
- I could not reproduce "toggle doesn't change colours": bg goes `rgb(244,243,239)` to `rgb(15,17,19)`, and the chart text and cell chrome follow. If the suspect screenshot showed an image or figure output, that is expected: matplotlib PNGs are opaque white and PIL images are unchanged. They look like bright cards on dark.
- Once clicked, the toggle only cycles light and dark. The title "system (light)" is shown on first load, but there is no way back to system.
- Screenshots: `shots/08-theme2-img.png`, `shots/08-theme2-chart.png`

### CV-r1-10 (minor, backend or UI) "1 uncited figure" on a count of cells
- Mock agent says "I proposed 1 cell." and the footer flags "1 uncited figure", highlighting the "1". Counts of items in prose are not data figures. This will cause warning fatigue. It may be a mock-only artefact (the mock states numbers freely).
- Screenshot: `shots/15-accepted.png`

### CV-r1-11 (polish, UI) Empty state layout and cell counters
- With no notebook, the centre pane puts "No notebooks yet" mid-screen and the Create button near the bottom, with a large gap (`shots/01-home.png`).
- The header badge "1 never run" counts the trailing empty cell Ekara auto-adds.

## Top 3 fixes

1. Fix the 1 MB output cap for images (CV-r1-01). Store large images as files under `.ekara/outputs`, or raise or split the cap per mime type. Never drop later output. Mark the cell clearly if anything was truncated.
2. Real image viewing (CV-r1-02, 03, 08): a lightbox with 100%, wheel zoom and pan, and a grid layout with a collapse for outputs holding many images. Lift the 420 px cap on zoom.
3. Files panel grouping (CV-r1-04): collapse per folder and per cell with counts of files (not events), merge repeated modifications of one file, and add multi-select and folder delete. Also stop the false fan-out warning (CV-r1-05).

## "Blocks adoption" gaps

Out of scope for v1, but they decide whether a CV engineer adopts it:

- No media grid or gallery over a folder of images (M9). With 60 images the only way to look at them is a loop of `display()`.
- No box, mask or label overlay, and no label round trip.
- Images above about 1 MB are not shown at all (CV-r1-01). This one is inside v1 scope.
- No full-resolution zoom or pan, and no pixel inspector (CV-r1-02).
- The agent cannot see images, so it cannot check or cite visual claims (CV-r1-06).
- No video, no tensor or feature-map viewer, no GPU or training-job awareness (kernels run on the core venv's Python).
- Checkpoint and artefact management at scale: no bulk delete and no size totals per folder.
