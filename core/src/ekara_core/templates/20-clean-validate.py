# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Check nulls, dtypes and duplicate rows in `df`, then drop exact duplicates.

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
dupes = df.duplicated()
print(f"{int(dupes.sum()):,} duplicate rows")
clean = df.drop_duplicates()
