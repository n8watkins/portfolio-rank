// @ts-check
// The audit's arithmetic. Every number on the page comes from here, from the
// checks: the model never names a score.
//
//   check value      pass 1, partial 0.5 (or the measured share, e.g. 3 of 6
//                    pins have topics = 0.5), fail 0. "unsure" and
//                    "not_checked" have no value and are left out.
//   surface score    round(100 x sum(weight x value) / sum(weight)) over the
//                    surface's checks that have a value (criteria.mjs weights).
//   overall score    the weighted mean of the surfaces that were read, with
//                    SURFACE_WEIGHTS shared out again among them. A surface
//                    the person has not given us (or that failed) is left out
//                    and reported as "N of 6 surfaces read": it neither
//                    counts as zero nor is guessed.
//   expected gain    for a fix: the surface (and overall) score recomputed
//                    with the checks it resolves set to pass, minus today's.
//   order of fixes   overall gain divided by EFFORT_COST, best first.
import { CRITERIA, SURFACES, checkId, criterionOf } from "./criteria.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {import("./types").CheckStatus} CheckStatus */
/** @typedef {import("./types").SurfaceId} SurfaceId */
/** @typedef {import("./types").Effort} Effort */

/**
 * Each surface's share of the overall score, out of 100. The site is where
 * the work is shown, so it leads; "together" and the resume carry least.
 * @type {Record<SurfaceId, number>}
 */
export const SURFACE_WEIGHTS = { site: 30, github: 20, linkedin: 15, photo: 15, resume: 10, together: 10 };

/** What a fix costs, for ordering: an hour is worth three five-minute fixes, a weekend nine. */
export const EFFORT_COST = /** @type {Record<Effort, number>} */ ({ "5min": 1, "1hour": 3, weekend: 9 });

export const MAX_TOP_FIXES = 5;

export const OVERALL_FORMULA =
  "Weighted mean of the surfaces read (site 30, GitHub 20, LinkedIn 15, photo 15, resume 10, together 10; the weights of surfaces not read are shared out among the rest). Each surface is 100 x the weighted share of its checks passed, a partial counting half or its measured share, with checks we could not judge left out.";

/** @type {Record<string, number>} */
const STATUS_VALUE = { pass: 1, partial: 0.5, fail: 0 };

const clamp01 = (/** @type {number} */ n) => Math.min(1, Math.max(0, n));

/** The status a measured share stands for: all of it is a pass, none a fail. */
export function statusOfShare(/** @type {number} */ share) {
  const s = clamp01(share);
  return /** @type {CheckStatus} */ (s >= 1 ? "pass" : s <= 0 ? "fail" : "partial");
}

/**
 * One checklist line. `value` is only kept for pass, partial and fail; a
 * partial without one counts half.
 * @param {SurfaceId} surface
 * @param {string} key
 * @param {CheckStatus} status
 * @param {{ value?: number | null, note?: string, evidence?: import("./types").Evidence[], by?: import("./types").JudgedBy }} [more] `by` when the other side had to decide this time
 * @returns {Check}
 */
export function makeCheck(surface, key, status, { value = null, note = "", evidence = [], by } = {}) {
  const c = criterionOf(checkId(surface, key));
  if (!c) throw new Error(`presence audit: no criterion ${surface}.${key}`);
  const scored = status in STATUS_VALUE;
  let v = null;
  if (scored) {
    if (status === "partial" && typeof value === "number" && Number.isFinite(value) && value > 0 && value < 1) v = value;
    else v = STATUS_VALUE[status];
  }
  return { id: checkId(surface, key), surface, by: by ?? c.by, criterion: c.text, status, value: v, weight: c.weight, note, evidence };
}

/** A check from a measured share (0 to 1): pass at 1, fail at 0, partial with that value between. */
export function shareCheck(/** @type {SurfaceId} */ surface, /** @type {string} */ key, /** @type {number} */ share, more = {}) {
  return makeCheck(surface, key, statusOfShare(share), { ...more, value: clamp01(share) });
}

/**
 * 0 to 100 from a surface's checks, or null when none of them has a value.
 * @param {Check[]} checks
 */
