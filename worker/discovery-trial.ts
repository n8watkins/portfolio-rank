// The end of discovery's trial week (pipeline/discovery/trial-end.mjs, lib/discovery/trial-week.mjs),
// on the hourly cron (worker/index.ts): once the last run is over, the owner gets one email that
// discovery is switched off, with every site the week added, removed, dropped or left waiting.
// Before then it does nothing but compare a date; once sent, nothing at all.
import * as Sentry from "@sentry/cloudflare";
import { db as database } from "../lib/db";
import { emailSender } from "../pipeline/alerts.mjs";
import { checkWeekEnd } from "../pipeline/discovery/trial-end.mjs";
import type { NightEnv } from "./night";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

export async function discoveryTrialTick(env: NightEnv, scheduledTime: number) {
  const db = database();
  try {
    const r = await checkWeekEnd(
      { db, email: emailSender(env, { db }), to: env.OWNER_EMAIL ?? null, siteUrl: String(env.SITE_URL ?? "") },
      { now: new Date(scheduledTime) }
    );
    if (r.due) log("discovery.week_end", r);
    return r;
  } catch (e) {
    // Tried again next hour.
    Sentry.captureException(e);
    log("discovery.week_end.failed", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return null;
  }
}
