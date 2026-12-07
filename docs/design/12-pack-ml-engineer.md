# 12 · Pack: ML engineer

Requirements: ML-01–17. Persona: you, training and shipping models, from notebook to tracked, reproducible, monitored production without a rewrite.

## Experiment tracking (ML-01, ML-02)

**Plugins.** `ekara-mlflow` uses mlflow (Apache-2.0). `ekara-wandb` uses wandb (MIT).
- **Automatic logging.** A training cell that calls `ekara.track(run_name=..., params=..., backend="mlflow")` gets params, metrics, environment, seed, notebook revision, `run_id` and data hashes logged automatically.
- **Pinning.** Pinning a run puts `@mlflow:<run_id>` in context (CX-01), and the run renders as a card: params, metric sparklines, and links to artifacts.

**Run comparison (ML-02).** Choose 2 to N runs, and the comparison shows:
- a config diff table, with differing keys highlighted
- overlaid metric curves (Vega-Lite)
- an environment diff covering packages and the data hashes

The agent can explain the difference, but every claim must cite a config row or a point on a curve.

## Reproducibility & leakage (ML-03, ML-04, ML-08, ML-17)

- **Seeds and env (ML-04).** The kernel extension records Python, numpy and torch seeds, the lockfile hash and GPU info (driver, CUDA, device) for any cell that imports a training framework, and adds them to the run record.
- **Leakage checks (ML-03).** `ekara.ml.check_split(train, test, key=..., time=..., target=...)` runs four checks:
  - row overlap on the key
  - temporal leakage (test times before the train maximum)
  - target leakage: features correlated with the target above 0.95, or features derived after the label time when a time column is given
  - duplicate rows across splits

  The checks run as a check cell (TR-09), so a failure blocks "done".
- **Baseline first (ML-08).** The agent's ML skill makes it build a baseline before a complex model: majority class, mean, or linear/logistic. The baseline's metrics become the comparison line in every later run card.
- **Sanity checks (ML-17).** These need no model:
  - overfit-one-batch: the loss should go below ε within N steps
  - early-loss comparison against the baseline run's curve
  - divergence detection: NaN or inf loss, or a loss trend above x for k steps

  The results stream into the cell as badges.

## Paper-to-code (ML-07)

1. Select a span in the PDF viewer, such as an equation or an algorithm block.
2. Choose "Implement". The agent proposes cells with `meta: implements="@paper:…#…"`.
3. The spec-to-code check (TR-14) runs automatically, and the divergences show next to the code.

## Explainability (ML-09)

Renderers for:
- SHAP summary and dependence plots (shap, MIT)
- partial dependence (sklearn)
- permutation importance

Each renders as a Vega-Lite chart (doc 03), so it gets show-data.

## Long jobs (ML-10)

**Streaming.** A training cell streams metrics to the event bus in either of two ways:
- by calling `ekara.log(step=, **metrics)`
- by Ekara tailing a TensorBoard or MLflow run while the cell runs

A live chart updates in the cell output.

**Detached runs.** Long jobs can be detached: the cell starts a background process in a tmux-like supervisor (`ekara job`). The cell then shows status, logs and metrics, and reattaches after a restart.

## Promotion & production (ML-05, ML-06, ML-11)

- **Refactor to package (ML-05).** Choose cells, and the agent proposes a module under `src/` plus tests, with the notebook rewritten to import from it. The refactor goes through cross-model review, and the proposal includes a diff that runs the notebook before and after and compares outputs.
- **Eval gates (ML-06).** The rules live in `eval_gates.yaml`, for example `auc >= champion.auc - 0.002`, `p95_latency_ms <= 40`, `fairness_gap <= 0.05`. The gates run against the candidate and the champion (from the MLflow registry), and promotion is a write action that needs approval and passing gates.
- **Training/serving skew (ML-11).** Compare feature distributions from the training dataframe and a sample of serving logs (Parquet) with PSI and KS per feature, and flag features above a threshold.

## v2 (ML-12–16)

- **ML-12:** job launch on Ray, SkyPilot or Slurm
- **ML-13:** serving configs for BentoML, Triton or KServe
- **ML-14:** model cards generated from run records
- **ML-15:** Evidently drift dashboards
- **ML-16:** Feast feature lookup

Each is a plugin in the MLE pack.

## Open questions

- Detecting training frameworks: by import, or by an explicit `ekara.track`? Use both. Import detection captures seeds and env, and `track` adds the logging.
- GPU telemetry on macOS (MPS) is limited. Show what's available and label the rest "not reported".
