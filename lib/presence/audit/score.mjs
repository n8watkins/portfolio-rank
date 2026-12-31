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
//                    A check that several fixes say they resolve is shared out
//                    equally among them, so five small README fixes are worth
//                    one README check together and not five.
//   order of fixes   what changes a hiring decision most: for each check a fix
//                    resolves, its pull on that decision (criteria.mjs
//                    HIRING_PULL) times what it still lacks (1 minus its
//                    value), over EFFORT_COST, best first. The check a fix is
//                    mainly about (the first it names) counts whole, the
//                    others half, and less again for every fix further up
//                    that is mainly about the same check. The surfaces' shares
//                    of the score play no part: a place with few checks would
//                    push its polish to the top.
import { CRITERIA, SURFACES, checkId, criterionOf, hiringPull } from "./criteria.mjs";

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

/**
 * What a fix costs, for ordering. Kept mild on purpose: with 1, 3 and 9 (what
 * it was) five minutes of polish beat an hour that moves the best work to the
 * top, and the list opened with trifles.
 */
export const EFFORT_COST = /** @type {Record<Effort, number>} */ ({ "5min": 1, "1hour": 1.25, weekend: 1.6 });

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

/** 0 to 100, unrounded, from a surface's checks, or null when none of them has a value. */
function exactScore(/** @type {Check[]} */ checks) {
  let got = 0;
  let of = 0;
  for (const c of checks) {
    if (c.value == null || !c.weight) continue;
    of += c.weight;
    got += c.weight * clamp01(c.value);
  }
  return of ? (100 * got) / of : null;
}

/**
 * 0 to 100 from a surface's checks, or null when none of them has a value.
 * @param {Check[]} checks
 */
export function surfaceScore(checks) {
  const exact = exactScore(checks);
  return exact == null ? null : Math.round(exact);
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

/** How many of these findings say they resolve each check: { "github.readmes": 5 }. */
export function claimsOn(/** @type {{ resolves: string[] }[]} */ findings) {
  /** @type {Record<string, number>} */
  const n = {};
  for (const f of findings) for (const id of new Set(f.resolves)) n[id] = (n[id] ?? 0) + 1;
  return n;
}

const oneDecimal = (/** @type {number} */ n) => Math.round(n * 10) / 10;

/**
 * What a fix is worth: each surface's score with the checks in `resolves`
 * passed, minus its score now, and the same for the overall score. A check
 * we could not judge (unsure, not_checked) promises nothing and stays as it
 * is, and one that other fixes claim too (`claims`) is shared with them.
 * Worked out from unrounded scores, so a small share is not rounded away.
 * @param {string[]} resolves check ids
 * @param {Partial<Record<SurfaceId, Check[]>>} checksBySurface the surfaces that were read
 * @param {Record<string, number>} [claims] claimsOn every finding of the audit; without it the fix gets each check whole
 */
export function expectedGain(resolves, checksBySurface, claims = {}) {
  const fixed = new Set(resolves);
  const { weights } = overallScore(Object.fromEntries(SURFACES.map((s) => [s, exactScore(checksBySurface[s] ?? [])])));
  /** @type {Partial<Record<SurfaceId, number>>} */
  const bySurface = {};
  let overall = 0;
  for (const s of SURFACES) {
    const checks = (checksBySurface[s] ?? []).filter((c) => c.value != null && c.weight);
    const of = checks.reduce((sum, c) => sum + c.weight, 0);
    let points = 0;
    for (const c of checks) {
      if (!fixed.has(c.id)) continue;
      points += (100 * c.weight * (1 - clamp01(/** @type {number} */ (c.value)))) / of / Math.max(1, claims[c.id] ?? 1);
    }
    overall += points * (weights[s] ?? 0);
    if (Math.round(points) > 0) bySurface[s] = Math.round(points);
  }
  return { bySurface, overall: oneDecimal(overall) };
}

/**
 * How much a fix changes a hiring decision, for the order only: each check's
 * pull times what it still lacks, whole for the check the fix is mainly about
 * and half for the others, and less for a check that a fix further up is
 * mainly about.
 * @param {string[]} resolves check ids, the main one first
 * @param {Map<string, number>} lacking check id -> 1 minus its value
 * @param {Record<string, number>} [taken] how many fixes further up are mainly about each check
 */
export function hiringGain(resolves, lacking, taken = {}) {
  return resolves.reduce((sum, id, i) => sum + (hiringPull(id) * (lacking.get(id) ?? 0) * (i ? 0.5 : 1)) / (1 + (taken[id] ?? 0)), 0);
}

/**
 * Findings with their gains, what changes a hiring decision most first
 * (hiringGain over EFFORT_COST), then the smaller job, then the bigger gain,
 * then title (so the order never depends on what order the model wrote them
 * in).
 * @param {import("./types").FindingDraft[]} drafts
 * @param {Partial<Record<SurfaceId, Check[]>>} checksBySurface
 * @returns {import("./types").Finding[]}
 */
export function rankFindings(drafts, checksBySurface) {
  const checks = Object.values(checksBySurface).flatMap((list) => list ?? []);
  const known = new Set(checks.map((c) => c.id));
  // A check we could not judge promises nothing, for the order as for the gain.
  const lacking = new Map(checks.map((c) => [c.id, c.value == null || !c.weight ? 0 : 1 - clamp01(c.value)]));
  const claims = claimsOn(drafts);
  let left = drafts.map((d) => {
    const resolves = [...new Set(d.resolves)].filter((id) => known.has(id));
    const gain = expectedGain(resolves, checksBySurface, claims);
    return { ...d, resolves, expectedGain: gain.bySurface, overallGain: gain.overall };
  });
  /** @type {import("./types").Finding[]} */
  const ranked = [];
  /** @type {Record<string, number>} */
  const taken = {};
  while (left.length) {
    const [best] = left
      .map((f) => ({ f, per: hiringGain(f.resolves, lacking, taken) / EFFORT_COST[f.effort] }))
      .sort((x, y) => y.per - x.per || EFFORT_COST[x.f.effort] - EFFORT_COST[y.f.effort] || y.f.overallGain - x.f.overallGain || x.f.title.localeCompare(y.f.title));
    ranked.push(best.f);
    left = left.filter((f) => f !== best.f);
    const [main] = best.f.resolves;
    if (main) taken[main] = (taken[main] ?? 0) + 1;
  }
  return ranked;
}

/** Every criterion of a surface as a "not_checked" line, for a surface whose stage could not run. */
export function blankChecks(/** @type {SurfaceId} */ surface, note = "") {
  return CRITERIA[surface].map((c) => makeCheck(surface, c.key, "not_checked", { note }));
}
