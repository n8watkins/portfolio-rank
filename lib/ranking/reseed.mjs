// A site that fixed its problems climbs: what a new measurement does to a
// site's place, with every vote kept. SWITCHED OFF (RESEED_ON in
// ./config.mjs): nothing on the live site calls this, and with the switch off
// the plan is empty. scripts/reseed-preview.mjs shows what it would do.
//
// A site's rating has two parts: the start from its code score (the seed,
// lib/tiers.mjs seedFromScore) and people's votes on top of it. A new
// measurement changes the first part only.
//
// The votes are replayed over the new seed; the rating is not shifted by the
// difference between the seeds. The seed is what we assume before anybody
// votes, so it has to fade as votes come in. A shift would keep all of it for
// ever: two sites with the same score and the same votes would then stand in
// different places, only because one was fixed later. With the replay a site
// fixed later stands exactly where it would if it had been right from the
// start (tests/reseed.test.mjs).
//
// What is written is the stored rating plus the difference between two
// replays (over the old seeds and over the new ones), not the bare replay. The
// two are the same unless the stored rating is not its own replay (a vote
// taken back after others came in, a site voted on before it joined); such an
// old difference then stays as it is, instead of slipping into this move.
//
// Only the measured site's rating changes. No vote, win or face-off count
// does, and no other site's rating: others only make room.
//
// Whatever asked for the measurement (its owner, a page we host that changed,
// age) makes no difference here: every one of them ends as an entry in
// `sites`, and the same rules apply.
//
// Pure: no database, no clock. No AI anywhere.
import { MU, RESEED_EVERY_MS, RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE, RESEED_ON, SIGMA_UNSURE } from "./config.mjs";
import { rateFaceoffs } from "../tiers-rating.mjs";
import { seedFromScore } from "../tiers.mjs";

const round1 = (x) => Math.round(x * 10) / 10;
const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * A new breakdown (lib/check-points.mjs checkPoints) in which an item that was
 * measured before and could not be measured now keeps its old points. Without
 * this it would get the library's median, so a site could gain by blocking a
 * check it does badly on. `was` is the breakdown the place came from
 * (unpackCheck), or null when it was not kept: then nothing is carried over.
 */
export function carryMissing(points, was) {
  if (!was?.items) return points;
  const old = new Map(was.items.map((i) => [i.id, i]));
  let carried = false;
  const items = points.items.map((i) => {
    const o = old.get(i.id);
    if (i.measured || !o?.measured) return i;
    carried = true;
    return { ...i, points: o.points, measured: true, gain: round1(i.max - o.points), carried: true };
  });
  return carried ? { total: round1(items.reduce((s, i) => s + i.points, 0)), items } : points;
}

/**
 * What to do with one new measurement:
 *   same     the score is the one the place came from
 *   noise    it differs by less than `minChange`
 *   today    the site already moved within `everyMs`
 *   confirm  it is lower: a second measurement has to agree first, because a
 *            page that failed to load once would otherwise lose its place
 *   hold     it differs by more than `holdAbove`: somebody looks first
 *   move     it applies
 *   unknown  the site has no starting score to compare with
 * `points` is the score to use and `change` its difference from `from`.
 *
 * @param {{
 *   from: number | null, to: number | null,
 *   movedAt?: number | null,
 *   lower?: { points: number, at: number } | null,
 *   approved?: boolean,
 * }} site `from`: the score its place came from; `to`: the new one; `movedAt`: when a measurement last moved it (ms);
 *   `lower`: an earlier lower score still waiting for a second one; `approved`: somebody looked and said yes
 * @param {{ now?: number, minChange?: number, holdAbove?: number, everyMs?: number }} [o]
 * @returns {{ action: "same" | "noise" | "today" | "confirm" | "hold" | "move" | "unknown", points: number | null, change: number }}
 */
