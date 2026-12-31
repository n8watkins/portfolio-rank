// The owner hears about people, on the hourly Cron Trigger ("15 * * * *",
// worker/index.ts): an email when somebody claims a site, and one a day about
// what people did the day before, when they did anything
// (pipeline/owner-news.mjs). Both go through the owner alerts' own sender and
// caps (pipeline/alerts.mjs, lib/email/gate.mjs).
//
// The database client comes in as `deps.db` (index.ts passes lib/db's), which
// keeps this file free of the Worker-only module so a unit test can import it.
import type { Client } from "@libsql/client";
import { adminRaterId } from "../lib/session-revocation.mjs";
import { ensureAlertSchema, emailSender } from "../pipeline/alerts.mjs";
import { ensureOwnerNewsSchema, sendClaimNews, sendDailyNews } from "../pipeline/owner-news.mjs";
import type { NightEnv } from "./night";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

export async function ownerNewsTick(env: NightEnv, scheduledTime: number, deps: { db: Client }) {
  const { db } = deps;
  // The hourly cron may run before a deploy's migration.
  await ensureAlertSchema(db);
  await ensureOwnerNewsSchema(db);
  const options = {
    now: new Date(scheduledTime),
    email: emailSender(env, { db }),
    to: env.OWNER_EMAIL ?? null,
    siteUrl: String(env.SITE_URL ?? "").replace(/\/$/, ""),
    admin: adminRaterId(env as unknown as NodeJS.ProcessEnv),
    secret: String(env.AUTH_SECRET ?? ""),
    log: (line: string) => log("owner-news.unsent", { line }),
  };
  // Claims first, so the daily email can say they were told. Each on its own: one that fails never holds up the other.
  const [claims, daily] = [await attempt(() => sendClaimNews(db, options)), await attempt(() => sendDailyNews(db, options))];
  if (claims.value?.state === "sent" || daily.value?.state === "sent") log("owner-news.sent", { claims: claims.value, daily: daily.value });
  // Thrown last, so Sentry hears about it (./index.ts runEach); the mark has not moved, so the next hour tries again.
  const failed = claims.error ?? daily.error;
  if (failed) throw failed;
  return { claims: claims.value, daily: daily.value };
}

async function attempt<T>(run: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}
