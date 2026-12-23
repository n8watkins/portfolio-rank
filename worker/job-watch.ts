// The scheduled jobs' watch, on the hourly Cron Trigger ("15 * * * *",
// worker/index.ts): one email when a scheduled GitHub job failed or did not
// run at all (pipeline/job-watch.mjs), and one when the nightly health check
// recorded something for the owner, which it cannot email itself because it
// runs on GitHub. At most one a day about the same thing, through the owner
// alerts' own sender and caps (pipeline/alerts.mjs, lib/email/gate.mjs).
//
// The database client comes in as `deps.db` (index.ts passes lib/db's), which
// keeps this file free of the Worker-only module so a unit test can import it.
import type { Client } from "@libsql/client";
import { emailSender, emailStandingAlerts, isHealthAlert, reconcileAlerts } from "../pipeline/alerts.mjs";
import { MISSING_TOKEN, workflowRuns } from "../pipeline/github-dispatch.mjs";
import { isJobAlert, jobConditions } from "../pipeline/job-watch.mjs";
import type { NightEnv } from "./night";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

/** What the tick needs from outside, so a test can stand in for each. */
export type JobWatchDeps = { db: Client; fetchImpl?: typeof fetch };

export async function jobWatchTick(env: NightEnv, scheduledTime: number, deps: JobWatchDeps) {
  const { db } = deps;
  const now = new Date(scheduledTime);
  const send = { now, email: emailSender(env, { db }), to: env.OWNER_EMAIL ?? null, log: (line: string) => log("job-watch.alert", { line }) };

  // First, because it needs nothing but the database.
  const health = await emailStandingAlerts(db, { ...send, scope: isHealthAlert });
  if (health.sent.length || health.unsent.length) log("job-watch.health", health);

  const token = env.GITHUB_DISPATCH_TOKEN;
  // The night raises the owner's alert about a missing token (./night.ts).
  if (!token) return { health, skipped: MISSING_TOKEN };
  const { conditions, unjudged, errors } = await jobConditions({
    now,
    read: (job: { workflow: string; event?: string }) => workflowRuns({ token, workflow: job.workflow, event: job.event, fetchImpl: deps.fetchImpl ?? fetch }),
  });
  // A job nothing could be said about this hour keeps the alert it has.
  const jobs = await reconcileAlerts(db, { ...send, conditions, scope: (key: string) => isJobAlert(key) && !unjudged.includes(key) });
  if (jobs.active.length || jobs.cleared.length) log("job-watch.tick", jobs);
  // Thrown last, so Sentry hears that the watch could not see (./index.ts runEach).
  if (errors.length) throw new Error(`job watch: ${errors.length} job(s) could not be read (${errors[0]})`);
  return { health, jobs };
}
