# QA round 1: Data analyst

Tester persona: experienced data analyst. Port 8771, mock provider, Chromium 1440x900.
Project: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r1/project`.
Screenshots: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/da-r1/shots/` (referred to as `shots/`). Scripts are in `../scripts/`.
Data: `orders.csv` (5,000 rows, about 2.7% null `amount`, 2.1% null `country`) and `customers.csv` (200 customers plus a second row for customer 7, which has 28 orders).

## Verdict: not ready for v1 yet (close)

The core loop works: load, grid, profile, SQL, chart, stale badges, agent proposal, citation chip, usage export and restart/reload all behave. Two things stop me from trusting it for real analysis work.

1. **The row-count strip, the headline trust feature, reports wrong numbers** on exactly the join fan-out case it exists for (DA-r1-01, DA-r1-02).
2. **A cell can silently run on a stale value of a variable defined further down** and still be labelled `ok` (DA-r1-03).

Grid sort and filter also quietly act on a 500-row sample (DA-r1-04). Fix these four and I would use it.

## What worked

- **Project and notebook:** a notebook is created in one click. Autosave works, and the `.py` file is readable (`# %% id=...`).
- **Load and grid:**
  - A 5,000-row DataFrame loads in about 0.4 s and renders in the virtualised grid.
  - Column sparklines and null percentages are shown.
  - Sort works, filters work (`>400`, `contains fr`), with a "23 match" count and a Reset button.
  - The column profile drawer is correct against pandas (min 5.33, max 499.92, 133 nulls, 4,621 distinct, country top values). It is computed on the full data, not the 500-row sample.
- **SQL (DuckDB):**
  - A SQL cell over a pandas DataFrame works. `FROM orders` resolves straight to the variable.
  - Monthly revenue and churn match a pandas groupby exactly.
  - The result name is shown in the output header (`df_c44416d`) and is usable in a later Python cell (`df_c44416d.sort_values(...)` worked).
  - Mistakes are handled well. A wrong column gives `BinderException` with a candidate list. A typo (`SELEC`) gives `ParserException` with position. A bad table gives `CatalogException`. Each error has Traceback, Ask agent to fix and Copy actions.
- **Chart:** `ekara.chart` renders a clean bar chart, and Show data (12) and Show code both work. A wrong column gives `KeyError: column 'mnth' not in the DataFrame`.
- **Stale propagation:** after editing cell 1 the header showed "4 stale", and downstream SQL, join and chart cells were marked `stale`. Re-running cell 1 reduced the count correctly. The sidebar shows counts too.
- **Run all:** it stops at the first error, and the header reads "2 error · 5 never run".
- **Agent:**
  - The question produced a clear proposal card ("at the end · by mock/ekara-mock"), with Accept & run, Accept, Edit and Reject.
  - The agent-written cell is badged `agent-written`.
  - The continuation answer has a green citation chip `✓ run ee21b49d`. Clicking it opens a drawer with the run id, status, cell, actor, source and stored outputs. It still opens after a kernel restart and a page reload.
- **Files:** the cell that wrote `monthly_summary.csv` is attributed in the Activity panel ("cell c9c5d21 · created 364 B").
- **Context inspector:** it shows token blocks (system prompt, tools, message) and the exact request payload.
- **Usage:** a $0.00 mock cost is shown by day, by model and per record. Export CSV writes `.ekara/exports/usage-*.csv` with a correct header and rows, and a toast confirms the path.
- **Restart and reload:** the restart confirmation is clear ("Outputs stay visible, and past runs stay citable"). After restart and reload all cells are `never run`, outputs remain, and the kernel is idle.
- **Dark theme (specific ask):** the toggle works. Computed body colour goes rgb(244,243,239) to rgb(15,17,19), and screenshot pixels for panels and cells go from (255,255,255) to (23,26,29). The chart, error boxes, drawers and grids are all themed and readable. The setting persists across page loads (the toggle cycles system to dark to light to dark). The earlier suspicion is not reproduced. See `shots/30b-theme-click1.png` and `shots/32a-dark-tall.png`.

## Findings

