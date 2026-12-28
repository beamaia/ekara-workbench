# Ekara v1: persona QA plan

The three testers each take on one of the user's real roles and use Ekara the way that person would. They do not read the code first. They use the product through the browser (Playwright) and the CLI, and judge it as a user.

## Setup (every tester)

1. Make a fresh project in the scratchpad: `/tmp/claude-0/-home-user/be36612a-3131-515d-8bdd-de83e8baaf7e/scratchpad/qa/<persona>-r<N>/project`.
2. Install what the persona needs into the core environment, if missing: `uv pip install --python core/.venv/bin/python scikit-learn pillow numpy`. Kernels run with the core environment's interpreter in v1.
3. Start the app with `uv run --project core ekara serve --project <project> --port <your port> --no-browser`, and read the URL with the token from the server output. Ports: DA 8771, MLE 8772, CV 8773.
4. Drive the app with Playwright scripts kept in `…/qa/<persona>-r<N>/scripts/`. Chromium is at `/opt/pw-browsers/chromium` and `require('playwright')` already works, so do not install browsers. Take screenshots at `deviceScaleFactor: 1` and look at them.
5. The agent uses the `mock` provider. No real keys exist. Judge the agent's UX and its trust features (proposals, citations, run log, context inspector, usage), not its intelligence.
6. Shut down the server and kernels when finished.

## Persona scenarios

### Data analyst (port 8771)
1. Create `orders.csv`: 5,000 rows with order_id, customer_id, month, amount, country and churned. Include some nulls and one duplicated customer join key, so a join fans out.
2. Create a notebook. Load the CSV with pandas, view it in the grid, sort, filter, and open a column profile.
3. Write an SQL cell (DuckDB) that aggregates monthly revenue and churn rate. Check that the result name works in a later Python cell.
4. Join to a customers table that has a duplicate key. Does the row-count strip make the fan-out visible?
5. Make a chart with `ekara.chart`, and use show data and show code.
6. Edit an upstream cell. Do stale badges propagate? Run all.
7. Ask the agent "what's the average order amount?" Accept the proposal. Is the answer cited, and does the citation chip open the run?
8. Check the context inspector, the usage panel and the CSV export.
9. Restart the kernel and reload the page. Is the state preserved correctly?

### ML engineer (port 8772)
1. Make a notebook that generates a synthetic classification dataset (sklearn `make_classification`), splits it, trains LogisticRegression and RandomForest, and prints accuracy and AUC.
2. Save a model with joblib into `models/`. Does the files panel attribute the file to the right cell? Preview, move, delete, restore.
3. Run a long cell (`time.sleep` loop that prints progress), then interrupt it. Then run a cell that crashes the kernel (`os._exit(1)`). How does the UI handle each?
4. Use tempfile in a cell. Does it land in `.ekara/scratch/`?
5. Agent: ask about model accuracy. Check the proposal flow, the run log, and citation validity.
6. Edit the notebook file externally with a Python script, the way git checkout or another editor would. Does the UI pick up the change without losing state for unchanged cells?
7. Large outputs: print 50,000 lines and display a 200,000-row DataFrame. Is performance acceptable?

### Computer vision engineer (port 8773)
1. Generate 60 small synthetic images (PIL shapes) into `data/images/`, plus a labels CSV with path, class and bbox.
2. Display images inline (matplotlib grid and PIL `display`). Do image outputs render crisply, and is zooming possible?
3. Make a "predictions" DataFrame with a per-class confusion matrix. Show it in the grid and as a heatmap with `ekara.chart`.
4. Simulate a training loop that writes checkpoints every "epoch" into `checkpoints/`. Is the files panel usable, or too noisy?
5. Agent flow: same checks as the other personas.
6. Write down what a CV engineer misses most in v1. The media grid and label round trip are out of scope (M9), but note which gaps block a first version.

## What every tester checks, in every scenario
- **Trust:** can I see what ran, by whom, and verify every agent number?
- **Clarity:** do I understand the state of every cell and of the kernel at a glance?
- **Errors:** are messages actionable? No silent failures, and no stack traces leaking into the UI that don't belong there.
- **Themes:** are light and dark both readable? Any contrast problems?
- **Polish:** layout glitches, overflow, unreadable text, broken resizing.

## Report format
Write `docs/qa/r<N>-<persona>.md`:
- a verdict ("ready for v1?" yes or no, with why)
- what worked
- findings, each with an ID such as `DA-r1-03`, a severity (blocker, major, minor or polish), the component (backend, UI or both), repro steps, expected vs actual, and a screenshot path
- the top 3 things to fix next
