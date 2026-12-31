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
import numpy as np
import pandas as pd
from sklearn.metrics import confusion_matrix

# Rows are the actual class, columns the predicted one, over every test row.
labels = np.unique(np.concatenate([np.asarray(y_test), np.asarray(pred)]))
cm = pd.DataFrame(confusion_matrix(y_test, pred, labels=labels),
                  index=pd.Index(labels, name="actual"), columns=pd.Index(labels, name="predicted"))
assert cm.values.sum() == len(y_test), "the matrix must count every test row"
cm_long = cm.stack().rename("count").reset_index()
ekara.chart(cm_long, mark="rect", x="predicted:O", y="actual:O", color="count", text=True,
            title=f"Confusion matrix ({len(y_test):,} test rows)")

# %%
errors = X_test.assign(actual=np.asarray(y_test), predicted=pred).query("actual != predicted")
print(f"{len(errors):,} misclassified rows")
errors.head(20)
