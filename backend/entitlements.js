// ---------- entitlements ----------

async function getEntitlements(anonId) {
  if (!anonId) return { hasArchive: false, hasHardMode: false, premium: false };
  const { data, error } = await supabase
    .from("player_stats")
    .select("premium, archive_access, hard_mode_access")
    .eq("anon_id", anonId)
    .maybeSingle();
  if (error || !data) return { hasArchive: false, hasHardMode: false, premium: false };
  const premium = !!data.premium;
  return {
    premium,
    // archive_access is the live grandfather flag (everyone who played pre-launch has it);
    // premium is dormant until Stripe flips it
    hasArchive: premium || !!data.archive_access,
    hasHardMode: premium || !!data.hard_mode_access,
  };
}