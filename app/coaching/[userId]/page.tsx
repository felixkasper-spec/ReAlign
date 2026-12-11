import Link from "next/link";
import { notFound } from "next/navigation";
import AttachmentMedia from "@/components/AttachmentMedia";
import { requireCoach } from "@/lib/coach";
import { createAdminClient } from "@/lib/supabase/admin";
import { isFutureDate, daysUntil } from "@/lib/subscription";
import { linkify } from "@/lib/linkify";
import { COACHING_ATTACHMENT_BUCKET } from "@/lib/coaching-attachments";
import { replyToCoachingThread } from "../actions";
import DriveLinkButton from "./DriveLinkButton";
import ReplyForm from "./ReplyForm";
import ScrollToLatest from "./ScrollToLatest";
import FollowupScheduler from "./FollowupScheduler";
import CustomerPrograms, { type CustomerProgram } from "./CustomerPrograms";
import type { SelectedRow } from "../kundprogram/ClinicProgramBuilder";
import styles from "../page.module.css";

export default async function CoachingThreadPage({
  params,
}: {
  params: Promise<{ userId: string }>;
}) {
  const { userId } = await params;
  await requireCoach();
  const admin = createAdminClient();

  // Läses in med en fallback utan drive_folder_url om selecten misslyckas
  // (t.ex. en migration som inte hunnit köras på databasen än) — annars
  // skulle ETT fel på en enda extra kolumn slå ut hela sidan till en 404,
  // som om kunden inte fanns, istället för att bara sakna Drive-knappen.
  let profile: { email: string; display_name: string | null; drive_folder_url: string | null } | null = null;
  {
    const { data, error } = await admin
      .from("profiles")
      .select("email, display_name, drive_folder_url")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      console.error("CoachingThreadPage — kunde inte hämta profil (med drive_folder_url):", error);
      const fallback = await admin
        .from("profiles")
        .select("email, display_name")
        .eq("id", userId)
        .maybeSingle();
      profile = fallback.data ? { ...fallback.data, drive_folder_url: null } : null;
    } else {
      profile = data;
    }
  }

  if (!profile) {
    notFound();
  }

  // Visar tydligt om den inloggade användaren är kopplad till en fysisk
  // klinikkund (se customers-tabellen och kopplingsverktyget på kundens
  // sida) samt om den har en aktiv Premium Coaching-prenumeration — chatten
  // är öppen för alla inloggade, så det är inte längre givet vem man
  // chattar med bara utifrån att tråden finns.
  const [{ data: linkedCustomer }, { data: subscription }, { data: trialProfile }] =
    await Promise.all([
      admin.from("customers").select("phone, name, email").eq("linked_user_id", userId).maybeSingle(),
      admin
        .from("subscriptions")
        .select("plan, status")
        .eq("user_id", userId)
        .in("status", ["active", "trialing"])
        .maybeSingle(),
      admin.from("profiles").select("trial_plan, trial_ends_at").eq("id", userId).maybeSingle(),
    ]);
  const hasPremiumCoaching = subscription?.plan === "premium_coaching";
  // Samma företrädesordning som getSubscription() i lib/subscription.ts —
  // en riktig (betald) prenumeration ovan vinner alltid över trialen.
  const isFreeTrial = !subscription && isFutureDate(trialProfile?.trial_ends_at ?? null);
  const trialDaysLeft = isFreeTrial ? daysUntil(trialProfile?.trial_ends_at ?? null) : null;

  // Kundens tidigare kundprogram, redigerbara direkt här (se
  // CustomerPrograms.tsx) — matchar på telefon ELLER mejl, samma mönster
  // som min-sida/page.tsx fick rättat tidigare: en kontoenbart-kopplad kund
  // (bara mejl, inget telefonnummer sparat) ska också hitta sina program,
  // inte bara de med en fullständig customers-koppling.
  let customerPrograms: CustomerProgram[] = [];
  if (linkedCustomer?.phone || linkedCustomer?.email || profile.email) {
    const orParts: string[] = [];
    if (linkedCustomer?.phone) orParts.push(`customer_phone.eq.${linkedCustomer.phone}`);
    if (linkedCustomer?.email) orParts.push(`customer_email.eq.${linkedCustomer.email}`);
    if (profile.email && profile.email !== linkedCustomer?.email) {
      orParts.push(`customer_email.eq.${profile.email}`);
    }

    const { data: programs } = await admin
      .from("clinic_programs")
      .select("id, label, created_at")
      .or(orParts.join(","))
      .order("created_at", { ascending: false });

    customerPrograms = await Promise.all(
      (programs ?? []).map(async (program) => {
        const { data: rows } = await admin
          .from("clinic_program_exercises")
          .select("id, notes, order_index, custom_title, custom_video_url, exercises ( id, title )")
          .eq("clinic_program_id", program.id)
          .order("order_index");

        const initialSelected: SelectedRow[] = (rows ?? []).map((r) => {
          const ex = r.exercises as unknown as { id: string; title: string } | null;
          if (ex) {
            return { rowId: r.id, id: ex.id, title: ex.title, notes: r.notes ?? "" };
          }
          return {
            rowId: r.id,
            id: `custom-${r.id}`,
            title: r.custom_title ?? "Egen övning",
            notes: r.notes ?? "",
            isCustom: true,
            customVideoUrl: r.custom_video_url ?? "",
          };
        });

        return {
          id: program.id as string,
          label: program.label as string,
          createdAt: program.created_at as string,
          initialSelected,
        };
      }),
    );
  }

  const { data: programExercises } = customerPrograms.length
    ? await admin.from("exercises").select("id, slug, title, body_part").order("body_part").order("title")
    : { data: [] };

  const { data: messages } = await admin
    .from("coaching_messages")
    .select("id, sender, body, created_at, attachment_path, attachment_type")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  const messagesWithUrls = await Promise.all(
    (messages ?? []).map(async (m) => {
      if (!m.attachment_path) {
        return { ...m, attachment_url: null as string | null };
      }
      const { data } = await admin.storage
        .from(COACHING_ATTACHMENT_BUCKET)
        .createSignedUrl(m.attachment_path, 3600);
      return { ...m, attachment_url: data?.signedUrl ?? null };
    }),
  );

  await admin
    .from("coaching_messages")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("sender", "user")
    .is("read_at", null);

  const { data: activeFollowups } = await admin
    .from("coaching_followups")
    .select("id, note, remind_at")
    .eq("user_id", userId)
    .is("completed_at", null)
    .order("remind_at", { ascending: true });

  const reply = replyToCoachingThread.bind(null, userId);
  const displayName = profile.display_name || profile.email;

  return (
      <div className={`wrap ${styles.wrap}`}>
        <Link href="/coaching" className={styles.back}>
          ← Alla trådar
        </Link>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            gap: 10,
          }}
        >
          <div>
            <span className="eyebrow">
              {hasPremiumCoaching
                ? "Premium Coaching"
                : isFreeTrial
                  ? `Gratismånad — ${trialDaysLeft} dagar kvar`
                  : "Meddelande"}
            </span>
            <h1>{displayName}</h1>
            {linkedCustomer?.phone && (
              // Visas bara när kunden faktiskt har telefon/bokningshistorik
              // att visa — varje konto får numera en egen customers-rad
              // redan vid registrering (se migration 0077), så annars skulle
              // den här länken synas för alla, inte bara riktiga
              // klinikkunder, utan att tillföra något jämfört med namnet/
              // mejlet som redan visas ovan.
              <p style={{ fontSize: "0.88rem", marginTop: 4 }}>
                Kopplad kund:{" "}
                <Link href={`/coaching/kunder/${linkedCustomer.phone}`}>
                  {linkedCustomer.name || linkedCustomer.phone} →
                </Link>
              </p>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <DriveLinkButton userId={userId} initialUrl={profile.drive_folder_url} />
            <Link
              href={`/coaching/${userId}/journal`}
              className="btn btn-ghost"
              style={{ border: "1px solid var(--line)", flexShrink: 0 }}
            >
              🔒 Journal →
            </Link>
          </div>
        </div>

        <div className={styles.card}>
          <div className={styles.cardScroll}>
            {messagesWithUrls.length === 0 && (
              <p className={styles.empty}>Inga meddelanden än.</p>
            )}
            {messagesWithUrls.map((m) => (
              <div
                key={m.id}
                className={`${styles.msg} ${
                  m.sender === "coach" ? styles.msgCoach : styles.msgUser
                }`}
              >
                <span className={styles.msgMeta}>
                  {m.sender === "coach" ? "Coach" : displayName} ·{" "}
                  {new Date(m.created_at as string).toLocaleString("sv-SE")}
                </span>
                {m.attachment_url && m.attachment_type && (
                  <AttachmentMedia
                    url={m.attachment_url}
                    type={m.attachment_type}
                  />
                )}
                {m.body && <p>{linkify(m.body)}</p>}
              </div>
            ))}
            <ScrollToLatest />
          </div>

          <div className={styles.cardComposer}>
            <ReplyForm
              userId={userId}
              reply={reply}
              aiEnabled={!!process.env.ANTHROPIC_API_KEY}
            />
          </div>
        </div>

        <FollowupScheduler userId={userId} customerName={displayName} active={activeFollowups ?? []} />

        <CustomerPrograms programs={customerPrograms} exercises={programExercises ?? []} />
      </div>
  );
}
