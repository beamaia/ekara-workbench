# Ekara v1.0.0 release notes

Ekara is an open-source, local-first notebook and AI-agent workspace for data analysts, ML engineers and computer-vision engineers. You can see what the agent ran, and every number it states is verified against the run that produced it.

## Run it

You need Python 3.11+ and [uv](https://docs.astral.sh/uv/). Node is not needed: the built UI ships in the repository.

```bash
git clone https://github.com/beamaia/ekara-workbench
cd ekara-workbench
uv run --project core ekara serve --project ~/my-analysis
```

The folder is created if it doesn't exist. The browser opens at `http://127.0.0.1:<port>/?token=…`. The agent starts on the built-in mock model; add an Anthropic, OpenAI-compatible (OpenRouter, DeepSeek, Gemini) or Ollama model in Settings.

## What's in v1

**Notebook**
- Plain `.py` notebooks in percent format (spec: `docs/spec/notebook-format.md`, v0.1), with stable cell ids, `.ipynb` import and export, and "Import a .ipynb…" in the app.
- Python, SQL (DuckDB over your DataFrames) and markdown cells (with KaTeX).
- Run, run all, interrupt and restart.
- Dependency tracking: stale badges, and warnings when a cell uses a name defined below it.
- Kernel death and interrupts are explained, never silent.
- Autosave, and reload when the file changes on disk (an external editor, a git checkout).

**Data**
- A virtualized grid over the whole DataFrame. Sorting and filtering run in the kernel ("sorted over 200,000 rows"), and the original index is kept.
- Column profiles with exact quartiles, labelled when they come from a sample.
- `ekara.chart(...)`: Vega-Lite charts with show data and show code, and labelled heatmaps that are readable in both themes.
- Bar order: months, periods, weekdays, numeric strings, ordered categories and rows that are already in order keep the data's order. Only unordered plain categories are sorted by value, so a `groupby` result stays in its sorted order. `sort="-y"` forces value order, and `sort=None` keeps the data's order.
- A row-count strip on transformations: real change against the real input, join fan-out, and aggregations labelled as such.
- Images: large images are stored as files, galleries keep every image, and a lightbox zooms and pans. No output is ever dropped silently.

**Agent and trust**
- Providers: Anthropic (Claude), OpenAI-compatible (OpenRouter, DeepSeek, Gemini), Ollama, and a deterministic mock. Keys are stored outside the project. A local-only switch is included.
- The agent **proposes** cells, as ghost cells you accept, edit or reject. It runs only what you accept.
- **Citations:** every figure the agent states carries `⟦run:…⟧`. Each citation is checked in code against that run's output and opens the exact code and outputs. Uncited figures are flagged.
- Cross-model review of proposals, which records the reviewer's model family and says when a review is not independent.
- A run log of everything that ran, by whom, and a context inspector showing exactly what the model saw.
- When a model can't see images, it says so.

**Files and usage**
- Every file a cell or the agent writes is logged with who wrote it. The files panel groups by folder or cell, with preview, open in a new tab, download, move, delete to trash, restore, and scratch cleanup.
- Temp files go to `.ekara/scratch/`.
- Jupyter `.ipynb` files are never rewritten. They open read-only, you can run their cells, and "Import as .py" makes an editable copy. When a notebook changed on disk since Ekara last read it, the previous version goes to the trash before Ekara overwrites it.
- A deleted cell can be undone. Notebook shortcuts are inert while any overlay is open.
- Tokens and cost per turn, labelled reported or estimated, plus a usage panel, CSV export, budgets and a context meter.

**Look**
- Light and dark themes from one token file, AA contrast, zero axe violations, and layouts tuned for 1440, 1280 and 1024 px.
- The design evaluation scored it 4.18/5 (`docs/qa/design-r2.md`).

## How v1 was built and checked

An agent team built and tested it: a backend developer, a UI developer, three persona testers (data analyst, ML engineer, CV engineer) and a design evaluator.
- There were four build-and-test rounds plus two design rounds. The reports are in `docs/qa/` and `docs/v1/reports/`.
- At release: 283 backend tests, 291 UI unit tests and 36 browser end-to-end tests against the real server, including accessibility in both themes and a keyboard-isolation test for every overlay. A cross-boundary test compiles every chart spec the backend can emit with the UI's own vega-lite.
- Release verdicts: all three persona testers said ship after the final regression pass (`docs/qa/rc-*.md`), and the design evaluation passed.

**Not yet verified:**
- All agent testing used the mock provider. No real model has been exercised in this environment, and the Anthropic and OpenAI-compatible paths are tested only against stubbed responses.
- The first real-model session is the first end-to-end check of those paths.

## Known issues (to fix first, in v1.0.1)

- **Simultaneous edits to the same cell (MLE-final-01/02):** if another program writes a notebook at the same moment you type in the same cell, one side's change can be lost without a trash copy, and the editor can show stale text until you reload. An external edit followed later by an edit in Ekara keeps both. Until this is fixed, avoid editing a notebook in another editor while typing in the same cell in Ekara.
- A confusion-matrix crosstab's row-count strip still reads as row loss (MLE-r3-02), and wide grids scroll their row labels out of view (MLE-r3-03).

## Known limitations (planned for v1.1)

**Runtime**
- **Desktop app:** v1 runs in your browser through `ekara serve`. A Tauri desktop shell, with "Reveal in Finder", is next.
- **Background-thread writes:** files written by a background thread after their cell finished (for example async checkpoint savers) are credited as "external". OS file events don't say which process wrote a file.
- **Trailing empty cell:** running the last cell adds an empty cell, as Jupyter does. It doesn't count as "never run".

**UI polish**
- Next/previous in the file preview drawer.
- A hanging indent on wrapped code lines (DES-r1-27).

**Bigger features**
- Documents and papers with span citations (roadmap M5).
- Plugins and persona packs: warehouse connectors, MLflow/W&B, a CVAT/FiftyOne round trip and a CV media grid (M6–M9).
- Driving Claude Code from inside Ekara (CC-01–08).

**Roadmap:** `docs/superpowers/plans/2026-11-30-ekara-roadmap.md`. **Issues per requirement:** `docs/issues/`.
