// What a site's place came from: the breakdown of its code score on the day
// the place was set, and which of its checks had been made by then.
//
// It is needed because a site joins the ranking right after its screenshot
// (lib/tiers-store.mjs rankFromCode), before Lighthouse has run and before its
// share card was read. Those checks count as the library's median until they
// are made. Their first real result is a correction of a guess, not a change of
// the site, and only the stored breakdown can tell the two apart
// (./reseed.mjs).
//
// Stored as one JSON column, tier_ratings.basis:
//   at     when the place was last set, ms
//   rows   the breakdown: [check, points, made (1) or guessed (0)], or null when it is not known
//   seen   the measurements that were already judged: their times added up (absent: the ones from before `at`)
//   moved  when a changed check last moved the place, ms: the once-a-day limit counts from here
//   lower  checks that gave a lower result once and wait for a second one: { check: [points, measured at, and once the
//          second one was asked for, when] }
//   look   a difference too big to apply on its own: { at, points, ok: 1 once somebody approved it }
//   was    the score, start (seed) and breakdown before ./reseed-run.mjs first touched the site: what an undo goes back to
//
// Pure: no database, no clock. No AI anywhere.
import { CHECK_ITEMS, checkPoints, checkShares, unpackCheck } from "../check-points.mjs";

const round1 = (x) => Math.round(x * 10) / 10;
/** Two scores to one decimal are the same score. */
const sameScore = (a, b) => Math.abs(a - b) < 0.051;

/** The only item of a place whose breakdown is not known: the whole score. */
export const WHOLE = "*";

/**
 * A breakdown as rows: [check, points, made]. "Own domain and HTTPS" counts as
 * made only when the page was really read (the polish fetch, which the share
 * card comes from too): until then checkShares scores it from the address
 * alone, which can be 2.5 points off.
 * @param {{ items: { id: string, points: number, measured: boolean }[] }} points
 * @returns {[string, number, 0 | 1][]}
 */
export function basisRows(points) {
  const read = points.items.some((i) => i.id === "shareText" && i.measured);
  return points.items.map((i) => [i.id, i.points, i.measured && (i.id !== "domain" || read) ? 1 : 0]);
}

/** The score of a breakdown. */
export const rowsTotal = (rows) => round1(rows.reduce((s, r) => s + r[1], 0));

/** The basis of a place set now, as stored. */
export const packBasis = (points, at) => JSON.stringify({ at, rows: basisRows(points) });

/** The stored basis, or null when there is none or it cannot be read. */
export function parseBasis(raw) {
  try {
    const b = raw == null || raw === "" ? null : JSON.parse(String(raw));
    return b && typeof b === "object" && "rows" in b && (b.rows === null || Array.isArray(b.rows)) ? b : null;
  } catch {
    return null;
  }
}

/** What can have been missing when a site joined, the usual case first: Lighthouse and the polish fetch both come later. */
const NOT_YET = [
  ["psi", "psiDesktop", "inspect"],
  ["psi", "psiDesktop"],
  ["inspect"],
  ["psiDesktop"],
  ["psi"],
  ["psi", "inspect"],
  ["psiDesktop", "inspect"],
];

/**
 * The breakdown behind a place from before the column existed. In this order:
 *   stored   the breakdown kept with its grade, when it adds up to the score
 *   now      today's breakdown, when that gives the score
 *   guess    today's breakdown with the checks that come later not made yet
 *            (the library's median for them), when that gives the score
 *   unknown  none of them: rows null, only the score is known
 * @param {number} score the score the place came from
 * @param {{ sources: any, medians: any, stored?: any, year: number }} o `sources`: what checkShares reads (psi, psiDesktop, inspect, meta, grade)
 * @returns {{ how: "stored" | "now" | "guess" | "unknown", rows: [string, number, 0 | 1][] | null, missing: string[] }}
 */
export function findBasis(score, { sources, medians, stored = null, year }) {
  const kept = unpackCheck(stored);
  if (kept && kept.items.length === CHECK_ITEMS.length && sameScore(kept.total, score)) return { how: "stored", rows: basisRows(kept), missing: [] };
  const as = (missing) => checkPoints(checkShares({ ...sources, ...Object.fromEntries(missing.map((k) => [k, null])), year }), medians);
  const now = as([]);
  if (sameScore(now.total, score)) return { how: "now", rows: basisRows(now), missing: [] };
  for (const missing of NOT_YET) {
    const then = as(missing);
    if (sameScore(then.total, score)) return { how: "guess", rows: basisRows(then), missing };
  }
  return { how: "unknown", rows: null, missing: [] };
}
