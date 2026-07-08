import { useEffect, useMemo, useState } from "react";

const TMDB_IMG = "https://image.tmdb.org/t/p/w200";
const TMDB_IMG_LG = "https://image.tmdb.org/t/p/w500";

function plural(value, one, many = `${one}s`) {
  return `${value} ${value === 1 ? one : many}`;
}

function ordinal(n) {
  const labels = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"];
  return labels[n - 1] || `Turn ${n}`;
}

function getGuessTitle(guess) {
  return String(guess?.guess || "").trim();
}

function getSharedActors(guess) {
  return (guess?.sharedActors || [])
    .map((actor) => actor?.name || actor)
    .filter(Boolean);
}

function getMatchedGenres(guess) {
  return guess?.sharedGenres || [];
}

function getCandidatePoster(candidate, size = TMDB_IMG) {
  if (!candidate?.poster) return "";
  return String(candidate.poster).startsWith("http")
    ? candidate.poster
    : `${size}${candidate.poster}`;
}

function getRemaining(reveal) {
  return typeof reveal?.matchingAllActors === "number"
    ? reveal.matchingAllActors
    : reveal?.candidatesRemaining;
}

function getLean(top = []) {
  const candidates = top.filter(Boolean).slice(0, 5);
  if (!candidates.length) return { candidates: [], lead: null, certainty: "reading the cast" };

  const scores = candidates.map((candidate) => Math.max(0.0001, Number(candidate.score) || 0.0001));
  const total = scores.reduce((sum, score) => sum + score, 0) || 1;
  const withShare = candidates.map((candidate, index) => ({
    ...candidate,
    share: scores[index] / total,
  }));

  const gap = withShare.length > 1 ? withShare[0].share - withShare[1].share : 1;
  const certainty =
    gap > 0.42 ? "locked onto" :
    gap > 0.2 ? "leaning toward" :
    "still weighing";

  return { candidates: withShare, lead: withShare[0], certainty };
}

function rateGuess(guess, reveal, index) {
  if (guess?.correct) {
    return {
      score: 99,
      label: "Solved it",
      tone: "excellent",
      line: "You found the answer. No notes.",
    };
  }

  const sharedActors = getSharedActors(guess).length;
  const sharedGenres = getMatchedGenres(guess).length;
  const wasBotCandidate = (reveal?.top || []).some(
    (candidate) => String(candidate?.title || "").toLowerCase() === getGuessTitle(guess).toLowerCase()
  );

  if (wasBotCandidate && sharedActors >= 2) {
    return { score: 92, label: "Bot-adjacent", tone: "excellent", line: "This was right in the bot's search lane." };
  }
  if (sharedActors >= 2) {
    return { score: 84, label: "Hot cast read", tone: "strong", line: "Multiple cast overlaps made this a useful narrowing guess." };
  }
  if (sharedActors === 1 && sharedGenres > 0) {
    return { score: 74, label: "Useful signal", tone: "good", line: "You found both a cast thread and a genre thread." };
  }
  if (sharedActors === 1) {
    return { score: 66, label: "Warm", tone: "good", line: "One shared actor gave the board a real direction." };
  }
  if (sharedGenres > 0) {
    return { score: 52, label: "Same neighborhood", tone: "okay", line: "The genre helped, but the cast did not connect." };
  }
  if (index === 0) {
    return { score: 44, label: "Scout guess", tone: "cold", line: "A wide opener. Sometimes the first read is just mapmaking." };
  }
  return { score: 31, label: "Long shot", tone: "cold", line: "This did not give the bot much to work with." };
}

function nextMoveFor(guess, reveal, actorCount) {
  const sharedActors = getSharedActors(guess);
  const matchedGenres = getMatchedGenres(guess);
  const remaining = getRemaining(reveal);
  const notes = [];

  if (guess?.correct) {
    notes.push("The search is over.");
    return notes;
  }

  if (remaining === 1) notes.push("Only one candidate is left. The next guess should be the finish.");
  else if (typeof remaining === "number") notes.push(`${plural(remaining, "candidate")} still fit every actor revealed.`);

  if (sharedActors.length >= 2) notes.push(`Follow the cast pair: ${sharedActors.slice(0, 2).join(" + ")}.`);
  else if (sharedActors.length === 1) notes.push(`Keep ${sharedActors[0]} in mind and look for better co-stars.`);
  else notes.push("No cast overlap. Jump to a different branch.");

  if (guess?.yearDir === "older") notes.push("Move earlier.");
  if (guess?.yearDir === "newer") notes.push("Move later.");
  if (guess?.yearDir === "same") notes.push("The year is pinned. Focus on cast and genre.");
  if (matchedGenres.length) notes.push(`Genre thread: ${matchedGenres.slice(0, 2).join(", ")}.`);

  if (actorCount <= 3 && !sharedActors.length) notes.push("In hard mode, missing cast overlap is expensive.");
  return notes.slice(0, 4);
}

