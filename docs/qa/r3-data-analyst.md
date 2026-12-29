# QA round 3: Data analyst (release decision)

Tester persona: experienced data analyst. Branch `v1-app` at 0c9f8c3. Port 8771, mock provider, Chromium 1440x900 (1280x720 spot check).
Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r3/project`.
Screenshots: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r3/shots/` (`shots/`). Scripts are in `../scripts/`.
Data: a new subscription set, `accounts.csv` (800 accounts plus 2 accidental duplicate rows) and `invoices.csv` (12,000 invoices, 150 null `mrr`, a `"Paid "` status variant). The round-2 files were used for the join repro.

## Release verdict: ship v1? No, not yet. One small fix, then yes

Everything that made me distrust the product in round 2 is fixed: profiles are computed on the full data after Run all, the run log shows only what happened, and the grid keeps the real index. A full analysis felt solid.

One thing still blocks me. The row-count strip prints a **wrong percentage** on an ordinary join (DA-r3-01): **+13.9% where the truth is +0.56%**. The strip is one of the things the product asks me to trust, and an analyst would quote that number. It should be a small fix.

Limit of this verdict: all agent testing used the mock provider. I checked the proposal, edit, citation and audit flow, not the quality of any real model's answers.

## Verification

8 fixed, 2 partly fixed, 0 not fixed.

| ID | Verdict | Evidence | Screenshot |
|---|---|---|---|
| DA-r2-01 | Fixed | After Run all, `mrr` profile shows 150 nulls, 8,587 distinct, max 490.25. All match pandas, and no sample is used. | `shots/10-profile-mrr.png` |
| DA-r2-02 | Fixed | One agent turn pair shows each tool call once. Counts did not change after Run all or reload. | `shots/09-runall.png` |
| DA-r2-03 | Fixed | Sorting `mrr` shows original labels (5781 for invoice 105781). | `shots/11-sort-index.png` |
| DA-r2-04 | Fixed | The grid bar and toolbar stay on one line at 1440 and 1280. Wide frames scroll sideways, which is fine. | `shots/20-1280.png` |
| DA-r2-05 | Fixed | "Accepted with your edits", with "Compare with agent's code". | `shots/08-answer.png` |
| DA-r2-06 | Fixed | `2bad name`: "can't start with a digit". `abc` filter: a red message says why and that the filter is not applied. | `shots/12-badfilter.png`, `shots/14-as-invalid.png` |
| DA-r2-07 | Partly fixed | Fixed: Run all skips empty cells, the "defined below" wording, "100 / 200k tokens", no "×2". Not fixed: group-by strips (see below). | `shots/19-tall.png`, `shots/22-defbelow-describe.png` |
| DA-r1-07 | Fixed | `describe()` has no sample label, and live frames are profiled in full. | `shots/23-describe-aggregate.png` |
| DA-r1-10 | Fixed | The usage records table needs no sideways scroll (see DA-r3-04 for clipping). | `shots/15-usage.png` |
| DA-r1-13 | Partly fixed | The thread menu shows full titles. The trailing empty cell is still added (deferred, and now harmless). | `shots/16-thread-menu.png` |

**Specific checks**

- **Group-by strips read as aggregation: no.** The backend stores `"kind": "aggregate"` (I checked the stored outputs), but the screen still shows `joined 12,000 → by_region 9 rows (−11,991, −99.9%)` and `orders 5,000 → summary 8 rows (−4,992, −99.8%)`. The app does not use the field, which landed after the UI round. See DA-r3-02.
- **Run all skips empty cells: yes.** Empty cells stay "never run" and are not logged.

## The end-to-end session

Load two files, find the dirty `status` values, join, notice the fan-out, clean and deduplicate, aggregate in SQL, chart, group by region, export a CSV, ask the agent, edit its proposal, cite, Run all, restart, Run all again.

- **Good:**
  - The fan-out warning named `account_id`, 2 duplicated keys and an example. It caught my planted duplicates before I did.
  - SQL over frames with a named result, the line chart with show data and show code, and the grid over 12,000 rows all just worked.
  - The exported `revenue_by_region.csv` appeared in Files at once.
  - Editing the agent's cell and citing its output is a clean, checkable loop.
  - After a restart every old output is clearly marked, and Run all rebuilt the notebook with no errors.
- **Friction:**
  - The strip's percentages and the group-by "losses" made me re-check numbers by hand.
  - Dates show as `2024-02-26T00:00:00.000`.
  - I wanted to export a filtered grid and could not.

## New findings

### DA-r3-01 (major, both): the row-count strip measures a join against the wrong frame
- **Repro:** cell 1 loads `orders = pd.read_csv('orders.csv'); customers = pd.read_csv('customers.csv')`. Cell 2 is `joined = orders.merge(customers, on='customer_id', how='left'); joined`.
- **Expected:** `orders 5,000 → joined 5,028 (+28, +0.6%)`.
- **Actual:**
  - `customers +1 201 → joined 5,028 rows (+28, +13.9%)`. The percentage is 28/201, the right-hand table.
  - On the subscription data: `accounts +1 802 → joined 12,029 rows (+29, +3.6%)`, where the truth is +0.24% of `invoices`.
  - The fan-out line underneath correctly names `orders` as the left side. The stored output has `"from": ["customers", "orders"]` with `"left": "orders"`, so the list looks alphabetical and the app takes its first entry as the base.
  - It was correct in round 2 only because `customers` was created inside the join cell.
- **Screenshots:** `shots/21-strip-wrongbase.png`, `shots/02-fanout.png`.

### DA-r3-02 (minor, UI): aggregations still read as data loss
- **Repro:** run any `groupby`, `describe` or SQL `GROUP BY`.
- **Expected:** for example "12,000 rows aggregated to 9".
- **Actual:** "(−11,991, −99.9%)". The core already sends `kind: "aggregate"`, and the app ignores it.
- **Screenshots:** `shots/06-groupby.png`, `shots/23-describe-aggregate.png`.

### DA-r3-03 (minor, backend): a SQL column alias is reported as an input frame
- **Repro:** with a frame named `invoices` in the notebook, run `SELECT ..., count(*) AS invoices FROM joined ... GROUP BY 1,2`.
- **Expected:** the input is `joined`.
- **Actual:** `invoices +1 12,000 → monthly 36 rows`. The stored output lists `"from": ["invoices", "joined"]`. The query never reads `invoices`.
- **Screenshot:** `shots/04-sql.png`.

### DA-r3-04 (polish, UI)
- The usage table header is clipped ("tokens in · cached · ou") and model names are cut ("mock/ekara-mo…").
- A small fan-out reads "1.00×", which looks like no fan-out.
- The "+1" beside an input name is unexplained until you guess it means one more input.
- Midnight datetimes show the full ISO time.

## Before shipping (I would insist)

1. **DA-r3-01.** Use the merge's left frame as the strip's base and for its percentage, and add a test where both frames exist before the join cell.

## Can wait for v1.1

- DA-r3-02. It is cheap and touches the same component, so I would do it with the fix above if possible. The numbers it shows are correct, so I would not hold the release for it.
- DA-r3-03 and DA-r3-04.
- The trailing empty cell (rest of DA-r1-13).
- Export of a filtered or sorted grid.
- A pass with a real model provider, if one has not been done elsewhere.
