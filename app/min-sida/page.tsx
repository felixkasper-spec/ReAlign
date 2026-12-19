import Link from "next/link";
import { redirect } from "next/navigation";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import BackToTop from "@/components/BackToTop";
import LoginAnalytics from "@/components/LoginAnalytics";
import SubmitButton from "@/components/SubmitButton";
import DatePicker from "@/components/DatePicker";
import TimePicker from "@/components/TimePicker";
import ShareButton from "./ShareButton";
import IntakeSuccessModal from "./IntakeSuccessModal";
import Sidebar from "./Sidebar";
import MobileTabs from "./MobileTabs";
import WeeklyTrendChart from "@/components/WeeklyTrendChart";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isClinicStaffEmail } from "@/lib/coach";
import { stripe } from "@/lib/stripe";
import { getSubscription, daysUntil, hasCoachingChatAccess } from "@/lib/subscription";
import { getProgressionStats, streakMilestone } from "@/lib/progression";
import { getBaseUrl } from "@/lib/base-url";
import { createCheckoutSession, openBillingPortal, updateMarketingEmails } from "./actions";
import {
  scheduleSession,
  logSessionNow,
  markSessionDone,
  deleteSession,
} from "./schedule-actions";
import { pageMetadata } from "@/lib/page-metadata";
import styles from "./page.module.css";

export const metadata = pageMetadata({
  title: "Min sida — ReAlign Metoden",
  description: "Dina program, favoriter, schema och din progression, samlat på ett ställe.",
  image: "/og/default.png",
  path: "/min-sida",
});

const categoryLabels: Record<string, string> = {
  helkropp: "Helkropp",
  hofter: "Höft & ländrygg",
  "axlar-nacke-skulderblad": "Axlar/nacke/skulderblad",
  gym: "Postural Gymträning",
  bal: "Postural Bålträning",
  kontorsvardag: "Kontorsvardag",
};

const weekdayLabels = ["MÅN", "TIS", "ONS", "TOR", "FRE", "LÖR", "SÖN"];

function getMonday(d: Date) {
  const date = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const day = date.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setUTCDate(date.getUTCDate() + diff);
  return date;
}