export function surfaceScore(checks) {
  let got = 0;
  let of = 0;
  for (const c of checks) {
    if (c.value == null || !c.weight) continue;
    of += c.weight;
    got += c.weight * clamp01(c.value);
  }
  return of ? Math.round((100 * got) / of) : null;
}

/** How many checks have each status. */
export function countStatuses(/** @type {Check[]} */ checks) {
  /** @type {Record<CheckStatus, number>} */
  const n = { pass: 0, partial: 0, fail: 0, unsure: 0, not_checked: 0 };
  for (const c of checks) n[c.status]++;
  return n;
}

/**
 * The overall score from the surfaces' scores (null or absent = not read).
 * @param {Partial<Record<SurfaceId, number | null>>} scores
 */
export function overallScore(scores) {
  const read = SURFACES.filter((s) => typeof scores[s] === "number");
  const total = read.reduce((sum, s) => sum + SURFACE_WEIGHTS[s], 0);
  /** @type {Partial<Record<SurfaceId, number>>} */
  const weights = {};
  let exact = 0;
  for (const s of read) {
    weights[s] = SURFACE_WEIGHTS[s] / total;
    exact += /** @type {number} */ (scores[s]) * weights[s];
  }
  return {
    score: read.length ? Math.round(exact) : null,
    /** Unrounded, for differences between two states. */
    exact: read.length ? exact : null,
    surfacesRead: read.length,
    surfacesTotal: SURFACES.length,
    weights,
    formula: OVERALL_FORMULA,
  };
}

/**
 * What a fix is worth: each surface's score with the checks in `resolves`
 * passed, minus its score now, and the same for the overall score. A check
 * we could not judge (unsure, not_checked) promises nothing and stays as it is.
 * @param {string[]} resolves check ids
 * @param {Partial<Record<SurfaceId, Check[]>>} checksBySurface the surfaces that were read
 */
export function expectedGain(resolves, checksBySurface) {
  const fixed = new Set(resolves);
  /** @type {Partial<Record<SurfaceId, number | null>>} */
  const before = {};
  /** @type {Partial<Record<SurfaceId, number | null>>} */
  const after = {};
  /** @type {Partial<Record<SurfaceId, number>>} */
  const bySurface = {};
  for (const s of SURFACES) {
    const checks = checksBySurface[s];
    if (!checks) continue;
    before[s] = surfaceScore(checks);
    after[s] = surfaceScore(checks.map((c) => (fixed.has(c.id) && c.value != null ? { ...c, value: 1 } : c)));
    const d = (after[s] ?? 0) - (before[s] ?? 0);
    if (d > 0) bySurface[s] = d;
  }
  const a = overallScore(after).exact ?? 0;
  const b = overallScore(before).exact ?? 0;
  return { bySurface, overall: Math.round((a - b) * 10) / 10 };
}

/**
 * Findings with their gains, ordered by impact for the effort: overall gain
 * over EFFORT_COST, then the smaller job, then the bigger gain, then title
 * (so the order never depends on what order the model wrote them in).
 * @param {import("./types").FindingDraft[]} drafts
 * @param {Partial<Record<SurfaceId, Check[]>>} checksBySurface
 * @returns {import("./types").Finding[]}
 */
export function rankFindings(drafts, checksBySurface) {
  const known = new Set(Object.values(checksBySurface).flatMap((list) => (list ?? []).map((c) => c.id)));
  const scored = drafts.map((d) => {
    const resolves = [...new Set(d.resolves)].filter((id) => known.has(id));
    const gain = expectedGain(resolves, checksBySurface);
    return { ...d, resolves, expectedGain: gain.bySurface, overallGain: gain.overall };
  });
  const per = (/** @type {import("./types").Finding} */ f) => f.overallGain / EFFORT_COST[f.effort];
  return scored.sort(
    (x, y) => per(y) - per(x) || EFFORT_COST[x.effort] - EFFORT_COST[y.effort] || y.overallGain - x.overallGain || x.title.localeCompare(y.title)
  );
}

/** Every criterion of a surface as a "not_checked" line, for a surface whose stage could not run. */
export function blankChecks(/** @type {SurfaceId} */ surface, note = "") {
  return CRITERIA[surface].map((c) => makeCheck(surface, c.key, "not_checked", { note }));
}
