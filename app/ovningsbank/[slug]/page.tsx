import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import FavoriteButton from "@/components/FavoriteButton";
import ShareButton from "@/components/ShareButton";
import VimeoEmbed from "@/components/VimeoEmbed";
import VimeoPoster from "@/components/VimeoPoster";
import AccountGate from "@/components/AccountGate";
import LockedContentNudge from "@/components/LockedContentNudge";
import { createClient } from "@/lib/supabase/server";
import { getProgramExerciseSequence } from "@/lib/program-exercise-sequence";
import { getPremiumExerciseSlugs } from "@/lib/exercise-tier";
import { getSubscription } from "@/lib/subscription";
import { pageMetadata } from "@/lib/page-metadata";
import { hasThumbnail } from "../thumbnails";
import styles from "./page.module.css";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: exercise } = await supabase
    .from("exercises")
    .select("title, body_part, equipment, instructions")
    .eq("slug", slug)
    .maybeSingle();

  if (!exercise) {
    return pageMetadata({
      title: "Övning — ReAlign Metoden",
      description: "En övning ur ReAlign Metodens övningsbank.",
      path: `/ovningsbank/${slug}`,
    });
  }

  const instructionsExcerpt = exercise.instructions
    ?.split("\n")
    .find((line: string) => line.trim().length > 0)
    ?.slice(0, 160);

  return pageMetadata({
    title: `${exercise.title} — ReAlign Metoden`,
    description:
      instructionsExcerpt ??
      `Övning för ${exercise.body_part}${exercise.equipment ? ` · ${exercise.equipment}` : ""} — instruktionsvideo och steg-för-steg-guide.`,
    path: `/ovningsbank/${slug}`,
  });
}

function renderInstructions(text: string) {
  const blocks = text.split("\n\n");
  return blocks.map((block, i) => {
    const lines = block.split("\n").filter(Boolean);
    const isBulletList = lines.every((l) => l.startsWith("- "));
    if (isBulletList) {
      return (
        <ul className={styles.bulletList} key={i}>
          {lines.map((line, j) => (
            <li className={styles.bulletItem} key={j}>
              <span className={styles.dot2} />
              {line.replace(/^- /, "")}
            </li>
          ))}
        </ul>
      );
    }
    return <p key={i}>{block}</p>;
  });
}

