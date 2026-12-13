// The quiz pool: every graded portfolio the site shows, with its place among
// the graded ones, built in one pass and cached (lib/games/server.ts)
// so a quiz, a guess or a badge check never reads the board itself
// (docs/COSTS.md section C).
//
// Percentiles come from the stored grades: sites are ranked by the number
// their grade stands for (lib/ranking/engine.mjs seedFromGrade), and a site's
// "top X%" is its rank over the number of graded sites. The People
// percentile is the site's place among the sites people have voted on, by
// the ELO board (`ratings`, people's votes only); a site nobody voted on has
// none. The People, AI and Merged boards the pool once read (site_ratings)
// were retired on 2026-12-13 (docs/DECISIONS.md). The quiz is behind
// GAMES_V2, which is off; it should move to the tier ranking
// (lib/tiers-board.ts) before it is switched on.
//
// Plain JavaScript taking a libSQL client, so the tests use it without a
// server.
import { seedFromGrade } from "../ranking/engine.mjs";
import { HIDDEN_WHERE } from "../hidden.mjs";
import { ownerMarks } from "../ownership/same-site.mjs";

/** Where the pool is cached: lib/cache.ts cached(POOL_CACHE[0], POOL_CACHE[1]), the cache row `games:pool`. */
export const POOL_CACHE = /** @type {const} */ (["games", "pool"]);
/** The home page's cached board order, one per flag state (lib/home.ts rankedPool), dropped with the games pool. */
export const HOME_POOL_KEYS = ["home:pool:elo", "home:pool:tiers"];

/**
 * The statement that drops the cached pool, so the next request rebuilds it
 * (a removed site or a hidden grade leaves the quiz at once). With
 * `onlyAfterChange`, inside a batch, it runs only when the statement before
 * it changed a row (SQLite changes()).
 */
export function clearPoolStatement({ onlyAfterChange = false } = {}) {
  const keys = [POOL_CACHE.join(":"), ...HOME_POOL_KEYS];
  return { sql: `DELETE FROM cache WHERE k IN (${keys.map(() => "?").join(", ")})${onlyAfterChange ? " AND changes() > 0" : ""}`, args: keys };
}

/** Drops the cached pool now. */
export const clearPoolCache = (db) => db.execute(clearPoolStatement());

/** A guess within this many points counts as a hit. */
export const HIT = 15;
/** Portfolios in a quiz. */
export const ROUNDS = 5;

/**
 * Points for a guess (owner decision 2026-11-10): 100 when exact, 2.5 fewer
 * per point off, never below 20, so every answer earns something.
 */
export const points = (guess, actual) => Math.max(20, Math.round(100 - Math.abs(guess - actual) * 2.5));

/** "Top X%" for a rank among n sites (1 = the very top), 1 to 100. */
export function topPct(rank, n) {
  if (!(rank > 0) || !(n > 0)) return null;
  return Math.max(1, Math.min(100, Math.ceil((rank / n) * 100)));
}

const noTable = (e) => /no such (table|column)/i.test(String(e?.message ?? e));

/**
 * Sites a verified owner removed or whose grade they hid, under any spelling
 * of the site (lib/ownership/same-site.mjs): never in a quiz. `has(url)`.
 */
async function ownerHidden(db) {
  return { has: (await ownerMarks(db)).gradeHidden };
}

/**
 * People's view: url -> rank by ELO among the pool's sites people have voted
 * on (equal ELO shares a rank), from the ELO board. Empty without the table.
 */
async function peopleRanks(db, inPool) {
  let rows = [];
  try {
    rows = (await db.execute("SELECT url, elo FROM ratings WHERE votes > 0 ORDER BY elo DESC, url")).rows;
  } catch (e) {
    if (!noTable(e)) throw e;
  }
  const ranks = new Map();
  let rank = 0;
  let last = null;
  let i = 0;
  for (const r of rows) {
    const url = String(r.url);
    if (!inPool.has(url)) continue;
    i++;
    if (Number(r.elo) !== last) rank = i;
    last = Number(r.elo);
    ranks.set(url, rank);
  }
  return ranks;
}

/**
 * Builds the pool: { source: "grades", totals: { merged, ai, people },
 * sites: [{ u, m, a, p, t }] } where m and a are the site's rank by its
 * grade, p its rank among the sites people have voted on (null when nobody
 * voted on it) and t the grade's tier. Sites are graded ones only, best
 * first.
 */
export async function buildPool(db) {
  const skip = await ownerHidden(db);
  let rows = [];
  try {
    rows = (
      await db.execute(
        `SELECT url, ai_rubric FROM portfolios
         WHERE ai_rubric IS NOT NULL AND delisted_at IS NULL AND NOT (${HIDDEN_WHERE})`
      )
    ).rows;
  } catch (e) {
    if (!noTable(e)) throw e;
  }
  const scored = [];
  for (const r of rows) {
    const url = String(r.url);
    if (skip.has(url)) continue;
    let g;
    try {
      g = JSON.parse(String(r.ai_rubric));
    } catch {
      continue;
    }
    if (!g || g.error || g.is_portfolio === false) continue;
    const seed = seedFromGrade(g);
    if (seed.basis !== "grade") continue;
    scored.push({ u: url, mu: seed.mu, t: seed.tier });
  }
  scored.sort((x, y) => y.mu - x.mu || (x.u < y.u ? -1 : 1));
  // Equal ratings share a rank (1, 2, 2, 4), so ties are never split by name.
  const people = await peopleRanks(db, new Set(scored.map((s) => s.u)));
  let rank = 0;
  const sites = scored.map((s, i) => {
    if (i === 0 || s.mu !== scored[i - 1].mu) rank = i + 1;
    return { u: s.u, m: rank, a: rank, p: people.get(s.u) ?? null, t: s.t };
  });
  const n = sites.length;
  return { source: "grades", totals: { merged: n, ai: n, people: people.size }, sites };
}

/** A site's "top X%" in each view, or null when it is not in the pool. */
export function percentilesOf(pool, url) {
  const s = pool.sites.find((x) => x.u === url);
  if (!s) return null;
  return {
    merged: topPct(s.m, pool.totals.merged),
    ai: s.a == null ? null : topPct(s.a, pool.totals.ai),
    people: s.p == null ? null : topPct(s.p, pool.totals.people),
    tier: s.t ?? null,
  };
}

/** url -> pool entry, for many lookups at once. */
export const poolIndex = (pool) => new Map(pool.sites.map((s) => [s.u, s]));

/**
 * Five portfolios spread across the board: the pool (best first) is cut
 * into five bands and one site is drawn from each, then the order is
 * shuffled so the bands don't run top to bottom. `rng` returns floats in
 * [0, 1); the same rng sequence gives the same five. Fewer than five sites
 * in the pool gives them all.
 */
export function pickFive(pool, rng) {
  const sites = pool.sites;
  const n = sites.length;
  if (n <= ROUNDS) return shuffle(sites.map((s) => s.u), rng);
  const out = [];
  for (let band = 0; band < ROUNDS; band++) {
    const lo = Math.floor((band / ROUNDS) * n);
    const hi = Math.max(lo + 1, Math.floor(((band + 1) / ROUNDS) * n));
    out.push(sites[lo + Math.floor(rng() * (hi - lo))].u);
  }
  return shuffle(out, rng);
}

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
