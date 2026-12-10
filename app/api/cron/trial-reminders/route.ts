import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/brevo";
import { getBaseUrl } from "@/lib/base-url";
import { TRIAL_REMINDER_STAGES, buildTrialReminderEmail } from "@/lib/trial-emails";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const supabase = createAdminClient();
  const baseUrl = await getBaseUrl();
  const now = Date.now();

  const [
    { data: profiles, error: profilesError },
    { data: sessions, error: sessionsError },
    { data: paidSubs, error: subsError },
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, display_name, trial_started_at, trial_ends_at, trial_reminder_count")
      .not("trial_ends_at", "is", null)
      .lt("trial_reminder_count", TRIAL_REMINDER_STAGES.length),
    supabase.from("logged_sessions").select("user_id, completed_at").not("completed_at", "is", null),
    // Konverterade till riktig betalande kund — de ska aldrig få fler
    // "din gratismånad tar snart slut"-mejl, även om trial_ends_at av någon
    // anledning fortfarande står kvar i framtiden.
    supabase.from("subscriptions").select("user_id"),
  ]);

  if (profilesError || sessionsError || subsError) {
    console.error(
      "Trial reminder cron query failed",
      profilesError ?? sessionsError ?? subsError,
    );
    return Response.json(
      { error: (profilesError ?? sessionsError ?? subsError)?.message },
      { status: 500 },
    );
  }

  const paidUserIds = new Set((paidSubs ?? []).map((s) => s.user_id));
  const activatedUserIds = new Set((sessions ?? []).map((s) => s.user_id));

  let sent = 0;
  let skippedToNextStage = 0;
  const errors: { userId: string; message: string }[] = [];

  for (const profile of profiles ?? []) {
    if (paidUserIds.has(profile.id)) continue;
    if (!profile.trial_started_at || !profile.trial_ends_at || !profile.email) continue;

    const stageIndex = profile.trial_reminder_count ?? 0;
    if (stageIndex >= TRIAL_REMINDER_STAGES.length) continue;

    const stage = TRIAL_REMINDER_STAGES[stageIndex];
    const daysSinceStart = (now - new Date(profile.trial_started_at).getTime()) / DAY_MS;
    if (daysSinceStart < stage.afterDays) continue;

    // Aktiveringsknuffen (steg 0) ska bara gå ut om personen fortfarande
    // inte loggat ett enda pass — redan aktiverad innebär att steget hoppas
    // över helt (räknas ändå som "klarat", annars skulle kedjan fastna här).
    if (stage.requiresNotActivated && activatedUserIds.has(profile.id)) {
      await supabase
        .from("profiles")
        .update({ trial_reminder_count: stageIndex + 1 })
        .eq("id", profile.id);
      skippedToNextStage++;
      continue;
    }

    const name = profile.display_name?.trim() || "";
    const daysLeft = Math.max(
      0,
      Math.ceil((new Date(profile.trial_ends_at).getTime() - now) / DAY_MS),
    );
    const { subject, html, text } = buildTrialReminderEmail(stageIndex, {
      name,
      daysLeft,
      baseUrl,
    });

    try {
      await sendEmail({
        to: [{ email: profile.email, ...(name ? { name } : {}) }],
        subject,
        replyTo: { email: "kontakt@realignmetoden.se", name: "ReAlign Metoden" },
        html,
        text,
      });
      await supabase
        .from("profiles")
        .update({ trial_reminder_count: stageIndex + 1 })
        .eq("id", profile.id);
      sent++;
    } catch (e) {
      console.error("Failed to send trial reminder email", profile.id, e);
      errors.push({ userId: profile.id, message: (e as Error).message });
    }
  }

  return Response.json({ sent, skippedToNextStage, errors });
}