export default async function ExercisePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ program?: string; variant?: string }>;
}) {
  const { slug } = await params;
  const { program: programSlug, variant } = await searchParams;
  const supabase = await createClient();

  const [{ data: exercise }, userResult, premiumSlugs] = await Promise.all([
    supabase.from("exercises").select("*").eq("slug", slug).maybeSingle(),
    supabase.auth.getUser(),
    getPremiumExerciseSlugs(),
  ]);

  if (!exercise) {
    notFound();
  }

  const user = userResult.data.user;
  const isPremiumExercise = premiumSlugs.has(slug);
  const subscription = isPremiumExercise ? await getSubscription() : null;
  const locked = isPremiumExercise && !subscription?.active;

  const [favResult, { data: related }, sequenceResult] = await Promise.all([
    user
      ? supabase
          .from("favorites")
          .select("id")
          .eq("user_id", user.id)
          .eq("exercise_id", exercise.id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("exercises")
      .select("id, slug, title, body_part")
      .eq("body_part", exercise.body_part)
      .neq("id", exercise.id)
      .limit(4),
    programSlug && variant
      ? getProgramExerciseSequence(programSlug, variant)
      : Promise.resolve(null),
  ]);
  const isFavorited = !!favResult.data;

  let programNav: {
    programTitle: string;
    prev: { slug: string; title: string } | null;
    next: { slug: string; title: string } | null;
  } | null = null;

  if (sequenceResult) {
    const i = sequenceResult.sequence.findIndex((e) => e.slug === slug);
    if (i !== -1) {
      programNav = {
        programTitle: sequenceResult.programTitle,
        prev: i > 0 ? sequenceResult.sequence[i - 1] : null,
        next: i < sequenceResult.sequence.length - 1 ? sequenceResult.sequence[i + 1] : null,
      };
    }
  }

  const metaItems = (exercise.sets_reps ?? "")
    .split(" · ")
    .filter(Boolean)
    .slice(0, 1);

  return (
    <>
      <Header />
      <div className={`wrap ${styles.wrap}`}>
        <div className={styles.breadcrumb}>
          {programNav ? (
            <>
              <Link href={`/program/${programSlug}`}>{programNav.programTitle}</Link>
              <span className={styles.sep}>/</span>
            </>
          ) : (
            <>
              <Link href="/ovningsbank">Övningsbank</Link>
              <span className={styles.sep}>/</span>
            </>
          )}
          <span className={styles.current}>{exercise.title}</span>
        </div>

        {programNav && (programNav.prev || programNav.next) && (
          <div className={styles.programNav}>
            {programNav.prev && (
              <Link
                href={`/ovningsbank/${programNav.prev.slug}?program=${programSlug}&variant=${variant}`}
                className={styles.programNavLink}
              >
                <span className={styles.programNavDir}>← Föregående</span>
                <span className={styles.programNavTitle}>{programNav.prev.title}</span>
              </Link>
            )}
            {programNav.next && (
              <Link
                href={`/ovningsbank/${programNav.next.slug}?program=${programSlug}&variant=${variant}`}
                className={`${styles.programNavLink} ${styles.programNavRight}`}
              >
                <span className={styles.programNavDir}>Nästa →</span>
                <span className={styles.programNavTitle}>{programNav.next.title}</span>
              </Link>
            )}
          </div>
        )}

        <div className={styles.layout}>
          <div className={styles.videoWrap}>
            {locked && <LockedContentNudge />}
            {locked ? (
              <div className={styles.lockedBox}>
                <span className="eyebrow" style={{ color: "var(--warm)" }}>
                  Premium
                </span>
                <h3 style={{ fontSize: "1.1rem", margin: "10px 0 8px", fontWeight: 500 }}>
                  Den här övningen ingår i Premium
                </h3>
                <p style={{ color: "var(--text)", fontSize: "0.9rem", marginBottom: 18 }}>
                  Lås upp video, instruktioner och resten av övningsbanken —
                  30 dagar gratis, sen 149 kr/mån.
                </p>
                <Link className="btn btn-primary" href="/premium">
                  Läs mer om Premium →
                </Link>
                <p style={{ fontSize: "0.82rem", marginTop: 14 }}>
                  Vill du testa helt utan kort först?{" "}
                  <Link href="/bli-kund" style={{ textDecoration: "underline" }}>
                    Prova Premium Coaching gratis i 30 dagar →
                  </Link>
                </p>
              </div>
            ) : !user ? (
              <AccountGate contentLabel="den här övningen" nextHref={`/ovningsbank/${slug}`} />
            ) : (
              exercise.video_url && (
                <Suspense
                  fallback={
                    <VimeoEmbed src={exercise.video_url} className={styles.videoFrame} />
                  }
                >
                  <VimeoPoster src={exercise.video_url} className={styles.videoFrame} />
                </Suspense>
              )
            )}
            <div className={styles.videoCaption}>
              <FavoriteButton
                exerciseId={exercise.id}
                initialFavorited={isFavorited}
                loggedIn={!!user}
              />
              <ShareButton title={exercise.title} />
            </div>
          </div>

          <div>
            <div className={styles.exHead}>
              <h1>{exercise.title}</h1>
              <div className={styles.exTags}>
                <span className={`tag ${styles.tagBody}`}>{exercise.body_part}</span>
                {exercise.equipment && (
                  <span className="tag">{exercise.equipment}</span>
                )}
              </div>
            </div>

            {metaItems.length > 0 && (
              <div className={styles.metaRow}>
                {metaItems.map((item: string, i: number) => (
                  <div className={styles.metaItem} key={i}>
                    {item}
                  </div>
                ))}
              </div>
            )}

            {!locked && user && exercise.instructions && (
              <div className={styles.exSection}>
                <h2>Utförande</h2>
                {renderInstructions(exercise.instructions)}
              </div>
            )}

            {!locked && user && exercise.tips && (
              <div className={styles.exSection}>
                <div className={styles.tipsBox}>
                  <span className="eyebrow" style={{ marginBottom: 10, display: "block" }}>
                    Tips
                  </span>
                  <div className={styles.tipLine}>
                    <span className={styles.dot2} />
                    {exercise.tips}
                  </div>
                </div>
              </div>
            )}

            <div className={styles.ctaRow}>
              <Link className="btn btn-ghost" style={{ border: "1px solid var(--line)" }} href="/ovningsbank">
                ← Tillbaka till Övningsbank
              </Link>
            </div>
          </div>
        </div>

        {related && related.length > 0 && (
          <section className={styles.related}>
            <div className={styles.relatedHead}>
              <h2>Fler övningar för {exercise.body_part}</h2>
              <Link href="/ovningsbank" className={styles.allLink}>
                Se alla →
              </Link>
            </div>
            <div className={styles.relatedGrid}>
              {related.map((r) => (
                <Link key={r.id} href={`/ovningsbank/${r.slug}`} className={styles.relCard}>
                  {hasThumbnail(r.slug) ? (
                    <div className={`img-duo ${styles.relThumb}`}>
                      <Image
                        src={`/exercises/${r.slug}.jpg`}
                        alt={r.title}
                        fill
                        sizes="(max-width: 880px) 50vw, 25vw"
                      />
                    </div>
                  ) : (
                    <div className={styles.relThumb}>▶</div>
                  )}
                  <div className={styles.relBody}>
                    <h3>{r.title}</h3>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}

        <Footer />
      </div>
    </>
  );
}
