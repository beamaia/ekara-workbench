# QA round 2: Data analyst

Tester persona: experienced data analyst. Branch `v1-app` at 9c53776 (backend 127452c, UI 9c53776). Port 8771, mock provider, Chromium 1440x900 (1280x720 spot check).
Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r2/project`.
Screenshots: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r2/shots/` (`shots/`). Scripts are in `../scripts/`.
Data: `orders.csv` (5,000 rows), `customers.csv` (201 rows, customer 7 duplicated, 28 orders), `big.csv` (200,000 rows).

## Verdict: not yet ready for v1 for an analyst (one more small round)

All four round-1 majors are fixed, and the fixes are good. Two new majors hit the "verify every number" promise:

1. **After Run all, column statistics and the profile drawer are computed from a 500-row sample although the kernel is live** (DA-r2-01). The drawer does not say so, and a reload does not correct it.
2. **The run log shows agent tool calls that did not happen**, and more of them appear after Run all (DA-r2-02).

With those two fixed, I would use v1 for real analysis.

## Round-1 verification

10 fixed, 3 partly fixed, 0 not fixed.

| ID | Verdict | Evidence | Screenshot |
|---|---|---|---|
| DA-r1-01 | Fixed | `orders 5,000 → joined 5,028 rows (+28, +0.6%)`, `customers 201 rows (new)`, and "fan-out 1.01× joining orders on customer_id: 1 duplicated key (e.g. [7])". Matches pandas. | `shots/09a-join.png` |
| DA-r1-02 | Fixed | Re-running the join after `dropna` shows `orders 4,867 → joined 4,895 (+28, +0.6%)`. No old `joined` or `customers` is counted. | `shots/11c-join-rerun.png` |
| DA-r1-03 | Fixed | "uses 'monthly', which is defined below in cell c377667 (cell 4)", with a link, a toolbar count and `stale` once the SQL cell re-runs. Moving the SQL cell up cleared the warning, and Run all then worked. | `shots/10a-stale.png`, `shots/18c-runall-after-restart.png` |
| DA-r1-04 | Fixed | Descending `amount` puts 499.92 on top, with a badge "sorted over 5,000 rows". `>400` plus `fr` gives 210 matches (pandas: 210). 200,000-row sort and scroll to the last row match pandas. After restart the badge says "sample only (kernel restarted): 500 of 4,867 rows". See DA-r2-03. | `shots/04-sort-desc.png`, `shots/05c-filtered.png`, `shots/06b-big-end.png`, `shots/18b-sort-after-restart.png` |
| DA-r1-05 | Fixed | "I proposed one cell", with no uncited footer. | `shots/14d-after-accept.png` |
| DA-r1-06 | Fixed | The SQL header has an `as` field. `monthly` is saved as `as=monthly` in the `.py` file, shown in the output header and usable from Python. `2bad name` is refused (DA-r2-06). | `shots/07b-as-invalid.png`, `shots/07d-sql-done.png` |
| DA-r1-07 | Partly fixed | `describe()` has no "sample" label, and partial profiles in the grid are now labelled. But the sample figures still replace real ones while the kernel is live, and the drawer has no label (DA-r2-01). | `shots/22-describe.png`, `shots/12-profile-after-runall.png` |
| DA-r1-08 | Fixed | The null badge and sparkline stay inside the `amount` column, and the sort arrow no longer truncates the name. | `shots/04-sort-desc.png` |
| DA-r1-09 | Fixed | Ribbons read "Output is out of date…" and "from an earlier kernel session", with greyed output. Very clear. | `shots/10a-stale.png`, `shots/18b-sort-after-restart.png` |
| DA-r1-10 | Partly fixed | The panel can take the whole column and CSV is in the header. Even maximised, the records table still hides the output and cost columns behind a horizontal scroll. | `shots/17b-export.png` |
| DA-r1-11 | Fixed | The inspector explains estimated against reported tokens, and tool results (including what the agent read) are blocks. | `shots/16b-context-max.png` |
| DA-r1-12 | Fixed | `.ekara/exports/usage-….csv` appears in Files right after export. | `shots/17b-export.png` |
| DA-r1-13 | Partly fixed | Fixed: Show code (cell source plus Copy spec), the chart `KeyError` lists columns, the review notice is not doubled, the chips and the empty state. Remaining: a trailing empty cell is still added (deferred by the UI), and the thread picker still truncates the title at 1440 px. | `shots/13a-chart-code.png`, `shots/13b-chart-badcol.png`, `shots/14b-editing.png` |

## What else worked

- **Large frame:** 200,000 rows load in about 0.4 s. Full-frame sort returns almost at once, and scrolling reaches row 199,999.
- **SQL:** monthly revenue and churn match pandas, and naming the result works well. The first DuckDB run took 2.6 s, later runs 0.01 s.
- **Edited proposal:** Edit, then "Accept edited & run", ran my code. The cell is badged "edited proposal", the `.py` file records `actor='user (edited agent proposal)'`, and the citation drawer says "You (edited agent proposal)". The chip `✓ run b5cc0e9c` opens the exact source and output (248.75).
- **Restart:** every output is marked as from an earlier session, and the grid says it is showing a sample.
- **Usage:** five records, 600 tokens, $0.00, by model and feature. CSV export works.
- **Theme:** the three-way System / Light / Dark selector works (dark body rgb(15,17,19), System back to light).

