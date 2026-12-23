// The owner's early warning for the database's limits (worker/limit-alerts.ts,
// hourly), from the daily snapshot /admin/limits shows (./limits.mjs). Only
// Turso: past any of its limits every database on the account is blocked, so
// the site is down (https://turso.tech/pricing, "If I hit the limit on one
// metric"); the other limits cost a little money or stop one feature.
//
//   limit:turso.<metric>  at half of the limit, or on pace to pass 90% by the
//                         month's end: once a week; from 80%, or on pace to
//                         pass the limit: once a day
//   limit:turso-stale     it was measured before and no longer is
//
// Never measured is not an alert: the page says so, and so does the run.
import { LIMITS, limitRows, monthOf } from "./limits.mjs";

export const LIMIT_ALERT_PREFIX = "limit:";
export const isLimitAlert = (key) => String(key).startsWith(LIMIT_ALERT_PREFIX);
export const STALE_KEY = `${LIMIT_ALERT_PREFIX}turso-stale`;
/** Days without a new measurement before the owner hears that nothing is watching. */
export const STALE_DAYS = 3;

const DAY_MS = 86400000;
const pct = (n) => `${Math.round(n * 100)}%`;
const amount = (n, unit) => (unit === "bytes" ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} million rows`);

/**
 * The alerts that hold for these snapshots (./limits.mjs readSnapshots) at `now`.
 * @param {Record<string, { used: number, cap: number | null, detail: any, at: string }>} snapshots
 * @param {{ now: Date }} options
 */
export function limitConditions(snapshots, { now }) {
  const tursoKeys = LIMITS.filter((l) => l.key.startsWith("turso.")).map((l) => l.key);
  // A monthly count from last month says nothing about this one.
  const current = Object.fromEntries(
    Object.entries(snapshots).filter(([key, s]) => tursoKeys.includes(key) && (key === "turso.storage" || monthOf(s.at) === monthOf(now)))
  );
  const out = [];
  for (const r of limitRows({ snapshots: current, now })) {
    if (!tursoKeys.includes(r.key) || (r.level !== "warn" && r.level !== "danger")) continue;
    const name = r.label.toLowerCase();
    const byPace = r.level !== r.shareLevel;
    out.push({
      key: `${LIMIT_ALERT_PREFIX}${r.key}`,
      kind: "problem",
      title: byPace
        ? `Database ${name}: on pace to ${r.level === "danger" ? "pass" : "come close to"} the month's limit`
        : `Database ${name}: past ${pct(r.level === "danger" ? 0.8 : r.warn)} of the limit`,
      detail: [
        `${amount(r.used, r.unit)} of ${amount(r.cap, r.unit)} used (${pct(r.share)})${r.pace == null ? "" : `, on pace for ${pct(r.pace)} by the month's end`}.`,
        "Past the limit Turso blocks every database on the account, so the site goes down.",
        "All limits: https://portfoliorank.dev/admin/limits",
      ].join("\n"),
      everyDays: r.level === "danger" ? 1 : 7,
    });
  }
  const measured = tursoKeys.map((k) => snapshots[k]?.at).filter(Boolean).sort().at(-1);
  if (measured && now.getTime() - Date.parse(measured) > STALE_DAYS * DAY_MS) {
    out.push({
      key: STALE_KEY,
      kind: "problem",
      title: `Database use has not been measured since ${measured.slice(0, 10)}`,
      detail: "Nothing is watching the limit that would take the site down.\nThe latest \"Free limits snapshot\" run on GitHub says why; an expired TURSO_PLATFORM_TOKEN is the usual reason.",
      everyDays: 7,
    });
  }
  return out;
}
