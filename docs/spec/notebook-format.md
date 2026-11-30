# Ekara notebook format (percent)

Version 0.1; changes require an RFC.

A notebook is a plain Python-compatible text file in percent format. Every cell starts with a header line.

## Version

- v0.1 files carry no version marker. A file without a marker is read as version 0.1.
- Later versions will add a preamble line `# ekara: format=<version>`.

## Header lines

- A line is a cell header if it matches `^#\s*%%`, so `# %%` and `#%%` (Spyder) both start a cell. The serializer always writes the canonical `# %%`.
- After the `%%` comes an optional `[kind]`, then tokens separated by whitespace.
- **Kind token.** A bare token `[name]`, where `name` is a known kind or alias, sets the kind wherever it appears, so Jupytext's `# %% Intro [markdown]` is a markdown cell titled `Intro`. Only the first kind token counts; a later one is title text.
  - Kinds: `[markdown]` and `[md]` mean markdown, `[sql]` means SQL, no kind token means Python.
  - An unknown `[x]` as the first token is a format error. An unknown `[x]` after other tokens is title text.
  - Unknown kinds stay a format error in v0.1. Plugin kinds need an RFC (planned for M6).
- **`key=value` tokens.** A token `key=value` (key matches `[A-Za-z_][A-Za-z0-9_-]*`) goes into `meta`.
  - A value that starts with `[` or `{` extends to its balanced closing bracket. Brackets inside JSON double-quoted strings are ignored, and the value may contain spaces. The raw text is kept verbatim, so `tags=["a", "b"]` gives `meta["tags"] == '["a", "b"]'`. If the brackets never balance, the raw rest of the whitespace-delimited token is kept; this is never an error.
  - A value is unwrapped with shlex semantics only if the whole value is quoted, for example `'Load data'` or `"a b"` (adjacent quoted parts, as `shlex.quote` writes them, count as one quoted value). A value with unquoted characters next to the quotes, such as `"a"b`, is kept raw.
  - Any other value runs to the next whitespace and is kept raw.
- **Title.** Any other text, including stray quotes and apostrophes, is title text: it is joined with spaces into `meta["title"]` and is never an error.
- `id` is pulled out of `meta` into the cell id.

## Ids

- Ids match `^[A-Za-z0-9_-]{1,64}$` and are unique within a file. A bad or duplicate id is a format error.
- A cell without an id is assigned `c` plus 6 random hex characters that collide with no id in the file (including ids appearing later). When Ekara runs a `.py` notebook it writes the assigned ids back to the file, so they stay stable.

## Reserved meta keys

`id`, `as`, `author`, `title`, `ipynb` and `ipynb_kind` are reserved:

- `id`: the cell id.
- `as`: the result name of a SQL cell.
- `author`: who wrote the cell; recorded in the run log (default `user`).
- `title`: the cell title.
- `ipynb`: cell metadata and attachments carried through from `.ipynb`, as one compact JSON string.
- `ipynb_kind`: `raw` for a markdown cell that was a raw cell in `.ipynb`.

## Bodies

- Markdown and SQL bodies are written as comments (`# text`, with `#` alone for an empty line) so the file stays valid Python. Parsing strips `"# "` or `"#"`. A markdown or SQL body line without `#` is accepted on read and rewritten with `# ` on save.
- **Escape rule.** A body line must never be read as a header, for example a Mermaid or LaTeX `%%` line or a stale `# %%` marker inside a code cell. This covers raw Python lines and the commented form of markdown and SQL lines.
  - On write, any body line matching `^#(\s*)(\\*)%%` gets one extra backslash inserted right before the `%%`: `# %% x` becomes `# \%% x`, and `# \%% x` becomes `# \\%% x`.
  - On read, any body line matching `^#(\s*)(\\+)%%` has one backslash removed.
  - The rule is applied after commenting markdown and SQL bodies on write, and before uncommenting them on read. It round-trips byte-identically.
- A cell's `source` has no trailing blank lines. Text before the first header is the preamble, with trailing newlines stripped.
- CR and CRLF line endings are normalized to LF, on parse and in sources written by the serializer.

## SQL cells

A SQL cell's result is assigned to the name in `as=`, or else to `df_<id>` with every `-` in the id replaced by `_`. The name must be a Python identifier and not a keyword; otherwise running the cell is an error.

## Errors

- Format errors carry the 1-based line number (`line N`).
- The serializer refuses to write what would not read back as the same cells: a meta key that does not match `^[A-Za-z_][A-Za-z0-9_-]*$`, a meta value or title containing `\n`, `\r` or another control character (code point below 32, except tab), an invalid cell id, or a preamble line that matches the header pattern. Importing an `.ipynb` applies the same checks to `metadata.ekara.meta` and `metadata.ekara.preamble`.

## Serialization

The preamble plus `\n\n` (if there is a preamble), then each cell as its header line plus body plus `\n`, with cells joined by `\n`. The header is written as `# %%`, the `[kind]` for non-Python cells, `id=...`, then the other meta keys in insertion order. A meta value is written as follows:

- A value that starts with `[` or `{` and is exactly one balanced bracketed value is written raw.
- Any other value is quoted with `shlex.quote` if it is empty, contains whitespace, starts with a quote, or starts with `[` or `{`; otherwise it is written raw.

## Example

```python
"""Churn analysis."""

# %% id=c1a2b3c author=user
import pandas as pd
orders = pd.read_parquet("orders.parquet")

# %% [markdown] id=c4d5e6f
# # Churn
#
# Rate is $r = c / n$.

# %% [sql] id=c7a8b9c as=monthly
# SELECT month, count(*) AS n FROM orders GROUP BY month

# %% id=c0d1e2f tags=["report", "q3"]
# \%% this line is code text, not a header
```
