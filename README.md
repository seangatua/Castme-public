# CastMe 🎬

**A live, daily cast-guessing game — guess the movie or TV show from its cast.**
Solo-designed, built, deployed, and monetized end to end.

🔗 **Live:** [castme.wtf](https://castme.wtf)

---

## Overview

CastMe is a Wordle-style daily puzzle game: each day, players are shown the cast of a movie or TV show — revealed one actor at a time, least-famous first — and try to identify the title in as few reveals as possible. It runs a free daily puzzle for everyone, with a premium tier that unlocks the full historical archive, a post-game "CastMe Bot" analysis, hard mode, and deeper stats.

This repository is a **public showcase** of the project's architecture and selected engineering work. The production application is private; this repo documents the system design, the machine-learning components, and the full-stack scope, with curated code excerpts.

---

## Table of Contents

- [What it does](#what-it-does)
- [Tech stack](#tech-stack)
- [System architecture](#system-architecture)
- [The CastMe Bot (ML)](#the-castme-bot-ml)
- [Difficulty modeling (ML)](#difficulty-modeling-ml)
- [Full-stack scope](#full-stack-scope)
- [Data & analytics](#data--analytics)
- [Monetization](#monetization)
- [Selected engineering challenges](#selected-engineering-challenges)

---

## What it does

- **Daily puzzle** — a new movie *and* a new TV puzzle every day, delivered timezone-aware.
- **Reveal mechanic** — cast members are shown one at a time in reverse billing order (least-billed first), so the puzzle starts hard and eases as more recognizable faces appear.
- **Full archive** — every past puzzle, gated behind a premium tier (recent days free).
- **Connections** — a fourth daily mode (NYT Connections-style): sort a cast of actors into four hidden groupings, with mistakes tracked and its own archive.
- **CastMe Bot** — a post-game breakdown, in the spirit of the NYT's WordleBot, that shows how an automated solver would have cracked the puzzle and grades the player's guesses against it.
- **Hard mode, streak tracking, share cards, push notifications, and a full analytics layer.**

---

## Tech stack

| Layer | Technology |
|---|---|
| **Frontend** | React (Vite), deployed on Vercel |
| **Backend** | Node.js / Express, deployed on Render |
| **Database** | PostgreSQL via Supabase |
| **Data source** | TMDB API (cast, filmographies, metadata) |
| **ML / data** | Python (NumPy, requests) — offline solver + difficulty models |
| **Payments** | Stripe (subscriptions) |
| **Email** | Resend (transactional + reminders) |

---

## System architecture

```
┌─────────────┐        ┌──────────────────┐        ┌─────────────┐
│   React     │ HTTPS  │  Express API     │  SQL   │  Supabase   │
│  (Vercel)   │ ─────► │   (Render)       │ ─────► │  Postgres   │
│             │ ◄───── │                  │ ◄───── │             │
└─────────────┘        └──────────────────┘        └─────────────┘
                              │                          ▲
                              │ enrich                   │ precompute
                              ▼                          │
                       ┌─────────────┐          ┌────────────────┐
                       │  TMDB API   │          │  Python ML     │
                       │ (cast data) │          │  (solver bot,  │
                       └─────────────┘          │  difficulty)   │
                                                └────────────────┘
```

The web app is a React SPA talking to an Express API, backed by Postgres. Puzzle content is enriched from TMDB. A separate **offline Python layer** runs the ML solver and difficulty models, writing precomputed results (e.g. the bot's solve path) back into the database so they can be served instantly at runtime with no live third-party calls.

**Identity** is anonymous-first: each player is a client-generated `anon_id`, which keys a `player_stats` row holding entitlements and progress. This kept onboarding frictionless (no signup to play) while still supporting durable stats and premium access.

---

## The CastMe Bot (ML)

The headline ML component. The bot answers: *given the cast revealed so far, which title is this?* — and does it the way a machine can that a human can't: by cross-referencing complete filmographies.

### Approach

The problem is framed as **information retrieval + ranking**, not classification:

1. For each revealed actor, pull their full filmography from TMDB.
2. Maintain a candidate pool of every film/show those actors appear in, scoring each by how much of the revealed cast it shares.
3. Rank candidates with a weighted score combining **cast overlap** (dominant term), **popularity**, **vote count**, and **release-year proximity** to disambiguate.
4. "Lock in" a guess once the true answer is ranked #1 with enough confidence.

### Results

- **~98% of puzzles solved with the answer ranked #1**, in an average of **~2 reveals**.
- Residual failures were almost entirely **same-franchise adjacent installments** (e.g. sequels sharing a near-identical cast) — genuinely ambiguous cases that are hard for humans too.
- Year proximity was the decisive tie-breaker for franchise disambiguation.

### A notable finding: bot difficulty ≠ human difficulty

I ran a correlation study between the bot's per-puzzle difficulty and *actual human win rates*. The result was a **null result (r ≈ 0.02, not significant)** — the two are essentially uncorrelated. The bot struggles with *cast disambiguation* (franchises); humans struggle with *recognizability* (do you know these faces?). These are orthogonal axes.

This is a genuinely useful negative result: it means a human-difficulty predictor should be built on **recognizability features, not cast-structure features** — which directly informed the difficulty model below. It also reframed the bot as a *feature*, not a flex: the post-game replay is compelling precisely because the bot solves a fundamentally different way than a person does.

### Production integration

The solver runs **offline** and writes each puzzle's full reveal-by-reveal solve path (candidates, scores, plain-English reasoning) into a `bot_path` JSONB column. At game-end, the frontend fetches this precomputed path and renders an interactive, WordleBot-style breakdown — no live TMDB calls, instant load. The breakdown also grades the *player's* guesses (warm/cold by cast overlap with the answer) using data already captured during play.

---

## Difficulty modeling (ML)

A separate model predicts **actual human win rate** for a puzzle from TMDB features — used to balance the daily schedule (avoid stacking several hard puzzles in a row).

- Predicts real observed win rates (not a circular hand-crafted "difficulty score").
- Features: log popularity, log vote count, cast popularity, movie age, vote average, genre count.
- Honest model comparison with k-fold cross-validation and sample-size weighting — at small N, a regularized linear model (Ridge) outperformed a random forest, which is the mature/expected result and is reported as such rather than reaching for the fancier model.
- Feeds a live in-app tool that predicts difficulty for *upcoming* scheduled puzzles from current data.

---

## Full-stack scope

A non-exhaustive tour of what "solo, end to end" covered:

**Frontend**
- Full game UI, reveal animation, guess input with fuzzy title matching
- Interactive post-game bot replay (tabbed, tap-to-expand, animated)
- Archive browser with date navigation and a paywall flow
- Analytics dashboard, share-card generation, hard mode, streak overlays

**Backend**
- REST API for puzzles (movie + TV), stats, entitlements, archive gating
- Server-side entitlement checks (premium / archive access / free-window logic)
- Stripe checkout + webhook handling for subscription lifecycle
- Transactional email (premium confirmations) separated from reminder flows
- OG share-image generation, timezone-aware push notifications

**Data / infra**
- Postgres schema design (puzzles, cast, player_stats, archive plays, events)
- SQL functions (e.g. puzzle-swapping that correctly migrates precomputed bot paths)
- Bulk import pipelines, analytics queries (DAU by game type, retention, win-rate RPCs)
- TMDB integration with disk-cached filmography lookups

**ML / Python**
- The solver bot, its validation/ranking pipeline, and the bot-vs-human study
- The difficulty model and training-data export

---

## Data & analytics

CastMe logs gameplay events and computes its own product analytics: daily active users split by game type, retention curves, per-puzzle win rates, guess distributions, and archive engagement. These queries drove real product decisions — for example, discovering that **~10% of players are TV-only** (they arrive through the TV game and never play movies), which established TV as an acquisition channel and shaped what gets gated behind premium vs. kept free.

---

## Monetization

- **Free:** the daily puzzle (movie + TV) and a recent-days archive window.
- **Premium (subscription):** full movie + TV archive, the CastMe Bot breakdown, hard mode, and complete stats history.
- Server-side entitlement enforcement with a clean grandfathering system for early users, built on Stripe subscriptions.

---

## Selected engineering challenges

A few problems worth calling out, because the interesting part of solo full-stack work is the debugging and design judgment, not just the feature list:

- **Precompute vs. live compute.** The bot can't run at request time (per-actor TMDB calls are slow and rate-limited). Solving this meant designing an offline pipeline that precomputes and stores solve paths as JSONB, so the runtime is a single indexed read.

- **Data-integrity under puzzle swaps.** Rescheduling puzzles originally moved only the movie reference, leaving a *stale* precomputed bot path attached to the wrong title. Fixed by rewriting the swap as a SQL function that migrates the bot path with its puzzle and re-stamps its internal identifiers — plus a diagnostic to detect and heal any existing mismatches.

- **Type coercion across system boundaries.** A subtle bug where Postgres returned IDs as strings and TMDB returned them as integers caused the solver to never recognize the correct answer despite ranking it #1 — a reminder that ID equality across a REST/JSON boundary needs explicit normalization.

- **Entitlement correctness.** Auditing and correcting an over-granted access flag (a column default + trigger silently granting archive access to hundreds of users), then rebuilding the grant logic around actual usage.

---

## Notes

This is a curated public showcase; the production source is private. Secrets, keys, and proprietary game logic are intentionally excluded. Happy to walk through any part of the system in more depth.

*Built solo — design, frontend, backend, database, ML, infra, and go-to-market.*
