// The database's early warning (lib/admin/limit-alerts.mjs), on the hourly
// Cron Trigger ("15 * * * *", worker/index.ts): one read of the daily snapshot,
// and an owner alert well before a Turso limit is reached.
import type { Client } from "@libsql/client";
import { isLimitAlert, limitConditions } from "../lib/admin/limit-alerts.mjs";
import { readSnapshots } from "../lib/admin/limits.mjs";
import { emailSender, reconcileAlerts } from "../pipeline/alerts.mjs";
import type { NightEnv } from "./night";

export async function limitAlertsTick(env: NightEnv, scheduledTime: number, { db }: { db: Client }) {
  const now = new Date(scheduledTime);
  return reconcileAlerts(db, {
    conditions: limitConditions(await readSnapshots(db), { now }),
    scope: isLimitAlert,
    now,
    email: emailSender(env, { db }),
    to: env.OWNER_EMAIL ?? null,
    log: (line: string) => console.log(JSON.stringify({ event: "limit-alerts.alert", line })),
  });
}
