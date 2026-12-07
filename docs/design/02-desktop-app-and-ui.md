# 02 · Desktop app & UI

Requirements: APP-01–07, UI-01–07, NB-09 (rendering).

## Stack

The app is Tauri 2 with React, TypeScript and Vite:

| Part | Library | License |
|---|---|---|
| Editor | CodeMirror 6, Python and SQL modes | MIT |
| Grid | Perspective | Apache-2.0 |
| Charts | vega-embed | BSD-3 |
| Math | KaTeX | MIT |
| Markdown | markdown-it | MIT |
| PDF | pdf.js | Apache-2.0 |
| State | Zustand per project window | MIT |

The RPC client is generated from core schemas (architecture doc).

## Window layout (UI-06)

```
┌ title bar: project · env (Python 3.12, .venv) · kernel ● idle · model ▾ · usage $0.42 ┐
├──────────┬───────────────────────────────────────────┬──────────────────────────────┤
│ Files    │ Notebook                                  │ Chat                         │
│ tree     │  ┌ c1a2b3c · python · ok · 0.12s ───────┐ │  you: monthly churn?         │
│ ──────── │  │ orders = pd.read_parquet(...)        │ │  agent: 4.1% [c7a8b9c]       │
│ Activity │  └ output ──────────────────────────────┘ │  ┌ proposal: 2 cells ───────┐│
│ (FS)     │  ┌ c7a8b9c · sql · stale ───────────────┐ │  │ review ✓ gemini-4-neon  ││
│          │  │ SELECT month, count(*) ...           │ │  └ accept · edit · reject ┘ │
│          │  └──────────────────────────────────────┘ ├──────────────────────────────┤
│          │                                           │ Run log │ Context │ Usage   │
└──────────┴───────────────────────────────────────────┴──────────────────────────────┘
```

- Three resizable columns plus a bottom tab strip in the right column. Every panel can collapse, and the sizes persist per project.
- **Cell chrome:**
  - id, kind, state badge (`ok`, `stale`, `error`, `never run`, `running`), duration, actor avatar (person, agent or Claude Code)
  - a run button
  - an overflow menu: run above/below, copy citation, view runs, reactive off
- **Keyboard:** a command palette (⌘K) and Jupyter-compatible shortcuts (`Shift+Enter`, `A`, `B`, `DD`, `M`, `Y`) (UI-07).

## Themes (UI-01–05)

- **One token file:** `app/src/theme/tokens.css` defines `--ek-*` variables under `:root` (light) and `[data-theme="dark"]`. Nothing else in the codebase holds a colour.
- **Choosing the theme:** it follows the OS by default (`prefers-color-scheme`). A toggle in the title bar overrides it, and the choice is stored per user.
- **Plugins:** renderers receive the tokens as CSS variables inside their iframe or shadow root. A lint rule in the plugin template rejects hex colours (UI-03).
- **Charts:** the palette is validated for both themes and for colour-blind safety (UI-04). Validation is a CI script that checks contrast ratios against both backgrounds.
- **Contrast:** AA is enforced by an axe-core run in Playwright over every panel in both themes (UI-05).
- **No user-defined themes, by design** (UI-02).

## Project lifecycle (APP-02)

1. **Welcome screen:** recent projects, "Open folder", "New project".
2. **Open:** the core sidecar starts, the env is checked (doc 01), the notebooks are listed, and the last open notebook is restored.
3. **Several windows** (APP-06): one per project, each with its own sidecar and kernels.

## Packaging (APP-01, APP-04, APP-05)

- **Platforms:** macOS (universal `.dmg`, notarized) and Linux (AppImage and `.deb`) at the MVP. Windows `.msi` comes in v1.
- **Bundle contents:** the Tauri shell, the PyInstaller-built `ekara-core` sidecar and `uv`. User envs are created per project, so the bundle doesn't ship a full Python stack for them.
- **Updates:** the Tauri updater checks a signed manifest. It can be disabled in settings, with no background check when it's off (APP-04, NF-03).
- **Terminal panel** (APP-07): xterm.js with `portable-pty` in Rust, with the project env activated.

## Rendering outputs

| MIME | Renderer |
|---|---|
| `text/plain`, stream | monospace, ANSI colours |
| `text/html` | sandboxed iframe (no scripts by default; "trust output" per cell) |
| `image/png`, `image/svg+xml` | inline, click to zoom |
| `application/vnd.dataframe+arrow` | Perspective grid (doc 03) |
| `application/vnd.vegalite.v5+json` | vega-embed (doc 03) |
| `text/markdown`, `text/latex` | markdown-it + KaTeX (NB-09) |
| error | ename, evalue, collapsible traceback, "ask agent to fix" |

## Open questions

- Is Tauri's webview (WebKitGTK on Linux) fast enough for Perspective with 10M rows? Prototype in M2. The fallback is an Electron build for Linux only.
- Should the files tree and the FS activity log be one panel or two? The current design is two tabs in the left column.
