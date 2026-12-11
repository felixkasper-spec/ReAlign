"use server";

import { type EmailOtpType } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { safeNextPath } from "@/lib/safe-redirect";

export async function confirmEmail(
  token_hash: string,
  type: EmailOtpType,
  next: string | null,
) {
  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash });

  if (!error) {
    // next kommer från signup (se app/(auth)/signup/actions.ts) — t.ex.
    // /bli-kund för den som klickade "Starta gratismånad" innan kontot
    // fanns, så bekräftelsen landar rätt istället för bara på /min-sida.
    redirect(safeNextPath(next));
  }

  redirect("/login?error=Länken är ogiltig eller har gått ut.");
}
