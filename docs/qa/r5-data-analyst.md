# Review round 5: data analyst

**Verdict: DON'T SHIP.** No blockers, 3 majors, 8 minors. The data numbers I checked against pandas were right and the plan flow works. The majors are an Undo that does not restore results, a new template whose chart is unreadable out of the box, and the chat opening on the oldest thread after a reload.

Tested `sections-and-plans` at a87e410 with the real core on port 8771 and the mock provider, at 1440 and 1280, dark and light. The data was 5,012 orders (12 duplicates, 37 null amounts) and 800 customers.

The container sets `MATPLOTLIBRC=/etc/matplotlib`, so Ekara's matplotlib style is skipped by design. I unset it for the server after the first pass.

Screenshots are in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-data-analyst/shots/` (names below), scripts in `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/r5-data-analyst/scripts/`.

## Major

### M1. Delete section, then Undo, loses every output and run state
- Steps: Run all. On "By region" (with its "Monthly" child), choose the menu, Delete section, then Undo on the toast.
- Expected: the section returns as it was.
- Actual: the code returns, but all its cells are "never run" with no tables or charts, and the header reads "3 not run". Every restored cell has a new id, so the `.py` differs from before the delete (compare `scripts/before.py` with `scripts/undone.py`). The toast says "Section restored".
- Old citations still open their run, so the evidence is not lost. Deleting one cell and undoing does the same, which is older behaviour. A section multiplies the cost, and long runs must be repeated.
- Screenshot: `20-undone.png`

### M2. The "Explore (EDA)" template draws a meaningless chart on ordinary data
- Steps: new notebook, add "Load data" then "Explore (EDA)", Run all, with `data/orders.csv`.
- Expected: a readable distribution of a numeric column.
- Actual: the template takes the first numeric column (`order_id`) and makes one bar per rounded value. That is 5,000 bars at height 1, and the x labels merge into one long digit string. Choosing `amount` would still give about a thousand bars.
- Suggest real binning (for example 30 bins) and skipping ID-like columns. The "Report" template has a related weakness: it charts the means of `order_id` and `customer_id` next to `amount`.
- Screenshots: `41-explore.png`, `42-report.png`

### M3. After a reload, the chat shows the oldest thread
- Steps: have two or more threads on a notebook, reload the page.
- Expected: the newest (or last used) thread.
- Actual: the oldest one. The thread picker lists newest first, and the oldest is selected. A pending plan or answer in the newest thread is out of sight in the chat, although the plan's ghost block stays in the notebook.
- Likely cause: `AgentManager.threads` sorts newest first, and `app/src/store/app.ts` takes `threads[threads.length - 1]`. This predates this round, and I missed it earlier.
- Screenshots: `28c-threads.png`, `28d-after-reload.png`

## Minor

1. **A stopped plan run does not say what was skipped.** I broke the Explore cell and ran "Accept 2 of 3 & run". The run stopped correctly, but the card shows Summarise as "accepted", the reply names only the failed section, and nothing says "1 cell not run". The mock writes the reply, so a real model may do better. `15-after.png`
2. **A citation to a failed run reads as a fault.** "Explore finished (error)" gets an amber "!" chip and "0 numbers cited · 1 invalid". No number was claimed. `15-after.png`
3. **Scientific notation breaks citation checking.** "1.198e+06" is marked as two uncited figures ("1" and "06") and its citation as invalid, although the run output is 1198386.5. The mock's formatting triggers it; a model copying pandas output could too. `29-planrun-1280.png`
4. **Cells look double-numbered under section headers.** The heading cell's gutter number hangs below the section bar beside the next cell, so a code cell shows, for example, "12" above and "13" below its run button. `15-after.png`
5. **Content shows through the sticky notebook toolbar** and collides with "saved" and the breadcrumb, most visibly over charts. `15-after.png`, `04-Monthly.png`
6. **The Usage flyout cuts "estimated" to "es..."** in every record row. `48-light-usage.png`
7. **A template on a new notebook leaves the empty starter cell** above the first section, where it stays as "never run". See `project/eda2.py`.
8. **Edits to an unaccepted plan are lost on reload** with no warning.

## What worked well

- Grid sort and filter ran over all 5,012 rows and matched pandas (min 1.66, max 1174.02, DE and amount over 500 gives 88 rows). The column profile matched too.
- Group totals by region, the join strip (5,012 to 5,012), "Show data", the month order in the bar chart and the cited count of 5012 were all right.
- Plans: partial accept, an edit in a cell before accepting (also with the editor still focused), stop on the first error, reject, and accept without running all behaved.
- Editing an upstream cell marked dependent cells and section headers stale, and the Outline agreed.
- Collapse survived a reload. Move up reordered the section (I moved a template section, without children). The Outline jump worked, as did all template insertions I tried.
- After Restart, outputs stayed visible and a dependent section failed with a clear error.
- The read-only `.ipynb` ran a section without changing the file, and its move and delete items were disabled.
- The lightbox, Usage CSV export, run log, context inspector and both themes worked, with no page errors in the console.

Not covered: the image gallery, SQL cells, the command palette results, file preview, and real model providers.
