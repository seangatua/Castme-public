// DifficultyPredictor.jsx
import { useEffect, useMemo, useState } from "react";

const ADMIN_API_BASE = "https://casted.onrender.com";
const TODAY = new Date().toISOString().slice(0, 10);

function getDifficultyScore(winRate, avgAttempts, firstGuessRate) {
  // 0 = easiest, 100 = hardest
  const wrScore = (1 - winRate) * 45;
  const attScore = avgAttempts != null ? (avgAttempts / 6) * 35 : 17.5;
  const fgScore = (1 - firstGuessRate) * 20;
  return wrScore + attScore + fgScore;
}

function getTag(score) {
  if (score < 35) return { label: "Easy", color: "#22c55e", bg: "rgba(34,197,94,0.12)" };
  if (score < 58) return { label: "Medium", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" };
  return { label: "Hard", color: "#ef4444", bg: "rgba(239,68,68,0.12)" };
}

function predictFromPopularity(pop, model) {
  if (pop == null) return null;
  // Linear model: score = intercept + slope * log(pop)
  return Math.max(0, Math.min(100, model.intercept + model.slope * Math.log(pop + 1)));
}

export default function DifficultyPredictor({ adminKey }) {
  const [showFuture, setShowFuture] = useState(14);
  const [gameType, setGameType] = useState("movie");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState("");

  useEffect(() => {
    if (!adminKey) return;
    setLoading(true);
    setFetchError("");
    fetch(`${ADMIN_API_BASE}/api/admin/difficulty-data`, {
      headers: { "x-admin-key": adminKey },
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Failed (${r.status})`))))
      .then((d) => setRows(d.rows || []))
      .catch((err) => setFetchError(err.message || "Failed to load difficulty data"))
      .finally(() => setLoading(false));
  }, [adminKey]);

  const allPuzzles = useMemo(
    () => rows.filter((r) => r.game_type === gameType),
    [rows, gameType]
  );

  const { historicalScored, model, avgDifficulty } = useMemo(() => {
    // Score every puzzle we have enough real player data for
    const scored = allPuzzles
      .filter((g) => g.total_players >= 8) // ignore tiny samples
      .map((g) => {
        const winRate = g.wins / g.total_players;
        const firstGuessRate = g.first_guess_wins / g.total_players;
        const score = getDifficultyScore(winRate, g.avg_attempts_on_wins, firstGuessRate);
        return { ...g, winRate, firstGuessRate, score };
      });

    // Build linear regression: score ~ log(popularity+1), for puzzles with popularity data
    const withPop = scored.filter((g) => g.popularity_score != null);
    const n = withPop.length;
    let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
    for (const g of withPop) {
      const x = Math.log(g.popularity_score + 1);
      sumX += x; sumY += g.score; sumXY += x * g.score; sumXX += x * x;
    }
    const slope = n > 1 ? (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX) : -5;
    const intercept = n > 1 ? (sumY - slope * sumX) / n : 60;

    const avg = scored.length ? scored.reduce((s, g) => s + g.score, 0) / scored.length : 0;

    return { historicalScored: scored, model: { slope, intercept }, avgDifficulty: avg };
  }, [allPuzzles]);

  const puzzleRows = useMemo(() => {
    const historicalMap = {};
    historicalScored.forEach((g) => { historicalMap[g.game_number] = g; });

    return allPuzzles.map((p) => {
      const hist = historicalMap[p.game_number];
      const isPast = p.puzzle_date < TODAY;
      const isToday = p.puzzle_date === TODAY;
      const isFuture = p.puzzle_date > TODAY;

      if (hist) {
        // Real data
        const tag = getTag(hist.score);
        return {
          ...p, isPast, isToday, isFuture,
          score: hist.score,
          tag,
          winRate: hist.winRate,
          players: hist.total_players,
          source: "actual",
          avgAttempts: hist.avg_attempts_on_wins,
          firstGuessRate: hist.firstGuessRate,
        };
      }

      // Predicted
      const predicted = predictFromPopularity(p.popularity_score, model);
      const tag = predicted != null ? getTag(predicted) : { label: "?", color: "#6b7280", bg: "transparent" };
      return {
        ...p, isPast, isToday, isFuture,
        score: predicted,
        tag,
        winRate: null,
        players: p.total_players || null,
        source: "predicted",
      };
    }).sort((a, b) => a.game_number - b.game_number);
  }, [allPuzzles, historicalScored, model]);

  const todayRow = puzzleRows.find((p) => p.isToday);
  const upcomingRows = puzzleRows.filter((p) => p.isFuture).slice(0, showFuture);
  const recentRows = puzzleRows.filter((p) => p.isPast).slice(-14).reverse();

  const s = {
    card: { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 12, padding: "12px 16px", marginBottom: 12 },
    tag: (t) => ({ display: "inline-block", padding: "2px 10px", borderRadius: 999, fontSize: "0.72rem", fontWeight: 700, background: t.bg, color: t.color, border: `1px solid ${t.color}33` }),
    source: { fontSize: "0.68rem", opacity: 0.4, marginLeft: 6 },
    row: { display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.05)", fontSize: "0.82rem" },
    num: { color: "#6b7280", width: 36, flexShrink: 0 },
    title: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    stat: { opacity: 0.55, fontSize: "0.75rem", width: 54, textAlign: "right", flexShrink: 0 },
  };

  const modelAccuracy = (() => {
    const withPop = historicalScored.filter((g) => g.popularity_score != null);
    if (!withPop.length) return null;
    const correct = withPop.filter((g) => {
      const predicted = predictFromPopularity(g.popularity_score, model);
      return getTag(predicted).label === getTag(g.score).label;
    }).length;
    return Math.round((correct / withPop.length) * 100);
  })();

  if (loading) return <p style={{ color: "#6b7280", fontSize: "0.85rem" }}>Loading difficulty data…</p>;
  if (fetchError) return <p style={{ color: "#ef4444", fontSize: "0.85rem" }}>{fetchError}</p>;

  return (
    <div>
      <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
        {["movie", "tv"].map((t) => (
          <button key={t} onClick={() => setGameType(t)}
            style={{ padding: "4px 14px", borderRadius: 999, border: "1px solid #374151", background: gameType === t ? "#4f46e5" : "transparent", color: gameType === t ? "#fff" : "#9ca3af", fontSize: "0.78rem", fontWeight: 600, cursor: "pointer", textTransform: "capitalize" }}>
            {t === "tv" ? "TV Shows" : "Movies"}
          </button>
        ))}
      </div>

      {/* Model stats */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <div style={s.card}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, marginBottom: 4 }}>Avg difficulty (historical)</div>
          <div style={{ fontSize: "1.1rem", fontWeight: 700 }}>{avgDifficulty.toFixed(1)}<span style={{ fontSize: "0.72rem", opacity: 0.4 }}>/100</span></div>
        </div>
        <div style={s.card}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, marginBottom: 4 }}>Model tag accuracy</div>
          <div style={{ fontSize: "1.1rem", fontWeight: 700 }}>{modelAccuracy ?? "—"}<span style={{ fontSize: "0.72rem", opacity: 0.4 }}>%</span></div>
        </div>
        <div style={s.card}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, marginBottom: 4 }}>Popularity → difficulty slope</div>
          <div style={{ fontSize: "1.1rem", fontWeight: 700 }}>{model.slope.toFixed(1)}<span style={{ fontSize: "0.72rem", opacity: 0.4 }}> (neg = harder when low pop)</span></div>
        </div>
        <div style={s.card}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, marginBottom: 4 }}>Puzzles with real data</div>
          <div style={{ fontSize: "1.1rem", fontWeight: 700 }}>{historicalScored.length}<span style={{ fontSize: "0.72rem", opacity: 0.4 }}> / {allPuzzles.length}</span></div>
        </div>
      </div>

      {/* Today */}
      {todayRow && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Today — #{todayRow.game_number}</div>
          <div style={{ ...s.card, border: `1px solid ${todayRow.tag.color}55`, padding: "16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
              <span style={{ fontSize: "1rem", fontWeight: 700 }}>{todayRow.title} ({todayRow.year})</span>
              <span style={s.tag(todayRow.tag)}>{todayRow.tag.label}</span>
              <span style={s.source}>{todayRow.source === "actual" ? `${todayRow.players} players` : "predicted"}</span>
            </div>
            <div style={{ display: "flex", gap: 20, fontSize: "0.8rem", opacity: 0.65, flexWrap: "wrap" }}>
              {todayRow.winRate != null && <span>Win rate: <strong style={{ color: "#e5e7eb" }}>{(todayRow.winRate * 100).toFixed(0)}%</strong></span>}
              {todayRow.avgAttempts != null && <span>Avg guesses: <strong style={{ color: "#e5e7eb" }}>{Number(todayRow.avgAttempts).toFixed(1)}</strong></span>}
              {todayRow.score != null && <span>Score: <strong style={{ color: todayRow.tag.color }}>{todayRow.score.toFixed(0)}/100</strong></span>}
              {todayRow.popularity_score != null && <span>Popularity: <strong style={{ color: "#e5e7eb" }}>{Number(todayRow.popularity_score).toFixed(1)}</strong></span>}
            </div>
          </div>
        </div>
      )}

      {/* Upcoming */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div style={{ fontSize: "0.72rem", opacity: 0.5, textTransform: "uppercase", letterSpacing: "0.06em" }}>Upcoming — predicted</div>
          <div style={{ display: "flex", gap: 6 }}>
            {[7, 14, 30].map(n => (
              <button key={n} onClick={() => setShowFuture(n)}
                style={{ padding: "2px 10px", borderRadius: 999, border: "1px solid #374151", background: showFuture === n ? "#4f46e5" : "transparent", color: showFuture === n ? "#fff" : "#9ca3af", fontSize: "0.72rem", cursor: "pointer" }}>
                {n}d
              </button>
            ))}
          </div>
        </div>
        {upcomingRows.length === 0 && <p style={{ color: "#6b7280", fontSize: "0.8rem" }}>No upcoming puzzles found.</p>}
        {upcomingRows.map(p => (
          <div key={p.game_number} style={s.row}>
            <span style={s.num}>#{p.game_number}</span>
            <span style={s.title}>{p.title} <span style={{ opacity: 0.4 }}>({p.year})</span></span>
            <span style={{ ...s.stat, opacity: 1 }}>
              <span style={s.tag(p.tag)}>{p.tag.label}</span>
            </span>
            <span style={s.stat}>{p.score != null ? p.score.toFixed(0) : "—"}</span>
            <span style={s.stat}>{p.popularity_score != null ? Number(p.popularity_score).toFixed(1) : "—"}</span>
          </div>
        ))}
      </div>

      {/* Recent */}
      <div>
        <div style={{ fontSize: "0.72rem", opacity: 0.5, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Recent — actual results</div>
        <div style={{ ...s.row, opacity: 0.4, fontSize: "0.7rem" }}>
          <span style={s.num}>#</span>
          <span style={s.title}>Title</span>
          <span style={s.stat}>Tag</span>
          <span style={s.stat}>Score</span>
          <span style={s.stat}>Win %</span>
        </div>
        {recentRows.length === 0 && <p style={{ color: "#6b7280", fontSize: "0.8rem" }}>No recent puzzles with enough plays yet.</p>}
        {recentRows.map(p => (
          <div key={p.game_number} style={s.row}>
            <span style={s.num}>#{p.game_number}</span>
            <span style={s.title}>{p.title}</span>
            <span style={{ ...s.stat, opacity: 1 }}>
              <span style={s.tag(p.tag)}>{p.tag.label}</span>
            </span>
            <span style={s.stat}>{p.score != null ? p.score.toFixed(0) : "—"}</span>
            <span style={s.stat}>{p.winRate != null ? `${(p.winRate * 100).toFixed(0)}%` : "—"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
