// ---------- /api/bot-path ----------
app.get("/api/bot-path", async (req, res) => {
  try {
    const gameNumber = parseInt(req.query.gameNumber, 10);
    const isTV = req.query.gameType === "tv";
    const anonId = (req.query.anonId || "").trim();
    if (!gameNumber) return res.status(400).json({ error: "gameNumber required" });

    // premium gate — bot replay is strictly a paid-premium feature, unlike
    // archive it does NOT extend to the grandfathered archive_access flag.
    // DEV_UNLOCK_BOT_PATH=true lets you bypass this locally without touching player_stats
    const ent = await getEntitlements(anonId);
    if (!ent.premium && process.env.DEV_UNLOCK_BOT_PATH !== "true") {
      return res.status(403).json({ locked: true, reason: "premium_bot" });
    }

    const table = isTV ? "tv_puzzles" : "puzzles";
    const { data, error } = await supabase
      .from(table)
      .select("bot_path")
      .eq("game_number", gameNumber)
      .maybeSingle();

    if (error || !data?.bot_path) {
      return res.status(404).json({ error: "No bot path for this puzzle" });
    }
    res.json({ botPath: data.bot_path });
  } catch (err) {
    console.error("[bot-path] error:", err);
    res.status(500).json({ error: "Unexpected error" });
  }
});

// ---------- /api/puzzle ----------
app.get("/api/puzzle", async (req, res) => {
  try {
    const dayParam = req.query.day || "today";
    const tzRaw = (req.query.tz || "").trim();
    const resolvedTz = tzRaw || "UTC";

    let targetDate;
    if (dayParam === "yesterday") {
      const baseDateStr = tzRaw ? zonedTodayYYYYMMDD(resolvedTz) : formatInTimeZone(new Date(), "UTC", "yyyy-MM-dd");
      targetDate = addZonedDays(baseDateStr, resolvedTz, -1);
    } else if (dayParam === "today") {
      targetDate = tzRaw ? zonedTodayYYYYMMDD(resolvedTz) : formatInTimeZone(new Date(), "UTC", "yyyy-MM-dd");
    } else {
      // Treat as a literal YYYY-MM-DD date string from archive
      targetDate = dayParam.slice(0, 10);
    }    

    const { data: puzzleData, error: puzzleError } = await supabase
      .from("puzzles")
      .select(
        `
        id,
        game_number,
        puzzle_date,
        movie_id,
        movies (
          id,
          title,
          year,
          poster_url
        )
      `
      )
      .eq("puzzle_date", targetDate)
      .limit(1)
      .single();

    if (puzzleError) {
      console.error("Supabase puzzle error:", puzzleError);
      return res.status(500).json({ error: "Failed to load puzzle" });
    }

    if (!puzzleData) {
      console.warn("[puzzle-request] no puzzle found for date", { targetDate, resolvedTz });
      return res
        .status(404)
        .json({ error: `Puzzle not found for date ${targetDate}`, resolvedTz, targetDate });
    }

    const isArchive = dayParam !== "today";


    // ---- ARCHIVE GATE: non-recent archive requires entitlement ----
    if (isArchive && !isWithinFreeWindow(puzzleData.puzzle_date, 3)) {
      const anonId = (req.query.anonId || "").trim();
      const ent = await getEntitlements(anonId);
      if (!ent.hasArchive) {
        return res.status(403).json({
          locked: true,
          reason: "premium_archive",
          message: "This archive puzzle is part of CastMe Premium.",
        });
      }
    }
    
    console.log(`[puzzle-request]${isArchive ? "[ARCHIVE]" : ""}[movie]`, {
      gameType: "movie",
      day: dayParam,
      tzRaw,
      resolvedTz,
      nowUtc: new Date().toISOString(),
      targetDate,
      gameNumber: puzzleData.game_number,
    });

    const { data: castData, error: castError } = await supabase
      .from("movie_cast")
      .select(
        `
        actor_name,
        character_name,
        order_index,
        profile_url
      `
      )
      .eq("movie_id", puzzleData.movie_id)
      .order("order_index", { ascending: true });

    if (castError) {
      console.error("Supabase cast error:", castError);
      return res.status(500).json({ error: "Failed to load cast" });
    }

    const actors = (castData || []).map((c) => ({
      name: c.actor_name,
      characterName: c.character_name,
      orderIndex: c.order_index,
      profileUrl: c.profile_url,
    }));

    res.json({
      gameNumber: puzzleData.game_number,
      date: puzzleData.puzzle_date,
      targetDate,
      resolvedTz,
      movie: {
        id: puzzleData.movies.id,
        title: puzzleData.movies.title,
        year: puzzleData.movies.year,
        posterUrl: puzzleData.movies.poster_url,
      },
      actors,
    });
  } catch (err) {
    console.error("Error in /api/puzzle:", err);
    res.status(500).json({ error: "Failed to load puzzle" });
  }
});