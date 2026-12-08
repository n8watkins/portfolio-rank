import { Leaderboard } from "@/components/top/Leaderboard";
import { loadLeaderboard } from "@/lib/leaderboard";
import { tiersShown } from "@/lib/tiers-view";
import { RankedBoard } from "@/components/tiers/RankedBoard";
import { loadRankedBoard } from "@/lib/tiers-board";

// Rendered at most once every 5 minutes (ISR) instead of on every visit: the
// board changes once a day (tiers) or with a vote (ELO), and every
// render costs database reads (Turso bills every row scanned; docs/COSTS.md
// section C).
export const revalidate = 300;

export const metadata = {
  title: "Leaderboard - PortfolioRank",
  // The switch is a build-time value here too (next.config.ts).
  description: tiersShown()
    ? "Developer portfolios ranked from code checks of each page, refined by people's face-off votes."
    : "Developer portfolios ranked by ELO from head-to-head face-off votes.",
};

/** The ranked board while tiers are shown (RANKING_V2), else the ELO board. */
export default async function TopPage() {
  // One ranked board, the order and the letter from code checks (lib/tiers-board.ts).
  if (tiersShown()) return <RankedBoard board={await loadRankedBoard()} />;
  return <Leaderboard board={await loadLeaderboard()} />;
}
