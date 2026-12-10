-- Kortlös gratismånad för Premium Coaching — separat från Premiums egen
-- Stripe-provperiod (subscription_data.trial_period_days i
-- createCheckoutSession, som kräver kort redan vid start). Här är
-- trial_ends_at den ENDA källan till sanning för om provperioden
-- fortfarande är aktiv; ingen Stripe-rad skapas förrän personen själv
-- lägger till ett kort (se lib/subscription.ts).
--
-- trial_ends_at rensas aldrig — en passerad trial_ends_at betyder bara att
-- provperioden är över, och fältets blotta närvaro (oavsett om den gått ut)
-- används för att se till att varje person bara får EN gratismånad.
alter table public.profiles
  add column trial_plan text,
  add column trial_started_at timestamptz,
  add column trial_ends_at timestamptz,
  add column trial_reminder_count int not null default 0;
