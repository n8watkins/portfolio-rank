// The owner's alerts for what presence audits cost in a day
// (../lib/presence/audit/budget.mjs spendConditions), hourly (./index.ts):
// one at half of the day's count or budget, one when it is used up. The
// limits themselves are enforced by the database at every start, whether this
// runs or not. The alert clears with the next UTC day.
import { db as database, ensureSchema } from "../lib/db";
import { SPEND_ALERT_KEYS, spendConditions } from "../lib/presence/audit/budget.mjs";
import { emailSender, reconcileAlerts } from "../pipeline/alerts.mjs";
import type { NightEnv } from "./night";

export async function auditSpendTick(env: NightEnv, scheduledTime: number) {
  await ensureSchema();
  const db = database();
  const now = new Date(scheduledTime);
  return reconcileAlerts(db, {
    conditions: await spendConditions(db, { now: scheduledTime }),
    scope: (key: string) => SPEND_ALERT_KEYS.includes(key),
    now,
    email: emailSender(env, { db }),
    to: env.OWNER_EMAIL ?? null,
    log: (line: string) => console.log(JSON.stringify({ event: "audit-spend.alert", line })),
  });
}