## New findings

### DA-r2-01 (major, both): after Run all, column stats and the profile drawer come from a 500-row sample, with a live kernel
- **Repro:** load `orders.csv` with `.dropna(subset=['amount'])` (4,867 rows) in a notebook that also has other frames. Press **Run all** and wait until the kernel is idle. Open the `amount` or `country` column profile. Reproduced after every Run all (four times), including after a restart.
- **Expected:** stats over the full live frame, or a refresh once the kernel is idle. If a sample must be used, the drawer says so.
- **Actual:**
  - The `amount` drawer shows Max **497.53** (true 499.92), Distinct **498** (true 4,621).
  - The `country` drawer shows Nulls **7 (1.4%)** (true 104, 2.1%) and FR **119** (true 996).
  - The drawer has no "sample" label. The grid has only a small grey "profile: stored sample (500 of 4,867 rows)".
  - It stays wrong after waiting and after a page reload. Re-running that one cell corrects it.
  - The likely cause is that profiles are requested while Run all keeps the kernel busy, and the sample fallback is then cached. I did not read the code to confirm this.
- **Screenshots:** `shots/12-profile-after-runall.png`, `shots/12b-profile-amount.png`, `shots/20b-orders-after-runall.png`.

### DA-r2-02 (major, UI): the run log shows phantom agent tool calls
- **Repro:** ask the agent a question, Accept & run, reload, then press Run all. Look at the Run log.
- **Expected:** one `cell_read_output` row, because the turn files on disk record exactly one call. Rows are in time order.
- **Actual:**
  - A fresh load already shows **2** identical `05:36 cell_read_output cc3b0a7` rows.
  - After one Run all there are **5**, without any agent activity (usage and turns are unchanged). A reload returns to 2.
  - One copy sorts above later 05:37 runs.
  - The run log is the audit trail, so I cannot accept invented entries in it.
- **Screenshot:** `shots/19-runlog-dup.png`.

### DA-r2-03 (minor, both): row labels after sort or filter are positions, not the DataFrame index
- **Repro:** sort a default-index frame by `amount`, or filter it.
- **Expected:** the original index, as round 1 showed, so that I can use `orders.loc[...]`.
- **Actual:** rows are relabelled 0, 1, 2…, which looks like the index. The top row (order_id 1620, index 1619) is labelled 0. The UI report lists this as an open backend ask.
- **Screenshot:** `shots/04-sort-desc.png`.

### DA-r2-04 (minor, UI): table header and toolbar wrap or clip
- **Repro:** view a large frame after Run all, or use 1280x720.
- **Expected:** one tidy header line and a readable notebook name.
- **Actual:**
  - "200,000 rows × 3 cols · first 500 sent, scroll for more · profile: stored sample (…)" breaks into two cramped lines.
  - The toolbar truncates to "analysis…" and clips "1 cell uses a name defined belo".
  - At 1440 px a 6-column table needs horizontal scrolling to reach `churned`. At 1280 px only 4 columns show.
- **Screenshots:** `shots/11b-big-header.png`, `shots/18c-runall-after-restart.png`, `shots/21b-1280.png`.

### DA-r2-05 (minor, UI): the chat does not show that a proposal was edited
- **Repro:** Edit a proposal, then "Accept edited & run".
- **Expected:** the card says it was edited and lets me compare with the agent's code.
- **Actual:** it reads "Accepted · 1 cell added". The next answer looks like it came from the agent's own code. Only the cell badge and the run drawer say it was edited.
- **Screenshot:** `shots/14d-after-accept.png`.

### DA-r2-06 (minor, UI): invalid input gives no explanation
- **Repro:** type `2bad name` in the SQL `as` field, or `abc` in a numeric column filter.
- **Expected:** a short reason.
- **Actual:** the name field only gets a red border. The filter reports "0 match" over 5,000 rows, as if the data had no such rows.
- **Screenshots:** `shots/07b-as-invalid.png`, `shots/05d-badfilter.png`.

### DA-r2-07 (polish, UI)
- Run all also runs empty cells and logs "ran cb5f5e0 … ok" for them.
- The "defined below" text says "this cell sees the old value", but after a restart there is none and it raises `NameError`.
- The context meter beside the composer shows a bare "100" with no unit.
- "created ×2" and "modified ×2" in Files are hard to read.
- Group-by strips read as data loss ("−4,988, −99.8%").
- A `null` text filter finds nulls (104, which is correct), but nothing says so.

## Top 3 fixes

1. **Profiles after Run all** (DA-r2-01). Never cache a sample profile while the variable is alive. Recompute once the kernel is idle, and label any sample inside the drawer.
2. **Run log integrity** (DA-r2-02). Show each tool call once, keyed by turn and call, in time order.
3. **Keep real row identity in the grid** (DA-r2-03), then tidy the table header and toolbar wrapping (DA-r2-04).
