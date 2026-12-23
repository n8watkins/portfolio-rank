// Whether the scheduled jobs on GitHub Actions ran and passed, for the owner's
// alerts (worker/job-watch.ts, on the hourly Cron Trigger).
//
// A failed job files a GitHub issue, which nobody has to read, and a job that
// never started files nothing at all. This asks GitHub for each job's latest
// runs and turns what is wrong into owner alerts (./alerts.mjs), one per job:
//
//   job:<workflow file>   its latest finished run failed, was cancelled or
//                         timed out, or it has not finished a run for longer
//                         than it should (`maxHours`)
//   job:unreadable        GitHub refused the token, so nothing is being watched
//
// Each clears by itself once a later run of the job works.
// tests/job-watch.test.mjs fails when a workflow with a schedule is not here.
import { quotaDay } from "./quota-day.mjs";

export const JOB_ALERT_PREFIX = "job:";
export const isJobAlert = (key) => String(key).startsWith(JOB_ALERT_PREFIX);
export const jobAlertKey = (workflow) => `${JOB_ALERT_PREFIX}${workflow}`;
export const UNREADABLE_KEY = `${JOB_ALERT_PREFIX}unreadable`;

/**
 * Every workflow with a schedule. `maxHours` is the longest it may go without
 * finishing a run. GitHub starts schedules hours late: daily jobs were up to
 * 31 hours apart in November and December 2026, so a daily job gets 36.
 * `event` asks GitHub for those runs only, where other events crowd them out.
 */
export const WATCHED_JOBS = [
  { workflow: "sync-upstream.yml", name: "The nightly list update", maxHours: 36, stake: "New and changed portfolios wait until it works." },
  { workflow: "health.yml", name: "The nightly health check", maxHours: 36, stake: "Broken sites stay on the list until it works." },
  { workflow: "recheck.yml", name: "The re-check of sites that stopped working", maxHours: 24, stake: "Sites that work again stay hidden until it works." },
  { workflow: "backup.yml", name: "The database backup", maxHours: 36, stake: "There is no fresh copy of the database until it works." },
  { workflow: "limits.yml", name: "The free-limits check", maxHours: 36, stake: "Use of the free limits, and whether the backup is fresh, is not checked until it works." },
  { workflow: "prewarm.yml", name: "The daily speed measurements", maxHours: 36, stake: "Speed scores are not refreshed until it works." },
  { workflow: "discover.yml", name: "The search for new portfolios", maxHours: 36, stake: "No new portfolios are found until it works." },
  { workflow: "security.yml", name: "The weekly security scan", maxHours: 8 * 24, stake: "New security problems in our packages go unseen until it works." },
  { workflow: "auto-merge.yml", name: "The daily look at waiting update pull requests", maxHours: 36, event: "schedule", stake: "Update pull requests may wait until it works." },
];

const HOUR_MS = 3600000;
const PASSED = new Set(["success", "skipped", "neutral"]);
const WHY = { cancelled: "was cancelled or ran out of time", timed_out: "ran out of time", startup_failure: "could not start" };
const time = (v) => Date.parse(String(v ?? ""));

/** "Dec 22", the Pacific day of an instant. */
function dayName(at) {
  return new Date(`${quotaDay(new Date(at)).day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * What a job's runs (GitHub's workflow_runs) say at `now`: an owner alert,
 * null when all is well, or "wait" when a newer run is about to answer.
 *
 * The latest run is the one that finished last, not the one that started
 * last: a fallback run that skips itself because the real one is still going
 * ends as a success before the real one fails.
 */
export function judgeJob(job, runs, now) {
  const scheduled = runs.filter((r) => r.event === "schedule" || r.event === "workflow_dispatch");
  const finished = scheduled.filter((r) => r.status === "completed").sort((a, b) => time(b.updated_at) - time(a.updated_at));
  const last = finished[0];
  const alert = (title, lines) => ({ key: jobAlertKey(job.workflow), kind: "problem", title, detail: [...lines, job.stake].join("\n"), everyDays: 1 });
  const page = `https://github.com/n8watkins/portfolio-rank/actions/workflows/${job.workflow}`;

  if (!last || new Date(now).getTime() - time(last.updated_at) > job.maxHours * HOUR_MS) {
    const since = last ? `since ${dayName(last.updated_at)}` : "at all";
    const open = scheduled.find((r) => r.status !== "completed");
    return alert(`${job.name} has not run ${since}`, [
      `It should finish a run at least every ${job.maxHours} hours.${open ? ` One started on ${dayName(open.created_at)} and has not finished.` : ""}`,
      `Its runs: ${page}`,
    ]);
  }
  if (PASSED.has(last.conclusion)) return null;
  // Cancelled with a newer run still going: usually GitHub dropped a waiting run for the newer one.
  if (last.conclusion === "cancelled" && scheduled.some((r) => r.status !== "completed" && time(r.created_at) > time(last.created_at))) return "wait";
  return alert(`${job.name} failed on ${dayName(last.updated_at)}`, [`Its last run ${WHY[last.conclusion] ?? "failed, or part of it did"}.`, `The run: ${last.html_url ?? page}`]);
}

/**
 * Reads every watched job. Returns the alerts that hold, `unjudged` (the alert
 * keys nothing could be said about now, whose alerts must stay as they are)
 * and `errors` for the log.
 * @param {{ now: Date, read: (job: any) => Promise<any[]>, jobs?: any[] }} options
 */
export async function jobConditions({ now, read, jobs = WATCHED_JOBS }) {
  const conditions = [];
  const unjudged = [];
  const errors = [];
  let refused = 0;
  for (const job of jobs) {
    try {
      const verdict = judgeJob(job, await read(job), now);
      if (verdict === "wait") unjudged.push(jobAlertKey(job.workflow));
      else if (verdict) conditions.push(verdict);
    } catch (e) {
      unjudged.push(jobAlertKey(job.workflow));
      errors.push(`${job.workflow}: ${String(e?.message ?? e).slice(0, 160)}`);
      if (e?.status === 401 || e?.status === 403) refused++;
    }
  }
  if (jobs.length && refused === jobs.length) {
    conditions.push({
      key: UNREADABLE_KEY,
      kind: "problem",
      title: "The scheduled jobs are not being watched: GitHub refused the token",
      detail:
        "GITHUB_DISPATCH_TOKEN on the Worker no longer reads this repository's Actions, so a failed job would not be reported here.\n" +
        'Make a new one and send it to the Worker (DEPLOY.md, "Secrets").',
      everyDays: 1,
    });
  } else if (errors.length) unjudged.push(UNREADABLE_KEY);
  return { conditions, unjudged, errors };
}
