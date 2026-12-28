// Discovery's trial week day by day (owner, 2026-12-14: "build the day by day tracking page"),
// for /admin/discovery: what each daily run did with the sites it checked, read from the
// decision log (lib/discovery/sites.mjs decisionLog), with the owner's answers on the sites it
// sent to review (status_reviews) and whether each cleared site is on the site yet. Reads only.
import { DISCOVERY_WEEK, weekReportAt } from "./trial-week.mjs";
import { DISCOVERY_BATCH } from "../reviews/store.mjs";

/** The owner's answer on a discovery review row, in plain words; closed: a rule closed it before they answered (somebody added the site, say). */
const OWNER_ANSWER = { confirmed: "approved", auto_applied: "approved", rejected: "rejected", pending: "waiting", closed: "closed" };

/**
 * A decision's run day, as a UTC date: the daily run starts at 22:00 UTC and may run past
 * midnight, so anything before 03:00 UTC belongs to the day before.
 * @param {string} at ISO time
 */
export function runDay(at) {
  return new Date(Date.parse(at) - 3 * 3600_000).toISOString().slice(0, 10);
}

/** The UTC dates from start through until. */
export function weekDates(week = DISCOVERY_WEEK) {
  const out = [];
  for (let d = new Date(`${week.start}T00:00:00Z`); d.toISOString().slice(0, 10) <= week.until; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/**
 * @typedef {{ url: string, outcome: "listed" | "dropped" | "review", reason: string | null, at: string, owner?: string, live?: boolean }} DaySite
 * @typedef {{ date: string, state: "done" | "no_run" | "today" | "upcoming", listed: DaySite[], dropped: DaySite[], review: DaySite[], byReason: Record<string, number> }} Day
 */

/**
 * The week, one entry per day: each site once per day, at its latest decision that day.
 * @param {any} db
 * @param {{ week?: typeof DISCOVERY_WEEK, now?: Date }} [o]
 */
export async function weekByDay(db, { week = DISCOVERY_WEEK, now = new Date() } = {}) {
  const end = weekReportAt(week).toISOString();
  const rows = (
    await db.execute({
      sql: `SELECT d.id, d.site_key, d.url, d.outcome, d.reason, d.at,
                   (SELECT r.status FROM status_reviews r WHERE r.url = d.url AND r.batch = ?) AS owner,
                   (SELECT 1 FROM portfolios p WHERE p.url = d.url AND p.delisted_at IS NULL) AS live
            FROM discovery_decisions d
            WHERE d.at >= ? AND d.at < ?
            ORDER BY d.id`,
      args: [DISCOVERY_BATCH, week.start, end],
    })
  ).rows;
  /** @type {Map<string, Map<string, DaySite>>} */
  const perDay = new Map();
  for (const r of rows) {
    const date = runDay(String(r.at));
    if (!perDay.has(date)) perDay.set(date, new Map());
    const outcome = /** @type {DaySite["outcome"]} */ (String(r.outcome));
    perDay.get(date).set(String(r.site_key), {
      url: String(r.url),
      outcome,
      reason: r.reason == null ? null : String(r.reason),
      at: String(r.at),
      ...(outcome === "review" ? { owner: OWNER_ANSWER[String(r.owner)] ?? "waiting" } : {}),
      ...(outcome !== "dropped" ? { live: r.live != null } : {}),
    });
  }
  const today = now.toISOString().slice(0, 10);
  // A day's run is over once 03:00 UTC the next day has passed.
  const over = (date) => now.getTime() >= Date.parse(`${date}T00:00:00Z`) + 27 * 3600_000;
  /** @type {Day[]} */
  const days = weekDates(week).map((date) => {
    const sites = [...(perDay.get(date)?.values() ?? [])].sort((a, b) => a.url.localeCompare(b.url));
    const dropped = sites.filter((s) => s.outcome === "dropped");
    const byReason = {};
    for (const s of dropped) byReason[s.reason ?? "unknown"] = (byReason[s.reason ?? "unknown"] ?? 0) + 1;
    const state = sites.length ? "done" : over(date) ? "no_run" : date <= today ? "today" : "upcoming";
    return { date, state, listed: sites.filter((s) => s.outcome === "listed"), dropped, review: sites.filter((s) => s.outcome === "review"), byReason };
  });
  const total = (k) => days.reduce((n, d) => n + d[k].length, 0);
  const reviews = days.flatMap((d) => d.review);
  return {
    week,
    days,
    totals: {
      listed: total("listed"),
      dropped: total("dropped"),
      review: total("review"),
      liveNow: days.flatMap((d) => d.listed).filter((s) => s.live).length,
      approved: reviews.filter((s) => s.owner === "approved").length,
      rejected: reviews.filter((s) => s.owner === "rejected").length,
      waiting: reviews.filter((s) => s.owner === "waiting").length,
      closed: reviews.filter((s) => s.owner === "closed").length,
    },
    ended: now.toISOString().slice(0, 10) > week.until,
    reportAt: weekReportAt(week).toISOString(),
  };
}
