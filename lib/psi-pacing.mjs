// The arithmetic behind how fast the daily prewarm may call PageSpeed (pure).
// A site's measure is six Lighthouse runs (three phone, three desktop,
// lib/psi-runs.mjs), so the schedule is checked against Google's two limits
// and against the job's own time box.

import { RUNS_PER_DEVICE } from "./psi-runs.mjs";

/** Runs a site's measure makes: three per device, two devices. */
export const RUNS_PER_SITE = RUNS_PER_DEVICE * 2;
/** PageSpeed's quota for a key in a project without billing: runs a day, refused after (no charge). */
export const PSI_DAILY_CAP = 25_000;
/** The per-minute limit assumed for the PageSpeed API (from memory, NOT confirmed from a Google page). Check it in the Google Cloud console quota view before relying on it. */
export const PSI_PER_MINUTE_CAP = 240;
/** How long one PageSpeed call takes (seconds), as an upper estimate: 12 real calls on 2026-11-26 took 10 to 24 s. */
export const SECONDS_PER_RUN = 25;
/**
 * A pessimistic time per run for the job's worst day, taken from the daily logs: 400 sites at three at a time took
 * 116 s a site on 2026-11-29 (the 110 s the model gives), but 225 sites took 180 s a site on 2026-11-30 and 65 sites
 * 210 s a site on 2026-12-01 (hung pages, 500s, retries). 210 s with two runs and a 60 s gap is 75 s a run. Used only
 * for `worstHours`, never for the per-minute peak.
 */
export const WORST_SECONDS_PER_RUN = 75;
/**
 * The wait between a device's runs (ms), so they are different Lighthouse runs.
 * Measured with scripts/experiments/psi-two-runs.mjs on 2026-11-26 (not a documented PageSpeed rule): with no gap
 * the same run came back (same `fetchTime`, answered in 0.1 s); with 30 s it did on one of two tries; with 60 s and
 * 90 s all four tries were new runs. averageRuns still counts runs with the same `fetchTime` as one.
 */
export const DEFAULT_RUN_GAP_MS = 60_000;
/**
 * Sites the daily prewarm measures at once (each has both devices running at the same time, a device's runs one after
 * the other). Three at a time was right for two runs a device (4 hours for 400 sites); three runs a device take 195 s
 * a site by the model, so eight at a time: about 39 calls a minute at most, a sixth of the assumed 240.
 */
export const PREWARM_CONCURRENCY = 8;
/** A listed site's Lighthouse result is measured again after this many days (lib/freshness.mjs). */
export const REMEASURE_DAYS = 90;

/**
 * What a schedule costs.
 * @param {{ sites: number, perDay?: number, concurrency?: number, runGapMs?: number, secondsPerRun?: number }} o
 *   sites: sites measured in the day; concurrency: sites in flight at once
 * @returns {{ runsPerDay: number, shareOfDailyCap: number, secondsPerSite: number, hours: number, worstHours: number, peakCallsPerMinute: number, withinPerMinute: boolean, withinDay: boolean }}
 */
export function pacing({ sites, concurrency = PREWARM_CONCURRENCY, runGapMs = DEFAULT_RUN_GAP_MS, secondsPerRun = SECONDS_PER_RUN }) {
  const runsPerDay = sites * RUNS_PER_SITE;
  // A site's two devices run side by side; each device's later runs wait the gap after the one before.
  const secondsPerSite = RUNS_PER_DEVICE * secondsPerRun + (RUNS_PER_DEVICE - 1) * (runGapMs / 1000);
  const hours = (sites * secondsPerSite) / Math.max(1, concurrency) / 3600;
  const worstSecondsPerSite = RUNS_PER_DEVICE * WORST_SECONDS_PER_RUN + (RUNS_PER_DEVICE - 1) * (runGapMs / 1000);
  const worstHours = (sites * worstSecondsPerSite) / Math.max(1, concurrency) / 3600;
  // Every site in flight has both devices calling at once, each call lasting secondsPerRun.
  const peakCallsPerMinute = Math.ceil(concurrency * 2 * (60 / secondsPerRun));
  return {
    runsPerDay,
    shareOfDailyCap: runsPerDay / PSI_DAILY_CAP,
    secondsPerSite,
    hours,
    worstHours,
    peakCallsPerMinute,
    withinPerMinute: peakCallsPerMinute <= PSI_PER_MINUTE_CAP,
    withinDay: runsPerDay <= PSI_DAILY_CAP,
  };
}

/** Runs a day, steady state, for a library of this size: every site measured again every REMEASURE_DAYS. */
export function steadyRunsPerDay(sites) {
  return Math.ceil(sites / REMEASURE_DAYS) * RUNS_PER_SITE;
}

/** Days to measure the whole list once at `perDay` sites a day (a backfill after the change). */
export function backfillDays(sites, perDay) {
  return Math.ceil(sites / Math.max(1, perDay));
}

/** A call refused for a per-minute limit is tried again after each of these waits (ms), then given up on: at most this many retries. */
export const RATE_LIMIT_WAITS_MS = [15_000, 30_000, 60_000];
/** After a failed try (no new stored result) the job waits this many days before it tries that device again: after the 1st failure in a row, the 2nd, the 3rd, and every one after. A forced re-measure is tried once at once, then follows this too. */
export const BACKOFF_DAYS = [1, 3, 7, 30];
/** The wait (ms) after `fails` failures in a row. */
export const backoffMs = (fails) => BACKOFF_DAYS[Math.min(Math.max(fails, 1), BACKOFF_DAYS.length) - 1] * 24 * 60 * 60 * 1000;
/** A device whose last result was a failure is measured again by the daily job only after this long, so a site that keeps failing costs at most one try (three runs) a device a day even if the job runs twice. */
export const FAILED_RETRY_MS = 20 * 60 * 60 * 1000;