export function reseedDecision(
  { from, to, movedAt = null, lower = null, approved = false },
  { now = 0, minChange = RESEED_MIN_CHANGE, holdAbove = RESEED_HOLD_ABOVE, everyMs = RESEED_EVERY_MS } = {}
) {
  if (!isNum(from) || !isNum(to)) return { action: "unknown", points: null, change: 0 };
  let points = to;
  let change = round1(to - from);
  if (change === 0) return { action: "same", points, change };
  if (Math.abs(change) < minChange) return { action: "noise", points, change };
  if (movedAt != null && now - movedAt < everyMs) return { action: "today", points, change };
  if (change < 0) {
    const agrees = lower != null && now - lower.at >= everyMs && round1(lower.points - from) <= -minChange;
    if (!agrees) return { action: "confirm", points, change };
    // The better of the two: the part of the drop both measurements saw.
    points = Math.max(to, lower.points);
    change = round1(points - from);
  }
  if (Math.abs(change) > holdAbove && !approved) return { action: "hold", points, change };
  return { action: "move", points, change };
}

/** The seeds the votes are replayed over: every row that has one. */
const seedsOf = (rows) => {
  const seeds = new Map();
  for (const r of rows.values()) if (isNum(r.seed)) seeds.set(r.url, { mu: r.seed, sigma: SIGMA_UNSURE });
  return seeds;
};

/**
 * The rows of the sites that get a new score, every vote kept.
 * @param {{
 *   rows: Map<string, any>,
 *   faceoffs: any[],
 *   scores: Map<string, number>,
 *   range: { lo: number, hi: number } | null,
 * }} o `rows`: every row of tier_ratings (lib/tiers-db.mjs rowOf); `faceoffs`: the vote log (lib/ranking/vote-log.mjs);
 *   `scores`: url -> new code score; `range`: the scale of the last rebuild (tier meta `scoreRange`), so nobody else's start moves
 * @returns {Map<string, any>} url -> its row with the new seed, points, mu and sigma; a site without a seed is left out
 */
export function reseedRows({ rows, faceoffs, scores, range }) {
  const before = seedsOf(rows);
  const after = new Map(before);
  for (const [url, points] of scores) if (before.has(url)) after.set(url, seedFromScore(points, range));
  const was = rateFaceoffs(faceoffs, { seeds: before });
  const is = rateFaceoffs(faceoffs, { seeds: after });
  const out = new Map();
  for (const [url, points] of scores) {
    if (!before.has(url)) continue;
    const row = rows.get(url);
    const a = was.get(url);
    const b = is.get(url);
    const own = Math.abs((row.mu ?? MU) - a.mu) < 1e-9 && Math.abs((row.sigma ?? SIGMA_UNSURE) - a.sigma) < 1e-9;
    out.set(url, {
      ...row,
      points,
      seed: after.get(url).mu,
      mu: own ? b.mu : row.mu + (b.mu - a.mu),
      sigma: own ? b.sigma : row.sigma * (b.sigma / a.sigma),
    });
  }
  return out;
}

/**
 * The plan for a set of new measurements: a decision for each site, and the
 * new rows of the ones that move. Empty while the switch is off.
 * @param {{
 *   sites: { url: string, points: number | null, movedAt?: number | null, lower?: { points: number, at: number } | null, approved?: boolean }[],
 *   rows: Map<string, any>, faceoffs: any[], range: { lo: number, hi: number } | null,
 *   now: number, enabled?: boolean, minChange?: number, holdAbove?: number, everyMs?: number,
 * }} o
 * @returns {{ decisions: Map<string, ReturnType<typeof reseedDecision>>, moves: Map<string, any> }}
 */
export function reseedPlan({ sites, rows, faceoffs, range, now, enabled = RESEED_ON, minChange, holdAbove, everyMs }) {
  const decisions = new Map();
  if (!enabled) return { decisions, moves: new Map() };
  const scores = new Map();
  for (const s of sites) {
    const row = rows.get(s.url);
    const from = row && isNum(row.seed) ? row.points : null;
    const d = reseedDecision({ from, to: s.points, movedAt: s.movedAt, lower: s.lower, approved: s.approved }, { now, minChange, holdAbove, everyMs });
    decisions.set(s.url, d);
    if (d.action === "move") scores.set(s.url, d.points);
  }
  return { decisions, moves: scores.size ? reseedRows({ rows, faceoffs, scores, range }) : new Map() };
}
