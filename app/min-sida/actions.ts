"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";
import { getBaseUrl } from "@/lib/base-url";
import { sendEmail } from "@/lib/brevo";
import { buildTrialWelcomeEmail } from "@/lib/trial-emails";
import { getSubscription, hasCoachingChatAccess } from "@/lib/subscription";
import {
  COACHING_ATTACHMENT_BUCKET,
  MAX_ATTACHMENT_BYTES,
  attachmentTypeFromMime,
} from "@/lib/coaching-attachments";

const FREE_TRIAL_DAYS = 30;

export async function createCheckoutSession(
  plan: "premium" | "premium_coaching" = "premium",
  interval: "month" | "year" = "month",
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const origin = await getBaseUrl();
  const priceId =
    plan === "premium_coaching"
      ? process.env.STRIPE_COACHING_PRICE_ID
      : interval === "year"
        ? process.env.STRIPE_PRICE_ID_YEARLY
        : process.env.STRIPE_PRICE_ID;

  if (!priceId) {
    redirect("/min-sida?checkout=not_configured");
  }

  const [{ data: existing }, { data: profile }] = await Promise.all([
    supabase
      .from("subscriptions")
      .select("stripe_customer_id, stripe_subscription_id, status")
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase.from("profiles").select("trial_ends_at").eq("id", user.id).maybeSingle(),
  ]);

  const hasActiveSubscription =
    existing?.stripe_subscription_id &&
    (existing.status === "active" || existing.status === "trialing");

  // Redan prenumerant som byter nivå (eller betalningsintervall): en
  // direkt Checkout Session skulle skapa en konkurrerande prenumeration.
  // Skicka till bekräftelsesidan istället, som visar prisskillnaden
  // innan bytet faktiskt görs.
  if (hasActiveSubscription) {
    const target = plan === "premium" && interval === "year" ? "premium_yearly" : plan;
    redirect(`/min-sida/byt-plan?to=${target}`);
  }

  // Redan haft den kortlösa gratismånaden (migration 0085, oavsett om den
  // fortfarande är aktiv eller hunnit ta slut) — ska INTE få Stripes egna
  // 30 dagars provperiod också här, annars blir det 60 dagar gratis totalt
  // istället för att börja betala direkt när kortet läggs till.
  const alreadyHadFreeTrial = Boolean(profile?.trial_ends_at);

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    // 30 dagar gratis provperiod för alla nya Premium-prenumeranter som
    // betalar månadsvis — den här kodvägen nås aldrig av någon som redan
    // har ett aktivt abonnemang (de skickas till byt-plan istället, se
    // ovan), så ingen kan få en andra provperiod genom att byta plan.
    // Årsvis har redan 25% rabatt inbakat i priset och får ingen separat
    // provperiod.
    subscription_data:
      plan === "premium" && interval === "month" && !alreadyHadFreeTrial
        ? { trial_period_days: 30 }
        : undefined,
    // Kort krävs redan vid starten av provperioden (Stripes standard för
    // subscription-mode, men satt explicit här) — debiteras automatiskt
    // 149 kr/mån när provperioden går ut om inget avslutas dessförinnan.
    payment_method_collection: "always",
    allow_promotion_codes: true,
    customer: existing?.stripe_customer_id ?? undefined,
    customer_email: existing?.stripe_customer_id ? undefined : user.email,
    client_reference_id: user.id,
    success_url: `${origin}/min-sida?checkout=success`,
    cancel_url: `${origin}/min-sida?checkout=cancel`,
    // Managed Payments kräver en momskod per produkt som vi inte satt upp
    // (vi sköter momshanteringen på annat håll) — stäng av den här.
    managed_payments: { enabled: false },
  });

  if (!session.url) {
    redirect("/min-sida?checkout=error");
  }

  redirect(session.url);
}

// Startar den kortlösa gratismånaden för Premium Coaching (se migration
// 0085) — ingen Stripe-anrop alls, bara ett trial_ends_at-datum på profilen.
// En riktig subscriptions-rad skapas först när/om personen själv lägger
// till ett kort (via createCheckoutSession ovan, som redan hanterar det
// fallet korrekt eftersom trial-användare saknar en subscriptions-rad).
export async function startFreeTrial() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/bli-kund");
  }

  const admin = createAdminClient();

  const { data: existingSub } = await admin
    .from("subscriptions")
    .select("status")
    .eq("user_id", user.id)
    .maybeSingle();
  if (existingSub?.status === "active" || existingSub?.status === "trialing") {
    redirect("/min-sida/coaching");
  }

  const { data: profile } = await admin
    .from("profiles")
    .select("email, display_name, trial_ends_at")
    .eq("id", user.id)
    .maybeSingle();

  // En gratismånad per person — har redan startat en tidigare (oavsett om
  // den hunnit ta slut) skickas tillbaka till betalning istället för att
  // få en ny.
  if (profile?.trial_ends_at) {
    redirect("/bli-kund?trial=already_used");
  }

  const now = new Date();
  const endsAt = new Date(now.getTime() + FREE_TRIAL_DAYS * 24 * 60 * 60 * 1000);

  const { error } = await admin
    .from("profiles")
    .update({
      trial_plan: "premium_coaching",
      trial_started_at: now.toISOString(),
      trial_ends_at: endsAt.toISOString(),
    })
    .eq("id", user.id);

  if (error) {
    console.error("startFreeTrial — kunde inte spara:", error);
    redirect("/bli-kund?trial=error");
  }

  if (profile?.email) {
    const baseUrl = await getBaseUrl();
    const name = profile.display_name?.trim() || "";
    const { subject, html, text } = buildTrialWelcomeEmail({ name, baseUrl });
    try {
      await sendEmail({
        to: [{ email: profile.email, ...(name ? { name } : {}) }],
        subject,
        replyTo: { email: "kontakt@realignmetoden.se", name: "ReAlign Metoden" },
        html,
        text,
      });
    } catch (e) {
      // Själva trialen är redan startad och sparad ovan — ett misslyckat
      // välkomstmejl ska aldrig blockera åtkomsten personen redan fått.
      console.error("startFreeTrial — kunde inte skicka välkomstmejl:", e);
    }
  }

  redirect("/min-sida/coaching?trial=started");
}

