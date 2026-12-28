import type { Metadata } from "next";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { INTRO_COOKIE } from "@/components/play/intro";
import { Award, Swords, Target } from "lucide-react";
import { PlayGames } from "@/components/play/PlayGames";
import { BadgeArt } from "@/components/ui/BadgeArt";
import { db, ensureSchema } from "@/lib/db";
import { BADGES } from "@/lib/games/badges.mjs";
import { gamesEnabled } from "@/lib/games/server";
import { QUIZ_ID } from "@/lib/games/quiz.mjs";
import { heroOf, shotBases } from "@/lib/shots";
import { NOT_ARCHIVED_SQL } from "@/lib/archived-key.mjs";

// Play: the face-off and, with GAMES_V2 on, Guess the percentile, behind one
// entry (/rank redirects here). With GAMES_V2 off the quiz and every link to
// it are hidden, and the page is the face-off that works today.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Play - PortfolioRank",
  description: "Two developer portfolios side by side: pick the one you'd hire from. Or guess where five portfolios land among all of them.",
};

const MODES = [
  { key: "faceoff", href: "/play", label: "Face-off", short: "Face-off", hint: "Two portfolios side by side. Pick the one you'd hire from, then see how everyone leans.", Icon: Swords, icon: "icon-shake" },
  { key: "guess", href: "/play?mode=guess", label: "Guess the percentile", short: "Guess", hint: "Five portfolios. Guess where each lands among all of them. A new Daily 5 every day.", Icon: Target, icon: "icon-twinkle" },
  { key: "badges", href: "/play?mode=badges", label: "Badges", short: "Badges", hint: "See every badge you can earn and how close you are.", Icon: Award, icon: "icon-twinkle" },
] as const;

/** Two of the best-rated sites' screenshots for the mode cards (two indexed reads). */
async function cardShots(): Promise<(string | null)[]> {
  try {
    await ensureSchema();
    // Never an old site's rows moved out of a returning address's way (lib/archived-key.mjs).
    const urls = (await db().execute(`SELECT url FROM ratings WHERE ${NOT_ARCHIVED_SQL("url")} ORDER BY elo DESC LIMIT 2`)).rows.map((r) => String(r.url));
    const bases = await shotBases(urls);
    return [0, 1].map((k) => (bases.get(urls[k]) ? heroOf(bases.get(urls[k])!) : null));
  } catch {
    return [null, null];
  }
}

/** The Badges card has no screenshot: three of the badge drawings (components/me/Badges.tsx shows them all). */
const CARD_BADGES = [
  { id: "votes10", size: 36 },
  { id: "vote", size: 48 },
  { id: "perfect", size: 36 },
];

function BadgeDrawings() {
  return (
    <span className="hidden w-28 shrink-0 items-center justify-center -space-x-2 border-r border-edge bg-raised lg:flex xl:w-40" aria-hidden data-card-badges>
      {CARD_BADGES.map(({ id, size }) => (
        <span key={id} className={size > 40 ? "relative z-10" : ""}>
          <BadgeArt id={id} hue={(BADGES as { id: string; hue: number }[]).find((b) => b.id === id)!.hue} size={size} idPrefix="card" />
        </span>
      ))}
    </span>
  );
}

export default async function PlayPage({ searchParams }: { searchParams: Promise<{ mode?: string; quiz?: string }> }) {
  const sp = await searchParams;
  const games = gamesEnabled();
  const mode = games && (sp.mode === "guess" || sp.mode === "badges") ? sp.mode : "faceoff";
  const quizId = typeof sp.quiz === "string" && QUIZ_ID.test(sp.quiz) ? sp.quiz : null;
  const shots = games ? await cardShots() : [];
  // The practice intro is drawn with the page, so it never pushes the cards down later.
  const intro = !(await auth())?.user && (await cookies()).get(INTRO_COOKIE)?.value !== "1";

  return (
    <div className="wrap py-4 sm:py-8 md:[@media(max-height:960px)]:py-4">
      <h1 className="sr-only">{games ? "Play" : "Face-off"}</h1>
      {games && (
        <nav aria-label="Game mode" className="rise mb-5 grid grid-cols-3 gap-2 sm:mb-7 sm:gap-4 md:[@media(max-height:960px)]:mb-4">
          {MODES.map(({ key, href, label, short, hint, Icon, icon }, k) => (
            <a
              key={key}
              href={href}
              aria-current={mode === key ? "page" : undefined}
              className="card card-hover group relative flex items-stretch overflow-hidden aria-[current=page]:ring-2 aria-[current=page]:ring-accent"
            >
              {key === "badges" ? (
                <BadgeDrawings />
              ) : shots[k] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={shots[k]!} alt="" className="hidden w-28 shrink-0 border-r border-edge bg-raised object-cover object-top lg:block xl:w-40" />
              ) : (
                <span className="hidden w-28 shrink-0 border-r border-edge bg-raised lg:block xl:w-40" aria-hidden />
              )}
              <span className="flex min-w-0 flex-1 items-start gap-3 p-3 sm:p-5">
                <span className="icon-tile hidden h-11 w-11 shrink-0 sm:grid">
                  <Icon className={`h-5 w-5 ${icon}`} aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-[13px] leading-tight font-bold sm:gap-2 sm:text-lg">
                    <Icon className="h-4 w-4 shrink-0 text-accent sm:hidden" aria-hidden /> <span className="sm:hidden">{short}</span>
                    <span className="hidden sm:inline">{label}</span>
                  </span>
                  <span className="mt-0.5 hidden text-xs text-mute sm:block sm:text-sm md:[@media(max-height:960px)]:hidden">{hint}</span>
                </span>
              </span>
            </a>
          ))}
        </nav>
      )}
      <div className="rise" style={{ "--d": "80ms" } as React.CSSProperties}>
        <PlayGames mode={mode} games={games} quizId={mode === "guess" ? quizId : null} intro={intro} badges={(BADGES as { id: string; name: string; how: string; hue: number; target: number; counter: string }[]).map(({ id, name, how, hue, target, counter }) => ({ id, name, how, hue, target, counter }))} />
      </div>
    </div>
  );
}
