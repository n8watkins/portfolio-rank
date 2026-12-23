import { ordinal } from "@/lib/tiers-copy";

/** What a tie needs to say about itself (lib/tiers-board.ts RankedSite). */
export type Shared = { rank: number; sharedBy: number; sharedByMore: boolean };

/**
 * The line above portfolios that share a place, on the leaderboard and the
 * home page's Top 10: the place once for the whole tie, instead of the same
 * "=1" on every row. `shown` is how many of them this board lists.
 */
export function SharedPlace({ rank, sharedBy, sharedByMore, shown, className = "" }: Shared & { shown: number; className?: string }) {
  return (
    <li className={`flex flex-wrap items-baseline gap-x-2 bg-raised/60 text-xs text-mute ${className}`} data-shared-place={rank}>
      <span className="text-sm font-bold tabular-nums text-ink">{ordinal(rank)} place</span>
      <span>
        shared by {sharedBy}
        {sharedByMore ? " or more" : ""}, {shown < sharedBy ? `${shown} shown, ` : ""}in no order
      </span>
    </li>
  );
}

/** The rows of a board with, for each, whether a tie starts there and how many of that tie are listed. */
export function withTies<T extends { rank: number; tied: boolean }>(rows: T[]): { row: T; starts: boolean; shown: number }[] {
  return rows.map((row, i) => ({ row, starts: row.tied && rows[i - 1]?.rank !== row.rank, shown: rows.filter((r) => r.rank === row.rank).length }));
}
