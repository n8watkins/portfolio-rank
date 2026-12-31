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
// A first result is not a change. A site joins before Lighthouse has run and
// before its share card was read; those checks count as the library's median
// until they are made (./basis.mjs). Their first real result corrects that
// guess, so it applies at once, whatever its size: no band, no second
// measurement, no look, no daily limit. A check that had been made and gives
// another result now is a change, and the rules below are for changes. One
// measurement can hold both, so it is split check by check.
//
// A check that can not be made keeps exactly the points it had: the old result
// when there was one (blocking a check wins nothing), the old guess when there
// was none. The guess is not worked out again, so a site whose Lighthouse keeps
// failing stands still while the library's medians move.
//
// Whatever asked for the measurement (its owner, a page we host that changed,
// age) makes no difference here: every one of them ends as an entry in
// `sites`, and the same rules apply.
//
// Pure: no database, no clock. No AI anywhere. ./reseed-run.mjs reads and writes.
import { MU, RESEED_EVERY_MS, RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE, RESEED_ON, SIGMA_UNSURE } from "./config.mjs";
import { WHOLE, rowsTotal } from "./basis.mjs";
import { rateFaceoffs } from "../tiers-rating.mjs";
import { seedFromScore } from "../tiers.mjs";

const round1 = (x) => Math.round(x * 10) / 10;
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const sum = (xs) => round1(xs.reduce((s, x) => s + x, 0));

/**
 * @typedef {[string, number, 0 | 1][]} Rows a breakdown: [check, points, made] (./basis.mjs)
 * @typedef {{ action: "same" | "noise" | "today" | "confirm" | "hold" | "move" | "unknown", points: number | null, change: number,
 *   first: number, firsts: string[], rows: Rows | null, lower: Record<string, [number, number]> | null, look: { at: number, points: number } | null }} Decision
 */

/**
 * What to do with one site's newest measurements. `first` is what the checks
 * made for the first time (`firsts`) add or take, and always applies. `action`
 * is about the checks that had been made and give another result, `change`
 * points together:
 *   same     none does, or they cancel out
 *   noise    they differ by less than `minChange` together
 *   today    a change already moved the site within `everyMs`
 *   confirm  they are lower: every check that fell has to give a lower result a second time, `everyMs` later or more,
 *            because a page that failed to load once would otherwise lose its place. The better of the two counts
 *   hold     they differ by more than `holdAbove`: somebody looks first
 *   move     they apply
 *   unknown  the site has no starting score to compare with
 * `points` is the score the place comes from after this, `rows` its breakdown, `lower` the checks that still wait
 * for a second result and `look` the score that waits for somebody.
 *
 * @param {{
 *   points: number | null, was: Rows | null, is: Rows | null, times?: Record<string, number>,
 *   movedAt?: number | null, lower?: Record<string, [number, number]> | null, look?: { at: number, points: number, ok?: number } | null,
 * }} site `points` and `was`: the score its place came from and the breakdown (null: only the score is known); `is`: the breakdown now;
 *   `times`: when each check was last made (ms); `movedAt`: when a change last moved it; `lower` and `look`: as an earlier decision left
 *   them, `look.ok` 1 once somebody approved that score
 * @param {{ now?: number, minChange?: number, holdAbove?: number, everyMs?: number }} [o]
 * @returns {Decision}
 */
