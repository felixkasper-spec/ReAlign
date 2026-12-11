import Link from "next/link";
import styles from "./AccountGate.module.css";

// Blockerar själva innehållet (video/instruktioner) för en helt oinloggad
// besökare — till skillnad från GuestAccountPrompt (som bara nudgar till
// att skapa konto UNDER redan synligt innehåll) ersätter den här hela
// innehållsblocket, så ingenting syns förrän kontot finns. Separat från
// Premium-låsningen (LockedContentNudge/"lockedBox") — den här gäller
// ALLA icke-inloggade, oavsett om innehållet är gratis eller Premium i
// sig; är man inloggad avgör Premium-låsningen resten som vanligt.
export default function AccountGate({
  contentLabel,
  nextHref,
}: {
  contentLabel: string;
  nextHref: string;
}) {
  return (
    <div className={styles.box}>
      <span className="eyebrow" style={{ color: "var(--sage)" }}>
        Gratis konto
      </span>
      <h3 className={styles.title}>Skapa ett konto för att se {contentLabel}</h3>
      <p className={styles.text}>
        Helt gratis, inget kort krävs — tar under en minut. Du kan också testa
        hela Premium Coaching i 30 dagar, helt kostnadsfritt.
      </p>
      <Link className="btn btn-primary" href={`/signup?next=${encodeURIComponent(nextHref)}`}>
        Skapa gratis konto →
      </Link>
      <p className={styles.loginNote}>
        Redan konto? <Link href={`/login?next=${encodeURIComponent(nextHref)}`}>Logga in</Link>
      </p>
    </div>
  );
}
