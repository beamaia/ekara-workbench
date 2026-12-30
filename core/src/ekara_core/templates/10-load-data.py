# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Read a CSV or Parquet file into `df` and look at its shape and first rows.

# %% [markdown]
# ## Load data
#
# Point `PATH` at your file. CSV and Parquet both work.

# %%
import pandas as pd

PATH = "data/orders.csv"  # change to your file
df = pd.read_parquet(PATH) if PATH.endswith(".parquet") else pd.read_csv(PATH)
print(f"{len(df):,} rows x {df.shape[1]} columns")

# %%
df.head()
