# Release regression pass: computer vision engineer

Tested branch `v1-app` at HEAD `849d842`. Fresh project `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-rc/project`, port 8773, server started with `env -u MATPLOTLIBRC`, mock provider, Chromium, mainly 1440x900. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-rc/shots/`, scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-rc/scripts/`.

## DON'T SHIP (one small fix away)

The CV flow itself is now good: complete galleries, a large image in the lightbox, a labelled confusion matrix that reads well in light and dark, clear checkpoint rows and the no-vision note. But **clicking or dragging on the image inside the lightbox moves keyboard focus to the notebook cell behind it** (CV-rc-01). Esc then stops closing the viewer, and every key goes to the notebook in command mode while the viewer covers it. In my tests, `d d` deleted the cell, and `a` then `m` added a markdown cell. Both changes were written to the `.py` file without any sign or confirmation, and I found no undo. Zooming and panning are the reason to open the lightbox, so this is on the main path. It should be fixed and re-checked before the tag. With that fixed, I would ship.

This is not from the recent visual changes. The lightbox has been a portal since round 2, and I missed this in rounds 2 and 3 because I did not press keys after clicking the image.

## Round-3 items

| ID | Status | Evidence |
|---|---|---|
| CV-r3-01 labelled heatmap did not render | **Fixed** | A 4x4 confusion matrix and a 2x2 with a zero both render with labels in light and dark. Labels are white on dark tiles and black on light tiles, and readable. `light-cm.png`, `dark-cm.png` |
| CV-r3-02 no-vision note never appeared | **Fixed** | The note appears after the agent reads an image cell, and is still there after a reload. `ag.png` |
| CV-r3-03 "modified" reads "created" after reload | **Not fixed** (listed for v1.1, I agree) | Live: "modified". After reload: "created". |
| CV-r3-04 polish | **Fixed** | No "Show all 6" when everything is visible. Stored images have a short caption. The truncation banner wording is correct. `light-few.png` |

## Core flow

| Step | Result |
|---|---|
| 200 photos at 256x256 plus a print | All 200 decode at 256 px, print kept, "Show all 200" works, arrows step through ("Image 199 of 200"). |
| 4.8 MB, 1300x1300 image in the lightbox | Stored as a file, later print kept. Fit (62%), 1:1, drag pan and wheel zoom to 3200% work. Keyboard fails after a click or drag (CV-rc-01). |
| Confusion matrix with labels | Good in both themes. |
| 20-epoch checkpoint loop | 22 files in one folder group, one row each, "modified" live on the second run. |
| Agent reads an image output | Edit, accept, cited run and no-vision note all work. |
| matplotlib style, 1280 and 1024 | The style is clean in both themes. No horizontal page scroll at 1280 or 1024, and a fresh load at 1024 lays out well. No visual regression found. |

## Findings

### CV-rc-01 (blocker, UI) Lightbox clicks give focus to the cell behind; keys then edit or delete the notebook
Repro:
1. Run a cell that shows an image, and click the image to open the lightbox.
2. Click once on the image (or drag to pan, or double-click).
3. Press Esc. **The viewer stays open.** The arrows, `0`, `1`, `+` and `-` are dead too.
4. Press `d` `d`. **The cell behind is deleted**, and the viewer disappears with it. It is still gone after a reload. With `a` then `m` instead, a new markdown cell is written into the file.

Expected: focus stays in the dialog, Esc closes it, and no key reaches the notebook while it is open.

Cause, from reading the code: the lightbox is rendered with `createPortal` from inside the cell, so React events still bubble to the cell's `onMouseDown` in `Cell.tsx`. That handler skips focusing only if `target.closest(".cell-editor, button, input, .outputs")` matches, and the portal's DOM is outside `.outputs`. A likely fix is to stop `mousedown` and `keydown` propagation on the lightbox root, or to have the cell ignore targets outside its own DOM node. I have not tested either. Add a UI test that clicks the image, presses Esc, and checks that the cell count is unchanged.

The toolbar buttons do not trigger it. Screenshots: `kb-after-pan.png`, `kb-after-dd.png`

No other new blocker or major finding.

## Adoption gaps for v1.1

- A media grid over a dataset folder. Looking at data still means a loop of `display()`.
- Captions on gallery thumbnails (class, prediction, confidence).
- Box and mask overlays, and a label round trip.
- A pixel coordinate and value inspector, and side-by-side compare.
- Next and previous in the file preview drawer.
- Undo for deleted cells. It would also have limited the damage from CV-rc-01.
- "modified" label after reload (CV-r3-03).
- Agent vision checked with a real provider (not testable here).
- Video and tensor viewers, a GPU and training-job view, and a choice of kernel environment.

## Final check

Tested `v1-app` at HEAD `d44e78d`. Fresh project `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-final/project`, port 8773, `env -u MATPLOTLIBRC`, Chromium 1440x900. Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-final/shots/`, scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/cv-final/scripts/`. This section replaces the verdict at the top.

### SHIP

**CV-rc-01 is fixed.** No blocker or major finding remains from this check.

- **Lightbox.** After a click, a drag, a double-click and a click on the footer, focus stayed in the dialog. In all four cases the arrows stepped between images, `1`, `+` and `0` zoomed, and Esc closed the viewer. `d d a b m y s Enter x j k Shift+Enter` left the cell list and the `.py` file (checksum) unchanged, with the viewer still open.
- **Other overlays.** The same keys left both unchanged in the run drawer, the file drawer (a checkpoint, and a stored image opened with "Show in files"), the command palette (Ctrl+K) and Settings. Esc closed each. A shorter set (`d d a b m`) also changed nothing with the palette (opened by its button), a file's action menu, the Restart dialog and the model menu open.
- **Delete and Undo.** With nothing open, `d d` still deletes, shows "Cell deleted · Undo", and Undo puts the source back in the same place.
- **Gallery and heatmap.** All 200 thumbnails decode at 256 px and the final print is kept. The labelled confusion matrix and the zero-value heatmap render with all labels in light and dark.

**Minor, for v1.1.** Undo restores the cell under a new id (`few` came back as `cb068bf`), and the restored cell has not run.
