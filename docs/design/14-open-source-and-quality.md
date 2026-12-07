# 14 · Open source & quality

Requirements: NF-01–07, plus project practice.

## Licence and dependencies (NF-01)

- **Licence.** Ekara is Apache-2.0. Each package ships `LICENSE`; the core wheel already does since M1.
- **CI licence check.** `scripts/check_licenses.py` rejects GPL and AGPL. It runs for the core, and for the app's npm tree via `license-checker`.
- **Already ruled out:** PyMuPDF (AGPL), Marker (GPL), cleanlab (AGPL).
- **Before adding a dependency:** check its licence, record it in `third-party-licenses.md` (generated), and prefer MIT, BSD or Apache.

## Offline & privacy (NF-02, NF-03, NF-07)

- **Offline.** Ekara works fully offline with a local model. Network calls happen only for:
  - provider calls the user configured
  - the update check, which can be disabled
  - the actions you start yourself: the paper search buttons, plugin installs and the price-table update
- **Telemetry.** Off by default. If someone opts in, the events are documented in `docs/telemetry.md` and contain no content, paths or ids.
- **PII masking (NF-07).** Before any remote provider call, output digests pass through a PII detector: Presidio (MIT) recognizers for emails, phones, card numbers and national ids. Matches are replaced by `<EMAIL_1>` placeholders. The context inspector shows what was masked. The policy is per project: off, mask, or block.

## Packaging (NF-04)

| Artifact | How |
|---|---|
| `ekara-core` | PyPI wheel; `pip install ekara-core` gives the CLI, the engine and `ekara-core serve` |
| `ekara-kernel-ext` | tiny package installed into each project env (display hooks, seeds/env capture) |
| app | Tauri bundles per platform, sidecar built with PyInstaller |
| plugins / packs | separate PyPI packages under `ekara-*` |

## Formats & protocols (NF-05)

**Versioned specs.** These live in `docs/spec/`:
- `notebook-format.md` (v0.1)
- `rpc.md` (from M2)
- `logs.md`: the run, file, usage and review record schemas, each with a `v`

**Changing a spec.** Changes go through `docs/rfcs/NNNN-title.md`, opened as a PR with the label `rfc`. They need a 7-day comment window and must have migration notes.

## Performance budgets (NF-06)

| Budget | Target | Measured by |
|---|---|---|
| Open 10M-row Parquet in grid | < 2 s to first page | `bench/grid_open.py` in CI (nightly) |
| Cell output render | < 200 ms | Playwright trace on fixture notebook |
| App cold start to usable | < 3 s | Tauri startup trace |
| Run-state refresh after a run | < 50 ms for 500 cells / 100k-line log | `bench/cell_states.py` |

## Quality practice

**CI.** It runs on Ubuntu and macOS (Windows from v1) and covers:
- ruff, plus `ruff format --check` from M2 on
- pytest, with kernel tests marked
- the licence check
- the app: typecheck, unit tests, and Playwright end-to-end tests in both themes with axe-core

The CI timeout is 20 min.

**Development process.** The one M1 used:
- a spec, then a plan, then test-first tasks
- review of each task
- a review of the whole branch
- every ruling recorded in `docs/superpowers/plans/*-followups.md`

**Cross-model review of Ekara's own code.** Use Ekara's TR-10 approach on itself. PRs written mostly by an AI agent get a review from a model of a different family, and every PR gets a human read.

**Contributing.** CONTRIBUTING.md covers setup with uv, the test commands, DCO sign-off, and "good first issue" labels generated from the issue tracker (`docs/issues/`).

## Open questions

- Is PyInstaller's sidecar size acceptable, at roughly 80–120 MB? The alternative is to ship uv and create the core env on first launch, which gives a smaller download but needs a first-run network fetch. That conflicts with offline installs, so ship both variants.
