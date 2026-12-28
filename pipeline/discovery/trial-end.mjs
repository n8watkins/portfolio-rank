// The end of discovery's trial week (lib/discovery/trial-week.mjs): once the last run is over,
// the owner gets one email saying discovery is switched off, with every site the week put
// through it (owner, 2026-12-14: "send me an email telling me it's disabled and give me a list
// of the sites we added, removed, and dropped"):
//   added      the rule listed it on its own, or he approved it in review
//   removed    he rejected it in review
//   dropped    the rule dropped it, by reason
//   waiting    still on his review page
//   closed     off it without an answer: somebody added the site, or the trial's cleanup
//              held it back (named only when there is one)
// The full lists are in the email and in a CSV attachment. Run by the hourly Worker task
// (worker/discovery-trial.ts); a send that failed is tried the next hour, and once it went
// out the week never emails again (discovery_week_reports).
import { decisionsIn } from "../../lib/discovery/decisions.mjs";
import { DISCOVERY_TABLES } from "../../lib/discovery/sites.mjs";
import { DISCOVERY_WEEK, weekReportAt } from "../../lib/discovery/trial-week.mjs";
import { ensureReviewSchema } from "../../lib/reviews/store.mjs";

/** The week-report table, from the discovery tables (lib/discovery/sites.mjs), so migrate() creates it too. */
export const WEEK_REPORT_TABLE = DISCOVERY_TABLES.find((sql) => sql.includes("discovery_week_reports"));

const DROP_WORDS = {
  not_portfolio: "not a portfolio",
  dead: "dead (no answer, 404 or no such domain)",
  empty: "empty or unfinished",
  blocked: "blocked our check",
  parked: "parked domain",
  duplicate: "duplicate of another address",
  unsure: "unsure, looked at again later",
  owner_removed: "its owner removed it",
  excluded: "excluded",
};

const CLOSED_WHY = "somebody added the site, or the trial's cleanup held it back";

/** The week's sites, sorted into the owner's four lists, and the ones that left the review page unanswered. */
export function weekLists(d) {
  const added = [...d.listed.map((r) => ({ ...r, how: "listed on its own" })), ...d.review.filter((r) => r.owner === "approved").map((r) => ({ ...r, how: "you approved it" }))];
  const removed = d.review.filter((r) => r.owner === "rejected");
  const waiting = d.review.filter((r) => r.owner === "waiting");
  const closed = d.review.filter((r) => r.owner === "closed");
  return { added, removed, dropped: d.dropped, waiting, closed };
}

