// @ts-check
// How long an audit takes, from what audits have taken so far. The page says
// a range before it starts and the time so far while it runs; never a
// countdown, which would be wrong half of the time. Client-safe: no imports.
//
// Where the numbers come from (add to them when there are more runs):
//
//   github, site, photo, together, critic   the recorded full run (#417,
//                tests/fixtures/presence-audit-run/state.json `calls`):
//                178, 188, 78, 100 and 222 seconds of model time, thirteen
//                minutes on the clock. The run before it (#415): 642 seconds
//                for the same five. Measured on Claude Fable 5.2: the model the
//                audit uses since (./ai.mjs AUDIT_MODEL) is NOT measured
//   capture      the browser runs on GitHub Actions: about two minutes until
//                it is installed (measured on the health and re-check jobs)
//                and one to take the screenshots. The capture job itself has
//                not run there yet, so its range is wide
//   resume, linkedin   NOT measured: no real run has had them. Assumed to be
//                between the shortest and the longest stage above
//
// An answer that comes back cut off is asked for once more (./ai.mjs), which
// can add several minutes to its stage: rare, so it is not in the range, but
// the page says so before the start and once a run is past its range.
//
// The stages run one after the other (./job.mjs jobPlan); those that need no
// capture run while the browser works.

/** @typedef {import("./types").StageId} StageId */

/** Seconds each part takes: [quick, slow]. */
/** @type {Record<StageId | "capture", [number, number]>} */
export const PART_SECONDS = {
  capture: [150, 300],
  github: [178, 178],
  resume: [60, 200],
  linkedin: [60, 200],
  site: [188, 188],
  photo: [78, 78],
  together: [100, 100],
  critic: [222, 222],
};
/** How far a run strays from the one measured: the two recorded runs are 16% apart. */
const QUICKER = 0.75;
const SLOWER = 1.25;

/**
 * The usual time of an audit of these stages, in whole minutes.
 * @param {readonly StageId[]} plan
 * @returns {{ from: number, to: number }}
 */
export function auditMinutes(plan) {
  const sum = (/** @type {StageId[]} */ stages, /** @type {0 | 1} */ end) => stages.reduce((n, s) => n + PART_SECONDS[s][end], 0);
  const alone = /** @type {StageId[]} */ (["github", "resume", "linkedin"]);
  const beside = plan.filter((s) => alone.includes(s));
  const after = plan.filter((s) => !beside.includes(s));
  const total = (/** @type {0 | 1} */ end) => Math.max(plan.includes("site") ? PART_SECONDS.capture[end] : 0, sum(beside, end)) + sum(after, end);
  return { from: Math.max(1, Math.floor((total(0) * QUICKER) / 60)), to: Math.max(2, Math.ceil((total(1) * SLOWER) / 60)) };
}

/** A runner writes a sign of life every ten to twenty seconds; this long without one is worth saying. */
export const QUIET_MS = 3 * 60_000;

/** What the audit is doing, by the stage its row names (and "capture": waiting for the browser). */
const NOW = {
  capture: "waiting for your site's screenshots",
  github: "reading your GitHub",
  resume: "reading your resume",
  linkedin: "reading your LinkedIn",
  site: "reading your site",
  photo: "looking at your photos",
  together: "comparing everything together",
  critic: "checking its own findings",
};

/**
 * What the page says of a running audit's time.
 * @param {{ plan: readonly StageId[], stage: string | null, elapsedMs: number, quietMs: number }} running
 */
export function auditProgress({ plan, stage, elapsedMs, quietMs }) {
  const minutes = Math.floor(elapsedMs / 60_000);
  const usual = auditMinutes(plan);
  return {
    now: /** @type {Record<string, string>} */ (NOW)[stage ?? ""] ?? "getting ready",
    soFar: minutes < 1 ? "Under a minute so far" : `${minutes} min so far`,
    usual: `usually ${usual.from} to ${usual.to} min`,
    long: elapsedMs > usual.to * 60_000,
    quietMinutes: quietMs > QUIET_MS ? Math.floor(quietMs / 60_000) : 0,
  };
}
