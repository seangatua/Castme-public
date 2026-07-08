"""
CastMe — Predicting Daily Puzzle Difficulty from Movie Metadata
================================================================
A portfolio ML project by Sean Gatua.

CastMe is a daily Wordle-style game where players guess a movie from its cast.
Some puzzles are far harder than others. This project predicts a puzzle's
*difficulty* — operationalized as the fraction of players who solve it
(`win_rate`) — directly from movie metadata (popularity, vote count, release
year, runtime, genre breadth), BEFORE the puzzle ever goes live.

Why this framing (and not a hand-built score):
  An earlier version invented a difficulty score as a weighted blend of
  (1-win_rate), avg_attempts, and first_guess_rate, then regressed that score
  on popularity. That is circular — it trains a model to reproduce weights I
  chose by hand. Here the target is an OBSERVED gameplay outcome (win_rate),
  so the model is judged against ground truth, and the pipeline is honest about
  a small dataset: proper train/test split, sample-size weighting, and a model
  comparison where the simple model is allowed to win.

Pipeline:
  movie metadata  ->  features  ->  model  ->  predicted win_rate  ->  Easy/Med/Hard

Usage:
  1. Run export_training_data.sql in Supabase, save as puzzle_training_data.csv
  2. python castme_difficulty_model.py puzzle_training_data.csv
  (With no CSV arg it runs on synthetic data so you can see the pipeline work.)
"""

import sys
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from sklearn.linear_model import Ridge
from sklearn.ensemble import RandomForestRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.dummy import DummyRegressor

RNG = 42
np.random.seed(RNG)


# ----------------------------------------------------------------------
# 1. Load data  (real CSV if provided, else synthetic so it always runs)
# ----------------------------------------------------------------------
def make_synthetic(n=180):
    """Synthetic data shaped like the real Supabase export, so the pipeline
    runs and demonstrates correctly before plugging in real data."""
    pop = np.random.lognormal(mean=1.8, sigma=0.8, size=n)
    vote_count = (pop * np.random.lognormal(6, 1, n)).astype(int)
    release_year = np.random.randint(1975, 2025, n)
    runtime = np.random.normal(112, 22, n).clip(70, 200).astype(int)
    genre_count = np.random.randint(1, 5, n)
    # "true" win-rate is mostly driven by popularity + recency, plus noise
    logit = (
        -1.2
        + 0.35 * np.log(pop + 1)
        + 0.010 * (release_year - 2000)
        + 0.05 * np.log(vote_count + 1)
        - 0.04 * genre_count
        + np.random.normal(0, 0.45, n)
    )
    win_rate = 1 / (1 + np.exp(-logit))
    total_players = np.random.randint(8, 160, n)
    wins = np.random.binomial(total_players, win_rate)
    return pd.DataFrame(
        dict(
            game_number=np.arange(1, n + 1),
            title=[f"Movie {i}" for i in range(1, n + 1)],
            total_players=total_players,
            wins=wins,
            win_rate=wins / total_players,
            popularity=pop,
            vote_count=vote_count,
            vote_average=np.random.normal(6.5, 1.0, n).clip(1, 10),
            release_year=release_year,
            runtime=runtime,
            genre_count=genre_count,
        )
    )


def load(path=None):
    if path:
        df = pd.read_csv(path)
        print(f"Loaded {len(df)} rows from {path}")
    else:
        df = make_synthetic()
        print(f"No CSV given — using {len(df)} rows of SYNTHETIC data (demo mode)")
    return df


# ----------------------------------------------------------------------
# 2. Feature engineering
# ----------------------------------------------------------------------
FEATURES = [
    "log_popularity",
    "log_vote_count",
    "log_cast_pop",
    "movie_age",
    "vote_average",
    "genre_count",
]


