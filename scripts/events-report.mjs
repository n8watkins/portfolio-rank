// The owner's summary of the measurement events (lib/events/report.mjs):
// each rate with its numerator, denominator and sample size, people only,
// bots and internal traffic counted apart. Read-only: it never writes.
//   node scripts/events-report.mjs [--days=30] [--now=2026-12-13T00:00:00Z] [--json]
// Production numbers: run with TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in the
// environment (pass-env run -- node scripts/events-report.mjs); without them
// it reads the local development file.
import path from "node:path";
import { createClient } from "@libsql/client";
import { eventsReport, formatReport } from "../lib/events/report.mjs";

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const now = arg("now") ? new Date(String(arg("now"))) : new Date();
if (Number.isNaN(now.getTime())) throw new Error(`--now is not a date: ${arg("now")}`);
const days = arg("days") ? Number(arg("days")) : 30;
if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error(`--days is not a number of days from 1 to 400: ${arg("days")}`);

const url = process.env.TURSO_DATABASE_URL;
const db = url
  ? createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN })
  : createClient({ url: `file:${process.env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db")}` });

const has = (await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'")).rows.length > 0;
if (!has) {
  console.log("No events table yet: the database has not been migrated to the measurement events (lib/events/schema.mjs).");
  process.exit(0);
}
const r = await eventsReport(db, { now, days });
console.log(process.argv.includes("--json") ? JSON.stringify(r, null, 2) : formatReport(r));
