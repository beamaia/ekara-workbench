# QA round 2: computer vision engineer

Tested branch `v1-app` at HEAD `9c53776` (backend `127452c`). Fresh project `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r2/projb`, port 8773, mock provider, Chromium 1440x900 at deviceScaleFactor 1. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r2/shots/`. The minimal stale repro ran in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r2/mini` and the empty state in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r2/empty`.

## Verdict: not yet acceptable as a first version for a CV engineer

Image viewing is now good: the lightbox, the gallery, large single images, the heatmap numbers and checkpoint clean-up all work. Two problems still stop me:

1. A gallery of realistic photos is still cut off. Of 200 photos at 256x256, 4 are shown.
2. An ordinary notebook with loops can end up permanently "stale", even after Run all, and stale outputs are greyed. That removes the colour from the images.

Fix both and I would accept it as a first version.

## Round-1 findings

| ID | Round-1 problem | Status | Evidence | Screenshot |
|---|---|---|---|---|
| CV-r1-01 | Images over 1 MB silently dropped | **Partly fixed** | A single 4.8 MB, 1300x1300 image is stored as a file and shown, and the later print survives. Truncation now has a clear banner. Many images under 1 MB each are still dropped (CV-r2-01). | `07-big5.png`, `07-g60.png` |
| CV-r1-02 | No real zoom | Fixed | Lightbox has fit, 100%, wheel zoom to 3200% with crisp pixels, drag pan, arrows (4 to 6 of 60), Esc, Download and Show in files. No pixel coordinate or value readout. | `09-lb.png`, `09-big-100.png`, `09-big-max.png` |
| CV-r1-03 | 6000 px column of images | Fixed (when the images are kept) | 60 small images make a 414 px cell with 6 thumbnails per row and "Show all 60" (1294 px when expanded). | `09-grid60.png` |
| CV-r1-04 | Noisy files panel | **Partly fixed** | Groups by folder, file counts and sizes, "Show 36 more", select all, "Move 41 to trash" with a confirm that lists files. All 41 went to `.ekara/trash`. Per-file write counts are wrong (CV-r2-03). | `12-confirm.png` |
| CV-r1-05 | False fan-out on reshape | Fixed | "cm 3 → cmlong 9 rows (+6, +200.0%)" with no warning. | `03-c6.png` |
| CV-r1-06 | Agent cannot see images | Fixed for the path I could test | With the mock (no vision), the tool result says `"images": 1, "image_sizes": [[2000,2000]]` and "this model cannot see images; only their count is shown". The inspector shows no image block for the mock, which is as documented. **I could not verify the vision path** (no real provider). See CV-r2-06. | `10-context.png` |
| CV-r1-07 | No values in the heatmap | Fixed in light theme | `text=True` prints counts in the cells. Dark theme has a contrast problem (CV-r2-04). I did not re-check "Show code". | `14-hm.png` |
| CV-r1-08 | Tiny preview, no actions | Fixed | The drawer has the zoom viewer, Download, Copy path, Move and Delete. There is still no next or previous. | `11-drawer.png` |
| CV-r1-09 | Dark theme and system mode | Fixed | System, Light and Dark control. System can be chosen again. Figures are not inverted. | `13-dark.png` |
| CV-r1-10 | "1 uncited figure" on a cell count | Fixed | "I proposed one cell" is not flagged. | `10-agent.png` |
| CV-r1-11 | Empty state and never-run counter | Fixed | The empty state is one centred block. The trailing empty cell is not counted. | `15-empty.png` |

## New findings

### CV-r2-01 (blocker, backend) Galleries of realistic images are still cut off by the 1 MB budget
The controller's suspicion is correct. Only images over 1 MB each move to files. Smaller ones stay inline and share one 1,000,000-byte budget.

Repro: `for im in imgs[:24]: display(im)` then `print("done")`.

| Gallery | PNG size each | Images shown | Banner says |
|---|---|---|---|
| 24 photos, 256x256 | about 148 KB | **4** | 4,473,888 bytes in 21 outputs not kept |
| 60 photos, 256x256 | about 148 KB | **4** | 12,528,108 bytes in 57 outputs not kept |
| 200 photos, 256x256 | about 148 KB | **4** | 43,849,233 bytes in 197 outputs not kept |
| 6 photos, 512x512 | under 1 MB | **1** | 4,447,432 bytes in 6 outputs not kept |

- The final `print` is lost too.
- With only 4 kept, the new thumbnail grid (more than 4 images) never appears.
- The banner is honest, but the advice "write large results to a file instead" is not a workflow for looking at samples.
- The cell and run log still say **ok**.

Expected: every image output above a small size goes to `.ekara/runs/<run>/media`, or images have their own budget. Text should never be dropped because of images.

Screenshots: `07-g24.png`, `07-g60.png`, `07-g200.png`, `14-hm.png`

### CV-r2-02 (blocker, backend) Cells stay "stale" forever when loop variables are reused, and Run all does not clear it
Three-line repro, two cells:

```python
# cell 1
for p in ["x"]:
    y = p
