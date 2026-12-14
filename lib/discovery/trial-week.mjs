// Discovery's one-week production trial (owner, 2026-12-14: "turn discovery back on for 1 week,
// keeping track of all things we put through discovering whether it passes or not or goes to
// review so I can do a full review later ... automatically disable discovery after 1 week and
// send me an email telling me it's disabled and give me a list of the sites we added, removed,
// and dropped"). Not the rules trial of 2026-12-13 (./trial.mjs), which tags sites.
//
// The one place the week's dates live: pipeline/discovery/run.mjs writes nothing to production
// after `until`, and the hourly Worker task (worker/discovery-trial.ts,
// pipeline/discovery/trial-end.mjs) emails the owner once the last run is over. Every
// decision is in discovery_decisions (lib/discovery/sites.mjs decisionLog). To run
// discovery again, set a new week here and release.

/** @typedef {{ id: string, start: string, until: string }} DiscoveryWeek */

/** The current week: daily runs (22:00 UTC) on `start` through `until`, both UTC dates. */
export const DISCOVERY_WEEK = Object.freeze({ id: "week-2026-12-14", start: "2026-12-14", until: "2026-12-20" });

/** Whether a production run may write on this day (UTC). */
export function weekOpen(now = new Date(), week = DISCOVERY_WEEK) {
  return now.toISOString().slice(0, 10) <= week.until;
}

/**
 * When the week's report may go out: the start of the second UTC day after `until`, so the
 * last daily run (22:00 UTC on `until`, at most 90 minutes) and the listing sync after it are over.
 */
export function weekReportAt(week = DISCOVERY_WEEK) {
  const d = new Date(`${week.until}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 2);
  return d;
}