### DA-r1-01 (major, backend): row-count strip delta is wrong for multi-output cells (fan-out misreported)
- **Repro:** `orders` is 5,000 rows. Run `customers = pd.read_csv('customers.csv'); joined = orders.merge(customers, on='customer_id', how='left'); joined`.
- **Expected:** the join fan-out is clear, for example `orders 5,000 → joined 5,028 (+28, +0.6%)`, ideally with a warning that rows grew and the key is not unique.
- **Actual:** `orders 5,000 → customers 201, joined 5,028 rows · +229 (+4.6%)`. The +229 is the sum of all outputs (201 + 5,028) minus 5,000. The real fan-out is 28 rows, and "customers 201" is counted as part of the growth. Nothing says "join key duplicated".
- **Screenshot:** `shots/15a-strip.png`.

### DA-r1-02 (major, backend): row-count strip counts the previous value of re-assigned variables as inputs
- **Repro:** re-run the join cell, or run `Run all`.
- **Expected:** a sensible comparison of inputs and outputs.
- **Actual:** `customers 201 + joined 5,028 + orders 4,867 → customers 201, joined 4,895 rows · −5,000 (−49.5%)`. The old `joined` is counted as an input, so a harmless re-run looks like a 49.5% row loss. A re-run of `top = ...` shows `df_c44416d 12 + top 3 → top 3 rows −12 (−80.0%)`.
- **Screenshots:** `shots/20z-after-runall.png`, `shots/29b-after-restart.png`.

### DA-r1-03 (major, backend): a cell that reads a variable defined later runs on stale state and stays `ok`
- **Repro:** cell 2 uses `df_c44416d`, which is created by SQL cell 3 below it. Change the data upstream (add `.dropna(...)` in cell 1) and press Run all.
- **Expected:** cell 2 is flagged `stale` when cell 3 is stale. Or Run all orders cells by dependency. Or a warning is shown that it uses a variable defined below.
- **Actual:**
  - Cell 2 stays `ok` while its input is stale. Run all executes in document order, so cell 2 printed the old churn values (`mean churn 0.4998916…` from 5,000 rows) while the SQL cell now shows new values (0.4878, …). No warning is shown.
  - After a restart and Run all, the same cell fails with `NameError: name 'df_c44416d' is not defined`.
  - This is the classic hidden-state trap that the product is meant to prevent.
- **Screenshots:** `shots/19a-tall-after-upstream.png`, `shots/20z-after-runall.png`, `shots/31a-dark-runall-tall.png`.

### DA-r1-04 (major, UI): grid sort and filter operate only on the 500 rows sent to the browser
- **Repro:** `orders` has 5,000 rows, true max amount 499.92. Click the `amount` header twice (descending).
- **Expected:** the top row is 499.92, or the UI says clearly that sort and filter apply to a sample.
- **Actual:**
  - The top row is 497.53 (the max of the first 500 rows). The only cue is the small grey "first 500 shown".
  - Filtering `>400` plus `fr` says "23 match", which is the count within the sample.
  - The profile numbers (full data) and the sorted grid therefore disagree. For an analyst this means silently wrong "top N".
- **Screenshots:** `shots/04c-sort-desc.png`, `shots/06a-filtered.png`.

### DA-r1-05 (minor, UI): "1 uncited figure" on "I proposed 1 cell." (known)
- **Repro:** ask the agent anything. The mock replies "I proposed 1 cell. Accept it to run."
- **Expected:** a cell count in prose is not a data figure, so it should not be flagged.
- **Actual:** the "1" is underlined orange, and the footer reads "1 uncited figure". The tooltip says "Estimate: no valid run citation for this figure". To a user this reads as "the agent stated a number it cannot back up", which causes alarm and erodes the signal on real uncited numbers. Compare the next turn, "1 figure cited" in green, which is the right behaviour. Ignore figures in proposal-only turns, or counts of cells and rows the agent itself reports about the notebook.
- **Screenshot:** `shots/21b-agent-reply.png`.

### DA-r1-06 (minor, UI): SQL result name cannot be set in the UI
- **Repro:** create a SQL cell and look for a place to name the result.
- **Expected:** a visible `as` field, or at least a hint in the placeholder.
- **Actual:** the result is `df_<cellid>` (`df_c44416d`). The cell menu offers no rename, and the placeholder says only "SELECT … (DuckDB; dataframes are tables)". Naming is possible only by hand-editing `as=` in the `.py` file. The name is displayed in the output header, which helps, but a random-looking id is a poor handle for later cells.
- **Screenshots:** `shots/08a-sqlcell.png`, `shots/09b-more.png`.

