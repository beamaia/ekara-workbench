# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Profile `df`, plot the distribution of a numeric column and the correlations.

# %% [markdown]
# ## Explore (EDA)
#
# Summary statistics, one distribution and the correlation between numeric columns.

# %%
df.describe(include="all").T

# %%
import numpy as np
import pandas as pd


def informative(s):
    """A column worth plotting: not constant, and not an ID (unique and monotonic, or named id)."""
    s = s.dropna()
    name = str(s.name).lower()
    if s.nunique() <= 1 or name == "id" or name.endswith(("_id", " id")):
        return False
    return not (s.is_unique and (s.is_monotonic_increasing or s.is_monotonic_decreasing))


numeric = df.select_dtypes("number")
useful = [c for c in numeric.columns if informative(numeric[c])]
# The first informative numeric column. To choose another, set col = "your_column".
col = useful[0] if useful else None
if col is None:
    print("No numeric column with more than one value, apart from IDs: nothing to plot.")
else:
    values = df[col].dropna()
    counts, edges = np.histogram(values, bins=30)
    hist = pd.DataFrame({"start": edges[:-1], "end": edges[1:], "count": counts})
    display(ekara.chart(hist, mark="bar", x="start:Q", x2={"field": "end"}, y="count:Q",
                        title=f"Distribution of {col} ({len(values):,} values, 30 bins)"))

# %%
corr = numeric[useful].corr().round(2)
corr
