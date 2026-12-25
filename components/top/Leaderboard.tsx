import { Fragment } from "react";
import { Check, Sparkles, Swords, Trophy, X } from "lucide-react";
import { SharedPlace, withTies } from "@/components/tiers/SharedPlace";
import { BoardCard } from "@/components/top/BoardCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { RankBadge } from "@/components/ui/badges";
import { ScreenshotFrame } from "@/components/ui/ScreenshotFrame";
import { btnPrimary } from "@/components/ui/styles";
import { BASE_ELO } from "@/lib/elo";
import { ROUTES } from "@/lib/nav";
import { PEOPLE_VOTES_NOTE } from "@/lib/tiers-copy";
import type { Entry, Leaderboard as Board, Why } from "@/lib/leaderboard";

// The ELO board from face-off votes (lib/leaderboard.ts): /top while tiers are
// not shown (RANKING_V2 off), and "Votes only" at /top/votes while they are
// (owner, 2026-12-13), beside the ranked board (components/tiers/RankedBoard.tsx).
// Gold, silver and bronze trophies for the top 3, a big screenshot on every
// row and the basics its code checks found as chips. An equal ELO shares a
// place, named once above the tie, with no trophy.

const FIRST_PAGE = 50;

/** `votesOnly`: shown at /top/votes beside the ranked board, so it says what it leaves out and links back. */
export function Leaderboard({ board, votesOnly = false }: { board: Board; votesOnly?: boolean }) {
  const { rows } = board;
  const items = withTies(rows).map(({ row, starts, shown }) => (
    <Fragment key={row.url}>
      {starts && <SharedPlace {...row} shown={shown} className="border-b border-edge px-3 py-2 md:px-5" />}
      <Row r={row} />
    </Fragment>
  ));
  return (
    <div className="wrap py-8 sm:py-10">
      <div className="rise min-w-0">
        {votesOnly && (
          <a href="/top" className="text-sm font-medium text-accent underline-offset-4 hover:underline">
            &larr; Leaderboard
          </a>
        )}
        <h1 className={`text-3xl font-bold tracking-tight ${votesOnly ? "mt-2" : ""}`}>{votesOnly ? "Votes only" : "Leaderboard"}</h1>
        <p className="mt-1.5 text-sm text-mute">
          {votesOnly
            ? "Ranked by ELO from people's face-off votes alone, with no code checks. The leaderboard starts from code checks and lets votes refine it. "
            : "Ranked by ELO from head-to-head face-off votes. "}
          {board.totalVotes.toLocaleString("en-US")} {board.totalVotes === 1 ? "person's vote counted" : "people's votes counted"}.{" "}
          <a href={votesOnly ? "/grading#tiers" : (ROUTES.about ?? "/how")} className="whitespace-nowrap font-medium text-accent underline-offset-4 hover:underline">
            How it&apos;s scored
          </a>
        </p>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          className="rise mt-6"
          icon={Trophy}
          title="No portfolios on this board yet."
          action={
            ROUTES.play && (
              <a href={ROUTES.play} className={btnPrimary}>
                <Swords className="h-4 w-4" aria-hidden /> Cast the first votes
              </a>
            )
          }
        >
          It fills in as people vote in the face-off.
        </EmptyState>
      ) : (
        <>
          <ul className="rise mt-5 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-mute" style={{ "--d": "60ms" } as React.CSSProperties} aria-label="How to read this">
            <li>
              <strong className="font-semibold text-ink">ELO</strong> everyone starts at {BASE_ELO}; a signed-in vote moves the two portfolios it compares
            </li>
            <li>A vote cast before signing in is practice: it counts once you sign in.</li>
            <li>A portfolio is listed after its first counted vote.</li>
            <li>{PEOPLE_VOTES_NOTE}</li>
          </ul>

          <BoardCard
            head={<Head />}
            first={items.slice(0, FIRST_PAGE)}
            rest={items.slice(FIRST_PAGE)}
            restCount={Math.max(0, rows.length - FIRST_PAGE)}
          />
          <p className="mt-4 text-xs text-mute">This is how look and first impression fared in face-off votes, not a verdict on the developer.</p>
        </>
      )}
    </div>
  );
}

function Head() {
  return (
    <div className="hidden items-center gap-5 border-b border-edge px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-mute md:flex" aria-hidden>
      <span className="w-10 text-right">#</span>
      <span className="flex-1">Portfolio</span>
      <span className="w-16 text-right">Votes</span>
      <span className="w-16 text-right">ELO</span>
    </div>
  );
}

function Row({ r }: { r: Entry }) {
  return (
    <li className="border-b border-edge last:border-b-0">
      <a href={`/p/${encodeURIComponent(r.url)}`} className="group flex items-center gap-3 px-3 py-3 transition hover:bg-raised focus-visible:-outline-offset-2 md:gap-5 md:px-5 md:py-4">
        {/* A shared place is named once, above the tie; a screen reader still hears it on each row. On a phone its rows use the column's width. */}
        <span className={`flex w-9 shrink-0 justify-end md:w-10 ${r.tied ? "max-md:contents" : ""}`}>
          {r.tied ? <span className="sr-only">Shared place {r.rank}</span> : <RankBadge rank={r.rank} size={r.rank <= 3 ? "lg" : "md"} />}
        </span>
        <span className="w-20 shrink-0 max-sm:hidden md:w-44 lg:w-52">
          <ScreenshotFrame src={r.shot} alt="" domain={r.domain} eager={r.rank <= 3} className="rounded-lg border border-edge transition group-hover:border-edge-strong" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold md:text-[15px]">{r.name}</span>
          <span className="block truncate text-xs text-mute">{r.tagline ?? r.domain}</span>
          {r.why && <WhyChips why={r.why} />}
        </span>
        <span className="hidden w-16 text-right text-sm tabular-nums text-mute md:block">{r.votes}</span>
        <span className="w-[4.75rem] shrink-0 text-right md:w-16">
          <span className="block text-sm font-bold tabular-nums">
            <span className="sr-only">ELO </span>
            {r.score}
          </span>
          <span className="block whitespace-nowrap text-[11px] tabular-nums text-mute md:hidden">
            {r.votes} {r.votes === 1 ? "vote" : "votes"}
          </span>
        </span>
      </a>
    </li>
  );
}

/** The basics its code checks found, as chips (no AI note is shown: lib/leaderboard.ts whyFor). */
function WhyChips({ why }: { why: Why }) {
  return (
    <span className="mt-2 hidden md:block">
      {why.facts.length > 0 && (
        <span className="flex flex-wrap gap-1.5">
          <span className="sr-only">Basics:</span>
          {why.facts.map((f) => (
            <span
              key={f.label}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${f.pass ? "border-up/30 text-ink" : "border-edge text-mute line-through decoration-mute/60"}`}
            >
              {f.pass ? <Check className="h-3 w-3 text-up" aria-label="has" /> : <X className="h-3 w-3" aria-label="missing" />}
              {f.label}
            </span>
          ))}
        </span>
      )}
      {why.best && (
        <span className="mt-1.5 flex items-center gap-1.5 text-xs text-mute">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
          <span className="truncate">
            <span className="font-medium text-ink">{why.best.label}:</span> {why.best.note}
          </span>
        </span>
      )}
    </span>
  );
}