### DA-r1-07 (minor, UI): stats and labels change or mislead after reload and on describe() output
- **Repro:** reload after running. Also look at the `orders.describe()` result.
- **Expected:** consistent null percentages, and clear labels.
- **Actual:**
  - After reload the grid says "profile: stored sample (500 rows)" and the country null badge changes from 2.1% to 1.4%. It is a sample figure that looks like the real one.
  - An 8-row describe() table is labelled "profile: stored sample (8 rows)" and, inside the citation drawer, "profile: rows shown". "Sample" is wrong for a table that is complete.
- **Screenshots:** `shots/29c-after-reload.png`, `shots/22b-answer.png`.

### DA-r1-08 (minor, UI): grid header overlap on narrow numeric columns
- **Repro:** look at the `amount` column header in any grid with nulls.
- **Expected:** sparkline, null badge and dtype fit in their column.
- **Actual:** the sparkline plus the "2.7%⌀" badge for `amount` spills left over the `month` column. It looks like `month` has 2.7% nulls. The `amount` header also truncates to "amo…" when a sort arrow is shown.
- **Screenshots:** `shots/03-load.png`, `shots/04c-sort-desc.png`.

### DA-r1-09 (minor, UI): stale, and older-run outputs look identical to fresh ones
- **Repro:** edit cell 1 and look at downstream cells, or do Run all that stops at an error.
- **Expected:** stale outputs are dimmed or ribboned. Cells after a halted Run all are clearly "not run in this pass".
- **Actual:** the only cue is a small `stale` pill. The output (including an old error box on the SQL cell after Run all stopped before it) looks live.
- **Screenshots:** `shots/19a-tall-after-upstream.png`, `shots/31a-dark-runall-tall.png`.

### DA-r1-10 (minor, UI): Usage panel is cramped, and its record table is clipped
- **Repro:** open the Usage tab. The panel is the bottom third of the right column.
- **Expected:** the whole records table is readable, with room for charts.
- **Actual:** only the summary and an empty chart are visible. The Export CSV button needs scrolling to find. The table's cost column is cut off at the right edge ("$0.0…").
- **Screenshot:** `shots/27b-after-export.png`.

### DA-r1-11 (minor, backend): context estimate and reported input disagree without explanation
- **Repro:** open the Context tab for the first turn.
- **Expected:** a note on why they differ, or a closer match.
- **Actual:** "997 tokens in 3 blocks · reported input 300". The mock reports a fake figure, but the inspector also does not list the notebook cells as a block, so it is unclear what the agent actually saw.
- **Screenshot:** `shots/26a-context.png`.

### DA-r1-12 (minor, backend): the usage export is not listed in the file activity
- **Repro:** click Export CSV, then look at Activity.
- **Expected:** the brief says "every file it or a cell writes is visible".
- **Actual:** `.ekara/exports/usage-*.csv` is written and the toast shows its path, but Activity shows no entry. Cell-written files such as `monthly_summary.csv` are shown correctly.
- **Screenshot:** `shots/27b-after-export.png`.

### DA-r1-13 (polish, UI)
- **Show code spec:** the spec shows `"values": "[12 rows, see Show data]"`, so it cannot be pasted into a Vega editor. The Python call that made the chart would be more useful, or the full spec could be copyable.
- **Chart error text:** `KeyError "column 'mnth' not in the DataFrame"` does not list the available columns, unlike the SQL errors.
- **Duplicate text in the review notice:** "no reviewer available / no reviewer available: no review_model is configured".
- **Layout and controls:**
  - The Activity filter chips wrap, so "external" drops to a second row.
  - After any run a trailing empty Python cell is auto-added, so empty cells accumulate.
  - The thread picker shows a truncated first message ("what's the average order amoun").
  - The empty-project state spreads its text and button far apart (`shots/01-home.png`).
  - The autocomplete popup stays open over the grid after an edit (`shots/18b-edited-unrun.png`).
