# Release regression pass: Data analyst

Branch `v1-app`. Main pass at 849d842; the two release blockers were re-checked at df946f3, which adds only a QA report. Port 8771, mock provider, Chromium 1440x900 (1280x720 spot check).
Projects: `…/scratchpad/qa/da-rc/project` and `project2`, both created by `ekara serve` itself.
Screenshots: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-rc/shots/` (`shots/`). Scripts are in `../scripts/`.

## Verdict: DON'T SHIP (two small fixes, then ship)

Everything I asked for in round 3 is fixed, and the core flow works end to end. But the visual rounds brought in two defects in the things an analyst reads first. Summary tables now silently round totals: a `groupby().sum()` of 236,473.74 is shown as **236,500**. And a bar chart of revenue by month is re-ordered by value, so a flat year **looks like a steady decline** from left to right. Neither raises an error or says anything, and both would end up in a slide. Both look like narrow fixes. With them fixed and re-checked, I would ship.

Agent testing used only the mock provider, so no real model's answers were judged.

## Round-3 items

| ID | Verdict | Evidence | Screenshot |
|---|---|---|---|
| DA-r3-01 join base | Fixed | With both frames loaded in an earlier cell: `orders (+ customers) 5,000 → joined 5,028 rows (+28, +0.6%)`, fan-out 1.006×. | `shots/09-join.png` |
| DA-r3-02 aggregate strips | Fixed | `joined aggregated 5,028 rows → monthly 12 groups`, with no percentage. | `shots/10-sql.png`, `shots/11-groupby.png` |
| DA-r3-03 SQL alias as input | Fixed | `count(*) AS invoices FROM accounts`, with an `invoices` frame present, reports only `accounts`. | `shots/33-sql-alias.png` |
| DA-r3-04 polish | Partly fixed | Fixed: fan-out factor, "(+ customers)" label, midnight dates show as `2024-02-26`, usage column header. Remaining: the model name is still cut to "mock/eka…". | `shots/32-datetime.png`, `shots/34-usage-max.png` |

## Core flow

| Step | Result |
|---|---|
| `ekara serve` on a missing folder | Creates it and says so. Restarting on the same port worked at once. |
| CSV → grid, sort, filter | Full-frame sort (499.92 on top, original row labels). `>400` plus `fr` gives 210 matches. |
| Column profile | Nulls, distinct and quartiles match pandas (125.245, 248.72, 371.46 on hover). |
| SQL with a named result | Works. |
| Join, group-by strips | Correct (above). |
| Charts, Show data, Show code, Copy spec | Work, except the month ordering (DA-rc-02). `sort=None` restores it. |
| Agent ask, Accept & run, citation chip | Works. The proposal card is clear. |
| Usage export | Works, and the file appears in Files. |
| Import `.ipynb` | Works. A `.py` is written beside it, the `.ipynb` is untouched, saved outputs are marked as from an earlier session, and `%matplotlib` and `!echo` run. |
| Dark theme, 1280x720 | No contrast or layout break found. |

## New findings

### DA-rc-01 (blocker, UI): tables with a text index round every float to 4 significant figures
- **Repro:**
  ```python
  by_country = orders.groupby('country')[['amount']].sum()
  by_country
  ```
- **Expected:** `236,473.74`, `258,146.84` and so on.
- **Actual:**
  - The grid shows `236,500`, `258,100`, `228,800`, with no "≈" and no other cue. The exact value appears only on hover.
  - `1,234,567.89` shows as `1,235,000`.
  - This applies to any DataFrame with a non-numeric index, so most `groupby`, `pivot_table` and `set_index` results, not only `describe()`.
  - With a numeric index or `as_index=False` the same numbers show in full.
- **Cause (from the source):** `app/src/components/outputs/TableGrid.tsx` sets `summary = cols.some((c) => c.index && !isNumeric(c.dtype))`, so every string-indexed frame gets the `describe()` formatting.
- **Suggested fix:** never round data cells by default. If `describe()` tidying is wanted, detect its exact index labels.
- **Screenshots:** `shots/40-head-recheck.png`, `shots/29-strindex-rounding.png`.

### DA-rc-02 (major, backend): bar charts re-order month strings by value
- **Repro:** `ekara.chart(monthly, mark='bar', x='month', y='revenue')` where `month` holds strings like `2024-01`, as SQL or a CSV gives them.
- **Expected:** January to December.
- **Actual:** `2024-05, 2024-09, 2024-04, …, 2024-08`, so the chart reads as a steady decline. `sort=None` gives the right order, but nothing tells the user to pass it.
- **Cause:** bars on a nominal axis now default to `sort: "-y"` (design round, DES-r1-03).
- **Suggested fix:** keep the data order when the category values look like dates or periods, or are otherwise ordered (months, weekdays, quarters, numbers in strings, ordered categoricals).
- **Screenshot:** `shots/12-chart.png`, against `shots/15-sortnone.png`.

### DA-rc-03 (major, UI, not a ship blocker on its own): the run log can name the wrong notebook
- **Repro:** import `churn.ipynb`, run the new `churn.py`, then open the Run log.
- **Expected:** "churn.py · cell 3".
- **Actual:** the same run later reads "churn.ipynb · cell 3". The stored run records say `churn.py`. The two notebooks share cell ids after import, and the label appears to be looked up by cell id.
- **Screenshot:** `shots/06-sort.png` (the 02:12 rows).

### DA-rc-04 (minor, UI): the CSV preview drawer is clipped
- The table runs past the right edge of the drawer and cuts its own note ("profile: 100 rows sh…"). The header null percentages come from those 100 rows (3.0% against a true 2.7%), so that note matters.
- **Screenshot:** `shots/22-export.png`.

### DA-rc-05 (polish, UI)
- Profile tiles also use 4 significant figures (Min of 1,234,567.89 reads `1,235,000`). Hover gives the exact value, but money and ids deserve full figures.
- "1 cols" in table headers.

I did not run into CV-rc-01 (lightbox focus); my flow has no lightbox step.

## Must fix before shipping
1. DA-rc-01.
2. DA-rc-02.

## Can follow
DA-rc-03 (I would take it in v1 if cheap), DA-rc-04, DA-rc-05 and the rest of DA-r3-04.

## Final check

Branch `v1-app` at d44e78d. Port 8771, mock provider, new project `…/scratchpad/qa/da-final/project` created by `ekara serve`. Screenshots are in `…/scratchpad/qa/da-final/shots/`.

### Verdict: SHIP

Both ship blockers are fixed, the run log names the right notebook, and a quick pass of the core flow found no new blocker or major issue. Agent testing still used only the mock provider.

| ID | Result | Evidence | Screenshot |
|---|---|---|---|
| DA-rc-01 rounding | Fixed | `groupby().sum()` shows `236,473.74`. String-indexed and pivot tables show `1,234,567.89`. Profile tiles show full figures. `describe()` alone still shows 4 significant figures, as intended. | `01-numbers.png`, `02-profile-money.png` |
| DA-rc-02 bar order | Fixed | Month strings, periods, month names, quarters and weekdays keep data order. | `14-month-strings.png`, `03-charts.png` |
| DA-rc-03 run log notebook | Fixed | Runs from the imported `churn.py` read "churn.py", including next to `churn.ipynb` with the same cell ids. | `04-runlog.png` |

**Plain categories are sorted by value only when the rows are not already in order.** An unsorted frame (beta, delta, alpha, gamma) sorts largest first (`09-unsorted.png`). A `groupby` result comes out alphabetical, so it stays alphabetical: DE, FR, JP, UK, US (`03-charts.png`). This is what the round 8 backend report documents, and it cannot mislead. `sort='-y'` gives the value order (`10-explicit.png`). It is narrower than "plain categories are sorted by value", so the release notes should not promise that.

**Core flow:** full-frame sort and filter (210 matches), join strip (`+28, +0.6%`, fan-out named), SQL with a named result, agent Accept & run, citation drawer and usage export all work. An `.ipynb` now opens read-only with an "Import as churn.py" button, and the file was not changed.

### Can follow (not blockers)
- **Minor:** after importing and running `churn.py`, opening `churn.ipynb` shows `churn.py`'s output under cell `c`, which has no saved output in the file. It is marked "from an earlier kernel session; it hasn't run in this one". The two share the cell id and source (`05-runlog-reload-ipynb.png`).
- **Polish:** on a 12-month-name axis, the "October" and "December" labels are dropped to avoid overlap.
