# QA round 5c: ML engineer

**Verdict: SHIP**

Branch `sections-and-plans`, HEAD 48e99e1, real core, mock provider, port 8766, Chromium 1440x900. Same churn data as round 5b.

**Round 5b findings: 3 fixed, 0 not fixed. New: 0 blocker, 0 major, 1 minor.**

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5c-ml-engineer/shots/`.

## Round 5b findings

| Finding | Result | Evidence |
|---|---|---|
| r5b-01 (major) Explore histogram drew as dashes | FIXED | 24 bars from zero, and the counts match numpy. My own `ekara.chart` call with `x`/`x2` and no `y2` also draws bars from zero, over data whose numpy counts are 450 to 520. `02-hist.png`, `09-own.png` |
| r5b-02 sawtooth on an integer column | FIXED | "bins of 3", equal-width bins, no alternating pattern. `02-hist.png` |
| Toolbar showed content through (r5 minor 1) | FIXED | Computed `backdrop-filter` is `blur(16px) saturate(1.4)`, and no text reads through the bar. `03-toolbar.png` |

## New task
Six templates (Load, Clean & validate, Train, Evaluate, Explore, Report) on a 5,038-row file with 37 duplicate rows and string labels, then a plan with one section left out.

Checked against pandas and scikit-learn run outside Ekara, all correct:
- 37 duplicates dropped, 5,038 to 5,001 rows, and the later sections use the cleaned `df`.
- Train 4,000, test 1,001. Baseline accuracy 0.5524, model 0.5604.
- Confusion matrix `[[210,238],[202,351]]`. "Show data" has only actual, predicted and count. 440 misclassified.
- Report: 2,889 stay and 2,112 left.
- Plan "2 of 3": the skipped section is marked, and the 2 cited figures were accepted.
- The template strip leaves no empty starter cell. No page or console errors.

## Minor
- With a long thread title, the model name in the agent header is cut mid-word at the right edge ("ekara-mo"), without an ellipsis (`08-plan.png`).

Not rechecked this round: `.ipynb`, section Undo and the key leak, which passed in round 5b.
