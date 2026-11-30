# Ekara notebook format (percent)

Version 0.1; changes require an RFC.

A notebook is a plain Python-compatible text file in percent format. Every cell starts with a header line.

## Rules

- Header line: `# %%`, then an optional `[kind]`, then tokens separated by whitespace. A token `key=value` (key matches `[A-Za-z_][A-Za-z0-9_-]*`) goes into `meta`; the value is kept raw, quotes included, unless the whole value is wrapped in matching single or double quotes, in which case it is unwrapped with shlex semantics (a quoted value may contain spaces). Any other text, including stray quotes and apostrophes, is title text: it is joined with spaces into `meta["title"]` and is never an error. `id` is pulled out of `meta` into the cell id.
- Kinds: `[markdown]` and `[md]` mean markdown, `[sql]` means SQL, no bracket means Python. Any other kind is a format error.
- Ids match `^[A-Za-z0-9_-]{1,64}$` and are unique within a file. A cell without an id is assigned `c` plus 6 random hex characters that collide with no id in the file (including ids appearing later). A bad or duplicate id is a format error.
- Markdown and SQL bodies are written as comments (`# text`, with `#` alone for an empty line) so the file stays valid Python. Parsing strips `"# "` or `"#"`.
- A cell's `source` has no trailing blank lines. Text before the first header is the preamble, with trailing newlines stripped.
- CRLF is normalized to LF on parse.
- Format errors carry the 1-based line number (`line N`).

## Serialization

The preamble plus `\n\n` (if there is a preamble), then each cell as its header line plus body plus `\n`, with cells joined by `\n`. The header is written as `# %%`, the `[kind]` for non-Python cells, `id=...`, then the other meta keys in insertion order. A meta value is quoted with `shlex.quote` only if it is empty, contains whitespace or starts with a quote; otherwise it is written raw.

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
```
