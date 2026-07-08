#!/usr/bin/env python3
"""
CastMe Bot — THE PAYOFF: does BOT difficulty predict HUMAN difficulty?
======================================================================
Joins the bot's per-puzzle results (reveals-to-solve / solved?) to actual
player win rates, and tests the hypothesis:

    Puzzles the BOT finds hard (more reveals, or unsolved) should be the
    puzzles HUMANS find hard (lower win rate).

If they correlate, the bot's reveal-count is itself a difficulty signal —
fusing the solver project with the difficulty-prediction project.

Inputs:
  bot_ranked_results.csv   (from castme_bot_rank.py)
  player_winrates.csv      (from export_player_winrates.sql)

Usage:
  python bot_vs_human.py bot_ranked_results.csv player_winrates.csv
"""

import sys
import pandas as pd
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats


def main():
    if len(sys.argv) < 3:
        print("Usage: python bot_vs_human.py bot_ranked_results.csv player_winrates.csv")
        sys.exit(1)

    bot = pd.read_csv(sys.argv[1])
    human = pd.read_csv(sys.argv[2])

    # normalize game_number to int on both sides
    for df in (bot, human):
        df["game_number"] = pd.to_numeric(df["game_number"], errors="coerce")
    bot = bot.dropna(subset=["game_number"])
    human = human.dropna(subset=["game_number"])

    # bot "difficulty" = reveals_to_solve; unsolved -> treat as 7 (worse than 6)
    bot["bot_difficulty"] = pd.to_numeric(bot["reveals_to_solve"], errors="coerce")
    bot.loc[bot["solved"].astype(str).str.lower() != "yes", "bot_difficulty"] = 7

    m = bot.merge(human, on="game_number", how="inner", suffixes=("_bot", ""))
    m = m.dropna(subset=["bot_difficulty", "win_rate"])
    print(f"Joined {len(m)} puzzles (present in both bot results and win rates)\n")
    if len(m) < 5:
        print("Too few overlapping puzzles to correlate. Check that game_numbers match.")
        return

    # --- correlation: bot reveals vs human win rate ---
    r, p = stats.pearsonr(m["bot_difficulty"], m["win_rate"])
    rho, prho = stats.spearmanr(m["bot_difficulty"], m["win_rate"])
    print("HYPOTHESIS: more bot reveals  ->  lower human win rate  (negative r)")
    print(f"  Pearson  r = {r:+.3f}  (p = {p:.4f})")
    print(f"  Spearman ρ = {rho:+.3f}  (p = {prho:.4f})")
    if r < -0.15 and p < 0.05:
        print("  ✓ SIGNIFICANT negative correlation — bot-hard puzzles ARE human-hard.")
        print("    The bot's reveal-count is a real difficulty signal.")
    elif p < 0.05:
        print("  Significant, but check the sign/direction above.")
    else:
        print("  No significant linear correlation. Difficulty may be driven by\n"
              "    factors the bot doesn't model (e.g. how obscure the film is to\n"
              "    players, independent of how hard it is to disambiguate by cast).")

    # --- grouped view: win rate by bot reveal bucket ---
    print("\n  Human win rate, grouped by how many reveals the bot needed:")
    g = m.groupby(m["bot_difficulty"].clip(upper=7))["win_rate"].agg(["mean", "count"])
    for rev, row in g.iterrows():
        label = "unsolved" if rev == 7 else f"{int(rev)} reveals"
        print(f"    {label:<10}  win_rate {row['mean']:.1%}   (n={int(row['count'])})")

    # --- plot ---
    fig, ax = plt.subplots(1, 2, figsize=(12, 5))
    # scatter
    ax[0].scatter(m["bot_difficulty"], m["win_rate"], s=np.clip(m["plays"], 8, 200) / 2,
                  alpha=0.5, color="#6366f1", edgecolor="white", linewidth=0.4)
    z = np.polyfit(m["bot_difficulty"], m["win_rate"], 1)
    xs = np.linspace(m["bot_difficulty"].min(), m["bot_difficulty"].max(), 50)
    ax[0].plot(xs, np.polyval(z, xs), "--", color="#ef4444",
               label=f"trend (r={r:+.2f})")
    ax[0].set_xlabel("Bot difficulty (reveals to solve; 7 = unsolved)")
    ax[0].set_ylabel("Human win rate")
    ax[0].set_title("Bot difficulty vs human win rate\n(point size = #players)")
    ax[0].legend()
    # bar: mean win rate per bucket
    ax[1].bar([("unsolved" if r_ == 7 else f"{int(r_)}") for r_ in g.index],
              g["mean"], color="#f59e0b")
    ax[1].set_xlabel("Reveals bot needed")
    ax[1].set_ylabel("Mean human win rate")
    ax[1].set_title("Human win rate by bot reveal count")
    plt.tight_layout()
    plt.savefig("bot_vs_human.png", dpi=130, bbox_inches="tight")
    print("\n  Saved chart -> bot_vs_human.png")


if __name__ == "__main__":
    main()