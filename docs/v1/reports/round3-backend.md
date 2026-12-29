# Round 3: backend report

Author: backend developer. Branch `v1-app`. Commits `842d704..ba3928b`, plus this report. `docs/v1/round3-triage.md` was binding.

## Contract changes (read first)

`docs/v1/rpc.md` is now **v0.3**. Every change is additive or a documented behaviour change; no existing field was renamed or removed.

**Shapes listed in the triage, implemented as written:**
- `DataSlice.index` and `index_name`.
- `FileEvent.first_op`.
- `file.changed {final?: true}`.
- `UsageRecord.context {used, window}`.
- `GET /raw/<path>?token=`.

**Beyond the triage:**
1. **`RowCount.outputs[].kind?: "aggregate"`.** The UI asked for this after its round (DA-r2-07). It is set for group-by and aggregate outputs:
   - pandas: `groupby`, `agg`, `pivot`, `pivot_table`, `value_counts`, `describe`, `crosstab`, `resample`;
   - SQL: `GROUP BY` or aggregate functions.
2. **The KernelDied `evalue` gains a sentence** (MLE-r2-08): "Output that was not flushed before the crash may be missing."
3. **Output budget wording.** The text-truncation marker now stands where text stopped, and later images and errors are still kept. In v0.2 it was "last non-error output". The image budget has its own marker: `[ekara] N more image(s) (X MB) were not kept: …`.
4. **Heatmap labels.** With `text=True` and a numeric colour field, `ekara.chart` sets the scale scheme to `viridis` in the spec. Each data row gets a `__ekara_text_color` field ("black" or "white"), and the text layer uses it with `scale: null`. A user-given `scale` disables this.
5. **States while the kernel is dead.** Every other cell reads `never_run` (MLE-r2-04). Run all skips empty cells. Mock tool-call ids are `toolu_mock_<ulid>`.

## Test results

```
$ uv run --project core pytest core/tests scripts/tests -q
244 passed in 96.86s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```

The suite went from 211 tests to 244.

| New tests | Covers |
|---|---|
| `test_freevars.py` (22) | Free variables for loops, `with`, comprehensions, generators, lambdas, function bodies and recursion, try/except, walrus, class bodies, `del`, subscript targets. The CV tester's 2-cell repro, plus an ML notebook with `i` and `f` reused. Run all twice must leave every cell `ok` with no warnings (real kernel). |
| `test_round3_outputs.py` | 200 photos at 256×256 plus a final print: 200 refs, 200 media files and the print all survive, and nothing is truncated. 30 small images stay inline. `print("before"); sys.stdout.flush(); os._exit(1)` keeps "before". The image cap gives one marker and text still survives. |
| `test_data_round2.py` | Slices carry `index` (5 and 1999 after sorting; positions from the sample) and a named index (`id599`, `sample`, both live and from the sample). A profile asked for during Run all waits and uses the live 2,000-row frame. A reassigned variable falls back to the sample, which is not cached. Re-running the cell invalidates the cache. |
| `test_files_round2.py` | A 3 MB file streamed with 10 flushes is one `create` event with `first_op`; the `final` event carries the true size and sha256. A 100-byte write is one event. Scratch clean-up at start-up. |
| `test_raw.py` | Inline versus attachment, CSP sandbox, token check. Symlinks out of the project, `..` and directories give 404. |
| `test_agent.py` | Two question/accept/continue rounds plus Run all: tool calls, turns and runs are unique. |
| `test_rowcount.py` | Per-cell heatmap label colour; `kind: "aggregate"` for a pandas group-by and a SQL GROUP BY, and none for a filter. |
| `test_execution.py` | Run all skips empty cells. |

**Manual smoke test** on `ekara serve` with a websockets client:
- 24 photos at 256×256 plus a print: 24 refs, and the print is last.
- The CV 2-cell repro after Run all: both cells `ok`, no warnings.
- `/raw/notes.txt` served.
- The server was stopped by PID. The two ipykernel processes still running at that moment belonged to the UI's Playwright run.

## Themes

