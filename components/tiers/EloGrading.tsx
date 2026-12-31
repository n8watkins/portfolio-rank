import { ArrowRight, ChevronRight, CircleCheck, Code2, Crown, Flag, Swords } from "lucide-react";
import { GeminiQuestions } from "./GeminiQuestions";
import { EloTierBadge } from "@/components/ui/badges";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { ROUTES } from "@/lib/nav";
import { CODE_CRITERIA } from "@/pipeline/rubric.mjs";
import { codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { ELO_PER_POINT, FAMILIES, SEED_SPREAD, SETTLED_FACEOFFS, S_MIN_WINS, TIER_LADDER, familyOf, tierCounts } from "@/lib/tiers.mjs";
import { PEOPLE_VOTES_NOTE, PROVISIONAL_BELOW } from "@/lib/tiers-copy";
import { readTierMeta } from "@/lib/tiers-db.mjs";
import { db, ensureSchema } from "@/lib/db";
import { CHECK_ITEMS, CHECK_POINTS } from "@/lib/check-points.mjs";
import { RESEED_ON } from "@/lib/ranking/config.mjs";

// How grading works while tiers are shown (RANKING_V2 only; app/grading/page.tsx
// renders this instead of its own content while the flag is on): the ladder
// with today's counts, the points from code checks, the fine print, how to
// climb, what is checked and what a face-off vote does. A tier starts from
// code checks and people's votes refine it (RANKING.md); no AI model grades a
// page, no AI comparison runs and no AI vote counts (lib/tiers-copy.ts). The criteria come from the rubric
// (pipeline/rubric.mjs) and the tier settings from lib/tiers.mjs, so this
// page follows them when they change.

const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

// The ladder, from lib/tiers.mjs (the owner's settings).
/** Today's count in each tier, from the daily run's library size (lib/tiers-db.mjs, one row); null when the database can't be read. */
async function liveCounts(): Promise<{ counts: Record<string, number>; total: number; ranked: number } | null> {
  try {
    await ensureSchema();
    const meta = (await readTierMeta(db())) as { n?: number; sBand?: { counts?: Record<string, number> } | null } | null;
    const n = meta?.n ?? 0;
    return n ? { counts: tierCounts(n, meta?.sBand?.counts ?? null), total: n, ranked: n } : null;
  } catch {
    return null;
  }
}

/** The bands a report names, best first: `of` is the band's share in twentieths, drawn as a little bar. */
const BANDS = [
  { band: "Top 5%", of: 1, note: "1 in 20" },
  { band: "Top 10%", of: 2, note: "1 in 10" },
  { band: "Top 25%", of: 5, note: "1 in 4" },
  { band: "Top half", of: 10, note: "1 in 2" },
];

// The facts that count, in short words.
const FACT_NAMES: Record<string, string> = {
  contact: "Contact",
  resume: "Resume",
  github: "GitHub",
  project_links: "Working project links",
  own_domain: "Own domain",
  fresh_footer: "Up-to-date footer",
  original: "Not a template",
};

export async function EloGrading() {
  const live = await liveCounts();
  const facts = CODE_CRITERIA.filter((c) => c.weight > 0);
  return (
    <div className="pb-20">
      <section aria-labelledby="grading" className="band band-glow">
        <div className="mx-auto max-w-3xl px-4 py-12 text-center sm:px-6 sm:py-16">
          <p className="rise text-xs font-semibold uppercase tracking-[0.14em] text-accent">Grading</p>
          <h1 id="grading" className="rise mt-2 text-4xl font-bold tracking-tight text-balance sm:text-5xl" style={d(40)}>
            How grading works
          </h1>
          <p className="rise mx-auto mt-4 max-w-xl text-[15px] text-mute text-pretty sm:text-lg" style={d(80)}>
            Your tier starts from code checks of your page, its speed and its share card. People&apos;s face-off votes refine it from
            there. No AI model grades a page.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-4xl px-4 sm:px-6">
        {/* The tiers, with today's counts */}
        <section aria-labelledby="tiers" className="mt-12">
          <SectionHeader id="tiers" eyebrow="Your tier" title="Your tier is your place in the ranking" className="mb-3" />
          <ol className="grid max-w-2xl list-decimal gap-1.5 pl-5 text-[15px] text-pretty marker:font-semibold marker:text-accent">
            <li>
              A portfolio is ranked from code checks once its page is measured and shows at least 4 of 6 signs of a portfolio (your name,
              projects, an about section, contact, a resume, GitHub), or was confirmed as a portfolio by the AI check before that was
              switched off: up to 100 points for speed, accessibility, a share card, working
              project links and the basics a hiring manager looks for (below). The points set where it starts, in a straight line: the
              library&apos;s best score starts {(2 * SEED_SPREAD * ELO_PER_POINT).toLocaleString("en-US")} ELO above its lowest, so a
              site with everything starts well ahead of an average one. Equal points start level. No vote is made up. A site added
              through Add your portfolio also waits until a person has looked at it.
            </li>
            <li>
              People&apos;s face-off votes refine it from there: a signed-in vote moves the two portfolios it compares, the winner up and
              the loser down. Every vote counts from the first, but a portfolio&apos;s place keeps coming from its points until it has{" "}
              {PROVISIONAL_BELOW} people&apos;s votes, so one lucky win never puts it in the top 10. From the {PROVISIONAL_BELOW}th vote on,
              all of them count. A practice vote moves nothing. {PEOPLE_VOTES_NOTE}
            </li>
            <li>
              Two portfolios share a place only when they have the same points and the same rating from votes; the leaderboard lists
              them together under it. A shared place shares one letter, and its &ldquo;top N%&rdquo; counts everyone in it.
            </li>
            <li>
              Your place among all ranked portfolios sets your tier from day one: A is the top 30%, B the next 40%, C the rest.
            </li>
            <li>
              S is earned: {S_MIN_WINS} face-off wins while in the top 1%. Drop out of the top 1% and it goes back to your place&apos;s
              letter.
            </li>
          </ol>
          {live && <p className="mt-3 text-sm text-mute">Ranked against {live.total.toLocaleString("en-US")} portfolios today.</p>}
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead>
                <tr className="border-b border-edge text-left text-xs uppercase tracking-wider text-mute">
                  <th className="py-2 pl-2 pr-3 font-medium">Tier</th>
                  <th className="py-2 pr-3 font-medium">Who gets it</th>
                  <th className="py-2 pr-2 text-right font-medium">Today</th>
                </tr>
              </thead>
              {FAMILIES.map((f) => (
                <tbody key={f.family} className="border-b border-edge last:border-b-0">
                  {TIER_LADDER.filter((t) => familyOf(t.tier) === f.family).map((t, i) => (
                    <tr key={t.tier} className={f.family === "A" ? "bg-accent-soft" : undefined}>
                      <td className="py-1.5 pl-2 pr-3">
                        <span className="flex items-center gap-3">
                          <EloTierBadge tier={t.tier} />
                          {(t.tier === "SSS" || i === (f.family === "S" ? 1 : 0)) && (
                            <span className={`font-semibold ${f.family === "A" ? "text-accent" : ""}`}>{t.tier === "SSS" ? "Elite" : f.name}</span>
                          )}
                        </span>
                      </td>
                      <td className="py-1.5 pr-3 text-mute">{t.note}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{live ? live.counts[t.tier].toLocaleString("en-US") : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p className="mt-3 text-sm text-pretty">
            <strong className="font-semibold text-accent">A is the top 30%.</strong> <span className="text-mute">If your portfolio reaches A, it is ahead of most of the library: share it.</span>
          </p>
          <p className="mt-1.5 text-sm text-mute text-pretty">
            Lists and share cards show tiers SSS to B&minus;. A C or D letter is shown only on the portfolio&apos;s own page and report,
            beside its code score.
          </p>
        </section>

        {/* The starting points, from the settings (lib/check-points.mjs) */}
        <section aria-labelledby="points" className="mt-14">
          <SectionHeader id="points" eyebrow="The score" title="Points from automated checks" className="mb-3" />
          <p className="max-w-2xl text-[15px] text-mute text-pretty">
            Measured by code from data we already saved: Lighthouse, the page&apos;s share card and links, and the capture. Something not
            measured yet (say, no Lighthouse run) gets the library&apos;s typical value, never a zero. Your portfolio&apos;s page shows
            its Code checks score out of 100 and what to fix.
          </p>
          <ul className="mt-4 grid grid-cols-1 gap-x-8 text-sm sm:grid-cols-2">
            {CHECK_ITEMS.map((i) => (
              <li key={i.id} className="flex items-baseline justify-between gap-3 border-b border-edge py-1.5">
                <span>{i.name}</span>
                <span className={`shrink-0 font-semibold tabular-nums ${CHECK_POINTS[i.id as keyof typeof CHECK_POINTS] < 0 ? "text-down" : ""}`}>
                  {CHECK_POINTS[i.id as keyof typeof CHECK_POINTS] < 0 ? CHECK_POINTS[i.id as keyof typeof CHECK_POINTS] : `+${CHECK_POINTS[i.id as keyof typeof CHECK_POINTS]}`}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-mute">Equal points start level and share a place until votes set them apart; who was measured first never counts.</p>
        </section>

        {/* Caution, updates, grade and tier */}
        <section aria-labelledby="rules" className="mt-14">
          <SectionHeader id="rules" eyebrow="The fine print" title="A careful ELO, updates and AI" className="mb-5" />
          <dl className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="card p-5">
              <dt className="font-bold">A careful ELO</dt>
              <dd className="mt-2 text-sm text-mute text-pretty">
                The ELO behind a tier is the same place as a number: it starts from the points and counts how sure we are, not just
                wins. With few face-offs it stays careful, so three lucky wins don&apos;t jump a portfolio past one that has won steadily.
              </dd>
            </div>
            <div className="card p-5">
              <dt className="font-bold">When it updates</dt>
              <dd className="mt-2 text-sm text-mute text-pretty">
                A signed-in vote counts at once, and tiers are placed again once a day. Your Code checks score follows each new
                measurement of your page;{" "}
                {RESEED_ON
                  ? "your place takes the new points the next day, and a lower score only counts once a second measurement agrees."
                  : "your place takes the new points when the whole ranking is rebuilt, which is run by hand for now."}{" "}
                Until {PROVISIONAL_BELOW} people&apos;s votes have counted, a place is marked Provisional: it comes from the code
                checks alone. After {SETTLED_FACEOFFS} face-offs a rank counts as settled.
              </dd>
            </div>
            <div className="card p-5">
              <dt className="font-bold">No AI grading</dt>
              <dd className="mt-2 text-sm text-mute text-pretty">
                No AI answer sets your grade or your tier. The AI check that asks whether a page is a portfolio is switched off. {PEOPLE_VOTES_NOTE}
              </dd>
            </div>
          </dl>
        </section>

        {/* How to improve */}
        <section aria-labelledby="improve" className="mt-14">
          <SectionHeader id="improve" eyebrow="Climbing" title="How to improve your tier" className="mb-5" />
          <ol className="grid max-w-2xl list-decimal gap-2 pl-5 text-[15px] text-pretty marker:font-semibold marker:text-accent">
            <li>Read your portfolio&apos;s page: it lists what to fix.</li>
            <li>Face-offs show listed portfolios in pairs. Votes are what move a place after its start.</li>
            <li>
              Pass every code check: speed, accessibility and search basics, a share card, at least two project links that load,
              your resume, your GitHub, a way to reach you, your own domain, a page that fits a phone and a current footer year.
            </li>
            <li>Show each project with the problem, your part and the outcome, not just a list of tools.</li>
            <li>Make the first screen say who you are and what you do.</li>
            {codeClaimsEnabled() && (
              <li>
                After a real change, claim your page and press &ldquo;Check again&rdquo; (at most once an hour). Your place takes the
                new points the next time the ranking is rebuilt.
              </li>
            )}
          </ol>
        </section>

        {/* Top X% */}
        <section aria-labelledby="place" className="mt-14">
          <SectionHeader id="place" eyebrow="Your place" title="What “Top 10%” means" className="mb-5" />
          <p className="text-[15px] text-mute">
            Only 1 in 10 ranked portfolios rank higher. A portfolio&apos;s page and its report card show the same place.
          </p>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {BANDS.map((b) => (
              <li key={b.band} className="card p-4">
                <span className="block text-lg font-bold tabular-nums">{b.band}</span>
                <span className="mt-2 flex gap-0.5" aria-hidden>
                  {Array.from({ length: 20 }, (_, i) => (
                    <span key={i} className={`h-2 flex-1 rounded-full ${i < b.of ? "bg-fill" : "bg-edge"}`} />
                  ))}
                </span>
                <span className="mt-1.5 block text-sm text-mute">{b.note}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* What's checked */}
        <section aria-labelledby="checked" className="mt-14">
          <SectionHeader id="checked" eyebrow="What's checked" title="Measured by code, no AI" className="mb-5" />
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="card p-5 sm:p-6">
              <h3 className="flex items-center gap-2 font-bold">
                <Code2 className="h-4 w-4 text-mute" aria-hidden /> Code: yes or no
              </h3>
              <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm">
                {facts.map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <CircleCheck className="h-4 w-4 shrink-0 text-up" aria-hidden />
                    {FACT_NAMES[c.id] ?? c.name}
                  </li>
                ))}
              </ul>
            </div>
            <div className="card p-5 sm:p-6">
              <GeminiQuestions />
            </div>
          </div>
          <p className="mt-3 text-sm text-mute">A grade describes the page, not the developer.</p>
        </section>

        {/* People's votes */}
        <section aria-labelledby="votes" className="mt-14">
          <SectionHeader id="votes" eyebrow="The ranking" title="From code checks to a tier" className="mb-5" />
          <ol className="grid grid-cols-1 items-stretch gap-2 md:grid-cols-[1fr_auto_1fr_auto_1fr]">
            {[
              { Icon: Flag, title: "Start from code checks", body: "The points set where you start" },
              { Icon: Swords, title: "People's votes", body: "Face-offs move you up or down" },
              { Icon: Crown, title: "Your place", body: "Sets your tier, once a day" },
            ].map(({ Icon, title, body }, i) => (
              <li key={title} className="contents">
                {i > 0 && <ChevronRight className="mx-auto h-5 w-5 self-center text-mute max-md:rotate-90" aria-hidden />}
                <span className="card flex items-center gap-3 p-4">
                  <span className="icon-tile h-10 w-10 shrink-0">
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span>
                    <span className="block font-semibold">{title}</span>
                    <span className="block text-sm text-mute">{body}</span>
                  </span>
                </span>
              </li>
            ))}
          </ol>
          <ul className="mt-4 grid gap-1.5 text-sm text-mute">
            <li>A practice vote moves nothing; sign in and it counts.</li>
            <li>In a face-off, beating a higher-rated portfolio moves you more.</li>
          </ul>
        </section>

        <div className="mt-14 flex flex-wrap items-center justify-center gap-3">
          {ROUTES.grade && (
            <a href={ROUTES.grade} className={btnPrimary}>
              Grade your portfolio <ArrowRight className="nudge h-4 w-4" aria-hidden />
            </a>
          )}
          {ROUTES.faceoff && (
            <a href={ROUTES.faceoff} className={btnSecondary}>
              <Swords className="h-4 w-4" aria-hidden /> Vote in a face-off
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
