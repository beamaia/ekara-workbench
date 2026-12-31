# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: A short written summary and one chart to share; cite the runs you quote.

# %% [markdown]
# ## Report
#
# **Question.** What did we want to know?
#
# **Answer.** One or two sentences, with the numbers that support it.
#
# **Caveats.** Data quality, sample size, anything that could change the answer.

# %%
numeric = df.select_dtypes("number")
# Leave out IDs (unique and monotonic, or named id) and constant columns.
keep = [c for c in numeric.columns
        if numeric[c].nunique() > 1 and str(c).lower() != "id" and not str(c).lower().endswith("_id")
        and not (numeric[c].is_unique and numeric[c].is_monotonic_increasing)]
summary = numeric[keep].agg(["count", "mean", "median"]).T.round(2)
summary

# %%
# Rows per class of TARGET when the training section set it; otherwise how complete
# each column is. Change this to the chart your report needs.
if "TARGET" in globals() and TARGET in df.columns:
    by_class = df[TARGET].value_counts().rename("rows").rename_axis(TARGET).reset_index()
    chart = ekara.chart(by_class, mark="bar", x=f"{TARGET}:N", y="rows",
                        title=f"Rows per {TARGET} ({len(df):,} rows)")
else:
    filled = (df.notna().mean() * 100).round(1).rename("filled_pct").rename_axis("column").reset_index()
    chart = ekara.chart(filled, mark="bar", x="column", y="filled_pct", title="Values present per column (%)")
chart
