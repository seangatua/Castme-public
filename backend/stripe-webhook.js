// A subscription's Stripe customer id can be shared across several devices
// (each device that used the "restore access" flow copies the same
// stripe_customer_id onto its own anon_id row) — so subscription status
// changes must fan out to every matching row, not just one.
app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  if (!stripe) return res.status(503).send("Stripe not configured");
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers["stripe-signature"],
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("[stripe-webhook] signature verification failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        if (session.mode !== "subscription") break;
        const anonId = session.client_reference_id || session.metadata?.anon_id;
        if (!anonId) {
          console.error("[stripe-webhook] checkout.session.completed with no anon_id", session.id);
          break;
        }
        await upsertPlayerStatsFields(anonId, {
          premium: true,
          stripe_customer_id: session.customer,
          email: (session.customer_details?.email || "").toLowerCase() || null,
        });
        break;
      }
      case "customer.subscription.updated": {
        const sub = event.data.object;
        // Portal cancellations set cancel_at_period_end:true immediately but
        // status stays "active" until the period actually ends — only
        // "active"/"trialing" should count as premium here.
        const active = ["active", "trialing"].includes(sub.status);
        const anonIds = await findAllAnonIdsByStripeCustomer(sub.customer);
        for (const anonId of anonIds) {
          await upsertPlayerStatsFields(anonId, { premium: active });
        }
        break;
      }
      case "customer.subscription.deleted": {
        const sub = event.data.object;
        const anonIds = await findAllAnonIdsByStripeCustomer(sub.customer);
        for (const anonId of anonIds) {
          await upsertPlayerStatsFields(anonId, { premium: false });
        }
        break;
      }
      default:
        break;
    }
    res.json({ received: true });
  } catch (err) {
    console.error("[stripe-webhook] handler error:", err);
    res.status(500).json({ error: "Webhook handler failed" });
  }
});