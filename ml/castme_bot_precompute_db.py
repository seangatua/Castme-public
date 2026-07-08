#!/usr/bin/env python3
"""
CastMe Bot — PRODUCTION PRECOMPUTE (DB-direct)
==============================================
Reads movie puzzles straight from Supabase (cast IDs + names + answer + year),
runs the solver, and writes the reveal-by-reveal solve path into the
puzzles.bot_path jsonb column. No CSV. Run this once to backfill, and again
whenever you seed new puzzles (or call build_path from your seed script).

Env needed:
  SUPABASE_URL, SUPABASE_SERVICE_KEY  (service key, server-side only)
  TMDB_API_KEY

Usage:
  python castme_bot_precompute_db.py            # backfill all missing
  python castme_bot_precompute_db.py 210        # one game_number
  GAME_TYPE=tv python castme_bot_precompute_db.py   # TV puzzles (after movies work)
"""

import os, sys, time, math, json, requests

TMDB_KEY = os.environ["TMDB_API_KEY"]
SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_KEY"]
GAME_TYPE = os.environ.get("GAME_TYPE", "movie")  # "movie" or "tv"
BASE = "https://api.themoviedb.org/3"

# table wiring differs movie vs tv
TBL = {
    "movie": {"puzzles": "puzzles", "cast": "movie_cast", "media": "movies",
              "fk": "movie_id", "credits": "movie_credits", "title": "title"},
    "tv":    {"puzzles": "tv_puzzles", "cast": "tv_show_cast", "media": "tv_shows",
              "fk": "show_id", "credits": "tv_credits", "title": "title"},
}[GAME_TYPE]

CACHE_FILE = f"tmdb_{GAME_TYPE}_cache.json"
try:
    with open(CACHE_FILE) as f:
        raw = json.load(f)
        # outer key = actor id (int); inner keys = movie ids (must also be int)
        _cache = {int(k): {int(mk): mv for mk, mv in v.items()} for k, v in raw.items()}
except (FileNotFoundError, json.JSONDecodeError):
    _cache = {}


def sb(path, params=None, method="GET", body=None):
    """Minimal Supabase REST helper."""
    url = f"{SUPABASE_URL}/rest/v1/{path}"
    headers = {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    }
    r = requests.request(method, url, headers=headers, params=params,
                         json=body, timeout=30)
    r.raise_for_status()
    return r.json() if r.text else None


def tmdb_get(path, **p):
    p["api_key"] = TMDB_KEY
    for _ in range(4):
        r = requests.get(f"{BASE}{path}", params=p, timeout=15)
        if r.status_code == 429:
            time.sleep(1.5); continue
        r.raise_for_status(); return r.json()
    r.raise_for_status()


def actor_credits(aid):
    if aid in _cache:
        return _cache[aid]
    data = tmdb_get(f"/person/{aid}/{TBL['credits']}")
    out = {}
    for m in data.get("cast", []):
        title = m.get(TBL["title"]) or m.get("name") or "?"
        date = m.get("release_date") or m.get("first_air_date") or "0000"
        out[int(m["id"])] = {
            "title": title,
            "popularity": m.get("popularity", 0.0),
            "vote_count": m.get("vote_count", 0),
            "year": (date or "0000")[:4],
            "poster": m.get("poster_path"),
        }
    _cache[aid] = out
    time.sleep(0.2)
    return out


def _reason_for(ranked, seen, year_hint, reveal_num):
    """Plain-English explanation of why the #1 candidate leads, comparing to #2."""
    if not ranked:
        return "No candidates yet."
    top = ranked[0]
    t_title = top["info"]["title"]
    if len(ranked) == 1:
        return f"Only {t_title} fits every actor revealed so far."
    runner = ranked[1]
    r_title = runner["info"]["title"]
    gap = top["score"] - runner["score"]

    # what's driving the gap?
    if top["hits"] > runner["hits"]:
        return (f"{t_title} shares more of the revealed cast "
                f"({top['hits']} of {seen} actors) than {r_title} "
                f"({runner['hits']} of {seen}).")
    # same cast overlap -> tie broken by year or popularity
    if year_hint and top["year_score"] > runner["year_score"] + 0.02:
        ty, ry = top["info"]["year"], runner["info"]["year"]
        return (f"{t_title} and {r_title} share the same cast, but {t_title} "
                f"({ty}) is closer to the puzzle's era than {r_title} ({ry}).")
    if top["info"]["popularity"] > runner["info"]["popularity"]:
        return (f"{t_title} and {r_title} both fit, but {t_title} is the "
                f"more prominent film, so the bot leans that way.")
    if gap < 0.1:
        return (f"{t_title} barely edges out {r_title} — nearly identical "
                f"casts make this a tough call.")
    return f"{t_title} is the strongest match so far."