export function reseedDecision(
  { points, was, is, times = {}, movedAt = null, lower = null, look = null },
  { now = 0, minChange = RESEED_MIN_CHANGE, holdAbove = RESEED_HOLD_ABOVE, everyMs = RESEED_EVERY_MS } = {}
) {
  if (!isNum(points) || !is) return { action: "unknown", points: null, change: 0, first: 0, firsts: [], rows: was ?? null, lower: null, look: null };
  // Without a breakdown the whole score is compared, as if it were one check.
  const from = was ?? [[WHOLE, points, 1]];
  const today = new Map((was ? is : [[WHOLE, rowsTotal(is), 1]]).map((r) => [r[0], r]));
  const madeAt = (id) => (was ? times[id] : Math.max(0, ...Object.values(times))) ?? 0;

  const firsts = [];
  const better = [];
  const worse = [];
  for (const [id, old, made] of from) {
    const [, to, ok] = today.get(id) ?? [id, old, 0];
    if (!ok) continue;
    if (!made) firsts.push({ id, old, to });
    else if (to > old) better.push({ id, old, to });
    else if (to < old) {
      const before = lower?.[id] ?? null;
      const twice = before !== null && madeAt(id) - before[1] >= everyMs;
      worse.push({ id, old, to, best: before ? Math.max(to, before[0]) : to, twice, since: before ? before[1] : madeAt(id) });
    }
  }
  const diff = (xs, key = "to") => sum(xs.map((x) => x[key] - x.old));
  const first = diff(firsts);
  const seen = sum([diff(better), diff(worse)]);
  // The part of a drop that two measurements agree on.
  const agreed = worse.filter((x) => x.twice);
  const sure = sum([diff(better), diff(agreed, "best")]);

  let action = "move";
  let change = seen;
  if (seen === 0) action = "same";
  else if (Math.abs(seen) < minChange) action = "noise";
  else if (movedAt != null && now - movedAt < everyMs) action = "today";
  else if (seen < 0 && sure > -minChange) action = "confirm";
  else if (seen < 0) change = sure;
  const target = round1(points + first + change);
  // An approval is for the score somebody looked at, not for any later one.
  const looked = look != null && Math.abs(target - look.points) < minChange;
  if (action === "move" && Math.abs(change) > holdAbove && !(looked && look.ok === 1)) action = "hold";

  const applied = new Map(firsts.map((x) => [x.id, x.to]));
  if (action === "move") {
    for (const x of better) applied.set(x.id, x.to);
    if (change > 0) for (const x of worse) applied.set(x.id, x.to);
    else for (const x of agreed) applied.set(x.id, x.best);
  }
  const next = action === "move" ? target : round1(points + first);
  const rows = was ? was.map(([id, old, made]) => (applied.has(id) ? [id, applied.get(id), 1] : [id, old, made])) : rowsTotal(is) === next ? is : null;
  const waiting = seen < 0 && action !== "noise" ? worse.filter((x) => !applied.has(x.id)) : [];
  return {
    action,
    points: next,
    change,
    first,
    firsts: firsts.map((x) => x.id),
    rows,
    lower: waiting.length ? Object.fromEntries(waiting.map((x) => [x.id, [x.best, x.since]])) : null,
    look: action === "hold" ? { at: looked ? look.at : now, points: target } : null,
  };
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
 * }} o `rows`: the sites' own rows and every row with votes (lib/tiers-db.mjs rowOf); `faceoffs`: the vote log (lib/ranking/vote-log.mjs);
 *   `scores`: url -> new code score; `range`: the scale of the last rebuild (tier meta `scoreRange`), so nobody else's start moves
 * @returns {Map<string, any>} url -> its row with the new seed, points, mu and sigma. A site without a stored start (it was out of the
 *   library while starts were first stored, and came back) gets one, and its rating is the replay of its votes over it, as in a rebuild
 */
export function reseedRows({ rows, faceoffs, scores, range }) {
  const before = seedsOf(rows);
  const after = new Map(before);
  for (const [url, points] of scores) if (rows.has(url)) after.set(url, seedFromScore(points, range));
  const was = rateFaceoffs(faceoffs, { seeds: before });
  const is = rateFaceoffs(faceoffs, { seeds: after });
  const out = new Map();
  for (const [url, points] of scores) {
    const row = rows.get(url);
    if (!row) continue;
    const a = was.get(url);
    const b = is.get(url);
    const own = !before.has(url) || (Math.abs((row.mu ?? MU) - a.mu) < 1e-9 && Math.abs((row.sigma ?? SIGMA_UNSURE) - a.sigma) < 1e-9);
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
 * new rows of the ones whose score changes. Empty while the switch is off.
 * @param {{
 *   sites: ({ url: string } & Omit<Parameters<typeof reseedDecision>[0], "points">)[],
 *   rows: Map<string, any>, faceoffs: any[], range: { lo: number, hi: number } | null,
 *   now: number, enabled?: boolean, minChange?: number, holdAbove?: number, everyMs?: number,
 * }} o `rows`: the sites' own rows and every row with votes
 * @returns {{ decisions: Map<string, Decision>, moves: Map<string, any> }}
 */
export function reseedPlan({ sites, rows, faceoffs, range, now, enabled = RESEED_ON, minChange, holdAbove, everyMs }) {
  const decisions = new Map();
  if (!enabled) return { decisions, moves: new Map() };
  const scores = new Map();
  for (const s of sites) {
    const row = rows.get(s.url);
    const points = row?.points ?? null;
    const d = reseedDecision({ ...s, points }, { now, minChange, holdAbove, everyMs });
    decisions.set(s.url, d);
    if (d.points !== null && d.points !== points) scores.set(s.url, d.points);
  }
  return { decisions, moves: scores.size ? reseedRows({ rows, faceoffs, scores, range }) : new Map() };
}
