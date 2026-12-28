import feed from "@/data/feed.json";
import { db, ensureSchema } from "@/lib/db";
import { cached } from "@/lib/cache";
import { hiddenUrls } from "@/lib/roster";
import { heroOf, mshotsUrl, shotBases } from "@/lib/shots";
import { ownerMarks } from "@/lib/ownership/same-site.mjs";
import { factLines } from "@/lib/grader/report.mjs";
import { sharedPlaces } from "@/lib/tiers.mjs";
import { COUNTED_RATER } from "@/lib/ranking/vote-log.mjs";
import { freshGrade } from "@/lib/fresh-facts.mjs";
import { keptOutputs } from "@/pipeline/rubric.mjs";

// What the /top page shows while tiers are not shown (RANKING_V2 off; with
// it on, /top is the ranked board, lib/tiers-board.ts): the ELO board from
// head-to-head votes, each row with its screenshot and the basics its code
// checks found. The page is rendered at most every few minutes (ISR), and
// every read here is a handful of indexed lookups for the rows shown
// (docs/COSTS.md section C).

export type Why = {
  /** The basics as pass/fail chips. */
  facts: { label: string; pass: boolean }[];
  /** Always null: no AI answer is shown (owner, 2026-11-23). */
  best: { label: string; note: string } | null;
};

export type Entry = {
  /** The place: 1 plus the sites with a higher ELO, so an equal ELO shares it. */
  rank: number;
  /** True when another site shares this place (components/tiers/SharedPlace.tsx). */
  tied: boolean;
  /** How many sites share this place, itself included; `sharedByMore` when the tie runs past the rows read. */
  sharedBy: number;
  sharedByMore: boolean;
  url: string;
  name: string;
  tagline: string | null;
  domain: string;
  /** Screenshot (our capture, or mShots). */
  shot: string;
  /** The ELO, rounded. */
  score: string;
  /** Votes that counted for this site. */
  votes: number;
  why: Why | null;
};

export type Leaderboard = {
  rows: Entry[];
  /** Sites on the board. */
  total: number;
  /** People's votes counted, all time (countedVotes). */
  totalVotes: number;
};

type FeedEntry = { url: string; name: string; tagline?: string };
const byUrl = new Map((feed as FeedEntry[]).map((p) => [p.url, p]));

export const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The name the list gives a site, else its domain. */
export const nameOf = (url: string) => byUrl.get(url)?.name ?? domainOf(url);

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

// The basics a row shows as chips (lib/grader/report.mjs factLines ids).
const CHIP: Record<string, string> = {
  resume: "Resume",
  github: "GitHub",
  project_links: "Projects work",
  own_domain: "Own domain",
  contact: "Contact",
  fresh_footer: "Recent",
};

/** The basics as chips for each url with a stored grade record its owner hasn't hidden, from the code facts only. */
export async function whyFor(urls: string[]): Promise<Map<string, Why>> {
  const out = new Map<string, Why>();
  if (!urls.length) return out;
  const grades = await db().execute({
    sql: `SELECT url, ai_rubric, facts FROM portfolios WHERE url IN (${marks(urls.length)}) AND ai_rubric IS NOT NULL`,
    args: urls,
  });
  // A grade hidden under any spelling of the site (lib/ownership/same-site.mjs).
  const { gradeHidden } = await ownerMarks(db());
  for (const r of grades.rows) {
    const url = String(r.url);
    if (gradeHidden(url)) continue;
    // The fact chips from the newest measured facts (lib/fresh-facts.mjs), code only: no Gemini answer is
    // shown (owner, 2026-11-23), so there is no "best" line from the model.
    const g = keptOutputs(freshGrade(String(r.ai_rubric), r.facts)) as Record<string, unknown> | null;
    if (!g || typeof g !== "object") continue;
    // Project links say how many load ("5 of 8 project links load") for facts of version 3; older ones keep their chip.
    const facts = (factLines(g) as { id: string; label: string; pass: boolean | null; shownAs: string }[])
      .filter((f) => CHIP[f.id] && typeof f.pass === "boolean")
      .map((f) => ({ label: f.id === "project_links" && f.shownAs !== f.label ? f.shownAs : CHIP[f.id], pass: f.pass as boolean }));
    out.set(url, { facts, best: null });
  }
  return out;
}