function formatScheduled(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const isToday = date.toDateString() === today.toDateString();
  const time = date.toLocaleTimeString("sv-SE", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (isToday) return `Idag ${time}`;
  return (
    date.toLocaleDateString("sv-SE", { day: "numeric", month: "short" }) +
    ` ${time}`
  );
}

function checkoutMessage(checkout: string | undefined, active: boolean) {
  switch (checkout) {
    case "success":
      // Stripe bekräftar att betalningen gick igenom, men vår egen
      // webhook kan ta några sekunder på sig att skriva klart i
      // databasen — påstå därför inte "aktiv" förrän vi verkligen ser
      // det i subscription.active.
      return active
        ? "Klart! Din prenumeration är aktiv."
        : "Betalningen gick igenom — det kan ta någon minut innan kontot uppdateras här.";
    case "cancel":
      return "Betalningen avbröts — inget drogs från ditt kort.";
    case "error":
      return "Något gick fel vid betalningen. Försök gärna igen.";
    case "not_configured":
      return "Betalning är inte konfigurerat än — hör av dig till oss.";
    default:
      return null;
  }
}

export default async function MinSidaPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string; login?: string; intake?: string }>;
}) {
  const { checkout, login, intake } = await searchParams;
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    return (
      <>
        <Header />
        <div className="wrap">
          <section className={styles.hero}>
            <span className="eyebrow">Min sida</span>
            <h1>Supabase är inte anslutet än</h1>
            <p>
              Lägg till <code>NEXT_PUBLIC_SUPABASE_URL</code> och{" "}
              <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> i <code>.env.local</code>{" "}
              (se <code>.env.example</code>) för att aktivera konton.
            </p>
          </section>
          <Footer />
        </div>
      </>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const monday = getMonday(new Date());
  const weekEnd = new Date(monday);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const todayKey = new Date().toISOString().slice(0, 10);

  const [
    { data: profile },
    { data: favorites },
    subscription,
    { data: programs },
    { data: customPrograms },
    { data: upcoming },
    { data: recent },
    { data: weekSessions },
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("display_name, marketing_emails")
      .eq("id", user.id)
      .single(),
    supabase
      .from("favorites")
      .select("exercise_id, exercises ( id, slug, title, body_part )")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    getSubscription(),
    supabase.from("programs").select("id, title").order("title"),
    supabase
      .from("custom_programs")
      .select("id, title")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("logged_sessions")
      .select("id, title, scheduled_for")
      .eq("user_id", user.id)
      .is("completed_at", null)
      .not("scheduled_for", "is", null)
      .order("scheduled_for", { ascending: true }),
    supabase
      .from("logged_sessions")
      .select("id, title, completed_at")
      .eq("user_id", user.id)
      .not("completed_at", "is", null)
      .order("completed_at", { ascending: false })
      .limit(4),
    supabase
      .from("logged_sessions")
      .select("completed_at")
      .eq("user_id", user.id)
      .not("completed_at", "is", null)
      .gte("completed_at", monday.toISOString())
      .lt("completed_at", weekEnd.toISOString()),
  ]);

  const progression = await getProgressionStats(supabase, user.id);

  // Kundprogram (/coaching/kundprogram) kopplas till en kund via
  // telefonnummer ELLER mejl (se migration 0068/0077 — en konto-kund utan
  // telefon identifieras via mejl istället), helt separat från
  // inloggningen — men om kundens customers-rad i sin tur är kopplad till
  // just det här kontot (se LoginLink/linkCustomerLogin) ska programmet
  // synas här också, inte bara nås via den separata /p/<token>-länken.
  // customer_phone/customer_email har ingen deklarerad FK mot
  // customers-tabellen (bara indexerade textfält), så PostgREST kan inte
  // embedda dem i en join — två steg istället. Båda tabellerna saknar
  // RLS-policyer (service-role-bara, se migrationerna), därför
  // admin-klienten och inte den vanliga `supabase`.
  const admin = createAdminClient();
  const { data: linkedCustomer } = await admin
    .from("customers")
    .select("phone, email")
    .eq("linked_user_id", user.id)
    .maybeSingle();

  let clinicPrograms: { id: string; label: string; share_token: string; created_at: string }[] | null = null;
  if (linkedCustomer?.phone || linkedCustomer?.email) {
    const matchFilters: string[] = [];
    if (linkedCustomer.phone) matchFilters.push(`customer_phone.eq.${linkedCustomer.phone}`);
    if (linkedCustomer.email) matchFilters.push(`customer_email.eq.${linkedCustomer.email}`);
    const { data } = await admin
      .from("clinic_programs")
      .select("id, label, share_token, created_at")
      .or(matchFilters.join(","))
      .order("created_at", { ascending: false });
    clinicPrograms = data;
  }

  const hasCoaching = subscription.active && subscription.plan === "premium_coaching";
  // Chattlänken (se Sidebar.tsx/MobileTabs.tsx) — öppen för aktiv
  // Premium/Premium Coaching, en kopplad klinikkund, ELLER redan pågående
  // konversation (grandfather-regel, se hasCoachingChatAccess i
  // lib/subscription.ts) — inte bara Premium Coaching-nivån som
  // hasCoaching styr. Återanvänder INTE linkedCustomer-variabeln ovan rakt
  // av (den missar grandfather-fallet), utan går via samma delade
  // funktion som resten av /min-sida-sidorna för att inte råka gå isär.
  const hasChatAccess = await hasCoachingChatAccess(user.id, subscription.active);
  const isCoach = !!user.email && user.email === process.env.COACH_EMAIL;
  const isClinicStaff = isClinicStaffEmail(user.email);

  // Databasens "plan" skiljer inte på betalningsintervall — bara relevant
  // att slå upp mot Stripe för den här sidans "byt intervall"-länk, och
  // bara för aktiva rena Premium-prenumeranter (inte Coaching, inte
  // inaktiva), så det inte lägger latens på sidan för alla andra.
  let premiumInterval: "month" | "year" | null = null;
  if (subscription.active && subscription.plan === "premium") {
    const { data: subRow } = await supabase
      .from("subscriptions")
      .select("stripe_subscription_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (subRow?.stripe_subscription_id) {
      try {
        const stripeSub = await stripe.subscriptions.retrieve(subRow.stripe_subscription_id);
        premiumInterval = stripeSub.items.data[0].price.recurring?.interval === "year" ? "year" : "month";
      } catch {
        premiumInterval = null;
      }
    }
  }

  const doneDays = new Set(
    (weekSessions ?? []).map((s) => (s.completed_at as string).slice(0, 10)),
  );
  const weekGrid = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(monday);
    date.setUTCDate(date.getUTCDate() + i);
    const key = date.toISOString().slice(0, 10);
    return {
      label: weekdayLabels[i],
      isToday: key === todayKey,
      isDone: doneDays.has(key),
    };
  });

  const firstName = profile?.display_name?.trim();
  const nextUp = upcoming && upcoming.length > 0 ? upcoming[0] : null;
  const baseUrl = await getBaseUrl();

  return (
    <>
      <LoginAnalytics userId={user.id} shouldFire={login === "success"} />
      {intake === "success" && <IntakeSuccessModal />}
      <Header />
      <div className={styles.shell}>
      <Sidebar
        firstName={firstName}
        userEmail={user.email}
        hasCoaching={hasCoaching}
        hasChatAccess={hasChatAccess}
        isCoach={isCoach}
        isClinicStaff={isClinicStaff}
        canBuildProgram={subscription.active}
      />

      <main className={styles.main}>
        <MobileTabs
          hasCoaching={hasCoaching}
          hasChatAccess={hasChatAccess}
          isCoach={isCoach}
          isClinicStaff={isClinicStaff}
          canBuildProgram={subscription.active}
        />
        <div className={styles.topbar} id="oversikt">
          <div>
            <span className="eyebrow">Min sida</span>
            <h1>Hej{firstName ? `, ${firstName}` : ""} 👋</h1>
            <p>
              {progression.weekCount > 0 ? (
                `Du har tränat ${progression.weekCount} ${
                  progression.weekCount === 1 ? "gång" : "gånger"
                } denna vecka. Bra jobbat.`
              ) : (
                <>
                  Inga pass loggade än denna vecka — Behöver du
                  inspiration? Kika på{" "}
                  <Link href="/program" className={styles.softInlineLink}>
                    programmen
                  </Link>{" "}
                  eller i{" "}
                  <Link href="/ovningsbank" className={styles.softInlineLink}>
                    övningsbanken
                  </Link>
                  .
                </>
              )}
            </p>
          </div>
          <a href="#schema" className="btn btn-primary">
            + Logga pass
          </a>
        </div>

        {checkoutMessage(checkout, subscription.active) && (
          <p className={styles.checkoutMessage}>
            {checkoutMessage(checkout, subscription.active)}
          </p>
        )}

        <div className={styles.statRow}>
          <div className={styles.stat}>
            <span className="eyebrow">Streak</span>
            <div className={styles.statVal}>
              {progression.streak}{" "}
              <span>{progression.streak === 1 ? "dag" : "dagar"}</span>
            </div>
            {streakMilestone(progression.streak) && (
              <div className={styles.streakBadge}>
                🔥 {streakMilestone(progression.streak)} dagar i rad
              </div>
            )}
            <div className={styles.statHint}>
              Det är okej att pausa — det som räknas är att du kommer
              tillbaka.
            </div>
          </div>
          <div className={styles.stat}>
            <span className="eyebrow">Denna vecka</span>
            <div className={styles.statVal}>
              {progression.weekCount} <span>pass</span>
            </div>
          </div>
          <div className={styles.stat}>
            <span className="eyebrow">Favoriter</span>
            <div className={styles.statVal}>
              {favorites?.length ?? 0} <span>övningar</span>
            </div>
          </div>
          <div className={styles.stat}>
            <span className="eyebrow">Schemalagt</span>
            <div className={styles.statVal}>
              {upcoming?.length ?? 0} <span>kommande</span>
            </div>
          </div>
        </div>

        <div className={styles.cols}>
          <div>
            <section className={styles.panel} id="schema">
              <div className={styles.panelHead}>
                <h2>Den här veckan</h2>
              </div>
              <div className={styles.week}>
                {weekGrid.map((day, i) => (
                  <div
                    key={i}
                    className={`${styles.day} ${day.isToday ? styles.dayToday : day.isDone ? styles.dayDone : ""}`}
                  >
                    <span className={styles.d}>{day.label}</span>
                    <span className={styles.dot} />
                  </div>
                ))}
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <h2>Logga ett pass</h2>
              </div>

              <form action={logSessionNow} className={styles.scheduleForm}>
                <input
                  type="text"
                  name="title"
                  placeholder="Logga ett pass du redan gjort..."
                  required
                  className={styles.textInput}
                />
                <input
                  type="text"
                  name="notes"
                  placeholder="Kommentar (valfritt)"
                  className={styles.textInput}
                />
                <SubmitButton
                  className="btn btn-ghost"
                  style={{ border: "1px solid var(--line)" }}
                  pendingText="Loggar..."
                >
                  Logga nu
                </SubmitButton>
              </form>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <h2>Schemalägg ett pass</h2>
              </div>

              <form action={scheduleSession} className={styles.scheduleForm}>
                <select name="programId" className={styles.select} defaultValue="">
                  <option value="">Eget pass...</option>
                  {(programs ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  name="title"
                  placeholder="Namn på passet"
                  required
                  className={styles.textInput}
                />
                <DatePicker name="date" required />
                <TimePicker name="time" required />
                <SubmitButton className="btn btn-primary" pendingText="Sparar...">
                  Schemalägg
                </SubmitButton>
              </form>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <h2>Senaste aktivitet</h2>
                {recent && recent.length > 0 && (
                  <Link href="/min-sida/historik" className={styles.link}>
                    Se allt →
                  </Link>
                )}
              </div>

              {!nextUp && (!recent || recent.length === 0) && (
                <p className={styles.empty}>
                  Inget loggat eller schemalagt än — kom igång ovan.
                </p>
              )}

              {nextUp && (
                <div className={styles.logItem}>
                  <div className={`${styles.logIcon} ${styles.logIconWarm}`}>
                    ▶
                  </div>
                  <div className={styles.logInfo}>
                    <div className={styles.t}>{nextUp.title}</div>
                    <div className={styles.s}>
                      {formatScheduled(nextUp.scheduled_for!)} · Schemalagt
                    </div>
                  </div>
                  <div className={styles.dashActions}>
                    <span className={`${styles.logStatus} ${styles.logStatusPending}`}>
                      Väntar
                    </span>
                    <form action={markSessionDone.bind(null, nextUp.id)}>
                      <button
                        type="submit"
                        className={styles.iconBtn}
                        title="Markera som klar"
                      >
                        ✓
                      </button>
                    </form>
                    <form action={deleteSession.bind(null, nextUp.id)}>
                      <button
                        type="submit"
                        className={styles.iconBtn}
                        title="Ta bort"
                      >
                        ✕
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {recent?.map((s) => (
                <div className={styles.logItem} key={s.id}>
                  <div className={styles.logIcon}>✓</div>
                  <div className={styles.logInfo}>
                    <div className={styles.t}>{s.title}</div>
                    <div className={styles.s}>
                      {new Date(s.completed_at as string).toLocaleDateString(
                        "sv-SE",
                        { day: "numeric", month: "short" },
                      )}
                    </div>
                  </div>
                  <span className={styles.logStatus}>Klar</span>
                </div>
              ))}
            </section>
          </div>

          <div>
            <section className={styles.panel} id="favoriter">
              <div className={styles.panelHead}>
                <h2>Favoritövningar</h2>
                {favorites && favorites.length > 0 && (
                  <Link href="/ovningsbank" className={styles.link}>
                    Se alla →
                  </Link>
                )}
              </div>
              {(!favorites || favorites.length === 0) && (
                <p className={styles.empty}>
                  Inga sparade favoriter än.{" "}
                  <Link href="/ovningsbank" className={styles.link}>
                    Bläddra i övningsbanken →
                  </Link>
                </p>
              )}
              {favorites && favorites.length > 0 && (
                <div className={styles.favGrid}>
                  {favorites.slice(0, 4).map((f) => (
                    <div key={f.exercise_id} className={styles.favCard}>
                      <span className={styles.favHeart}>♥</span>
                      <span className={styles.favName}>
                        {(f.exercises as unknown as { title: string })?.title}
                      </span>
                      <span className={styles.favMeta}>
                        {(f.exercises as unknown as { body_part: string })
                          ?.body_part}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className={styles.panel} id="mina-program">
              <div className={styles.panelHead}>
                <h2>Mina program</h2>
              </div>
              {clinicPrograms && clinicPrograms.length > 0 && (
                // Program coachen satt ihop åt dig direkt (via /coaching/kundprogram,
                // kopplat till ditt konto) — inte spärrat bakom Premium, precis som
                // när programmet delas som fristående länk.
                <div className={styles.categoryList} style={{ marginBottom: 14 }}>
                  {clinicPrograms.map((p) => (
                    <Link
                      key={p.id}
                      href={`/p/${p.share_token}`}
                      className={styles.categoryRow}
                    >
                      <span>{p.label}</span>
                      <span className={styles.link}>Öppna →</span>
                    </Link>
                  ))}
                </div>
              )}
              {subscription.active ? (
                <>
                  {(!customPrograms || customPrograms.length === 0) && (
                    <p className={styles.empty}>
                      Inga egna program byggda än — kombinera dina
                      favoritövningar till ett eget program.
                    </p>
                  )}
                  {customPrograms && customPrograms.length > 0 && (
                    <div className={styles.categoryList}>
                      {customPrograms.map((p) => (
                        <Link
                          key={p.id}
                          href={`/min-sida/mina-program/${p.id}`}
                          className={styles.categoryRow}
                        >
                          <span>{p.title}</span>
                          <span className={styles.link}>Öppna →</span>
                        </Link>
                      ))}
                    </div>
                  )}
                  <Link
                    href="/min-sida/bygg-program"
                    className="btn btn-ghost"
                    style={{ border: "1px solid var(--line)", marginTop: 14, display: "block", textAlign: "center" }}
                  >
                    + Bygg nytt program
                  </Link>
                </>
              ) : (
                <p className={styles.premiumText}>
                  Bygg egna program av dina favoritövningar — ingår i Premium.
                </p>
              )}
            </section>

            <section
              className={styles.panel}
              style={{ background: "var(--sage)", border: "none" }}
            >
              <span className="eyebrow" style={{ color: "var(--warm-soft)" }}>
                Redo för nästa steg?
              </span>
              <h3
                style={{
                  color: "#fff",
                  fontSize: "1.1rem",
                  margin: "8px 0 8px",
                  fontWeight: 500,
                }}
              >
                Boka en videosamtals-analys
              </h3>
              <p style={{ color: "#DCE4DA", fontSize: "0.85rem", marginBottom: 10 }}>
                Få ett program skräddarsytt exakt för din kropp, byggt av en
                av våra terapeuter på kliniken efter ett videosamtal med dig.
              </p>
              <Link
                className="btn btn-primary"
                style={{ width: "100%", textAlign: "center", display: "block" }}
                href="/videosamtal"
              >
                Boka videosamtal – 590 kr →
              </Link>
              <p
                style={{
                  color: "rgba(255, 255, 255, 0.75)",
                  fontSize: "0.78rem",
                  marginTop: 10,
                  textAlign: "center",
                }}
              >
                ✓ Går att betala med friskvårdsbidrag
              </p>
            </section>

            <section
              className={styles.panel}
              id="premium"
              style={
                subscription.active
                  ? undefined
                  : { border: "1px solid var(--warm)", background: "var(--warm-soft)" }
              }
            >
              {subscription.isFreeTrial ? (
                <>
                  <span className="eyebrow" style={{ color: "var(--warm)" }}>
                    Premium Coaching
                  </span>
                  <h3 className={styles.premiumTitle}>Du testar gratis</h3>
                  <p className={styles.premiumText}>
                    {subscription.currentPeriodEnd
                      ? `${daysUntil(subscription.currentPeriodEnd)} dagar kvar av din kostnadsfria månad`
                      : "Din kostnadsfria månad är igång"}
                    . Inget kort krävs än. Efter provperioden fortsätter du för
                    149 kr/mån (Premium) — chatten med coachen ingår som
                    vanligt.
                  </p>
                  <Link href="/min-sida/coaching" className="btn btn-ghost" style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--line)", marginBottom: 8 }}>
                    Till chatten →
                  </Link>
                  <form
                    action={createCheckoutSession.bind(null, "premium", "month")}
                  >
                    <SubmitButton
                      className="btn btn-primary"
                      style={{ width: "100%" }}
                      pendingText="Öppnar Stripe..."
                    >
                      Lägg till kort →
                    </SubmitButton>
                  </form>
                </>
              ) : subscription.active && subscription.plan === "premium_coaching" ? (
                <>
                  <span className="eyebrow" style={{ color: "var(--warm)" }}>
                    Premium Coaching
                  </span>
                  <h3 className={styles.premiumTitle}>
                    Din prenumeration är aktiv
                  </h3>
                  <p className={styles.premiumText}>
                    Nästa förnyelse:{" "}
                    {subscription.currentPeriodEnd
                      ? new Date(
                          subscription.currentPeriodEnd,
                        ).toLocaleDateString("sv-SE")
                      : "okänt datum"}
                  </p>
                  <Link href="/min-sida/coaching" className="btn btn-ghost" style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--line)", marginBottom: 8 }}>
                    Till chatten →
                  </Link>
                  <form action={openBillingPortal}>
                    <button
                      className="btn btn-ghost"
                      style={{ width: "100%", border: "1px solid var(--line)" }}
                    >
                      Hantera prenumeration →
                    </button>
                  </form>
                </>
              ) : subscription.active && subscription.plan === "premium" ? (
                <>
                  <span className="eyebrow" style={{ color: "var(--warm)" }}>
                    Premium
                  </span>
                  <h3 className={styles.premiumTitle}>
                    Din prenumeration är aktiv
                  </h3>
                  <p className={styles.premiumText}>
                    Nästa förnyelse:{" "}
                    {subscription.currentPeriodEnd
                      ? new Date(
                          subscription.currentPeriodEnd,
                        ).toLocaleDateString("sv-SE")
                      : "okänt datum"}
                  </p>
                  <Link href="/min-sida/coaching" className="btn btn-ghost" style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--line)", marginBottom: 8 }}>
                    Till chatten →
                  </Link>
                  <form action={openBillingPortal}>
                    <button
                      className="btn btn-ghost"
                      style={{ width: "100%", border: "1px solid var(--line)" }}
                    >
                      Hantera prenumeration →
                    </button>
                  </form>
                  {premiumInterval === "month" && (
                    <Link
                      href="/min-sida/byt-plan?to=premium_yearly"
                      className="btn btn-ghost"
                      style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--line)", marginTop: 8, fontSize: "0.82rem" }}
                    >
                      Byt till årsvis — spara 25% →
                    </Link>
                  )}
                  {premiumInterval === "year" && (
                    <Link
                      href="/min-sida/byt-plan?to=premium"
                      className="btn btn-ghost"
                      style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--line)", marginTop: 8, fontSize: "0.82rem" }}
                    >
                      Byt till månadsvis →
                    </Link>
                  )}
                  <div style={{ borderTop: "1px solid var(--line)", marginTop: 16, paddingTop: 16 }}>
                    <p className={styles.premiumText} style={{ marginBottom: 8 }}>
                      Vill du ha ett skräddarsytt program och aktiv coachning?
                    </p>
                    <Link
                      href="/premium-coaching"
                      className="btn btn-ghost"
                      style={{ width: "100%", textAlign: "center", display: "block", border: "1px solid var(--warm)", color: "var(--warm)" }}
                    >
                      Läs mer om Premium Coaching →
                    </Link>
                  </div>
                </>
              ) : (
                <>
                  <span className="eyebrow" style={{ color: "var(--warm)" }}>
                    Uppgradera
                  </span>
                  <h3 className={styles.premiumTitle}>Bli Premium</h3>
                  <p className={styles.premiumText}>
                    Lås upp alla programnivåer, Postural Gymträning,
                    progressionsspårning och veckobrev.
                  </p>
                  <p className={styles.premiumPrice}>149 kr/mån</p>
                  <form action={createCheckoutSession.bind(null, "premium", "month")}>
                    <button
                      className="btn btn-primary"
                      style={{ width: "100%" }}
                    >
                      Bli Premium →
                    </button>
                  </form>
                  <form
                    action={createCheckoutSession.bind(null, "premium", "year")}
                    style={{ marginTop: 8 }}
                  >
                    <button
                      className="btn btn-ghost"
                      style={{ width: "100%", border: "1px solid var(--line)", fontSize: "0.82rem" }}
                    >
                      Betala årsvis — 1 341 kr/år, spara 25% →
                    </button>
                  </form>
                  <p style={{ color: "var(--sage)", fontSize: "0.78rem", marginTop: 10, marginBottom: 16 }}>
                    ✓ Går att betala med friskvårdsbidrag
                  </p>
                  <div style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                    <p className={styles.premiumText} style={{ marginBottom: 8 }}>
                      Vill du ha direktkontakt med en coach via chatt? Läs om{" "}
                      <Link href="/premium-coaching" style={{ color: "var(--warm)" }}>
                        Premium Coaching
                      </Link>{" "}
                      – 249 kr/mån.
                    </p>
                  </div>
                </>
              )}
            </section>

            <section className={styles.panel} id="progression">
              <span className="eyebrow">Progression</span>
              <h3 className={styles.premiumTitle}>Din träning över tid</h3>
              {subscription.active ? (
                <>
                  <WeeklyTrendChart weeks={progression.weeklyTrend} />
                  {progression.byCategory.length > 0 ? (
                    <div className={styles.categoryList}>
                      <div className={styles.categoryRow}>
                        <span>Senaste 30 dagarna</span>
                        <span className={styles.status}>
                          {progression.monthCount} pass
                        </span>
                      </div>
                      {progression.byCategory.map((c) => (
                        <div key={c.category} className={styles.categoryRow}>
                          <span>{categoryLabels[c.category] ?? c.category}</span>
                          <span className={styles.status}>{c.count} pass</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className={styles.premiumText}>
                      Inga pass kopplade till program loggade än — kör ett
                      program för att se fördelningen här.
                    </p>
                  )}
                </>
              ) : (
                <p className={styles.premiumText}>
                  Detaljerad progression per kategori ingår i Premium — se
                  hur din träning fördelar sig över tid.
                </p>
              )}
            </section>

            <section className={styles.panel} style={{ textAlign: "center" }}>
              <span className="eyebrow">Gillar du ReAlign Metoden?</span>
              <h3
                style={{
                  fontSize: "1.05rem",
                  margin: "8px 0 10px",
                  fontWeight: 500,
                }}
              >
                Tipsa en vän
              </h3>
              <p
                style={{
                  fontSize: "0.85rem",
                  color: "var(--text-soft)",
                  marginBottom: 16,
                }}
              >
                Dela länken så kan de börja träna gratis, precis som du.
              </p>
              <ShareButton url={baseUrl} />
            </section>

            <section className={styles.panel}>
              <span className="eyebrow">Mejlinställningar</span>
              <h3 className={styles.premiumTitle}>Träningstips & erbjudanden</h3>
              <p className={styles.premiumText}>
                Vi skickar då och då träningstips, påminnelser och information
                om våra tjänster (inklusive Premium) — du kan avsluta när du
                vill.
              </p>
              <form action={updateMarketingEmails.bind(null, !profile?.marketing_emails)}>
                <button
                  className="btn btn-ghost"
                  style={{ width: "100%", border: "1px solid var(--line)" }}
                >
                  {profile?.marketing_emails
                    ? "Sluta ta emot mejl"
                    : "Börja ta emot mejl"}
                </button>
              </form>
            </section>
          </div>
        </div>
      </main>
      </div>
      <BackToTop />
    </>
  );
}
