# Predicting & Solving CastMe: A Cast-Intersection Movie Solver

**Author:** Sean Gatua
**Project:** Solver + difficulty analysis for [CastMe](https://castme.wtf), a daily Wordle-style game where players guess a movie from its cast (actors revealed one at a time).

---

## TL;DR

I built a bot that identifies the answer movie from the cast CastMe reveals, then asked whether the bot's notion of "hard" matches players'.

| Result | Value |
|---|---|
| Puzzles tested | **4,010** |
| Answer ranked #1 | **98%** (3,961 / 4,010) |
| Avg. reveals to solve | **2.05** |
| Residual failures | **49**, almost all same-franchise adjacent installments |
| Bot-difficulty vs human win-rate | **r = +0.02 (not significant)** — an informative *null result* |

The headline isn't just the 98%. It's *why* the bot's difficulty and human difficulty turn out to be unrelated — they measure two different things, and that explains a design choice in a separate difficulty-prediction model.

---

## 1. Motivation

Some CastMe puzzles are far harder than others. I wanted to know:

1. Can a program identify the movie from its cast alone, the way a knowledgeable player would?
2. If so, does the *bot's* difficulty (how many cast reveals it needs) predict *human* difficulty (player win rate)?

The data: each puzzle links to TMDB actor IDs (`movie_cast.tmdb_actor_id`) in billing order (`order_index`). CastMe reveals the **least-billed actor first** (the client reverses the cast), so the bot is fed actors in that same reveal order.

---

## 2. Step 1 — Cast-Intersection Baseline

**Approach.** Each revealed actor is a clue. Maintain a candidate set of movies and, on each reveal, intersect with the set of movies that actor has appeared in (pulled live from TMDB). If shared cast is a near-unique fingerprint, the set should collapse to the answer within a few reveals.

**Result (4,010 puzzles):** ~97% solved cleanly, **average 2.08 reveals**. Cast intersection is a near-unique fingerprint for standalone films — two well-chosen actors usually pin the movie.

**A counter-intuitive finding about reveal order.** Because CastMe reveals the *least*-famous actor first, the bot opens on an actor with a *smaller* filmography — so the starting candidate set is already small and distinctive. The design choice that makes the game *harder for humans* (you don't recognize the obscure actor) makes it *easier for the bot* (fewer credits = sharper signal). Opening on the obscure actor produced faster narrowing (avg 2.2) than opening on the marquee lead (avg 2.6).

### The failure mode: franchises

The ~3% of failures were not random. They clustered almost entirely on **franchises** — films whose cast recurs across multiple installments:

> Avengers (×3), Star Wars (×2), Toy Story (×2), X-Men (×2), Twilight, Hunger Games, Pirates, ...

Cast intersection can pin the *franchise* but not the *installment*, because the Avengers cast (or the Twilight cast) is essentially identical across every entry. The answer ended up ranked #1 or #2 — *close*, but not separable by cast alone.

One additional failure (`Sleuth`) was a **data gap**: the answer was missing from an actor's TMDB credit list, so hard intersection wrongly eliminated the true answer.

---

## 3. Step 2 — Ranking Model (Franchise Disambiguation)

The failure analysis scoped the next step precisely. The model needs to (a) stop letting one missing credit eliminate the truth, and (b) break ties *among same-cast films*.

**Two changes:**

1. **Soft scoring instead of hard intersection.** Every movie scores by *how many* revealed actors it contains, rather than requiring presence in *all* of them. One missing TMDB credit can no longer eliminate the answer (fixes the `Sleuth` case).

2. **Disambiguation features — the same clues a player gets.** When several films share the cast, break the tie with the features that *differ* across installments:
   - **Release year** (CastMe reveals an older/newer "year arrow" to players — the bot is entitled to the same signal)
   - **Popularity** (e.g. *Endgame* ≫ other MCU films)
   - **Vote count** (production scale)

   Scoring (cast term dominates; the rest only separate same-cast films):
   ```
   score = 10.0 * (revealed_actors_present / revealed_so_far)
         + 0.15 * log(popularity)
         + 0.10 * log(vote_count)
         - |release_year - target_year| / 50      # year proximity
   ```

**The release-year clue was decisive.** Without it, franchise siblings sat within ~0.1 of each other (e.g. the three Raimi Spider-Man films at 11.51 / 11.42 / 11.32) and the bot couldn't separate them. Adding the year hint flipped nearly all of them:

| Puzzle | Without year | With year |
|---|---|---|
| Avengers: Endgame | #2 (behind 2012 *Avengers*) | **#1** |
| Twilight: Breaking Dawn Pt. 2 | #2 (behind *New Moon*) | **#1** |
| Spider-Man, Iron Man, Pirates, Harry Potter… | clustered | **#1** |

**Result (4,010 puzzles): 98% answer ranked #1, average 2.05 reveals.**

```
Distribution of reveals-to-solve:
  2 reveals : 3,827
  3 reveals :    98
  4 reveals :    21
  5 reveals :     8
  6 reveals :     7
  unsolved  :    49
```

---

## 4. Residual Error Analysis (the 49 failures)

Every remaining failure is the same, explainable pattern — and they're genuinely hard cases for humans too. Two sub-types:

**(a) Sequels off-by-one.** The answer is almost always ranked **#2, behind an adjacent installment**, with scores within ~0.05:

| Puzzle | Beaten by |
|---|---|
| Despicable Me 3 | Despicable Me 2 |
| Hunger Games: Mockingjay Pt. 2 | Mockingjay Pt. 1 |
| Fast Five | Fast X |
| Kill Bill: Vol. 2 | Kill Bill: Vol. 1 |
| Madagascar: Escape 2 Africa | Madagascar |

Same cast, one or two years apart — year disambiguation gets *close* (#2, not #6) but can't fully separate consecutive sequels.

**(b) Shared-universe bleed.** MCU entries lose to the *biggest* Avengers film because the casts overlap so heavily:

> Winter Soldier, Civil War, Guardians 3, Age of Ultron → all out-scored by *Avengers: Infinity War / Endgame*.

This is a healthy residual: 98% solved, and the 2% that fail are same-franchise, same-era installments — provably the hardest cases. (Could a person instantly distinguish *Despicable Me 2* from *3* by cast alone? No — and neither can the model.)

---

## 5. The Payoff Question — Does Bot Difficulty Predict Human Difficulty?

**Hypothesis:** puzzles the bot finds hard (more reveals / unsolved) should be the puzzles humans find hard (lower win rate).

**Method:** join per-puzzle bot results (`reveals_to_solve`) to player win rates (movie puzzles with ≥8 plays), then correlate.

**Result — a null result:**

```
Pearson  r = +0.02  (p = 0.87)
Spearman ρ = +0.14  (p = 0.19)
```

No significant correlation. **Bot difficulty and human difficulty are essentially unrelated.**

### Why — and why this is the interesting part

The bot and humans measure *different kinds of hard*:

- **Bot-hard = cast *disambiguation*.** The only thing that stumps the bot is telling apart films with overlapping casts (franchises). It has perfect knowledge of every actor's full filmography.
- **Human-hard = *recognizability*.** Players struggle when they don't know the actors or the film — independent of whether the cast is unique.

These axes are nearly orthogonal:

| | Bot-easy | Bot-hard |
|---|---|---|
| **Human-easy** | standalone blockbuster | franchise installment (everyone knows *Endgame*) |
| **Human-hard** | obscure indie w/ distinctive cast | (rare) |

A franchise film is bot-hard but human-easy; an obscure film is bot-easy but human-hard. They wash out to ~zero correlation.

**A second, honest caveat:** the bot is *so* effective (98% in 2 reveals) that `reveals_to_solve` has almost no variance — ~95% of puzzles sit at "2 reveals." With little spread on the x-axis, there's little for a correlation to detect. The bot doesn't discriminate human-relevant difficulty finely because it's solving a different, easier-for-a-machine problem.

### Why the null result is useful

It explains a design decision in a *separate* difficulty-prediction model. If cast structure doesn't predict human difficulty, then predicting win rate needs **recognizability features** — popularity, vote count, cast fame — not cast-graph structure. The negative result here is the justification for that model's feature set. Reporting *why* two difficulty measures diverge is a stronger result than a forced correlation.

---

## 6. What I'd Build Next

- **Installment disambiguation beyond year:** incorporate director/crew (often differs across sequels) and franchise-position priors to crack the adjacent-sequel residual.
- **A human-difficulty model** using recognizability features (popularity, cast fame, recency), motivated directly by the null result above.
- **Product surface (post-game, à la NYT WordleBot):** show players the optimal solve path and how the candidate field narrowed — retrospective analysis that adds depth without spoiling the live puzzle.

---

## 7. Method Notes / Reproducibility

- **Data:** `movie_cast` (TMDB actor IDs + billing order), `puzzles`, `movies`, plus player `events` (`solved` / `failed`) for win rates.
- **Reveal order:** actors fed least-billed-first to match CastMe's client-side reveal.
- **Candidate space:** live TMDB `/person/{id}/movie_credits` (each actor's full filmography), cached to disk so reruns are near-instant.
- **Scripts:**
  - `castme_bot_batch.py` — Step 1 hard-intersection validation
  - `castme_bot_rank.py` — Step 2 soft-scoring + ranking
  - `bot_vs_human.py` — correlation analysis
  - SQL exports for puzzles, cast (reveal order), and player win rates
- **Success metric:** answer ranked #1 after ≥2 reveals (in the live game the bot would guess its top candidate).

---

*Built on real data from a live product with paying users — every number above comes from CastMe's actual puzzle history and player base.*
