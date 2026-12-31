# ruff: noqa  (a notebook template: cells use names defined in other sections)
# description: Split `df` into train and test, fit a baseline and a model, compare them.

# %% [markdown]
# ## Train a model
#
# Set `TARGET`. The baseline predicts the most frequent class; the model is a random forest.

# %%
from sklearn.model_selection import train_test_split

TARGET = "target"  # change to your label column
SEED = 42
features = df.drop(columns=[TARGET]).select_dtypes("number")
# IDs (unique and monotonic, or named id) would only let the model memorise rows.
ids = [c for c in features.columns
       if str(c).lower() == "id" or str(c).lower().endswith("_id")
       or (features[c].is_unique and features[c].is_monotonic_increasing)]
X = features.drop(columns=ids)
y = df[TARGET]
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=SEED)
print(f"train {len(X_train):,} · test {len(X_test):,} · {X.shape[1]} features"
      + (f" (left out as IDs: {', '.join(map(str, ids))})" if ids else ""))

# %%
from sklearn.dummy import DummyClassifier

baseline = DummyClassifier(strategy="most_frequent").fit(X_train, y_train)
print(f"baseline accuracy {baseline.score(X_test, y_test):.4f}")

# %%
from sklearn.ensemble import RandomForestClassifier

model = RandomForestClassifier(n_estimators=200, random_state=SEED).fit(X_train, y_train)
print(f"model accuracy {model.score(X_test, y_test):.4f}")
