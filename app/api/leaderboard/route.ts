import { NextResponse } from "next/server";
import { cachedResponse } from "@/lib/edge-cache";
import { db, ensureSchema } from "@/lib/db";
import { rankedSites } from "@/lib/tiers-board";
import { tiersShown } from "@/lib/tiers-view";
import { eloOrder, nameOf } from "@/lib/leaderboard";
import { isPublicTier } from "@/lib/tiers.mjs";
import { ownerMarks } from "@/lib/ownership/same-site.mjs";

// The leaderboard as JSON, read-only and public, like the method behind it
// (RANKING.md): the same board /top shows.
//   GET /api/leaderboard?limit=100
//   board "ranked"  while tiers are shown (RANKING_V2): the order code checks
//                   set and signed-in votes move (lib/tiers-board.ts
//                   rankedSites), each row with its public letter
//   board "elo"     otherwise: the ELO board from face-off votes
//                   (lib/leaderboard.ts eloOrder), no letter
// It used to serve the People, AI and Merged comparison boards
// (site_ratings); nothing reads those any more. The board changes once a day
// or with a vote, so each answer is kept at the edge for 5 minutes
// (lib/edge-cache.ts), keyed by the board and the limit.
export const dynamic = "force-dynamic";

const MAX_AGE = 300;
// The answer is kept at the edge, so it reads which sites are hidden now, not the app's kept copy (lib/roster.ts).
const FRESH = { fresh: true };

type Row = { rank: number; url: string; name: string; tier: string | null; top: number | null; elo: number; votes: number };

async function ranked(limit: number): Promise<{ total: number; rows: Row[] }> {
  const [{ sites, total }, marks] = await Promise.all([rankedSites(limit, FRESH), ownerMarks(db())]);
  return {
    total,
    rows: sites.map((s) => ({
      rank: s.rank,
      url: s.url,
      name: s.name,
      // A letter only where a page would show one: a public tier, and not a grade its owner hid.
      tier: isPublicTier(s.tier) && !marks.gradeHidden(s.url) ? s.tier : null,
      top: s.top,
      elo: s.elo,
      votes: s.votes,
    })),
  };
}

async function elo(limit: number): Promise<{ total: number; rows: Row[] }> {
  const rows = (await eloOrder(limit, FRESH)).map((r, i) => ({ rank: i + 1, url: r.url, name: nameOf(r.url), tier: null, top: null, elo: Math.round(r.elo), votes: r.votes }));
  return { total: rows.length, rows };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get("limit"))) || 100, 1), 500);
  const board = tiersShown() ? "ranked" : "elo";
  const key = `${url.origin}/api/leaderboard?board=${board}&limit=${limit}`;
  return cachedResponse(key, async () => {
    await ensureSchema();
    const body = board === "ranked" ? await ranked(limit) : await elo(limit);
    return NextResponse.json({ board, ...body }, { headers: { "cache-control": `public, max-age=${MAX_AGE}` } });
  });
}
