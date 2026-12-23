import { Swords, Trophy } from "lucide-react";
import { AboutCard, LiveCard, PastPolls, PlayBand, PortfolioOfTheDay, RecentlyMeasured, TopTen } from "@/components/home/HomeCards";
import { BrowseRedirect } from "@/components/home/BrowseRedirect";
import { HomeEvents } from "@/components/home/HomeEvents";
import { PollCard } from "@/components/home/PollCard";
import { NextPollCard } from "@/components/polls/NextPollCard";
import { Showcase } from "@/components/home/Showcase";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { gamesEnabled } from "@/lib/games/server";
import { homeData } from "@/lib/home";
import { ROUTES } from "@/lib/nav";
import { nextPollOpens } from "@/lib/polls/format";

// Rendered at most every 5 minutes (ISR), the same page for everyone: every
// render costs database reads (docs/COSTS.md section C). What is the
// visitor's own (their poll vote) comes from the browser.
export const revalidate = 300;

export type Portfolio = {
  name: string;
  url: string;
  tagline?: string;
};

const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

export default async function Home() {
  const data = await homeData();
  const total = data.total.toLocaleString("en-US");
  const poll = data.polls;

  return (
    <>
      <BrowseRedirect />
      {/* homepage_view, and which way in (data-entry) a visitor follows (lib/events). */}
      <HomeEvents />
      {/* 1. The hero: vote, beside the best-graded portfolios */}
      <div className="band band-glow">
        <div className="wrap">
          <section aria-labelledby="hero" className="grid grid-cols-1 items-center gap-10 py-14 sm:py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14 lg:py-24">
            <div className="text-center lg:text-left">
              <p className="rise mb-5 inline-flex items-center gap-2 rounded-full border border-edge bg-card px-3 py-1 text-xs font-medium text-balance text-mute shadow-[var(--card-hi)]">
                {/* With tiers shown, the number /top states; a listed site joins the ranking once it is measured. */}
                <span className="attn-dot" aria-hidden /> {(data.ranked ?? data.total).toLocaleString("en-US")} portfolios ranked by code checks and votes
              </p>
              <h1 id="hero" className="rise text-4xl font-bold tracking-tight text-balance sm:text-6xl" style={d(60)}>
                The best developer portfolios,{" "}
                <span className="bg-gradient-to-r from-[#fcd34d] via-[#f59e0b] to-[#ea7a0c] bg-clip-text text-transparent">ranked</span>.
              </h1>
              <p className="rise mx-auto mt-5 max-w-xl text-[15px] text-mute text-pretty sm:text-lg lg:mx-0" style={d(120)}>
                {total} community-curated portfolios. Code checks set where each one starts; your votes in face-offs move it from there.
              </p>
              <div className="rise mt-8 flex flex-wrap items-center justify-center gap-3 lg:justify-start" style={d(180)}>
                {ROUTES.faceoff && (
                  <a href={ROUTES.faceoff} className={btnPrimary} data-entry="faceoff">
                    <Swords className="icon-shake h-4 w-4" aria-hidden /> Vote in a face-off
                  </a>
                )}
                {ROUTES.top && (
                  <a href={ROUTES.top} className={btnSecondary} data-entry="leaderboard">
                    <Trophy className="h-4 w-4" aria-hidden /> See the leaderboard
                  </a>
                )}
              </div>
            </div>
            {data.showcase.length > 0 && (
              <div className="rise mx-auto w-full max-w-xl lg:max-w-none" style={d(200)} data-entry="showcase">
                <Showcase items={data.showcase} />
              </div>
            )}
          </section>
        </div>
      </div>

      {/* 2. The rankings */}
      <div className="band band-raised band-rule py-14 lg:py-20">
        <section aria-labelledby="rankings" className="wrap" data-entry="top_ten">
          <SectionHeader eyebrow="Rankings" title="Who's on top" id="rankings" href={ROUTES.top ?? undefined} link="Full leaderboard" className="rise mb-7" />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <TopTen top={data.top} className="rise" />
            <div className="flex flex-col gap-5">
              <div className="contents" data-entry="recent">
                <RecentlyMeasured items={data.recent} now={data.at} className="reveal flex flex-1 flex-col" />
              </div>
              <div className="contents" data-entry="live">
                <LiveCard stats={data.stats} className="reveal" />
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* 3. Play */}
      {ROUTES.faceoff && data.showcase.length >= 2 && (
        <div className="band band-glow py-14 lg:py-20">
          <section aria-labelledby="play" className="wrap" data-entry="play">
            <SectionHeader eyebrow="Play" title="Test your eye" id="play" href={ROUTES.play ?? undefined} link="All games" className="rise mb-7" />
            <PlayBand shots={data.showcase.slice(2)} guess={gamesEnabled()} />
          </section>
        </div>
      )}

      {/* 4. Portfolio of the day, and what this is */}
      {data.potd && (
        <div className="band pb-14 lg:pb-20">
          <div className="wrap reveal grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)]">
            <div className="contents" data-entry="potd">
              <PortfolioOfTheDay p={data.potd} />
            </div>
            <div className="contents" data-entry="about">
              <AboutCard total={data.total} />
            </div>
          </div>
        </div>
      )}

      {/* 5. Have your say */}
      {/* Always there: between polls the card says what is next and when, never nothing. */}
      <div className="band py-14 lg:py-20">
        <section aria-labelledby="polls" className="wrap" data-entry="polls">
          <SectionHeader eyebrow="Community" title="Have your say" id="polls" href={ROUTES.polls ?? undefined} link="All polls" className="rise mb-7" />
          <div className={`reveal grid grid-cols-1 gap-5 ${poll.past.length ? "lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" : ""}`}>
            {poll.active ? (
              <PollCard poll={poll.active} />
            ) : (
              <NextPollCard question={poll.upcoming[0]?.question ?? null} opensAt={poll.upcoming[0]?.opensAt ?? nextPollOpens(new Date(data.at))} later={poll.upcoming.slice(1)} />
            )}
            {poll.past.length > 0 && <PastPolls past={poll.past} />}
          </div>
        </section>
      </div>

      {/* The newsletter and the blog join here once they have a back end and a route (ROUTES.blog). */}
    </>
  );
}
