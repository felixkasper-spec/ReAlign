import "server-only";

// Alla texter för gratismånads-flödet (kortlös Premium Coaching-trial, se
// migration 0085) på ett ställe — både välkomstmejlet (skickat direkt i
// startFreeTrial, app/min-sida/actions.ts) och de cron-drivna påminnelserna
// (app/api/cron/trial-reminders) bygger sina mejl härifrån, så texterna går
// att hitta/ändra utan att leta i två filer.

type TrialEmailContent = { subject: string; html: string; text: string };

function wrap(name: string, bodyHtml: string, bodyText: string): { html: string; text: string } {
  const greeting = name ? `Hej ${name},` : "Hej,";
  return {
    html: `<p>${greeting}</p>${bodyHtml}<p>Vänliga hälsningar,<br>ReAlign Metoden</p>`,
    text: `${greeting}\n\n${bodyText}\n\nVänliga hälsningar,\nReAlign Metoden`,
  };
}

// Skickas direkt när gratismånaden startar (inte via cronen nedan).
export function buildTrialWelcomeEmail({
  name,
  baseUrl,
}: {
  name: string;
  baseUrl: string;
}): TrialEmailContent {
  const bodyHtml = `
    <p>Din gratismånad med Premium Coaching är igång — inget kort behövs, du har full tillgång i 30 dagar.</p>
    <p>Bästa sättet att se om det är något för dig är att bara börja: logga ditt första träningspass idag, så ser du direkt hur programmet anpassar sig efter dig.</p>
    <p><a href="${baseUrl}/min-sida/coaching">Kom igång →</a></p>
  `;
  const bodyText = `Din gratismånad med Premium Coaching är igång — inget kort behövs, du har full tillgång i 30 dagar.\n\nBästa sättet att se om det är något för dig är att bara börja: logga ditt första träningspass idag, så ser du direkt hur programmet anpassar sig efter dig.\n\nKom igång: ${baseUrl}/min-sida/coaching`;
  return {
    subject: "Din gratismånad är igång 🎉",
    ...wrap(name, bodyHtml, bodyText),
  };
}

// De fem cron-drivna stegen, i ordning — index motsvarar
// profiles.trial_reminder_count (0 = inget skickat än via cronen).
export const TRIAL_REMINDER_STAGES = [
  { afterDays: 2, requiresNotActivated: true },
  { afterDays: 14, requiresNotActivated: false },
  { afterDays: 25, requiresNotActivated: false },
  { afterDays: 28, requiresNotActivated: false },
  { afterDays: 30, requiresNotActivated: false },
] as const;

export function buildTrialReminderEmail(
  stageIndex: number,
  { name, daysLeft, baseUrl }: { name: string; daysLeft: number; baseUrl: string },
): TrialEmailContent {
  switch (stageIndex) {
    // Dag 2 — bara om personen ännu inte loggat ett enda träningspass.
    case 0: {
      const bodyHtml = `
        <p>Vi ser att du inte loggat något träningspass än sedan du startade din gratismånad. Inget krav, men det är det snabbaste sättet att se om upplägget passar dig.</p>
        <p>Det tar bara några minuter att komma igång.</p>
        <p><a href="${baseUrl}/min-sida/coaching">Kom igång →</a></p>
      `;
      const bodyText = `Vi ser att du inte loggat något träningspass än sedan du startade din gratismånad. Inget krav, men det är det snabbaste sättet att se om upplägget passar dig.\n\nDet tar bara några minuter att komma igång.\n\nKom igång: ${baseUrl}/min-sida/coaching`;
      return { subject: "Har du hunnit testa än?", ...wrap(name, bodyHtml, bodyText) };
    }
    // Dag 14 — mitt i provperioden, ett enkelt "hur går det"-mejl.
    case 1: {
      const bodyHtml = `
        <p>Du är nu halvvägs in i din gratismånad. Hur känns det — funkar övningarna bra, eller är det något som skaver?</p>
        <p>Hör av dig om du har frågor eller vill justera upplägget, annars kör du bara på.</p>
      `;
      const bodyText = `Du är nu halvvägs in i din gratismånad. Hur känns det — funkar övningarna bra, eller är det något som skaver?\n\nHör av dig om du har frågor eller vill justera upplägget, annars kör du bara på.`;
      return { subject: "Hur går det med träningen?", ...wrap(name, bodyHtml, bodyText) };
    }
    // Dag 25 — ~5 dagar kvar (daysLeft räknas ut från den faktiska
    // trial_ends_at, inte hårdkodat — om cronen av någon anledning kört
    // sent en dag stämmer texten fortfarande).
    case 2: {
      const bodyHtml = `
        <p>Din gratismånad tar slut om <strong>${daysLeft} dagar</strong>. Vill du fortsätta efter det behöver du lägga till ett kort — 149 kr/mån, inklusive chatten med din coach — går att göra direkt, tar en minut.</p>
        <p>Gör du inget händer ingenting — ingen debitering i smyg, kontot bara pausas tills du eventuellt lägger till ett kort senare.</p>
        <p><a href="${baseUrl}/min-sida">Lägg till kort →</a></p>
      `;
      const bodyText = `Din gratismånad tar slut om ${daysLeft} dagar. Vill du fortsätta efter det behöver du lägga till ett kort — 149 kr/mån, inklusive chatten med din coach — går att göra direkt, tar en minut.\n\nGör du inget händer ingenting — ingen debitering i smyg, kontot bara pausas tills du eventuellt lägger till ett kort senare.\n\nLägg till kort: ${baseUrl}/min-sida`;
      return { subject: `${daysLeft} dagar kvar av din gratismånad`, ...wrap(name, bodyHtml, bodyText) };
    }
    // Dag 28 — ~2 dagar kvar, mer brådskande ton.
    case 3: {
      const bodyHtml = `
        <p>Bara <strong>${daysLeft} dagar</strong> kvar av din gratismånad. Om du vill fortsätta träna enligt upplägget efter det är det hög tid att lägga till ett kort (149 kr/mån, chatten med coachen ingår).</p>
        <p><a href="${baseUrl}/min-sida">Lägg till kort →</a></p>
      `;
      const bodyText = `Bara ${daysLeft} dagar kvar av din gratismånad. Om du vill fortsätta träna enligt upplägget efter det är det hög tid att lägga till ett kort (149 kr/mån, chatten med coachen ingår).\n\nLägg till kort: ${baseUrl}/min-sida`;
      return { subject: "Snart slut — glöm inte lägga till kort", ...wrap(name, bodyHtml, bodyText) };
    }
    // Dag 30 — provperioden är över.
    case 4:
    default: {
      const bodyHtml = `
        <p>Din gratismånad har tagit slut, så ditt konto är nu pausat. Ingenting har debiterats.</p>
        <p>Vill du fortsätta exakt där du var? Lägg till ett kort (149 kr/mån, inklusive chatten med din coach) och du är igång igen direkt.</p>
        <p><a href="${baseUrl}/min-sida">Fortsätt träna →</a></p>
      `;
      const bodyText = `Din gratismånad har tagit slut, så ditt konto är nu pausat. Ingenting har debiterats.\n\nVill du fortsätta exakt där du var? Lägg till ett kort (149 kr/mån, inklusive chatten med din coach) och du är igång igen direkt.\n\nFortsätt träna: ${baseUrl}/min-sida`;
      return { subject: "Din gratismånad har tagit slut", ...wrap(name, bodyHtml, bodyText) };
    }
  }
}
