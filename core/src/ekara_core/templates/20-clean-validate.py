# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Check nulls, dtypes and duplicate rows in `df`, then drop exact duplicates from `df`.

# %% [markdown]
# ## Clean & validate
#
# Nulls per column, column types and duplicate rows. Review before dropping anything.

# %%
nulls = df.isna().sum().rename("nulls").to_frame()
nulls["null_pct"] = (nulls["nulls"] / len(df) * 100).round(2)
nulls.sort_values("nulls", ascending=False)

# %%
df.dtypes.rename("dtype").to_frame()

# %%
# Exact duplicates are dropped from `df` itself, so the sections after this one (Explore,
# Train, Report) work on the cleaned rows (DA-r5b N2). Keep a copy first if you need it.
n_dupes = int(df.duplicated().sum())
rows_before = len(df)
df = df.drop_duplicates().reset_index(drop=True)
print(f"{n_dupes:,} duplicate rows dropped: df has {len(df):,} rows (was {rows_before:,})")
