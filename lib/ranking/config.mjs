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

// ---------------------------------------------------------------------------
// A new measurement moves a site's place (./reseed.mjs, applied by the daily
// step ./reseed-run.mjs). OFF: with RESEED_ON false the step returns before it
// reads anything. The owner sees the preview (scripts/reseed-preview.mjs)
// before it goes on.
// ---------------------------------------------------------------------------

/** The switch. False: a place keeps the starting rating it joined with. */
export const RESEED_ON = false;
/**
 * A code score has to differ by at least this many points (of 100) from the
 * score the place came from; less is Lighthouse's own wobble. A simulated
 * site that never changes, measured on 90 days in a row with a wobble of one
 * point, moves about 0.3 times with 3 points here and about 5 times with 2.
 * Every single fix outside Lighthouse is worth 3 points or more except half a
 * share text and half a domain (2.5), and small fixes add up, because the
 * comparison is always with the score the place came from. A proposal until
 * the preview has measured the wobble on live data.
 */
export const RESEED_MIN_CHANGE = 3;
/** A change of more points than this waits for a look instead of applying by itself. A proposal until the owner has seen the preview. */
export const RESEED_HOLD_ABOVE = 20;
/** At most one move a day for a site. 20 hours, so a daily run that starts a little earlier than yesterday's still counts as the next day. */
export const RESEED_EVERY_MS = 20 * 60 * 60 * 1000;
/**
 * Sites one run looks at. A usual day has fewer. The first day after the
 * switch goes on has the whole library, and then every hour takes this many
 * until none is left (worker/tiers.ts).
 */
export const RESEED_PER_RUN = 300;
/**
 * Second measurements asked for in a day, for drops that wait for one. Each is
 * a full re-measure (six free Lighthouse runs and a new screenshot, no AI), and
 * the nightly jobs take 300 and 150 sites.
 */
export const RESEED_ASKS_PER_DAY = 20;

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
