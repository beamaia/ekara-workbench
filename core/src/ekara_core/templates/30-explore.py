# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Profile `df`, plot the distribution of a numeric column and the correlations.

# %% [markdown]
# ## Explore (EDA)
#
# Summary statistics, one distribution and the correlation between numeric columns.

# %%
df.describe(include="all").T

# %%
numeric = df.select_dtypes("number")
col = numeric.columns[0]  # change to the column you care about
ekara.chart(df[[col]].dropna().assign(bin=lambda d: d[col].round()).groupby("bin").size()
            .rename("count").reset_index(), mark="bar", x="bin:O", y="count")

# %%
corr = numeric.corr().round(2)
corr
