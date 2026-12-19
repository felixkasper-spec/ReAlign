import "server-only";
import { createClient } from "@/lib/supabase/server";

// Delade datumhjälpare för trial/prenumerations-nedräkningar — `Date.now()`
// direkt i en sidkomponents render-kropp flaggas av react-hooks/purity
// (orenhet under render), så uträkningen görs i en vanlig funktion istället
// och anropas från sidorna (app/min-sida/page.tsx, app/coaching/page.tsx
// m.fl.) som bara använder resultatet.
export function isFutureDate(iso: string | null): boolean {
  return Boolean(iso && new Date(iso).getTime() > Date.now());
}

export function daysUntil(iso: string | null): number {
  if (!iso) return 0;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
}

export type SubscriptionInfo = {
  active: boolean;
  status: string | null;
  plan: string | null;
  currentPeriodEnd: string | null;
  // Sant om "active" bara kommer från den kortlösa gratismånaden
  // (profiles.trial_ends_at), inte en riktig Stripe-prenumeration — styr
  // t.ex. om "Hantera prenumeration" (Stripe-portalen, kräver en
  // stripe_customer_id som trial-användare inte har) eller "Lägg till
  // kort" ska visas i UI:t.
  isFreeTrial: boolean;
  // Sant om personen någon gång startat en gratismånad, oavsett om den
  // fortfarande är aktiv — används för att bara erbjuda EN gratismånad
  // per person (se startFreeTrial i app/min-sida/actions.ts).
  trialEverUsed: boolean;
};

/**
 * Hämtar den inloggade användarens prenumerationsstatus. Används för att
 * styra åtkomst till premiuminnehåll (Nivå 2+/Gym) när det innehållet
 * porteras in i databasen.
 *
 * Täcker nu även den kortlösa gratismånaden för Premium Coaching (se
 * migration 0085) — en riktig Stripe-prenumeration (subscriptions-raden)
 * har alltid företräde om båda råkar finnas, men i praktiken skapas aldrig
 * en subscriptions-rad förrän personen själv lägger till ett kort.
 */
export async function getSubscription(): Promise<SubscriptionInfo> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      active: false,
      status: null,
      plan: null,
      currentPeriodEnd: null,
      isFreeTrial: false,
      trialEverUsed: false,
    };
  }

  const [{ data }, { data: profile }] = await Promise.all([
    supabase
      .from("subscriptions")
      .select("status, plan, current_period_end")
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase.from("profiles").select("trial_plan, trial_ends_at").eq("id", user.id).maybeSingle(),
  ]);

  const trialEverUsed = Boolean(profile?.trial_ends_at);
  const paidActive = data?.status === "active" || data?.status === "trialing";

  if (paidActive) {
    return {
      active: true,
      status: data!.status,
      plan: data!.plan,
      currentPeriodEnd: data!.current_period_end,
      isFreeTrial: false,
      trialEverUsed,
    };
  }

  const trialActive = isFutureDate(profile?.trial_ends_at ?? null);

  if (trialActive) {
    return {
      active: true,
      status: "trialing",
      plan: profile!.trial_plan,
      currentPeriodEnd: profile!.trial_ends_at,
      isFreeTrial: true,
      trialEverUsed: true,
    };
  }

  return {
    active: false,
    status: data?.status ?? null,
    plan: data?.plan ?? null,
    currentPeriodEnd: data?.current_period_end ?? null,
    isFreeTrial: false,
    trialEverUsed,
  };
}

/**
 * Styr åtkomst till coach-chatten (/min-sida/coaching) — öppen för aktiv
 * Premium/Premium Coaching (betald ELLER på gratismånaden, se
 * getSubscription ovan), fysiska klinikkunder som admin kopplat till sitt
 * konto (customers.linked_user_id, se kopplingsverktyget på kundens sida i
 * /coaching/kunder/[phone]), ELLER vem som helst som redan har en
 * pågående konversation (minst ett meddelande i coaching_messages) —
 * grandfather-regel så att åtstramningen inte retroaktivt stänger av
 * befintliga klinikkunder som chattat innan utan att vara kopplade i
 * admin. Bara helt nya konton utan vare sig prenumeration/trial, koppling
 * eller tidigare konversation saknar åtkomst.
 */
export async function hasCoachingChatAccess(
  userId: string,
  subscriptionActive: boolean,
): Promise<boolean> {
  if (subscriptionActive) return true;

  const supabase = await createClient();
  const [{ data: linkedCustomer }, { data: existingMessage }] = await Promise.all([
    supabase.from("customers").select("phone").eq("linked_user_id", userId).maybeSingle(),
    supabase.from("coaching_messages").select("id").eq("user_id", userId).limit(1).maybeSingle(),
  ]);
  return Boolean(linkedCustomer) || Boolean(existingMessage);
}
