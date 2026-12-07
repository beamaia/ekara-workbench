# 13 · Pack: computer vision

Requirements: CV-01–09. Persona: you, working with images and video, where every metric opens the pixels behind it.

## Media grid cell (CV-01)

**Calling it.** `ekara.cv.show(dataset, labels=..., preds=..., fields=[...])` accepts:
- a dataframe of paths and annotations
- a FiftyOne view
- a COCO, YOLO or VOC folder, read through a small adapter

**What the kernel sends.** The kernel returns an `application/vnd.ekara.media+json` manifest. Only metadata travels: paths, sizes, annotations in a normalized schema (boxes, polygons, masks as RLE, keypoints, classes, scores). Images are never inlined.

**Loading images.** The app serves thumbnails through a core endpoint, `/media/thumb?path=…&w=256`, backed by a disk cache under `.ekara/cache/thumbs/`. Full-resolution images load on click.

**Rendering:**
- A virtualized grid with canvas overlays, colored by class from the chart palette, so the colors work in both themes and for colour-blind viewers.
- Toggles for ground truth and predictions, and an IoU or score threshold slider.
- Filters by class, by score, and by "has error".

## Metric → pixels (CV-02, CV-03)

**Evaluation.** `ekara.cv.evaluate(gt, preds, task="detection|segmentation|classification")` computes:
- the standard metrics: mAP@[.5:.95], per-class AP/recall/precision, mIoU, and the confusion matrix
- a per-sample error table: TP, FP and FN with the matched pair and IoU, plus the error type (localization, class, duplicate, background, missed)

Detection uses pycocotools (BSD), the reference COCO evaluator, so numbers match published benchmarks.

**Clickable metrics.** Every metric cell is clickable:
- Clicking per-class recall for "scratch" opens the grid filtered to FN samples of class scratch.
- Clicking the confusion matrix cell (true=scratch, pred=dent) opens those samples.
- The agent's statements about errors cite the error table run, so "37 missed scratches" opens those 37 images.

## Labelling round-trip (CV-04, CV-05)

- **CVAT plugin** (cvat-sdk, MIT).
  - Select samples in the grid, then "Send to CVAT". This creates a task with those images and the current labels as pre-annotations. It's a write action, so it needs approval (AG-05).
  - "Pull annotations" fetches the corrected labels, shows a diff of changed boxes and classes, and writes a new labels version. Nothing is overwritten.
- **Label Studio plugin.** The same flow, through its API.
- **FiftyOne (CV-05).** Import a FiftyOne dataset or view, and export a selection as a FiftyOne view, so either tool can be used on the same data.

## Label quality (CV-06)

`ekara.cv.label_quality(dataset)` flags four kinds of problem:
- **Near-duplicates.** Perceptual hash (imagehash, BSD) plus optional embedding similarity.
- **Likely mislabels.** Confident-learning style. The method is reimplemented, because cleanlab is AGPL and NF-01 rules it out. It uses out-of-fold predicted probabilities, and samples whose given label has low self-confidence are flagged.
- **Class imbalance.** A summary table.
- **Box sanity.** Zero-area boxes, boxes outside the image, and extreme aspect ratios.

Each finding is a selectable grid filter, and can go straight to "Send to CVAT".

## v2 (CV-07–09)

- **CV-07:** DVC-tracked dataset versions, with label versions linked to DVC revisions.
- **CV-08:** ONNX or TensorRT export, plus an accuracy parity check (outputs compared against the framework model on a validation slice, tolerance reported).
- **CV-09:** Video scrubbing: a frame timeline with per-frame predictions. Frames are decoded with PyAV. PyAV is BSD, but it links FFmpeg (LGPL build only), which needs verifying.

## Open questions

- Big datasets (1M+ images): the manifest must be paged like a dataframe (doc 03 slice protocol).
- Which annotation schema to normalize to: COCO-like internally, with adapters for the rest.
