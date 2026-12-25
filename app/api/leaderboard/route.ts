import { NextResponse } from "next/server";
import { cachedResponse } from "@/lib/edge-cache";
import { ensureSchema } from "@/lib/db";
import { countedVotes, rankedSites } from "@/lib/tiers-board";
import { tiersShown } from "@/lib/tiers-view";
import { eloOrder, nameOf } from "@/lib/leaderboard";
import { isPublicTier } from "@/lib/tiers.mjs";

// The leaderboard as JSON, read-only and public, like the method behind it
// (RANKING.md): the same board /top shows.
//   GET /api/leaderboard?limit=100
//   board "ranked"  while tiers are shown (RANKING_V2): the order code checks
//                   set and signed-in votes move (lib/tiers-board.ts
//                   rankedSites), each row with its public letter
//   board "elo"     otherwise: the ELO board from face-off votes
//                   (lib/leaderboard.ts eloOrder), no letter
// The People, AI and Merged comparison boards it once served were retired
// on 2026-12-13 (docs/DECISIONS.md). The board changes once a day
// or with a vote, so each answer is kept at the edge for 5 minutes
// (lib/edge-cache.ts), keyed by the board and the limit.
export const dynamic = "force-dynamic";

const MAX_AGE = 300;
// The answer is kept at the edge, so it reads which sites are hidden now, not the app's kept copy (lib/roster.ts).
const FRESH = { fresh: true };

type Row = { rank: number; tied?: boolean; url: string; name: string; tier: string | null; top: number | null; elo: number; votes: number; provisional?: boolean };

/**
 * The ranked board: also the people's votes counted, when the places were last worked out, and each row's
 * provisional mark, as /top states them. `rank` is shared by a tie (the same rating and code score), marked `tied`.
 */
async function ranked(limit: number): Promise<{ total: number; votes: number; updatedAt: string | null; rows: Row[] }> {
  const [{ sites, total, updatedAt }, votes] = await Promise.all([rankedSites(limit, FRESH), countedVotes()]);
  return {
    total,
    votes,
    updatedAt,
    rows: sites.map((s) => ({
      rank: s.rank,
      tied: s.tied,
      url: s.url,
      name: s.name,
      // A letter only where a page would show one: a public tier (rankedSites already left out a grade its owner hid).
      tier: isPublicTier(s.tier) ? s.tier : null,
      top: s.top,
      elo: s.elo,
      votes: s.votes,
      provisional: s.provisional,
    })),
  };
}

async function elo(limit: number): Promise<{ total: number; rows: Row[] }> {
  const rows = (await eloOrder(limit, FRESH)).map((r) => ({ rank: r.rank, tied: r.tied, url: r.url, name: nameOf(r.url), tier: null, top: null, elo: Math.round(r.elo), votes: r.votes }));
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
