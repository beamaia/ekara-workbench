# Licences of what the desktop app bundles

These files are copied into the app's resources (`licenses/`) by `scripts/prepare-resources.mjs`.

| Component | Licence | Notes |
|---|---|---|
| Ekara (desktop shell, ekara-core wheel) | Apache-2.0 | `../../LICENSE` |
| [uv](https://github.com/astral-sh/uv) binary by Astral | MIT OR Apache-2.0 (dual) | `uv-LICENSE-MIT`, `uv-LICENSE-APACHE`; the bundled version is in `uv-VERSION.txt` once prepared |
| Tauri and its Rust crates | MIT OR Apache-2.0 (mostly), checked by `scripts/check_cargo_licenses.py` | linked into the app binary |
| System web view (WebKit on macOS/Linux, WebView2 on Windows) | provided by the OS | not bundled |

Python and the Python packages (ekara-core's dependencies) are **not** bundled: uv downloads them
into the user's managed environment on first launch. Their licences are those checked for
ekara-core by `scripts/check_licenses.py`. The standalone Python that uv downloads comes from
[python-build-standalone](https://github.com/astral-sh/python-build-standalone) (PSF licence and
the licences of its bundled libraries).
