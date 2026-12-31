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
    if pd.api.types.is_integer_dtype(values) or bool((values % 1 == 0).all()):
        # Whole numbers: bins of a whole width, centred on the values (one bar per value
        # up to 30 values), so no bin holds more values than its neighbour.
        lo, hi = int(values.min()), int(values.max())
        width = max(1, -(-(hi - lo + 1) // 30))
        edges = np.arange(lo, hi + width + 1, width) - 0.5
        what = "one bar per value" if width == 1 else f"bins of {width}"
    else:
        edges, what = 30, "30 bins"
    counts, edges = np.histogram(values, bins=edges)
    hist = pd.DataFrame({"start": edges[:-1], "end": edges[1:], "count": counts})
    display(ekara.chart(hist, mark="bar", x={"field": "start", "type": "quantitative", "title": col},
                        x2={"field": "end"}, y={"field": "count", "type": "quantitative", "title": "rows"},
                        y2={"datum": 0},  # bars from zero up to each count
                        title=f"Distribution of {col} ({len(values):,} values, {what})"))

# %%
corr = numeric[useful].corr().round(2)
corr