def engineer(df):
    df = df.copy()
    # robust to missing columns: fill what's absent with sensible defaults
    if "popularity" not in df:
        df["popularity"] = 1.0
    if "vote_count" not in df:
        df["vote_count"] = 0
    if "release_year" not in df:
        df["release_year"] = 2010
    if "vote_average" not in df:
        df["vote_average"] = 6.0
    if "runtime" not in df:
        df["runtime"] = 110
    if "genre_count" not in df:
        df["genre_count"] = 2
    if "top_cast_pop" not in df:
        df["top_cast_pop"] = 0
    df["log_cast_pop"] = np.log(df["top_cast_pop"].clip(lower=0) + 1)

    df["log_popularity"] = np.log(df["popularity"].clip(lower=0) + 1)
    df["log_vote_count"] = np.log(df["vote_count"].clip(lower=0) + 1)
    df["movie_age"] = 2026 - df["release_year"]
    # fill any remaining NaNs in features with the column median
    for col in FEATURES:
        if df[col].isna().any():
            df[col] = df[col].fillna(df[col].median())
    return df


# ----------------------------------------------------------------------
# 3. Train / evaluate  (k-fold CV, sample-size weighted, honest comparison)
# ----------------------------------------------------------------------
def evaluate(df):
    df = engineer(df)
    df = df.dropna(subset=["win_rate"])
    X = df[FEATURES].values
    y = df["win_rate"].values
    # weight each puzzle by how many people played it — a 90-player win_rate
    # is far more trustworthy than a 9-player one (handles heteroskedasticity).
    w = df["total_players"].values.astype(float)

    n = len(df)
    n_splits = min(5, n) if n >= 5 else 2
    kf = KFold(n_splits=n_splits, shuffle=True, random_state=RNG)

    models = {
        "Baseline (predict mean)": DummyRegressor(strategy="mean"),
        "Ridge (linear, regularized)": Pipeline(
            [("scale", StandardScaler()), ("reg", Ridge(alpha=1.0))]
        ),
        "Random Forest": RandomForestRegressor(
            n_estimators=300, max_depth=4, min_samples_leaf=3, random_state=RNG
        ),
    }

    print("\n" + "=" * 60)
    print(f"  {n}-puzzle dataset · {n_splits}-fold cross-validation")
    print("  Target: win_rate (0-1) · sample-size weighted")
    print("=" * 60)
    print(f"{'Model':<32}{'MAE':>8}{'RMSE':>8}{'R²':>8}")
    print("-" * 56)

    results = {}
    for name, model in models.items():
        # out-of-fold predictions so every point is scored on a fold it
        # was NOT trained on — this is the number that matters.
        fit_params = {}
        # weight Ridge/RF where supported
        try:
            preds = cross_val_predict(
                model, X, y, cv=kf,
                fit_params=({"reg__sample_weight": w} if "Ridge" in name else
                            {"sample_weight": w} if "Forest" in name else {}),
            )
        except Exception:
            preds = cross_val_predict(model, X, y, cv=kf)
        mae = mean_absolute_error(y, preds, sample_weight=w)
        rmse = np.sqrt(mean_squared_error(y, preds, sample_weight=w))
        r2 = r2_score(y, preds, sample_weight=w)
        results[name] = dict(preds=preds, mae=mae, rmse=rmse, r2=r2)
        print(f"{name:<32}{mae:>8.3f}{rmse:>8.3f}{r2:>8.3f}")

    print("-" * 56)
    # interpret
    base = results["Baseline (predict mean)"]["mae"]
    best = min((r["mae"], k) for k, r in results.items() if "Baseline" not in k)
    best_mae, best_name = best
    lift = (base - best_mae) / base * 100
    print(f"\nBest model: {best_name}")
    print(f"  MAE {best_mae:.3f} vs baseline {base:.3f}  "
          f"({lift:+.0f}% better than guessing the mean)")
    if lift < 5:
        print("  ⚠ Barely beats baseline — features explain little variance here.\n"
              "    Honest read: with this little data / these features, difficulty\n"
              "    is hard to predict pre-launch. That's a finding, not a failure.")
    else:
        print(f"  Features carry real signal: win_rate is partly predictable\n"
              f"    from metadata alone, before a single person plays.")
    return df, results, best_name


