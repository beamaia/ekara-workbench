# QA round 3: computer vision engineer (release decision)

Tested branch `v1-app` at HEAD `0c9f8c3`. Fresh project `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r3/project`, port 8773, mock provider, Chromium 1440x900 at deviceScaleFactor 1. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r3/shots/`, scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-r3/scripts/`.

## Release verdict: ship v1? **No, not this build. Yes after one small fix.**

Both round-2 blockers are fixed. Galleries are complete and staleness is correct. A full CV session now works from data generation to agent follow-up, except for one thing: **every heatmap with cell values fails to render** (CV-r3-01). The round-3 change for dark-theme labels broke it. The confusion matrix with counts is the output a CV engineer looks at most, and the cell still says **ok**.

The cause looks like one missing line in the chart spec. Once it is fixed and the heatmap is checked in both themes, I would ship v1 as a first version for a CV engineer.

## Verification of round-2 findings and partly fixed round-1 items

| ID | Status | Evidence |
|---|---|---|
| CV-r2-01 galleries cut off (and CV-r1-01) | **Fixed** | 256x256 photos: 24 of 24, 60 of 60 and 200 of 200 images decode at 256 px, and each final `print` survives, with no truncation. Six 512x512 images: 6 of 6 at 512 px, plus the print. All 200 are still there after a reload, and the lightbox reads "3 of 200". `g200-end.png`, `g512.png`, `g200-lb.png` |
| CV-r2-02 false permanent staleness | **Fixed** | The two-cell repro, plus `with ... as f`, comprehension and lambda cases, is all **ok** after Run all, twice. The 10-cell CV notebook is all ok. Editing an upstream cell marks exactly the 5 dependent cells stale, and Run all clears them. |
| CV-r2-03 write counts and live values (and CV-r1-04) | **Fixed** | An 11 MB PNG, a stream of 10 flushes and 5 rewrites each show as one row with no count. Live sizes are right (11 MB, 977 KB). A 20-epoch loop gives one row per file. See CV-r3-03 for the label after reload. `w-live2.png` |
| CV-r2-04 dark heatmap labels | **Not fixed (cannot be verified)** | The chart does not render in either theme (CV-r3-01). `hm.png`, `hm-dark.png` |
| CV-r2-05 greyed stale images | **Fixed** | A stale gallery has a ribbon and an amber edge. No image has a CSS filter or reduced opacity. `st-stale.png` |
| CV-r2-06 user not told the model cannot see images | **Not fixed** | The agent read a cell with an image and no note appeared (CV-r3-02). `ag-done.png` |
| CV-r2-07 unedited proposal copy | **Fixed** | I edited the notebook copy, and both copies then read "Accept edited & run". Accepting from the other copy ran my code: "Accepted with your edits". `ag-done.png` |
| CV-r2-08 small inconsistencies | **Fixed** | Run-log rows from other notebooks keep the notebook name. A truncated run reads "ok · truncated" in the cell and the run log, with one banner. `tr.png` |

Also checked: the grid keeps the original index labels after sorting (58, 84, 91 when sorted by `conf`). After a kernel restart, outputs stay and are labelled as from an earlier session. `/raw` refuses a request with no token (403).

**Regression:** CV-r1-07 (values in the heatmap), fixed in round 2, is broken again.

## The end-to-end session

Task: surface-defect triage on 300 generated part photos (ok, scratch, dent).

1. Generate the images and `labels.csv`, then load it: good. All 300 files are attributed to the cell and grouped under `data/parts/`.
2. Look at samples with a matplotlib grid and 24 PIL images: **good.** The thumbnail grid and lightbox are what I want for a quick look.
3. Train a random forest and browse `preds` in the grid: good. Sorting by confidence finds the doubtful cases quickly, and the row strip reads "labels 300 → preds 120".
4. Confusion matrix with counts: **failed** (CV-r3-01). I had to read the crosstab or drop `text=True`.
5. Look at the mistakes: works. With 4 images they stack in one column, each with a long storage path under it.
6. Write checkpoints in a loop: quiet and clear now.
7. Show a 2000x1500 box overlay (7.8 MB): displayed, stored as a file, with later cells unaffected.
8. Ask the agent, edit its proposal, accept, and get a cited number: the flow is trustworthy. The mock cannot judge the content, and I could not test real vision.

Apart from step 4, nothing lost data or misled me.

## New findings

### CV-r3-01 (blocker, backend) `ekara.chart(..., text=True)` heatmaps do not render
- Repro:

```python
import pandas as pd, ekara
d = pd.DataFrame({"t": list("aabb"), "p": list("abab"), "n": [9, 1, 2, 8]})
ekara.chart(d, mark="rect", x="p", y="t", color="n", text=True)
```

- Actual: "Chart failed to render: Cannot read properties of null (reading 'type')". The cell is **ok** and the run log says ok. With or without a title, with or without zeros, in light and dark. The same chart without `text=True` renders.
- Cause (reproduced with the app's own `vega-lite` compile): the text layer's `color` has `"scale": null`, and the two layers share the colour scale by default. Adding `"resolve": {"scale": {"color": "independent"}}` to the layered spec compiles without the error. I did not change app code.
- The backend test evidently checks the spec and not the rendering. Add a UI test that renders a `text=True` heatmap.
- Workaround: leave out `text=True` and use the tooltip or the table.
- Screenshots: `t-cm.png`, `hm.png`

### CV-r3-02 (minor, UI) The "This model can't see images" note never appears
`sawImages()` in `ChatPanel.tsx` looks for "image" in the tool's `result_summary`. The core adds "N image(s)" to the summary only when images are attached, which is the vision case. For a model without vision the summary is just "c563c2d run a4873ccf (ok)".

### CV-r3-03 (minor, both) File rows change from "modified" to "created" after a reload
After a second run overwrote three files, the live panel read "modified". After a reload the same rows read "created" with the latest time. Screenshot: `w-live2.png`. Separately, a rewrite with identical bytes adds no event, which I can live with.

### CV-r3-04 (polish, UI and backend)
- "Show all 6" appears when all 6 thumbnails are already visible.
- With 4 or fewer images, each one over 64 KB carries a full `.ekara/runs/<id>/media/N.png` caption.
- The truncation banner says "Later output was not kept", but a later image is kept.

## Must fix before shipping

1. **CV-r3-01:** make value heatmaps render, and check the label contrast in light and dark, which has never been seen working since the change.

## Can wait for v1.1

- CV-r3-02 (the no-vision note; a very small fix if there is time).
- CV-r3-03 (operation label after reload).
- CV-r3-04 (gallery and caption polish).
- Next and previous in the file preview drawer.

## Gaps that still block wider adoption (out of v1 scope unless noted)

- No media grid over a dataset folder. Looking at data still means a loop of `display()`.
- No captions on gallery thumbnails (class, prediction, confidence), which makes reviewing mistakes slow.
- No box or mask overlays and no label round trip.
- No pixel coordinate or value inspector, and no side-by-side compare.
- Agent vision is untested with a real provider (in scope; needs a check with a key).
- No video or tensor viewer, no GPU or training-job view, and kernels use the core venv's Python.
