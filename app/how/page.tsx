import type { Metadata } from "next";
import { Code2, Crown, ListPlus, Swords, Trophy } from "lucide-react";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { ROUTES } from "@/lib/nav";
import { PORTFOLIO_COUNT_LABEL } from "@/lib/portfolio-count";
import { PROVISIONAL_BELOW } from "@/lib/tiers-copy";
import { tiersShown } from "@/lib/tiers-view";

// How it works, in four steps: how a portfolio gets listed, what code checks,
// what a vote does and what a tier is. The details (points, shares, the fine
// print) are on /grading and in RANKING.md; keep this page short.

export const metadata: Metadata = {
  title: "How it works - PortfolioRank",
  description: "How PortfolioRank ranks developer portfolios: code checks set where each one starts, and people's face-off votes move it from there.",
  alternates: { canonical: "/how" },
};

const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;
const link = "font-medium text-ink underline decoration-edge-strong underline-offset-2 hover:decoration-accent";

export default function HowPage() {
  const tiers = tiersShown();
  const steps = [
    {
      Icon: ListPlus,
      title: "A portfolio joins the list",
      body: (
        <>
          Most come from{" "}
          <a href="https://github.com/emmabostian/developer-portfolios" className={link}>
            the community list Emma Bostian started
          </a>
          .{" "}
          {ROUTES.add && (
            <>
              You can also{" "}
              <a href={ROUTES.add} className={link}>
                add your own
              </a>
              : it&apos;s checked right away and joins the ranking once it&apos;s approved.
            </>
          )}
        </>
      ),
    },
    {
      Icon: Code2,
      title: "Code checks it",
      body: "It gets a score out of 100 for things code can measure: speed on phones and desktops, accessibility, project links that load, a share card, and a resume, GitHub and contact link. No AI model grades it. That score sets where the portfolio starts.",
    },
    {
      Icon: Swords,
      title: "People vote",
      body: `In a face-off you see two portfolios and pick the better one. The winner's rating goes up and the other's goes down. ${tiers ? `Once a portfolio has ${PROVISIONAL_BELOW} votes, they move its place too. ` : ""}Sign in for your vote to count; practice votes move nothing.`,
    },
    ...(tiers
      ? [
          {
            Icon: Crown,
            title: "Its place sets its tier",
            body: "A is the top 30%, B the next 40%, C the rest. S has to be earned by winning face-offs at the very top. Portfolios with the same score and the same votes share a place.",
          },
        ]
      : []),
  ];

  return (
    <div className="pb-20">
      <section aria-labelledby="how" className="band band-glow">
        <div className="mx-auto max-w-3xl px-4 py-12 text-center sm:px-6 sm:py-16">
          <h1 id="how" className="rise text-4xl font-bold tracking-tight text-balance sm:text-5xl">
            How it works
          </h1>
          <p className="rise mx-auto mt-4 max-w-xl text-[15px] text-mute text-pretty sm:text-lg" style={d(40)}>
            {PORTFOLIO_COUNT_LABEL} developer portfolios in one ranking. Code checks set where each one starts, and your votes move it from there.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <ol className="mt-10 grid gap-3">
          {steps.map(({ Icon, title, body }, i) => (
            <li key={title} className="card rise flex gap-4 p-5" style={d(80 + 40 * i)}>
              <span className="icon-tile h-10 w-10 shrink-0">
                <Icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="font-bold">
                  {i + 1}. {title}
                </h2>
                <p className="mt-1.5 text-[15px] leading-relaxed text-mute text-pretty">{body}</p>
              </div>
            </li>
          ))}
        </ol>

        <p className="mt-6 text-[15px] leading-relaxed text-mute text-pretty">
          A rank describes the page, not the developer. Every point and the fine print are on{" "}
          <a href={ROUTES.grading ?? "/grading"} className={link}>
            How grading works
          </a>
          . Is one of these portfolios yours?{" "}
          <a href="/claim" className={link}>
            Re-check it, hide its grade or remove it
          </a>
          .
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          {ROUTES.faceoff && (
            <a href={ROUTES.faceoff} className={btnPrimary}>
              <Swords className="icon-shake h-4 w-4" aria-hidden /> Vote in a face-off
            </a>
          )}
          {ROUTES.top && (
            <a href={ROUTES.top} className={btnSecondary}>
              <Trophy className="h-4 w-4" aria-hidden /> See the leaderboard
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
