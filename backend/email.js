// ---------- /api/push/send-daily (admin only) ----------
app.post("/api/push/send-daily", requireAdmin, async (req, res) => {
  try {
    const { data: subs, error } = await supabase
      .from("push_subscriptions")
      .select("*");

    if (error) throw error;

    const { title = "CastMe 🎬", body = "Today's puzzle is ready. Keep your streak alive." } = req.body || {};
    const payload = JSON.stringify({
      title,
      body,
      url: "https://castme.wtf",
    });

    const results = await Promise.allSettled(
      subs.map(sub =>
        webpush.sendNotification({
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        }, payload)
      )
    );

    // Clean up expired subscriptions
    const expired = subs.filter((_, i) =>
      results[i].status === "rejected" &&
      results[i].reason?.statusCode === 410
    );
    if (expired.length > 0) {
      await supabase.from("push_subscriptions")
        .delete()
        .in("endpoint", expired.map(s => s.endpoint));
    }

    const sent = results.filter(r => r.status === "fulfilled").length;
    res.json({ sent, total: subs.length });
  } catch (err) {
    console.error("Error sending push notifications:", err);
    res.status(500).json({ error: "Failed to send notifications" });
  }
});

app.post("/api/email/subscribe", async (req, res) => {
  try {
    const { anonId, email, timezone } = req.body || {};
    if (!anonId || !email) {
      return res.status(400).json({ error: "anonId and email required" });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ error: "Invalid email" });
    }

    const { error } = await supabase
      .from("email_subscribers")
      .upsert(
        { anon_id: anonId, email: email.toLowerCase().trim(), timezone: timezone || "UTC", active: true, unsubscribed_at: null },
        { onConflict: "email" }
      );

    if (error) {
      console.error("[email-subscribe] upsert error:", error);
      return res.status(500).json({ error: "Failed to subscribe" });
    }

    // Send a welcome confirmation
    // Fetch today's puzzle number
    const todayStr = formatInTimeZone(new Date(), timezone || "UTC", "yyyy-MM-dd");
    const { data: todayPuzzle } = await supabase
      .from("puzzles")
      .select("game_number")
      .eq("puzzle_date", todayStr)
      .maybeSingle();
    const gameNumber = todayPuzzle?.game_number ?? null;
    
    
    // ---------- /api/email/subscribe ----------
    await resend.emails.send({
      from: "CastMe <noreply@castme.wtf>",
      to: email,
      subject: "You're subscribed to CastMe 🎬",
      html: `
        <html><body style="margin:0; padding: 24px; background: #0f172a;">
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #1e293b; color: #e5e7eb; border-radius: 12px;">
          <h2 style="margin: 0 0 12px; color: #fff;">You're in! 🎬</h2>
          <p style="opacity: 0.8; line-height: 1.6; margin: 0 0 16px;">
            We'll remind you every day at 9am when a new puzzle drops so you never miss a day.
          </p>
          ${gameNumber ? `<p style="opacity: 0.8; line-height: 1.6; margin: 0 0 20px;">By the way — <strong>CastMe #${gameNumber}</strong> is live right now. Go play it!</p>` : ""}
          <a href="https://castme.wtf" style="display: inline-block; padding: 12px 24px; background: #6366f1; color: #fff; border-radius: 999px; text-decoration: none; font-weight: 700;">Play now →</a>
          <p style="margin-top: 24px; font-size: 12px; opacity: 0.4;">
            <a href="https://castme.wtf/unsubscribe?email=${encodeURIComponent(email)}" style="color: inherit;">Unsubscribe</a>
          </p>
        </div>
        </body></html>
      `,
    }); 

    console.log("[email-subscribe]", { anonId, email, timezone });
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error("[email-subscribe] unexpected error:", err);
    res.status(500).json({ error: "Unexpected error" });
  }
});

// ---------- /api/unsubscribe ----------
app.get("/unsubscribe", async (req, res) => {
  const email = (req.query.email || "").trim().toLowerCase();
  if (!email) return res.status(400).send("Missing email");

  await supabase
    .from("email_subscribers")
    .update({ active: false, unsubscribed_at: new Date().toISOString() })
    .eq("email", email);

  res.send(`
    <html><body style="font-family: sans-serif; text-align: center; padding: 48px; background: #0f172a; color: #e5e7eb;">
      <h2>Unsubscribed ✓</h2>
      <p style="opacity: 0.7;">You won't receive any more emails from CastMe.</p>
      <a href="https://castme.wtf" style="color: #6366f1;">Back to the game</a>
    </body></html>
  `);
});