| Theme | Status | What changed |
|---|---|---|
| **T1** (blocker CV-r2-02, MLE-r2-02, MLE-r1-10) | fixed | See below. |
| **T2** (blocker CV-r2-01, CV-r1-01) | fixed | See below. |
| **T3** (MLE-r2-01, DA-r2-03) | fixed (backend). UI shows labels | `flat_frame` keeps the original index on the flattened frame. `slice_frame` returns `index` (labels of the returned rows; MultiIndex labels as lists, dates as ISO) and `index_name`. The stored-sample fallback rebuilds the index from the stored index columns, or uses positions for a default index, which is right because the sample is the first rows. |
| **T4** (DA-r2-01, DA-r1-07) | fixed (backend). UI labels samples | Cause confirmed: during Run all the kernel counted as busy, so the profile came from the 500-row sample, and that sample was cached for the run. Now see below. |
| **T5** (CV-r2-03, CV-r1-04, UI asks 2–3) | fixed (backend) | See below. |
| **T6** (MLE-r2-08, UI ask 1) | fixed | Two causes. The drain after a death stopped at the first 100 ms gap; it now reads for a full second. And `os._exit` kills the kernel before ipykernel's I/O thread has sent the last message, so the kernel extension wraps `os._exit` to flush stdout and stderr and wait 0.2 s first. A real crash (segfault) can still lose unflushed output; the KernelDied text now says so. |
| **T7** (MLE-r1-05, UI ask 4) | fixed (backend). UI buttons | See below. |
| **T9** (DA-r2-02) | checked, and one backend cause fixed | `agent.threads` and `runs.list` never return duplicates (test). The mock gave every turn tool-call ids `mock_tool_1`, `mock_tool_2`, …, so ids repeated across turns. A UI keyed by `tool_call_id` would merge or mis-order calls from different turns, which likely fed the phantom rows. Ids are now unique ULIDs. |
| **T10** | fixed | See below. |

**T1.** New `ekara_core/freevars.py`:
- An execution-order visitor of module-level statements: assignment value before targets, `for` iterable before target, `with` item before `as`, handler names, walrus.
- A per-scope free-variable computation for functions, lambdas, class bodies and comprehensions. A comprehension's first iterable is read in the enclosing scope.
- `graph.used_names` (Python) is now the cell's free variables. `reads_before_writes` and the uses-before-definition warnings use the same function.

**T2.**
- Image outputs over 64 KB (encoded) become image-refs.
- Images never count against the 1 MB text budget. They have their own cap of 500 images or 200 MB per run, with one marker for the rest, and the run is flagged `truncated`.
- A stream after an image marker is never merged into the marker. That was a bug: the marker's final rewrite would have erased the stream.

**T4.**
- `data.profile` uses the live variable whenever the kernel still holds the cell's run (same session, same shape as the stored table). It waits behind running cells for up to 300 s.
- It falls back to the stored output only if the variable is gone or was reassigned, or if the wait times out.
- Only `kernel` and complete `output` results are cached. A cell's profiles are dropped whenever it runs.
- `source` is always present.

**T5.**
- Every watcher event for one path within one run window merges into one event: `count` (raw events), `first_op`, and the latest size, sha256 and diff. A created-then-written file stays `create`; one that ends up deleted becomes `delete`.
- 0.9 s after a run's window closes, its events are re-read from disk and re-sent as `file.changed {final: true}` with the true size and sha256.
- `collapse` carries `first_op`.

**T7.** `GET /raw/<path>?token=`:
- Paths are resolved with realpath inside the project, so `..` and symlinks out give 404.
- Images, PDF and text are served inline. Text suffixes (`.py`, `.csv`, `.json`, …) are served as `text/plain`. Everything else is an attachment.
- A `sandbox` CSP and `nosniff` ensure an HTML or SVG file never runs script in the app's origin.
- "Reveal in Finder" stays with the desktop shell.

