import feed from "@/data/feed.json";
import { db } from "@/lib/db";
import { cached } from "@/lib/cache";
import { hiddenUrls } from "@/lib/roster";
import { shotBases } from "@/lib/shots";
import { domainOf, shotUrl, whyFor, type Why } from "@/lib/leaderboard";
import { readTierMeta, standingOf, topRows } from "@/lib/tiers-db.mjs";
import { placingRating, sameStanding, sharedPlaces } from "@/lib/tiers.mjs";
import { formatPoints } from "@/lib/check-points.mjs";
import { COUNTED_RATER } from "@/lib/ranking/vote-log.mjs";
import { ownerMarks } from "@/lib/ownership/same-site.mjs";
import { isProvisional } from "@/lib/tiers-copy";

// The ranked board (lib/tiers.mjs; RANKING_V2 only): the order code checks
// set and signed-in votes move (the tier rating, shown as an ELO), best
// first, each with its letter from the daily cutoffs, derived on read. An
// index range read of the rows shown (lib/tiers-db.mjs topRows), never the
// whole library. /top and the home page's Top 10 show it while the flag is on.

type FeedEntry = { url: string; name: string; tagline?: string };
const byUrl = new Map((feed as FeedEntry[]).map((p) => [p.url, p]));

export type RankedSite = {
  url: string;
  name: string;
  tagline: string | null;
  domain: string;
  /**
   * The tier by ELO (every letter; a page shows only the public ones, lib/tiers.mjs isPublicTier), or "" for a
   * grade its owner hid, so no page that reads this board (/top, the API, the home page's Top 10) shows it.
   */
  tier: string;
  elo: number;
  /** Face-offs that counted (people's votes), each counted once. */
  votes: number;
  /** Fewer than PROVISIONAL_VOTES counted votes (lib/tiers.mjs): the place still comes from the code score alone. */
  provisional: boolean;
  top: number | null;
  /** The place: 1 plus the sites strictly ahead, so a tie (the same rating and code score, lib/tiers.mjs sameStanding) shares it. */
  rank: number;
  /** True when another site shares this place: a board names the place once, above the tie (components/tiers/SharedPlace.tsx). */
  tied: boolean;
  /** How many sites share this place, itself included; `sharedByMore` when the tie runs past the rows read, so it is at least this many. */
  sharedBy: number;
  sharedByMore: boolean;
  /** The Code checks score as people see it ("99.9"), what a provisional place comes from; null for a grade its owner hid. */
  codeScore: string | null;
};

/** The first `limit` listed, graded portfolios in the ranked order, with the library size and when the places were last worked out. */
export async function rankedSites(limit = 100, { fresh = false } = {}): Promise<{ sites: RankedSite[]; total: number; updatedAt: string | null }> {
  const [rows, meta, hidden, marks] = await Promise.all([topRows(db(), limit + 50), readTierMeta(db()), hiddenUrls({ fresh }), ownerMarks(db(), { fresh })]);
  const shown = rows.filter((r) => byUrl.has(r.url) && !hidden.has(r.url));
  // Places under the tie rule, worked out on every row read so a tie that runs past the last row shown still reads as one.
  const places = sharedPlaces(shown.map((r) => ({ rating: placingRating(r), points: r.points })), sameStanding);
  const sizes = new Map<number, number>();
  for (const p of places) sizes.set(p.place, (sizes.get(p.place) ?? 0) + 1);
  // Every row asked for came back, so the last tie may go on past them.
  const cutTie = rows.length === limit + 50 ? places.at(-1)?.place : undefined;
  const sites = shown.slice(0, limit).map((r, i) => {
    const s = standingOf(r, meta);
    const f = byUrl.get(r.url)!;
    // A grade its owner hid shows no letter; a site Gemini has not graded has its Tier all the same.
    const gradeHidden = marks.gradeHidden(r.url);
    const tier = gradeHidden ? "" : (s.tier ?? "B");
    const { place, tied } = places[i];
    const codeScore = gradeHidden || r.points == null ? null : formatPoints(r.points, 100);
    return { url: r.url, name: f.name, tagline: f.tagline ?? null, domain: domainOf(r.url), tier, elo: s.elo, votes: s.votes, provisional: isProvisional(s.votes), top: s.top, rank: place, tied, sharedBy: sizes.get(place) ?? 1, sharedByMore: place === cutTie, codeScore };
  });
  const m = meta as { n?: number; at?: string } | null;
  return { sites, total: m?.n ?? sites.length, updatedAt: typeof m?.at === "string" ? m.at : null };
}

/**
 * People's votes that count, all time: the votes the ranking replays
 * (lib/ranking/vote-log.mjs COUNTED_RATER), so practice votes and the
 * retired AI judge's rows are left out. A count over the vote log, so an
 * hour in the cache (docs/COSTS.md section C).
 */
export async function countedVotes(): Promise<number> {
  const { n } = await cached<{ n: number }>("tiers", "counted-votes", { ttlMs: 60 * 60 * 1000 }, async () => {
    const r = await db().execute({ sql: "SELECT COUNT(*) AS n FROM votes WHERE rater_type = ?", args: [COUNTED_RATER] });
    return { n: Number(r.rows[0]?.n ?? 0) };
  });
  return n;
}

export type RankedRow = RankedSite & { shot: string; why: Why | null };
export type RankedBoard = {
  rows: RankedRow[];
  /** Portfolios ranked (the library), not only the rows shown. */
  total: number;
  /** People's votes counted, all time. */
  votes: number;
  /** When the places were last worked out (the daily run), ISO; null before the first run. */
  updatedAt: string | null;
};

/** The ranked board for /top: the rows with their screenshot and the basics their code checks found, and the facts the page states. */
export async function loadRankedBoard(limit = 100): Promise<RankedBoard> {
  const [{ sites, total, updatedAt }, votes] = await Promise.all([rankedSites(limit), countedVotes()]);
  const urls = sites.map((s) => s.url);
  const [bases, why] = await Promise.all([shotBases(urls), whyFor(urls)]);
  const rows = sites.map((s) => ({ ...s, shot: shotUrl(bases, s.url), why: why.get(s.url) ?? null }));
  return { rows, total, votes, updatedAt };
}