function buildPlayerRows(guesses, reveals, actorCount) {
  return guesses.map((guess, index) => {
    const reveal = reveals[Math.min(index, Math.max(reveals.length - 1, 0))] || {};
    return {
      guess,
      reveal,
      rating: rateGuess(guess, reveal, index),
      sharedActors: getSharedActors(guess),
      matchedGenres: getMatchedGenres(guess),
      nextMoves: nextMoveFor(guess, reveal, actorCount),
      lean: getLean(reveal?.top || []),
    };
  });
}

function getOverall({ rows, playerSolvedIn, botSolvedIn, playerWon }) {
  if (!rows.length) {
    return { skill: 0, instinct: 0, label: "No replay yet", note: "Make a guess first and the bot can compare paths." };
  }

  const ratedRows = rows.filter((row) => !row.guess.correct);
  const avg = ratedRows.length
    ? ratedRows.reduce((sum, row) => sum + row.rating.score, 0) / ratedRows.length
    : 99;
  const castSignals = rows.reduce((sum, row) => sum + row.sharedActors.length, 0);
  const genreSignals = rows.reduce((sum, row) => sum + row.matchedGenres.length, 0);
  const instinct = Math.min(99, Math.round(35 + castSignals * 14 + genreSignals * 5 + (playerWon ? 18 : 0)));
  const speedBonus = playerWon && Number.isFinite(playerSolvedIn) && Number.isFinite(botSolvedIn)
    ? Math.max(-12, Math.min(14, (botSolvedIn - playerSolvedIn) * 7))
    : 0;
  const skill = Math.max(1, Math.min(99, Math.round(avg + speedBonus)));

  let label = "Good read";
  if (playerWon && playerSolvedIn <= botSolvedIn) label = "Beat the bot pace";
  else if (skill >= 85) label = "Sharp solve path";
  else if (skill < 50) label = "Tough board";

  const note = playerWon
    ? `You solved in ${plural(playerSolvedIn, "guess", "guesses")}; the bot needed ${plural(botSolvedIn, "reveal")}.`
    : `You found ${plural(castSignals, "cast signal")} and ${plural(genreSignals, "genre signal")}.`;

  return { skill, instinct, label, note };
}