**T10.**
- **Heatmap labels:** black or white per cell, by WCAG contrast against the cell's own viridis colour. The scheme is pinned in the spec, so the theme can't change it under the labels.
- **Usage:** records carry `context {used, window}`. `used` is input + cache read + cache write. `window` comes from `context_window` in `prices.toml`: 1M for the Claude rows, 200k for the mock, `null` when unknown.
- **Chart errors:** they already listed the columns, for x, y, color and text.
- **Scratch:** `ipykernel_*` folders (ipykernel's own code files) and empty folders are removed when a kernel stops and at start-up. `files.scratch` lists files, so only non-empty sessions appear.

## Round-2 findings in the backend's area

| ID | Status | Notes |
|---|---|---|
| CV-r2-01 (blocker) | fixed | T2 |
| CV-r2-02 (blocker) | fixed | T1. The greyscale part is CV-r2-05, UI. |
| CV-r2-03 (major, both) | fixed (backend) | T5. "deleted ×3" after a bulk delete: Ekara's own deletes are logged once each; the count shown is the UI's folding. |
| CV-r2-04 (major) | fixed | T10 heatmap labels |
| MLE-r2-01 (major, both) | fixed (backend) | T3 |
| MLE-r2-02 (major) | fixed | T1 |
| MLE-r2-04 (minor, both) | fixed (backend) | Once the kernel is dead, other cells read `never_run`, and a `cell.states` event is sent right after `kernel.status: dead`. |
| MLE-r2-06 (minor) | deferred | A file written by a background thread after its cell finished is credited as external. Change events from the OS don't say which process wrote the file. Crediting by time would hand files written by your editor or git to the last cell. A real fix needs the kernel to report its own writes (an `open` audit hook in the kernel extension), which I'd rather do with the Claude Code and ACP write tracking (FS-07) than as a quick patch. |
| MLE-r2-08 (minor, both) | fixed (backend) | T6, plus the KernelDied wording |
| DA-r2-01 (major, both) | fixed (backend) | T4 |
| DA-r2-02 (major, UI) | backend check done | T9: no duplicates in `agent.threads` or `runs.list`; mock tool-call ids made unique |
| DA-r2-03 (minor, both) | fixed (backend) | T3 |
| DA-r2-07 (polish) | backend parts fixed | Run all skips empty cells; aggregate strips carry `kind: "aggregate"` (both UI asks). The "this cell sees the old value" wording and the context-meter unit are UI text. |

UI-only round-2 findings, listed for completeness: CV-r2-05, 06, 07 and 08; MLE-r2-03, 05, 07 and 09; DA-r2-04, 05 and 06.

## Round-1 items that were partly fixed or not fixed

| ID | Round-2 verdict | Status now |
|---|---|---|
| CV-r1-01 | partly | fixed (T2) |
| CV-r1-04 | partly | backend fixed (T5); folder file counts are UI |
| DA-r1-07 | partly | backend fixed (T4); labels are UI |
| MLE-r1-05 | partly | backend fixed (T7 `/raw`); "Open in new tab" and "Download" are UI; Reveal is deferred to the desktop shell (no OS file manager from a browser page) |
| MLE-r1-08 | partly | fixed (scratch clean-up at kernel stop and start-up, including ipykernel folders) |
| MLE-r1-10 | not fixed | fixed (T1; the tester's cause was the comprehension `i`) |
| MLE-r1-06 | fixed, with a note | The marker gives bytes and outputs, not lines. The collector doesn't keep text it drops, so a line count would mean counting newlines in dropped data; still deferred as polish. |
| MLE-r1-07, DA-r1-10, DA-r1-13 | partly | UI |
| CV-r1-06 | fixed, vision path unverified by QA | No real key exists here. The vision path is covered by stubbed Anthropic and OpenAI tests: downscaled image blocks, context blocks, redacted logs. |

## Decisions

1. **Branches count as executed** in the free-variable analysis. A name bound in an `if` body counts as bound afterwards. This can only miss a dependency in code that reads a name one branch binds and the other doesn't.
2. **Function bodies count as reads.** Free names in a function body are uses at the point of the `def`, even though the body runs later. This is conservative: it can add an edge, never hide one.
3. **Profiles wait for a busy kernel; grid pages do not.** `data.slice` still answers from the sample with `reason: "kernel busy"` while cells run, because a grid page must stay responsive. A profile is a one-off request, and honest numbers matter more there (the triage's rule).
4. **The image threshold is the encoded size (> 64 KB of base64).** Inline images under it still travel in the output JSON. 500 of them would be about 32 MB at worst, which is acceptable for v1.
5. **`os._exit` is wrapped** in each kernel, with a 0.2 s flush delay. It changes nothing else about `os._exit`. `__wrapped__` keeps the original.

## How to run

Same as before:

```
uv run --project core ekara serve --project DIR [--port 8765] [--no-browser] [--token T]
```

Media is at `/media/<run_id>/<n>.<ext>?token=T` and project files at `/raw/<path>?token=T`.
