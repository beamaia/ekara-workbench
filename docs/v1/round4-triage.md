# Round 4 triage (release candidate)

**Verdicts from round 3.** All three personas say **ship v1 after one small fix**.

| Persona | Round-3 result |
|---|---|
| DA | 8/10 fixed |
| MLE | 12/13 fixed (the one open item is deferred by design) |
| CV | both round-2 blockers fixed |

This round fixes only what the testers marked "must fix before ship", plus two cheap items. Everything else goes to the v1.1 list in `docs/v1/release-notes.md`, which the controller writes.

## Must fix

| ID | Owner | Fix |
|---|---|---|
| CV-r3-01 / MLE-r3-01 (blocker) | backend | `ekara.chart(..., mark="rect", text=True)` emits a layered spec that vega-lite cannot compile ("Cannot read properties of null (reading 'type')"). The two layers share a colour scale and one has `scale: null`. Fix the spec. The tester's tested fix is `resolve: {scale: {color: "independent"}}`, or else remove the shared colour channel from the text layer. Add a **cross-boundary test**: a pytest that writes every spec `ekara.chart` can emit (each mark with and without `text`, numeric and nominal colour) to JSON and compiles it with the app's own vega-lite (`node -e` using `app/node_modules/vega-lite`, skipped if node is missing). This bug passed both suites because neither side compiled the other's output. |
| DA-r3-01 (major) | backend | The row-count strip uses the wrong base when both frames exist before the join cell: it showed +13.9% for `customers +1 201 → joined 5,028` where the truth is +0.56%. For merge and join, the base is the left frame (`left.merge(right)` → left; `pd.merge(a, b)` → a). Add a test with both frames pre-existing. |
| Chart render failures are silent | UI | When vega-embed or vega-lite throws, show an error card on that output with the message and "show spec", not a blank output. The cell stays `ok`, because the kernel ran fine, but the output must say "chart failed to render". Add a vitest that feeds an invalid spec. |

## Cheap, do now

| ID | Owner | Fix |
|---|---|---|
| DA-r3-02 | UI | Render `kind: "aggregate"` strips as "aggregated 12,000 rows → 9 groups", in neutral colour with no loss percentage |
| DA-r3-03 | backend | A SQL column alias is listed as an input table in the row-count strip. Only names that resolve to DataFrames in the kernel are inputs |
| CV-r2-06 | backend, then UI | When the selected model has no vision (`providers.<p>.vision: false`, or the mock), and `cell_read_output` hits an image, the turn shows a note: "This model can't see images; it got their size and type only." Check where it is supposed to appear, and make it appear |

## Done when
- Both suites are green.
- The new cross-boundary chart test runs in the backend suite.
- The built UI assets are committed.
- Each role's report is at `docs/v1/reports/round4-<role>.md`.