const csvCell = (v) => (/[",\n]/.test(String(v ?? "")) ? `"${String(v ?? "").replace(/"/g, '""')}"` : String(v ?? ""));

/** Every site of the week, one row each: list, address, why, when. */
export function weekCsv(lists) {
  const rows = [["list", "site", "why", "decided_at"]];
  for (const r of lists.added) rows.push(["added", r.url, r.how, r.at]);
  for (const r of lists.removed) rows.push(["removed", r.url, `you rejected it (unsure: ${r.reason ?? ""})`, r.at]);
  for (const r of lists.dropped) rows.push(["dropped", r.url, DROP_WORDS[r.reason ?? ""] ?? r.reason ?? "", r.at]);
  for (const r of lists.waiting) rows.push(["waiting for your review", r.url, r.reason ?? "", r.at]);
  for (const r of lists.closed) rows.push(["closed", r.url, CLOSED_WHY, r.at]);
  return `${rows.map((r) => r.map(csvCell).join(",")).join("\n")}\n`;
}

/** The email: what happened, then every list in full. */
export function weekEmail(lists, { week = DISCOVERY_WEEK, siteUrl = "" } = {}) {
  const n = (a) => a.length;
  const total = n(lists.added) + n(lists.removed) + n(lists.dropped) + n(lists.waiting) + n(lists.closed);
  const byReason = {};
  for (const r of lists.dropped) byReason[r.reason ?? "unknown"] = (byReason[r.reason ?? "unknown"] ?? 0) + 1;
  const section = (title, items, line) => (items.length ? [``, `${title} (${items.length})`, ...items.map(line)] : [``, `${title}: none`]);
  const text = [
    `Discovery's trial week is over, and discovery is switched off.`,
    `Its last run was on ${week.until}, and it will not run again until a new week is set (lib/discovery/trial-week.mjs).`,
    ``,
    `It put ${total} sites through from ${week.start} to ${week.until}:`,
    `- added: ${n(lists.added)}`,
    `- removed (you rejected them in review): ${n(lists.removed)}`,
    `- dropped: ${n(lists.dropped)}${Object.keys(byReason).length ? ` (${Object.entries(byReason).map(([k, v]) => `${DROP_WORDS[k] ?? k} ${v}`).join(", ")})` : ""}`,
    `- still waiting for your review: ${n(lists.waiting)}${n(lists.waiting) && siteUrl ? ` (${siteUrl.replace(/\/$/, "")}/admin/review)` : ""}`,
    ...(n(lists.closed) ? [`- closed without your answer: ${n(lists.closed)} (${CLOSED_WHY})`] : []),
    ``,
    `Every site is listed below and in the attached CSV.`,
    ...section("Added", lists.added, (r) => `- ${r.url} (${r.how})`),
    ...section("Removed", lists.removed, (r) => `- ${r.url}`),
    ...section("Dropped", lists.dropped, (r) => `- ${r.url} (${DROP_WORDS[r.reason ?? ""] ?? r.reason ?? ""})`),
    ...section("Still waiting for your review", lists.waiting, (r) => `- ${r.url}${r.reason ? ` (unsure: ${r.reason.replace(/,/g, ", ")})` : ""}`),
    ...(n(lists.closed) ? section("Closed without your answer", lists.closed, (r) => `- ${r.url}`) : []),
  ].join("\n");
  return {
    subject: `Discovery's trial week is over: switched off (${n(lists.added)} added, ${n(lists.dropped)} dropped)`,
    text,
    attachments: [{ filename: `discovery-${week.id}.csv`, type: "text/csv; charset=utf-8", disposition: "attachment", content: weekCsv(lists) }],
  };
}

/**
 * Sends the week's email once its report time has come. Returns what it did:
 * { due: false } before then, { sent: false, already: true } once sent, { sent: true, counts } when it went out.
 * @param {{ db: any, email: null | { send(m: any): Promise<void> }, to: string | null, siteUrl?: string }} ctx
 * @param {{ now?: Date, week?: import("../../lib/discovery/trial-week.mjs").DiscoveryWeek }} [o]
 */
export async function checkWeekEnd(ctx, { now = new Date(), week = DISCOVERY_WEEK } = {}) {
  if (now < weekReportAt(week)) return { due: false };
  await ctx.db.execute(WEEK_REPORT_TABLE);
  const done = (await ctx.db.execute({ sql: "SELECT sent_at FROM discovery_week_reports WHERE week = ?", args: [week.id] })).rows[0];
  if (done) return { due: true, sent: false, already: true };
  if (!ctx.email || !ctx.to) return { due: true, sent: false, error: "no email sender or OWNER_EMAIL" };
  await ensureReviewSchema(ctx.db);
  const lists = weekLists(await decisionsIn(ctx.db, { since: week.start, until: weekReportAt(week).toISOString() }));
  const mail = weekEmail(lists, { week, siteUrl: ctx.siteUrl ?? "" });
  await ctx.email.send({ to: ctx.to, ...mail });
  const counts = { added: lists.added.length, removed: lists.removed.length, dropped: lists.dropped.length, waiting: lists.waiting.length };
  await ctx.db.execute({ sql: "INSERT INTO discovery_week_reports (week, sent_at, counts) VALUES (?, ?, ?) ON CONFLICT (week) DO NOTHING", args: [week.id, now.toISOString(), JSON.stringify(counts)] });
  return { due: true, sent: true, counts };
}
