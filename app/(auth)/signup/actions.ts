"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getBaseUrl } from "@/lib/base-url";
import { addToBrevoLeadList } from "@/lib/brevo";
import { safeNextPath } from "@/lib/safe-redirect";

export async function signup(formData: FormData) {
  const supabase = await createClient();
  const origin = await getBaseUrl();

  const firstName = (formData.get("firstName") as string)?.trim();
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const source = (formData.get("source") as string)?.trim();
  const ref = (formData.get("ref") as string)?.trim();
  const next = safeNextPath((formData.get("next") as string)?.trim());
  const wantsNewsletter = formData.get("newsletter") === "on";

  // next skickas med i bekräftelselänken (Supabase lägger bara till sina
  // egna token_hash/type-parametrar, behåller resten) så att den som t.ex.
  // klickat "Starta gratismånad" (next=/bli-kund) hamnar RÄTT efter att ha
  // bekräftat mejlet — inte bara på /min-sida — oavsett om "Confirm email"
  // är på eller av i Supabase (se auth/confirm/actions.ts).
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(next)}`,
    },
  });

  if (error) {
    redirect(`/signup?error=${encodeURIComponent(error.message)}`);
  }

  if (data.user && (firstName || source)) {
    // Ingen session finns ännu om e-postbekräftelse krävs, så en vanlig
    // RLS-skyddad update skulle tyst misslyckas — service role-klienten
    // kringgår det och funkar oavsett bekräftelseinställning.
    const admin = createAdminClient();
    await admin
      .from("profiles")
      .update({
        ...(firstName ? { display_name: firstName } : {}),
        ...(source ? { signup_source: ref ? `${source}:${ref}` : source } : {}),
      })
      .eq("id", data.user.id);
  }

  if (wantsNewsletter) {
    await addToBrevoLeadList(email);
  }

  if (data.session) {
    // "Confirm email" är avstängt i Supabase — kontot är redan aktivt.
    redirect(next);
  }

  redirect("/signup?success=1");
}
