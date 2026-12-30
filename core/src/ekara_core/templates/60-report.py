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
summary = df.select_dtypes("number").agg(["count", "mean", "median"]).T.round(2)
summary

# %%
first = summary.index[0]
ekara.chart(summary.reset_index(names="column"), mark="bar", x="column", y="mean",
            title=f"Mean by column (first: {first})")