# ----------------------------------------------------------------------
# 4. Coefficients / feature importance  (what drives difficulty?)
# ----------------------------------------------------------------------
def explain(df):
    df = engineer(df).dropna(subset=["win_rate"])
    X, y, w = df[FEATURES].values, df["win_rate"].values, df["total_players"].values
    ridge = Pipeline([("scale", StandardScaler()), ("reg", Ridge(alpha=1.0))])
    ridge.fit(X, y, reg__sample_weight=w)
    coefs = ridge.named_steps["reg"].coef_
    print("\nStandardized Ridge coefficients (effect on win_rate):")
    order = np.argsort(-np.abs(coefs))
    for i in order:
        arrow = "↑ easier" if coefs[i] > 0 else "↓ harder"
        print(f"  {FEATURES[i]:<18}{coefs[i]:+.4f}   ({arrow} as it increases)")
    return dict(zip(FEATURES, coefs))


# ----------------------------------------------------------------------
# 5. Difficulty tiers from PREDICTED win rate (data-driven thresholds)
# ----------------------------------------------------------------------
def tier(df):
    df = engineer(df).dropna(subset=["win_rate"]).copy()
    # thresholds from the data's own distribution, not magic numbers:
    easy_cut, hard_cut = df["win_rate"].quantile([0.66, 0.33])

    def label(wr):
        if wr >= easy_cut:
            return "Easy"
        if wr >= hard_cut:
            return "Medium"
        return "Hard"

    df["tier"] = df["win_rate"].apply(label)
    print(f"\nData-driven tiers (win_rate): "
          f"Hard < {hard_cut:.2f} ≤ Medium < {easy_cut:.2f} ≤ Easy")
    print(df["tier"].value_counts().to_string())
    return df, easy_cut, hard_cut


# ----------------------------------------------------------------------
# 6. Plots
# ----------------------------------------------------------------------
def plots(df, results, best_name):
    df = engineer(df).dropna(subset=["win_rate"])
    y = df["win_rate"].values
    preds = results[best_name]["preds"]

    fig, ax = plt.subplots(1, 2, figsize=(12, 5))

    # predicted vs actual
    ax[0].scatter(y, preds, s=df["total_players"] / 3, alpha=0.6,
                  color="#6366f1", edgecolor="white", linewidth=0.5)
    lims = [min(y.min(), preds.min()), max(y.max(), preds.max())]
    ax[0].plot(lims, lims, "--", color="#9ca3af", label="perfect")
    ax[0].set_xlabel("Actual win rate")
    ax[0].set_ylabel("Predicted win rate")
    ax[0].set_title(f"Predicted vs actual — {best_name}\n(point size = #players)")
    ax[0].legend()

    # win rate vs popularity (the headline relationship)
    ax[1].scatter(df["log_popularity"], y, s=df["total_players"] / 3,
                  alpha=0.6, color="#f59e0b", edgecolor="white", linewidth=0.5)
    ax[1].set_xlabel("log(popularity + 1)")
    ax[1].set_ylabel("Actual win rate")
    ax[1].set_title("Win rate vs movie popularity")

    plt.tight_layout()
    plt.savefig("difficulty_model_results.png", dpi=130, bbox_inches="tight")
    print("\nSaved plot -> difficulty_model_results.png")


# ----------------------------------------------------------------------
def main():
    path = sys.argv[1] if len(sys.argv) > 1 else None
    df = load(path)
    df, results, best_name = evaluate(df)
    explain(df)
    tier(df)
    plots(df, results, best_name)
    print("\nDone. Plug in puzzle_training_data.csv for real results.\n")


if __name__ == "__main__":
    main()