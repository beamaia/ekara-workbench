# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Check nulls, dtypes and duplicate rows in the loaded `raw`, then make `df` from it without exact duplicates.

# %% [markdown]
# ## Clean & validate
#
# Nulls per column, column types and duplicate rows. Review before dropping anything.

# %%
nulls = raw.isna().sum().rename("nulls").to_frame()
nulls["null_pct"] = (nulls["nulls"] / len(raw) * 100).round(2)
nulls.sort_values("nulls", ascending=False)

# %%
raw.dtypes.rename("dtype").to_frame()

# %%
# `df` is made from the loaded `raw` without its exact duplicates, so the sections after this
# one (Explore, Train, Report) work on the cleaned rows (DA-r5b N2), and running this cell
# again gives the same `df` and the same count (DA-r5c minor 1).
n_dupes = int(raw.duplicated().sum())
df = raw.drop_duplicates().reset_index(drop=True)
print(f"{n_dupes:,} duplicate rows dropped: df has {len(df):,} rows (raw has {len(raw):,})")
