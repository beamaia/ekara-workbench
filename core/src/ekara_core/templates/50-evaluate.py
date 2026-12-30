# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Metrics, a labelled confusion matrix and the misclassified rows for `model`.

# %% [markdown]
# ## Evaluate
#
# Uses `model`, `X_test` and `y_test` from the training section.

# %%
from sklearn.metrics import classification_report

pred = model.predict(X_test)
print(classification_report(y_test, pred, digits=4))

# %%
import pandas as pd

cm = pd.crosstab(pd.Series(y_test, name="actual"), pd.Series(pred, name="predicted"))
cm_long = cm.stack().rename("count").reset_index()
ekara.chart(cm_long, mark="rect", x="predicted", y="actual", color="count", text=True)

# %%
errors = X_test.assign(actual=y_test, predicted=pred).query("actual != predicted")
print(f"{len(errors):,} misclassified rows")
errors.head(20)