export async function confirmPlanChange(
  plan: "premium" | "premium_yearly" | "premium_coaching",
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: existing } = await supabase
    .from("subscriptions")
    .select("stripe_subscription_id, status")
    .eq("user_id", user.id)
    .maybeSingle();

  const hasActiveSubscription =
    existing?.stripe_subscription_id &&
    (existing.status === "active" || existing.status === "trialing");

  if (!hasActiveSubscription) {
    redirect("/min-sida");
  }

  const priceId =
    plan === "premium_coaching"
      ? process.env.STRIPE_COACHING_PRICE_ID
      : plan === "premium_yearly"
        ? process.env.STRIPE_PRICE_ID_YEARLY
        : process.env.STRIPE_PRICE_ID;

  if (!priceId) {
    redirect("/min-sida?checkout=not_configured");
  }

  const subscription = await stripe.subscriptions.retrieve(
    existing.stripe_subscription_id as string,
  );

  // always_invoice fakturerar och drar mellanskillnaden direkt istället för
  // att bara lägga den som en kredit på nästa förnyelsefaktura — annars ser
  // det ut som att bytet var gratis fram till förnyelsedatumet.
  await stripe.subscriptions.update(existing.stripe_subscription_id as string, {
    items: [{ id: subscription.items.data[0].id, price: priceId }],
    proration_behavior: "always_invoice",
  });

  redirect("/min-sida?checkout=success");
}

export async function openBillingPortal() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: sub } = await supabase
    .from("subscriptions")
    .select("stripe_customer_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!sub?.stripe_customer_id) {
    redirect("/min-sida");
  }

  const origin = await getBaseUrl();

  const session = await stripe.billingPortal.sessions.create({
    customer: sub.stripe_customer_id,
    return_url: `${origin}/min-sida`,
  });

  redirect(session.url);
}

export async function updateMarketingEmails(optIn: boolean) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  await supabase.from("profiles").update({ marketing_emails: optIn }).eq("id", user.id);
  revalidatePath("/min-sida");
}

// Chatten är öppen för aktiv Premium/Premium Coaching ELLER en kopplad
// klinikkund — se app/min-sida/coaching/page.tsx och
// hasCoachingChatAccess i lib/subscription.ts. Kollas här också (inte bara
// på sidan) så att själva skicka-meddelande-actionen inte går att anropa
// direkt av någon vars åtkomst gått ut sedan sidan laddades.
async function requireCoachingUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const subscription = await getSubscription();
  const hasAccess = await hasCoachingChatAccess(user.id, subscription.active);
  if (!hasAccess) {
    redirect("/min-sida/coaching");
  }

  return { supabase, user };
}

export async function sendCoachingMessage(formData: FormData) {
  const { supabase, user } = await requireCoachingUser();

  const body = String(formData.get("body") ?? "").trim();
  const attachmentPath = formData.get("attachment_path");
  const attachmentType = formData.get("attachment_type");

  if (!body && !attachmentPath) {
    return;
  }

  await supabase.from("coaching_messages").insert({
    user_id: user.id,
    sender: "user",
    body,
    attachment_path: attachmentPath ? String(attachmentPath) : null,
    attachment_type: attachmentType ? String(attachmentType) : null,
  });

  revalidatePath("/min-sida/coaching");
}

export async function createAttachmentUploadUrl(fileName: string, fileSize: number, mime: string) {
  const { supabase, user } = await requireCoachingUser();

  if (fileSize > MAX_ATTACHMENT_BYTES) {
    throw new Error("Filen är för stor (max 25 MB).");
  }

  const type = attachmentTypeFromMime(mime);
  if (!type) {
    throw new Error("Bara bilder och videor kan bifogas.");
  }

  const ext = fileName.split(".").pop()?.toLowerCase() || "bin";
  const path = `${user.id}/${crypto.randomUUID()}.${ext}`;

  const { data, error } = await supabase.storage
    .from(COACHING_ATTACHMENT_BUCKET)
    .createSignedUploadUrl(path);

  if (error || !data) {
    throw new Error("Kunde inte förbereda uppladdningen.");
  }

  return { path, token: data.token, type };
}
