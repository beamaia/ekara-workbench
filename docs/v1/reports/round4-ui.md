# Round 4 report: UI developer (release candidate)

Branch `v1-app`, commits `3994552` … `8227854` plus this report. Inputs: `docs/v1/round4-triage.md` and the r3 QA reports. Tested against the real core with the backend's round 4 in (`fffe918`, rpc.md v0.4).

## My rows

| Item | Status | What changed | Test |
|---|---|---|---|
| **Chart render failures are silent** (must fix) | Fixed | A chart that vega-lite or vega can't draw shows an error card: **Chart failed to render**, the message, a line explaining that the cell ran but its spec couldn't be drawn, and **Show spec** / **Copy spec**. It is never a blank output. Errors vega only *logs* (without throwing) are caught by a logger passed to vega-embed. The chart host stays mounted, so re-rendering after a theme change works. The cell keeps its `ok` state. | vitest `VegaView.test.tsx`: an invalid mark gives a card with a message and the spec; **the exact spec `ekara.chart(..., text=True)` emitted at `0c9f8c3`** reproduces "Cannot read properties of null" in a card; a valid spec draws with no card |
| **DA-r3-02** aggregates | Fixed | Row-count outputs with `kind: "aggregate"` read "joined aggregated 12,000 rows → by_region 9 groups", in neutral colour, with no change or percentage. | vitest `RowCountStrip.test.tsx`; e2e `r4.spec.ts`: a real `groupby` strip reads "orders aggregated 12,000 rows → by_region 3 groups" with no "%" |
| **CV-r2-06 / CV-r3-02** no-vision note | Fixed | Root cause (the tester's): the UI looked for "image" in `result_summary`, which the core only wrote in the vision case. The turn now shows the note from v0.4's `images {count, seen, note}` on the tool call whenever `seen` is false, using the core's text ("This model can't see images; it got their size and type only."). For older cores it falls back to the outputs of the cell that `cell_read_output` read, plus the provider rules in rpc.md. | vitest `vision.test.ts` (field kept on the tool call, image detection, provider rules); e2e: edit the mock's proposal to show an image, accept and run, and the continuation turn shows the note |
| v0.4 `base` | Done | The row-count strip measures against `base` (the left frame of a join) and lists the other inputs as "(+ customers)". | vitest |

## Labelled confusion matrix after the backend fix

`ekara.chart(long, mark="rect", x="pred", y="true", color="n", text=True)` on a 3×3 matrix renders all 9 labels in both themes.

Label contrast was measured in the browser against each cell's fill, identical in light and dark because the viridis scheme and the black/white label choice don't depend on the theme:

| Label | On | Ratio |
|---|---|---|
| 88 | yellow `#fde725` (black text) | 16.6:1 |
| 71, 71 | green `#77d053` (black text) | 10.9:1 |
| 19 (lowest) | purple `#443b83` (white text) | 9.5:1 |
| 5, 7, 10, 13, 16 (the error cells) | dark purples (white text) | 10.7–15.2:1 |

Every label is above 9.5:1, well over AA. The e2e `r4.spec.ts` heatmap test asserts that the chart draws, shows 9 labels including 88, 7, 13, 71 and 19, and has no error card.

Screenshots, in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/ui/r4/`:
- `light-confusion-matrix.png`, `dark-confusion-matrix.png` (the chart)
- `light-confusion-matrix-full.png`, `dark-confusion-matrix-full.png` (the whole app)
- `e2e-no-vision.png`

## Cheap polish done at the same time

- **DA-r3-04:**
  - The usage header reads "tokens" and is no longer clipped; the breakdown is on hover.
  - "+1" became "(+ customers)", naming the other inputs.
  - Fan-outs under 1.1× show three decimals ("1.006×").
  - Midnight datetimes show as dates; other datetimes drop the `T` and zero milliseconds.
- **CV-r3-04:**
  - "Show all N" appears only when two rows can't hold every thumbnail.
  - Stored images get a short caption, with the path on hover.
  - The truncation banner no longer claims all later output was lost.

## Not done (v1.1 list)

- CV-r3-03: the "modified"/"created" label after a reload. It comes from how the core reports the first operation of collapsed entries.
- Next and previous in the file preview drawer.
- Vertical x-axis labels on short nominal axes: vega-lite's default, left as is.

## Tests

| Check | Command | Result |
|---|---|---|
| Typecheck | `cd app && npx tsc --noEmit -p .` | clean |
| Unit (vitest) | `cd app && npm test` | `Test Files 12 passed (12)`, `Tests 276 passed (276)` |
| e2e vs real core | `cd app && npx playwright test --trace off` | `17 passed (1.4m)`: axe ×2 (light and dark, zero violations), r2 ×4, r3 ×6, r4 ×3, smoke ×2 |
| Build | `cd app && npm run build` | ok, assets in `core/src/ekara_core/web/` committed |
| Licences | `cd app && npm run licenses` | all allowed |

The r2 gallery test now uses 20 images, because 12 fit in two rows and correctly show no "Show all" button any more.