export const shotUrl = (bases: Map<string, string>, url: string) => {
  const b = bases.get(url);
  return b ? heroOf(b) : mshotsUrl(url, 640);
};

// The board while RANKING_V2 is off: ELO from head-to-head votes (app/api/rank:
// a signed-in person's vote, and nothing else: the retired AI judge's votes
// were taken out by scripts/retire-ai-ranking.mjs, lib/elo-rebuild.mjs). Everyone starts at BASE_ELO (lib/elo.ts) and is
// listed after a first counted vote.
const MIN_VOTES = 1;

/**
 * People's votes that count, all time: the votes the ranking replays
 * (lib/ranking/vote-log.mjs COUNTED_RATER), so practice votes and the
 * retired AI judge's rows are left out. The one vote count a visitor sees,
 * on /top, /top/votes and the home page. A count over the vote log, so an
 * hour in the cache (docs/COSTS.md section C).
 */
export async function countedVotes(): Promise<number> {
  const { n } = await cached<{ n: number }>("tiers", "counted-votes", { ttlMs: 60 * 60 * 1000 }, async () => {
    const r = await db().execute({ sql: "SELECT COUNT(*) AS n FROM votes WHERE rater_type = ?", args: [COUNTED_RATER] });
    return { n: Number(r.rows[0]?.n ?? 0) };
  });
  return n;
}

export type Placed = { url: string; elo: number; votes: number; rank: number; tied: boolean; sharedBy: number; sharedByMore: boolean };

/**
 * The ELO board's order (RANKING_V2 off): listed, shown sites with at least
 * MIN_VOTES counted votes, best ELO first, as /top shows them; an equal ELO
 * shares a place (`rank`), listed by address. The home page reads the same
 * order (lib/home.ts), so the two never disagree.
 */
export async function eloOrder(limit: number, { fresh = false } = {}): Promise<Placed[]> {
  const hidden = await hiddenUrls({ fresh });
  const res = await db().execute({ sql: "SELECT url, elo, votes FROM ratings WHERE votes >= ? ORDER BY elo DESC, url LIMIT ?", args: [MIN_VOTES, limit + 50] });
  const shown = res.rows
    .map((r) => ({ url: String(r.url), elo: Number(r.elo), votes: Number(r.votes) }))
    .filter((r) => byUrl.has(r.url) && !hidden.has(r.url));
  // Worked out on every row read, so a tie that runs past the last row shown still reads as one.
  const places = sharedPlaces(shown, (a: { elo: number }, b: { elo: number }) => a.elo === b.elo);
  const sizes = new Map<number, number>();
  for (const p of places) sizes.set(p.place, (sizes.get(p.place) ?? 0) + 1);
  // Every row asked for came back, so the last tie may go on past them.
  const cutTie = res.rows.length === limit + 50 ? places.at(-1)?.place : undefined;
  return shown.slice(0, limit).map((r, i) => {
    const { place, tied } = places[i];
    return { ...r, rank: place, tied, sharedBy: sizes.get(place) ?? 1, sharedByMore: place === cutTie };
  });
}

/** The ELO board, best first, up to `limit` rows, ready to render. */
export async function loadLeaderboard(limit = 100): Promise<Leaderboard> {
  await ensureSchema();
  const [ranked, votes] = await Promise.all([eloOrder(limit), countedVotes()]);
  const urls = ranked.map((r) => r.url);
  const [bases, why] = await Promise.all([shotBases(urls), whyFor(urls)]);
  const rows: Entry[] = ranked.map((r) => {
    const p = byUrl.get(r.url)!;
    return {
      rank: r.rank,
      tied: r.tied,
      sharedBy: r.sharedBy,
      sharedByMore: r.sharedByMore,
      url: r.url,
      name: p.name,
      tagline: p.tagline ?? null,
      domain: domainOf(r.url),
      shot: shotUrl(bases, r.url),
      score: String(Math.round(r.elo)),
      votes: r.votes,
      why: why.get(r.url) ?? null,
    };
  });
  return { rows, total: rows.length, totalVotes: votes };
}
