// Presence audits nobody is looking at (../lib/presence/audit/ending.mjs
// sweepAudits), hourly (./index.ts). An audit whose runner is gone is ended,
// and what the end of any audit left undone is done now: its working state,
// a failed one's screenshots, and the email to whoever asked for one, with
// their address erased.
import { ensureSchema } from "../lib/db";
import { sweepAudits } from "../lib/presence/audit/ending.mjs";
import { endContext, type PresenceAuditEnv } from "./presence-audit";

export async function auditEndingsTick(env: PresenceAuditEnv, scheduledTime: number) {
  await ensureSchema();
  // The time to measure silence against is now, not the hour this tick was due.
  const seen = await sweepAudits(endContext(env), { now: Math.max(Date.now(), scheduledTime) });
  if (seen) console.log(JSON.stringify({ event: "presence_audit.sweep", seen }));
  return seen;
}
