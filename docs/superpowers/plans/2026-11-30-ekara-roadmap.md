# Ekara Roadmap

**Spec:** `docs/spec/ekara-requirements.html` (published: https://claude.ai/artifact/9zUjCpVRuQh1B2GLptb44f)

Ekara is built as ten milestones. M1–M5 are the MVP (all 45 MVP requirements). M6–M10 are v1. Each milestone gets its own detailed plan in `docs/superpowers/plans/` when it starts; only M1 is detailed now (`2026-11-30-ekara-m1-core-engine.md`).

Every milestone ends with an acceptance test you run yourself, in the role of the persona it serves.

## Architecture

```
┌──────────────────────── ekara-app (Tauri 2 + React + TypeScript) ───────────────────────┐
│ notebook editor (CodeMirror 6) · chat panel · run log / context inspector · data grid   │
│ (Perspective) · charts (vega-embed) · PDF viewer (pdf.js) · theme tokens (light/dark)   │
└──────────────── JSON-RPC 2.0 over WebSocket (localhost, per-launch token) ───────────────┘
┌──────────────────────── ekara-core (Python ≥ 3.11, pip-installable) ────────────────────┐
│ notebook format · cell graph · kernel sessions (jupyter_client) · output store · run log │
│ SQL cells (DuckDB) · profiler · context engine · citations · agent loop (LiteLLM)       │
│ model providers · MCP client · document parsing (Docling, GROBID) · plugin host        │
└──────────────────────────────────────────────────────────────────────────────────────────┘
        │ Jupyter kernels (per-project uv environments)      │ external: models, MCP servers
```

- **The core does all the logic; the app only displays it.** Everything you can do in the app can be done with `ekara-core` alone (NF-04), so each feature is tested in Python before it gets a UI.
- **The desktop app runs the core as a Tauri sidecar.** The sidecar is a PyInstaller-built `ekara-core serve`. The app connects to it over a localhost WebSocket protected by a token generated at each launch.
- **One project = one folder:** notebooks (`*.py`), `.ekara/` (outputs, run log, project memory, paper index) and `.venv/` (managed with uv).

## Milestones

| # | Milestone | Requirements | Acceptance test (you run it) |
|---|---|---|---|
| **M1** | Core engine (headless) | NB-01–09, NB-11, NF-01, NF-04, NF-05 | Write `analysis.py` with Python and SQL cells in any editor. `ekara run analysis.py` runs it, writes `.ekara/runlog.jsonl`, exits 1 on a failing cell. `ekara convert` round-trips to `.ipynb` and opens in Jupyter. |
| **M2** | Desktop shell | APP-01–05, UI-01–03, UI-05, UI-06, NB-09 (rendering), FS-03 | Install the app on macOS or Linux, open a folder, have Ekara create its environment, edit and run cells, see stale badges, switch light and dark. No terminal needed. |
| **M3** | Data viewing | DV-01–03, TR-06, UI-04 | Open a 1M-row Parquet file: grid sorts and filters, every column has a profile. A filter cell shows "rows before → after". A chart has show-data and show-code, and reads well in both themes. |
| **M4** | Agent & trust | AG-01–05, TR-01–05, CX-01–03, INT-01, NF-02, NF-03, FS-01, FS-02, FS-04–06, UC-01–03 | As **data analyst**: ask "what's the monthly churn rate?" with Claude, then gemini-4-neon, then a local Ollama model. Every figure has a citation chip that opens its cell. Agent cells arrive as proposals. The context inspector shows what was sent. Local-only mode blocks remote models. Every file the agent wrote appears in the files panel with its path, and can be opened, moved or sent to trash. Each turn shows its tokens and cost, labelled reported or estimated. |
| **M5** | Documents | DOC-01, DOC-02 | Attach a research paper PDF and ask about its method. The answer cites page and span, and clicking it highlights the passage. **MVP release (v0.1).** |
| **M6** | Plugin platform, Claude Code & cross-model review | INT-02, INT-03, INT-04, CC-01–08, UC-04, TR-10–15 | Install a sample plugin that adds a cell type and a renderer. It reads theme tokens and stores its secret in the keychain. Then run Claude Code inside Ekara: every file it writes shows in the files panel with its path, its temp files land in `.ekara/scratch/`, a write outside the project asks first, its code gets a cross-model review, and the numbers it reports cite Ekara runs. Each turn shows its tokens and how much of the session and weekly plan limits it used. |
| **M7** | Data analyst pack | DA-01–08 | Connect Postgres or BigQuery, see the cost estimate, run a cohort template. A bad join warns about row explosion. Export a shareable HTML report with citations. |
| **M8** | ML engineer pack | ML-01–11, ML-17 | Train a model: seeds and environment are captured, leakage checks run. It logs to MLflow or W&B. Compare two runs (config diff and curves). The candidate goes through an eval gate against the champion. |
| **M9** | Computer vision pack | CV-01–06 | Load a detection dataset with box and mask overlays. Click per-class recall to see the failing images. Send 50 to CVAT, pull the fixed labels back, open the same set in FiftyOne. |
| **M10** | v1 general | APP-06–07, NB-10, NB-12, TR-07–09, CX-04–05, DV-04–05, DOC-03–06, AG-06–08, UI-07, NF-06, NF-07, UC-05–07, FS-07 | Drive Claude Code / Codex / Gemini CLI from the chat through ACP. A verifier model catches a deliberately wrong figure. Reactive mode, remote kernel over SSH, Windows build. **v1.0 release.** |

**Backlog (v2):** DOC-07, DA-09–10, ML-12–16, CV-07–09, FS-08, UC-08.

**Designs:** one initial design per area in `docs/design/` (start at `00-architecture.md`). **Issues:** one per requirement in `docs/issues/`, generated by `scripts/issues/generate.py`, which fails if any requirement has no milestone.

The persona packs (M7–M9) depend only on M6, not on each other, so after M6 they can be built in parallel or in any order.

## Decisions locked by this roadmap

- **Desktop:** Tauri 2 (MIT/Apache-2.0). It produces smaller binaries than Electron and its sidecar support fits a Python core.
- **Frontend:** React + TypeScript, CodeMirror 6 (MIT), Perspective (Apache-2.0) for the grid, vega-embed (BSD-3) for charts, pdf.js (Apache-2.0).
- **Core:** jupyter_client + ipykernel (BSD-3), nbformat (BSD-3), DuckDB (MIT), LiteLLM (MIT) for providers, the `mcp` Python SDK (MIT), Docling (MIT) and GROBID (Apache-2.0) for documents.
- **Environments:** uv (MIT/Apache-2.0), one `.venv` per project.
- **Wire protocol:** JSON-RPC 2.0 over WebSocket. Its method list becomes a versioned spec in M2, like the file format.

## Open questions (do not block M1)

- Can Gemini Pro/Ultra, Claude or ChatGPT subscriptions power a third-party app? T3 Code (MIT) drives the user's own signed-in Claude Code and Codex through their SDKs; Ekara can follow that pattern in M6. Confirm vendor terms first. Until then, API keys and OpenRouter only.
- Reference implementation to study before M2 and M6: T3 Code (github.com/pingdotgg/t3code, MIT; its name and branding are trademarked). Its Claude adapter uses `@anthropic-ai/claude-agent-sdk` with `canUseTool`, prices usage from provider-reported cost or a rate table, and reads plan limits through the SDK.
- Which warehouse comes first in M7. Recommendation: Postgres (local testing is free), then BigQuery.
