# Round 5: backend report

Author: backend developer. Branch `v1-app`. Commits `52ba1db..80a4a76`, plus this report.

Inputs:
- The user's first-run report from their Mac.
- `docs/qa/design-r1.md`. Its backend-tagged items are DES-r1-03 (the bar sort) and DES-r1-04 (the matplotlib style).
- The kernel-death question (DES-r1-12).

## Contract changes

There are no RPC shape changes; `docs/v1/rpc.md` stays at v0.4. These are behaviour changes, written up in rpc.md under "Round 5 notes":
- `ekara.chart` bar specs on a nominal axis carry `sort: "-y"` (or `"-x"` for horizontal bars).
- matplotlib PNGs have a transparent background by default.
- `ekara serve` creates a missing project folder.
- One kernel death is exactly one `kernel.status: "dead"` event.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
257 passed

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

The suite went from 250 tests to 257.

| New tests | Covers |
|---|---|
| `test_cli.py` | A missing (nested) project folder is created with the notice. An existing folder is used silently. A file passed as `--project` exits with code 2 and "not a folder". |
| `test_chart_compiles.py` | Default sort for vertical and horizontal bars. `sort=None`, an explicit sort, and no sort for ordinal, temporal and non-bar charts. The labelled bar chart keeps the sort. The new sort variants are compiled with the app's vega-lite. |
| `test_mpl_style.py` (real kernels) | The style gives a transparent RGBA PNG, `#7d838a` ink, no top spine and no font warnings. A user `matplotlibrc` (through `MATPLOTLIBRC`) wins. `EKARA_MPL_STYLE=off` opts out. |
| `test_round3_outputs.py` | Two deaths, each followed by a run that restarts the kernel, give exactly 2 `kernel.status: "dead"` events and 2 died runs. |

## Items

| Item | Status | What changed |
|---|---|---|
| **1. First run** (user report) | fixed | See below. |
| **2. Bar sort** (DES-r1-03, design top-10 #1) | fixed | See below. |
| **3. matplotlib** (DES-r1-04, design top-10 #8) | fixed (backend). The UI keeps its card edge only for opaque rasters | See below. |
| **4. Kernel death once** (DES-r1-12) | the core already emits it once; now pinned by a test. The fix is in the UI | See below. |
| **5. Other backend-tagged design findings** | none left | DES-r1-03 and DES-r1-04 were the only items with a backend part. DES-r1-21 (scratch paths in warnings and tracebacks) is a UI renderer rewrite. Those paths are ipykernel's compiled-cell file names under `TMPDIR`; renaming them in the kernel would break the debugger and tracebacks. The KernelDied evalue keeps its flush sentence, and the UI can move it into a `title` as DES-r1-12 suggests. |

**1. First run.**
- `ekara serve --project ~/my-analysis` now creates a missing folder, with parents, and prints "Created project folder /Users/…/my-analysis".
- A path that exists but is not a folder is still an error ("not a folder: … (pass a folder to --project)", exit code 2).
- `~` is expanded even when it is quoted.
- README.md and core/README.md have a quick start:
  - Prerequisites: Python 3.11+ and uv. Node is not needed, because the UI build is committed.
  - `git clone -b v1-app https://github.com/beamaia/ekara-workbench`, then `uv run --project core ekara serve --project ~/my-analysis`, with a new or an existing folder.
  - The flags, the mock default, and where data and keys live.
- The old README's opening line ("notebook engine") is updated to describe the app.

**2. Bar sort.**
- `ekara.chart(..., mark="bar")` with a nominal category axis and a quantitative value axis sorts by value, largest first: `x.sort = "-y"`, or `y.sort = "-x"` for horizontal bars.
- `sort=None` keeps the data order. Any Vega-Lite sort can be passed (`"x"`, `"-y"`, a list), and it applies to the category axis.
- Ordinal (`:O`) and temporal axes, and non-bar marks, are unchanged.

**3. matplotlib.** The kernel extension applies an "ekara" rc style at kernel start:
- `figure`, `axes` and `savefig` facecolor `none`, and `savefig.transparent`;
- text, labels, ticks, spines and title in `#7d838a`;
- no top or right spines, and a y grid at alpha 0.25;
- the 8 light `--ek-chart-*` colours as the colour cycle;
- `Inter` first in `font.sans-serif`, falling back silently;
- size 10, left-aligned semi-bold titles, dpi 110.

It is applied only when the user has not configured matplotlib, meaning no `MATPLOTLIBRC` and no `matplotlibrc` other than matplotlib's bundled one (cwd or `~/.config/matplotlib`). I also treat `MPLRC`, the name the coordinator used, as configuration.

How to opt out (documented in core/README.md):
- set `EKARA_MPL_STYLE=off` before `ekara serve`, or
- run `matplotlib.rcdefaults()` (or `plt.style.use(...)`) in a cell.

The cost is one `import matplotlib` at kernel start, about 0.1 s, and only when matplotlib is installed.

Note for testers: this container sets `MATPLOTLIBRC=/etc/matplotlib` (Inter, dpi 200), so in this environment the style correctly stays off. It shows on a normal machine, or with `MATPLOTLIBRC` unset.

**4. Kernel death once.**
- I checked the core's events. One death is exactly one `kernel.status {status: "dead"}`, and one `cell.finished` with `run.status: "died"` for the cell that was running.
- The automatic restart on the next run sends `starting` and then `idle`, never a second `dead`.
- `cell.states` can follow several times while states settle (the dying cell goes `dead`, the others `never_run`). That is state, not an announcement.
- So the five announcements are UI surfaces.
- **What the UI should rely on:** announce a death once, on `kernel.status: "dead"`. Use the died run's `cell.finished` only for the in-cell card, and `cell.states` only for badges and counts.

## Decisions

1. **The style mirrors the light palette** (`--ek-chart-*` light values), as the design report specified. Those hues read on both themes. The kernel cannot know the current theme, and a PNG cannot change with it.
2. **Default sort applies to bars only.** Points and lines on a nominal axis keep the data order, because their order often carries meaning (stages, steps).
3. **A missing project folder is created without asking.** A typo in the path then creates a new empty folder; the notice line makes that visible at once.

## How to run

```
git clone -b v1-app https://github.com/beamaia/ekara-workbench
cd ekara-workbench
uv run --project core ekara serve --project ~/my-analysis
```