function ScoreDial({ value, tone = "accent", size = 96 }) {
  const clamped = Math.max(0, Math.min(99, value));
  const circumference = 2 * Math.PI * 40;
  const offset = circumference * (1 - clamped / 99);
  return (
    <div className={`botreplay-dial tone-${tone}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 96 96">
        <circle className="botreplay-dial-track" cx="48" cy="48" r="40" />
        <circle
          className="botreplay-dial-fill"
          cx="48"
          cy="48"
          r="40"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <strong>{value}</strong>
    </div>
  );
}

function GuessTrail({ rows }) {
  if (!rows.length) return null;
  return (
    <div className="botreplay-trail" aria-hidden="true">
      {rows.map((row, index) => (
        <span key={index} className={`botreplay-trail-pip tone-${row.rating.tone}`} />
      ))}
    </div>
  );
}

function CandidateShelf({ candidates, revealMeta }) {
  if (!candidates.length) return null;
  return (
    <div className="botreplay-shelf">
      {candidates.map((candidate, index) => (
        <div className={`botreplay-shelf-card ${candidate.isAnswer ? "answer" : ""}`} key={`${candidate.title}-${index}`}>
          <div className="botreplay-shelf-rank">#{index + 1}</div>
          <div
            className="botreplay-shelf-poster"
            style={{ backgroundImage: getCandidatePoster(candidate) ? `url(${getCandidatePoster(candidate)})` : undefined }}
          >
            {!getCandidatePoster(candidate) && <span>{String(candidate.title || "?").slice(0, 1)}</span>}
            {candidate.isAnswer && revealMeta?.botGuessHere && <span className="botreplay-shelf-lock">Locked in</span>}
          </div>
          <span className="botreplay-shelf-title">{candidate.title}</span>
          <div className="botreplay-shelf-bar">
            <div className="botreplay-shelf-bar-fill" style={{ width: `${Math.round(candidate.share * 100)}%` }} />
          </div>
          <span className="botreplay-shelf-pct">{Math.round(candidate.share * 100)}% bot lean</span>
        </div>
      ))}
    </div>
  );
}

export default function CastMeBotReplay({
  botPath,
  playerGuesses = [],
  playerSolvedIn,
  answerTitle,
  answerPoster,
  actorCount = 6,
  onClose,
}) {
  const [view, setView] = useState("summary");
  const [openTurn, setOpenTurn] = useState(0);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reveals = botPath?.reveals || [];
  const guesses = (playerGuesses || []).filter((guess) => getGuessTitle(guess));
  const botSolvedIn = Number(botPath?.solvedInReveals) || reveals.length || 0;
  const playerWon = guesses.some((guess) => guess.correct);
  const solvedIn = playerWon ? playerSolvedIn : null;
  const answer = answerTitle || botPath?.title || "the answer";
  const finalReveal = reveals[Math.min(botSolvedIn, reveals.length) - 1];
  const backdrop = getCandidatePoster({ poster: answerPoster }, TMDB_IMG_LG) ||
    (finalReveal ? getCandidatePoster(getLean(finalReveal.top || []).lead || {}, TMDB_IMG_LG) : "");

  const rows = useMemo(
    () => buildPlayerRows(guesses, reveals, actorCount),
    [guesses, reveals, actorCount]
  );
  const overall = useMemo(
    () => getOverall({ rows, playerSolvedIn: solvedIn, botSolvedIn, playerWon }),
    [rows, solvedIn, botSolvedIn, playerWon]
  );

  const stepsDelta = playerWon && Number.isFinite(solvedIn) ? botSolvedIn - solvedIn : null;

  if (!botPath) return null;

  return (
    <div className="botreplay-overlay" onClick={onClose}>
      <div className="botreplay-shell" onClick={(event) => event.stopPropagation()}>
        <button className="botreplay-close" type="button" onClick={onClose} aria-label="Close CastMe Bot replay">
          ×
        </button>

        <header className="botreplay-hero">
          {backdrop && (
            <div className="botreplay-hero-backdrop" style={{ backgroundImage: `url(${backdrop})` }} />
          )}
          <div className="botreplay-hero-inner">
            <div>
              <span className="botreplay-kicker">CastMe Bot Replay</span>
              <h2>{answer}</h2>
              <p>{overall.note}</p>
            </div>
            <GuessTrail rows={rows} />
          </div>
        </header>

        <nav className="botreplay-tabs" aria-label="Replay sections">
          <button className={view === "summary" ? "on" : ""} type="button" onClick={() => setView("summary")}>Ratings</button>
          <button className={view === "turns" ? "on" : ""} type="button" onClick={() => setView("turns")}>Turns</button>
          <button className={view === "compare" ? "on" : ""} type="button" onClick={() => setView("compare")}>You vs Bot</button>
        </nav>

        {view === "summary" && (
          <section className="botreplay-panel botreplay-ratings">
            <div className="botreplay-stat-grid">
              <div className="botreplay-stat-tile">
                <ScoreDial value={overall.skill} tone="accent" />
                <span className="botreplay-stat-label">Read</span>
                <p>Did your guesses move toward the answer?</p>
              </div>
              <div className="botreplay-stat-tile">
                <ScoreDial value={overall.instinct} tone="cyan" />
                <span className="botreplay-stat-label">Instinct</span>
                <p>Useful cast and genre signal you uncovered.</p>
              </div>
              <div className="botreplay-stat-tile steps">
                <div className="botreplay-steps-value">{playerWon ? solvedIn : "—"}</div>
                {stepsDelta !== null && (
                  <span className={`botreplay-steps-delta ${stepsDelta >= 0 ? "ahead" : "behind"}`}>
                    {stepsDelta > 0 ? `${stepsDelta} faster than bot` : stepsDelta < 0 ? `${Math.abs(stepsDelta)} slower than bot` : "matched the bot"}
                  </span>
                )}
                <span className="botreplay-stat-label">Steps</span>
                <p>Guesses used vs. the {plural(botSolvedIn, "reveal")} the bot needed.</p>
              </div>
            </div>

            <div className="botreplay-verdict">
              <span>{overall.label}</span>
              <p>
                I solve by cross-referencing cast overlap. You solve with memory, recognition,
                and vibes. This replay compares those two paths without pretending CastMe has
                Wordle-scale player data yet.
              </p>
            </div>

            {finalReveal?.reason && (
              <div className="botreplay-bot-quote">
                <span className="botreplay-bot-quote-label">How I got there</span>
                <p>{finalReveal.reason}</p>
              </div>
            )}

            <button className="botreplay-primary" type="button" onClick={() => setView("turns")}>
              Analyze my guesses
            </button>
          </section>
        )}

        {view === "turns" && (
          <section className="botreplay-panel botreplay-turn-list">
            {rows.length === 0 && (
              <p className="botreplay-empty">No guesses were recorded for this game.</p>
            )}
            {rows.map((row, index) => {
              const isOpen = openTurn === index;
              const remaining = getRemaining(row.reveal);
              const rank = row.reveal?.answerRank;
              return (
                <article className={`botreplay-turn tone-${row.rating.tone} ${isOpen ? "open" : ""}`} key={`${row.guess.guess}-${index}`}>
                  <button className="botreplay-turn-head" type="button" onClick={() => setOpenTurn(isOpen ? -1 : index)}>
                    <span className="botreplay-turn-number">{ordinal(index + 1)}</span>
                    <span className="botreplay-turn-title">{row.guess.guess}</span>
                    <span className="botreplay-turn-score">{row.rating.score}</span>
                  </button>

                  {isOpen && (
                    <div className="botreplay-turn-body">
                      <div className="botreplay-turn-metrics">
                        <div>
                          <span>Rating</span>
                          <strong>{row.rating.label}</strong>
                        </div>
                        <div>
                          <span>Still possible</span>
                          <strong>{typeof remaining === "number" ? remaining : "—"}</strong>
                        </div>
                        <div>
                          <span>Cast hits</span>
                          <strong>{row.sharedActors.length}/{actorCount}</strong>
                        </div>
                        {typeof rank === "number" && (
                          <div>
                            <span>Answer's rank</span>
                            <strong>#{rank}</strong>
                          </div>
                        )}
                      </div>

                      <p className="botreplay-turn-copy">{row.rating.line}</p>

                      {row.reveal?.reason && (
                        <div className="botreplay-bot-quote inline">
                          <span className="botreplay-bot-quote-label">Bot logic</span>
                          <p>{row.reveal.reason}</p>
                        </div>
                      )}

                      <CandidateShelf candidates={row.lean.candidates} revealMeta={row.reveal} />

                      <div className="botreplay-next">
                        <span>Next read</span>
                        {row.nextMoves.map((move, moveIndex) => (
                          <p key={moveIndex}>{move}</p>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        )}

        {view === "compare" && (
          <section className="botreplay-panel">
            <div className="botreplay-compare">
              <div className="botreplay-path">
                <span>Your path</span>
                <strong>{playerWon ? plural(solvedIn, "guess", "guesses") : "Unsolved"}</strong>
                <ol>
                  {guesses.map((guess, index) => {
                    const poster = guess.correct
                      ? (answerPoster || getCandidatePoster({ poster: guess.guessPoster }))
                      : getCandidatePoster({ poster: guess.guessPoster });
                    return (
                      <li className={guess.correct ? "solved" : ""} key={`${guess.guess}-${index}`}>
                        {poster ? (
                          <span className="botreplay-path-thumb" style={{ backgroundImage: `url(${poster})` }} />
                        ) : (
                          <span className="botreplay-path-index">{index + 1}</span>
                        )}
                        <span className="botreplay-path-name">{guess.guess}</span>
                        {guess.correct && <span className="botreplay-path-check">✓</span>}
                      </li>
                    );
                  })}
                </ol>
              </div>

              <div className="botreplay-path bot">
                <span>Bot path</span>
                <strong>{plural(botSolvedIn, "reveal")}</strong>
                <ol>
                  {reveals.slice(0, Math.max(botSolvedIn, 1)).map((reveal, index) => {
                    const lead = getLean(reveal?.top || []).lead;
                    const poster = getCandidatePoster(lead || {});
                    return (
                      <li className={lead?.isAnswer ? "solved" : ""} key={`${lead?.title || "reveal"}-${index}`}>
                        {poster ? (
                          <span className="botreplay-path-thumb" style={{ backgroundImage: `url(${poster})` }} />
                        ) : (
                          <span className="botreplay-path-index">{index + 1}</span>
                        )}
                        <span className="botreplay-path-name">{lead?.title || reveal?.actor || `Reveal ${index + 1}`}</span>
                        {lead?.isAnswer && <span className="botreplay-path-check">✓</span>}
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>

            <div className="botreplay-verdict compact">
              <span>
                {playerWon && solvedIn <= botSolvedIn
                  ? "You matched or beat the bot's pace."
                  : playerWon
                  ? "The bot got there faster, but your solve still landed."
                  : "The bot found a path; yours ran out of runway."}
              </span>
              <p>
                The bot gets perfect filmography memory. You get human recognition. That is why
                the comparison is interesting.
              </p>
            </div>

            <button className="botreplay-primary" type="button" onClick={onClose}>
              Done
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
