// Settings of the rating engine (OpenSkill, Weng-Lin), in one place: the
// tier rating (lib/tiers-rating.mjs, lib/tiers-db.mjs) and a grade report's
// own number (./engine.mjs seedFromGrade) use the same scale.
//
// The scale is OpenSkill's default: a fresh rating is mu 25, sigma 25/3, and
// beta (the performance noise of one face-off) is 25/6. A mean gap of one
// beta makes the better site win a face-off about 62% of the time once both
// are settled; the tier means below are spaced one beta apart.
//
// The AI comparison job and the People, AI and Merged boards these settings
// were first written for were retired by the owner on 2026-12-13
// (docs/DECISIONS.md): only people's votes move a rating.

/** OpenSkill's defaults (openskill.js constants). */
export const MU = 25;
export const SIGMA = 25 / 3;
export const BETA = 25 / 6;
// Added to sigma (in quadrature) before each update, so ratings never freeze.
export const TAU = 25 / 300;

/**
 * The mean a grade report's letter stands for (./engine.mjs seedFromGrade):
 * tiers evenly spaced, B the neutral 25; one tier is 4 points, about one beta.
 */
export const TIER_MU = { S: 33, A: 29, B: 25, C: 21, D: 17 };

/**
 * Typical quality score per tier, measured on the 711 graded sites of the
 * June 2026 grade export (weighted mean of the five AI axes, as
 * pipeline/rubric.mjs qualityScore computes it): S 4.78, A 4.46, B 3.61,
 * C 2.70, D 1.54, each with a spread of about 0.3. The quality score only
 * nudges a site within its tier, relative to what that tier usually scores.
 */
export const TIER_QUALITY_CENTER = { S: 4.8, A: 4.45, B: 3.6, C: 2.7, D: 1.55 };
/** Mean points per quality point away from the tier's centre. */
export const QUALITY_NUDGE_PER_POINT = 2;
/** The nudge never exceeds this, so tiers never overlap (gap 4, nudge at most 1.5 each way). */
export const QUALITY_NUDGE_MAX = 1.5;

/** Sigma of a number from a current grade (rubric v2 by the primary model). */
export const SEED_SIGMA = 4;
/** Sigma of a number from an older grade (rubric v1, or the backup model). */
export const SEED_SIGMA_OLD_GRADE = 4.5;
/** Sigma of a site with no face-off yet ("unsure"): OpenSkill's fresh sigma. */
export const SIGMA_UNSURE = SIGMA;

/** The model whose grades count as current. */
export const PRIMARY_GRADE_MODEL = "gemini-3.5-flash-lite";
export const CURRENT_RUBRIC_VERSION = 2;

/** A person's "Superstar" vote counts as two votes, as it does in the ELO board. */
export const STARRED_WEIGHT = 2;

const flagOn = (v) => String(v ?? "").trim().toLowerCase() === "true";

/**
 * The settings in effect, from this variable:
 *   RANKING_V2  "true" shows the tier letters and the ranked board (lib/tiers-view.ts); it starts no AI request
 * read from `env` (the process environment, or the Worker's vars).
 * @param {Record<string, string | undefined>} [env]
 */
export function rankingConfig(env = process.env) {
  return { enabled: flagOn(env.RANKING_V2) };
}
