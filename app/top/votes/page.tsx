import { redirect } from "next/navigation";
import { Leaderboard } from "@/components/top/Leaderboard";
import { loadLeaderboard } from "@/lib/leaderboard";
import { tiersShown } from "@/lib/tiers-view";

// "Votes only" (owner, 2026-12-13): the ELO board from people's face-off votes
// alone, kept at its own address once /top is the ranked board (RANKING_V2),
// with a link to it from /top. While tiers are not shown, /top is this board,
// so this address sends there. Rendered at most once every 5 minutes, as /top.
export const revalidate = 300;

export const metadata = {
  title: "Votes only - PortfolioRank",
  description: "Developer portfolios ranked by ELO from people's head-to-head face-off votes alone, with no code checks.",
  alternates: { canonical: "/top/votes" },
};

export default async function VotesOnlyPage() {
  if (!tiersShown()) redirect("/top");
  return <Leaderboard board={await loadLeaderboard()} votesOnly />;
}