def build_path(actor_ids, actor_names, answer_id, year_hint=None):
    # normalize answer_id to int so it matches TMDB's integer movie ids
    try:
        answer_id = int(answer_id)
    except (TypeError, ValueError):
        answer_id = None
    pool, seen, reveals, locked_at = {}, 0, [], None
    for i, (aid, aname) in enumerate(zip(actor_ids, actor_names), start=1):
        try:
            films = actor_credits(aid)
        except Exception:
            continue
        seen += 1
        for mid, info in films.items():
            pool.setdefault(mid, {"info": info, "hits": 0})["hits"] += 1

        ranked = []
        for mid, c in pool.items():
            info = c["info"]
            cast_score = c["hits"] / seen
            year_score = 0.0
            if year_hint and str(info["year"]).isdigit():
                year_score = -abs(int(info["year"]) - year_hint) / 50.0
            score = (cast_score * 10.0
                     + math.log1p(info["popularity"]) * 0.15
                     + math.log1p(info["vote_count"]) * 0.10
                     + year_score)
            ranked.append({"mid": mid, "score": score, "info": info,
                           "hits": c["hits"], "year_score": year_score})
        ranked.sort(key=lambda x: -x["score"])

        rank = next((r for r, x in enumerate(ranked, 1) if x["mid"] == answer_id), None)

        # intersection: films that match ALL revealed actors so far (the number
        # that actually SHRINKS — the real "still possible" count).
        intersection = sum(1 for x in ranked if x["hits"] == seen)

        # ---- generate plain-English reasoning for this reveal ----
        reason = _reason_for(ranked, seen, year_hint, i)
        would_lock = (rank == 1 and i >= 2)
        if would_lock and locked_at is None:
            locked_at = i

        reveals.append({
            "reveal": i,
            "actor": aname,
            "candidatesRemaining": len(ranked),      # union (films touched)
            "matchingAllActors": intersection,        # intersection (shrinks)
            "answerRank": rank,                        # where the answer sits in the ranking
            "reason": reason,
            "top": [
                {"title": x["info"]["title"], "year": x["info"]["year"],
                 "poster": x["info"].get("poster"),
                 "score": round(x["score"], 2),
                 "isAnswer": x["mid"] == answer_id}
                for x in ranked[:8]
            ],
            "botGuessHere": would_lock and locked_at == i,
        })
        if would_lock:
            break

    return {"solvedInReveals": locked_at, "reveals": reveals}


def fetch_puzzles(only_game=None):
    """Pull puzzles needing a bot_path, with cast joined."""
    params = {
        "select": f"game_number,{TBL['fk']},bot_path,"
                  f"{TBL['media']}(tmdb_id,year,{TBL['title']})",
        "order": "game_number",
    }
    if only_game:
        params["game_number"] = f"eq.{only_game}"
    else:
        params["bot_path"] = "is.null"  # only un-computed ones
    return sb(TBL["puzzles"], params=params)


def fetch_cast(media_fk_value):
    rows = sb(TBL["cast"], params={
        "select": "tmdb_actor_id,actor_name,order_index",
        f"{TBL['fk']}": f"eq.{media_fk_value}",
        "order": "order_index.desc",  # reveal order: least-billed first
    })
    ids = [r["tmdb_actor_id"] for r in rows]
    names = [r["actor_name"] for r in rows]
    return ids, names


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None
    puzzles = fetch_puzzles(only)
    print(f"{len(puzzles)} {GAME_TYPE} puzzles to process")
    for idx, p in enumerate(puzzles, 1):
        media = p.get(TBL["media"]) or {}
        answer_id = media.get("tmdb_id")
        year = media.get("year")
        fk = p[TBL["fk"]]
        if not answer_id or not fk:
            continue
        ids, names = fetch_cast(fk)
        if not ids:
            continue
        path = build_path(ids, names, answer_id, year_hint=year)
        path["gameNumber"] = p["game_number"]
        path["title"] = media.get(TBL["title"], "?")
        # write back
        sb(TBL["puzzles"], method="PATCH",
           params={"game_number": f"eq.{p['game_number']}"},
           body={"bot_path": path})
        print(f"  [{idx}/{len(puzzles)}] #{p['game_number']} {path['title']} "
              f"-> {path['solvedInReveals']} reveals")
        with open(CACHE_FILE, "w") as f:
            json.dump(_cache, f)
    print("Done.")


if __name__ == "__main__":
    main()