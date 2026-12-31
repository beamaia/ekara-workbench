# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Read a CSV or Parquet file into `raw` (kept as loaded) and `df`, and look at its shape and first rows.

# %% [markdown]
# ## Load data
#
# Point `PATH` at your file. CSV and Parquet both work.

# %%
import pandas as pd

PATH = "data/orders.csv"  # change to your file
raw = pd.read_parquet(PATH) if PATH.endswith(".parquet") else pd.read_csv(PATH)
# `raw` stays as loaded; the sections after this one work on `df`. Clean & validate makes `df`
# from `raw` again, so running it twice gives the same result (DA-r5c minor 1).
df = raw
print(f"{len(raw):,} rows x {raw.shape[1]} columns")

# %%
df.head()