print(y)
# cell 2
for p in ["z"]:
    print(p)
```

- After Run all, twice, both cells are **stale**. Cell 1 warns "uses 'p', which is defined below in cell b2 (cell 2)". That is false: cell 1 binds `p` itself.
- In my CV notebook, cell 1 was blamed for `p` (its own loop) and `f` (its own `with open(...) as f`). All 6 cells that had run became stale and stayed stale after Run all.
- Stale outputs are drawn with `grayscale(0.85)`, so matplotlib grids and photos lose their colour. A CV user would be looking at wrong colours.
- `for img in ...`, `p`, `f`, `ax` and `im` are reused across cells in almost every vision notebook.

Screenshots: `04-stale-top.png`, `05-after-runall.png`, `06-mini-stale.png`

### CV-r2-03 (major, both) File write counts and live values are wrong
Yes, one write can show as five.

| What the cell did (one run) | Panel after that run |
|---|---|
| `Image.save` of an 11 MB PNG, once | "created ×5" |
| One `open()` streaming 1 MB with flushes | "created ×10" |
| 100-byte file written once | "created" |

- The count is the number of watcher events, not writes. After deleting the checkpoints once, the rows read "deleted ×3".
- On a second run in the same page, the live panel showed `once_big.png` as "1.9 MB" (the file is 11 MB) and `slow_stream.bin` as "98 KB" (977 KB), still labelled "created". After a reload they read "modified ×11, 11 MB" and "modified ×20, 977 KB".
- After a folder is deleted, its header still says "41 files".

Expected: count one write per open and close, or show no count. Refresh size and operation when a run ends.

Screenshots: `08-writes-live.png`, `13-dark.png` (deleted rows)

### CV-r2-04 (major, UI or backend) Heatmap numbers are unreadable in dark theme
The text on low-value cells is black on dark navy. In a confusion matrix those are the off-diagonal cells, which are the errors (13, 10, 16, 19). Screenshot: `14-hm-dark.png`

### CV-r2-05 (minor, UI) Greying stale images changes the data
Even when staleness is correct, do not apply a grayscale filter to raster outputs. The ribbon and the tinted edge are enough. Screenshot: `05-after-runall.png`

### CV-r2-06 (minor, UI) The user is not told the model cannot see images
I asked about an image. The agent answered "The cell ran without a numeric result" with "1 figure cited". The "cannot see images" note is only inside the context payload. "Figure" means a number here, but reads as a picture to a CV user. Show a line in the chat such as "this model cannot see images". Screenshot: `10-agent.png`

### CV-r2-07 (minor, UI) Editing a proposal in the chat leaves an unedited copy with live buttons
The same proposal appears in the chat and in the notebook. I edited the chat copy, then pressed "Accept & run" on the notebook copy. It ran the original code and my edit was discarded without a warning. Screenshot: `10-edit2.png`

### CV-r2-08 (polish, UI) Small inconsistencies
- Run-log rows from other notebooks lose the notebook name and cell number ("ran big5 · 0.53s").
- The truncation message appears twice, as a banner and as a stdout line.
- A truncated run is shown as plain "ok" in the run log.

## Top 3 fixes

1. **Image budget (CV-r2-01):** store image outputs as files at a much lower size threshold, or give them a separate budget. Never drop text because of images.
2. **False staleness (CV-r2-02):** treat names that a cell binds itself (for targets, `with ... as`) as local to it, so Run all leaves the notebook clean. Stop greying images (CV-r2-05).
3. **Trustworthy file rows and dark heatmap (CV-r2-03, CV-r2-04):** fix the write counts and live size, and pick the label colour from the cell colour.

## "Blocks adoption" gaps

In v1 scope:
- Galleries of real images are cut to a few (CV-r2-01).
- False permanent staleness with greyed images (CV-r2-02).

Out of v1 scope, but they decide whether a CV engineer adopts it:
- No media grid over a folder of images. The only way to view a dataset is a loop of `display()`.
- No box or mask overlay, no captions on thumbnails, and no label round trip.
- No pixel coordinate or value inspector in the lightbox, and no side-by-side compare.
- Agent vision is unverified here, and the backend report says it sends up to 4 images per call.
- No video or tensor viewer, no GPU or training-job awareness, and kernels use the core venv.
