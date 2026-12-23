import { Fragment } from "react";
import { Check, Info, Sparkles, Swords, Trophy, X } from "lucide-react";
import { SharedPlace, withTies } from "@/components/tiers/SharedPlace";
import { BoardCard } from "@/components/top/BoardCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { EloTierBadge, RankBadge } from "@/components/ui/badges";
import { ScreenshotFrame } from "@/components/ui/ScreenshotFrame";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { ROUTES } from "@/lib/nav";
import { isPublicTier } from "@/lib/tiers.mjs";
import { PROVISIONAL_BELOW } from "@/lib/tiers-copy";
import type { RankedBoard as Board, RankedRow } from "@/lib/tiers-board";
import type { Why } from "@/lib/leaderboard";

// The leaderboard as one ranked board (RANKING_V2 only): the order code
// checks start and people's votes refine (lib/tiers-board.ts), each row with its
// letter (public tiers only) and what places it: its code score until it has
// enough votes, then its ELO. Two share a place only with the same rating and
// code score (owner, 2026-12-13); the place is named once, above them. With the flag
// off /top is the ELO board (components/top/Leaderboard.tsx); with it on, that
// board is "Votes only" at /top/votes, linked from here.

const FIRST_PAGE = 50;

/** "Dec 13, 2026", the same on the server and in every time zone. */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function RankedBoard({ board }: { board: Board }) {
  const { rows } = board;
  const n = (v: number) => v.toLocaleString("en-US");
  const votesPlaceNone = rows.every((r) => r.provisional);
  const items = withTies(rows).map(({ row, starts, shown }) => (
    <Fragment key={row.url}>
      {starts && <SharedPlace {...row} shown={shown} className="border-b border-edge px-3 py-2 md:px-5" />}
      <Row r={row} />
    </Fragment>
  ));
  return (
    <div className="wrap py-8 sm:py-10">
      <div className="rise min-w-0">
        <h1 className="text-3xl font-bold tracking-tight">Leaderboard</h1>
        <p className="mt-1.5 text-sm text-mute">
          Code checks set where a portfolio starts. People&apos;s face-off votes move it from there.{" "}
          <a href="/grading#tiers" className="font-medium text-accent underline-offset-4 hover:underline">
            How it&apos;s scored
          </a>
          <span aria-hidden> · </span>
          <a href="/top/votes" className="font-medium text-accent underline-offset-4 hover:underline">
            Votes only
          </a>
        </p>
        {/* The pool, the votes that count and when it was last worked out (docs/COMMERCIALIZATION_PRD.md 4.3). */}
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm" data-board-facts>
          <span>
            <strong className="font-semibold tabular-nums">{n(board.total)}</strong> <span className="text-mute">portfolios ranked</span>
          </span>
          <span>
            <strong className="font-semibold tabular-nums">{n(board.votes)}</strong>{" "}
            <span className="text-mute">{board.votes === 1 ? "person's vote counted" : "people's votes counted"}</span>
          </span>
          {board.updatedAt && (
            <span className="text-mute">
              Updated daily, last on <time dateTime={board.updatedAt}>{dayOf(board.updatedAt)}</time>
            </span>
          )}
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
                <Swords className="h-4 w-4" aria-hidden /> Vote in a face-off
              </a>
            )
          }
        >
          It fills in as portfolios are measured.
        </EmptyState>
      ) : (
        <>
          {/* What places the rows below, said once for the whole board (owner, 2026-12-13), not marked on each row. */}
          <div
            className="rise mt-5 flex flex-col gap-3 rounded-xl border border-edge bg-raised px-3.5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            style={{ "--d": "40ms" } as React.CSSProperties}
            data-provisional-note
          >
            <p className="flex items-start gap-2 text-pretty">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-mute" aria-hidden />
              <span>
                {votesPlaceNone ? (
                  <>
                    <strong className="font-semibold">Votes haven&apos;t moved these yet.</strong> A portfolio needs {PROVISIONAL_BELOW} votes before they count
                    towards its place, and none here has them, so this order is the code score alone.
                  </>
                ) : (
                  <>Until a portfolio has {PROVISIONAL_BELOW} votes, its place is its code score alone. After that, its votes count too.</>
                )}
              </span>
            </p>
            {ROUTES.play && (
              <a href={ROUTES.play} className={`${btnSecondary} shrink-0`}>
                <Swords className="h-4 w-4" aria-hidden /> Vote in a face-off
              </a>
            )}
          </div>
          <BoardCard
            head={<Head />}
            first={items.slice(0, FIRST_PAGE)}
            rest={items.slice(FIRST_PAGE)}
            restCount={Math.max(0, rows.length - FIRST_PAGE)}
          />
          <p className="mt-4 text-xs text-mute">This ranks what code can measure on a page, refined by people&apos;s votes on look and first impression. It is not a verdict on the developer.</p>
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
      <span className="w-12 text-center">Tier</span>
      <span className="w-24 text-right">Placed by</span>
    </div>
  );
}

function Row({ r }: { r: RankedRow }) {
  const votes = `${r.votes.toLocaleString("en-US")} ${r.votes === 1 ? "vote" : "votes"}`;
  // What its place comes from now: its code score, or its ELO once it has enough votes.
  const placedBy = r.provisional
    ? { value: r.codeScore, label: r.votes > 0 ? `code score, ${votes}` : "code score" }
    : { value: r.elo.toLocaleString("en-US"), label: `ELO, ${votes}` };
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
        <span className="flex w-8 justify-center md:w-12">{isPublicTier(r.tier) && <EloTierBadge tier={r.tier} />}</span>
        <span className="w-[4.5rem] shrink-0 text-right md:w-24">
          <span className="block text-sm font-bold tabular-nums">{placedBy.value ?? "-"}</span>
          <span className="block text-[11px] leading-tight tabular-nums text-mute">{placedBy.label}</span>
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
