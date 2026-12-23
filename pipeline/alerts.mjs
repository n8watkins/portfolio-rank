// Owner alerts that repeat until resolved (owner decision 2026-11-10).
//
// Each condition has a stable key. While it holds, the owner gets one email
// per quota day (Pacific) about it, every day, until it clears; never more
// than one per condition per day, and never once-and-forget. The state is
// the owner_alerts table, which the admin quota API also shows.
//
// Conditions, checked after every end-of-day run (worker/night.ts):
//   quota-before-night       the day's 3.5 quota was used up (down to the
//                            reserve) before the end-of-day run started
//   circuit-breaker:<stage>  a stage stopped after failures in a row
//   parked                   items failed 3 nights in a row and are parked
//   traction:human-votes     human face-off votes that day passed a level
//                            ("PortfolioRank is doing well")
//   dispatch-token:missing   the night couldn't start the free checks on
//                            GitHub Actions: GITHUB_DISPATCH_TOKEN is not set
//   dispatch-token:expiring  that token expires within 14 days, or has
//                            (dispatchTokenConditions)
//   capture-problems         open capture problems per group, with the admin
//                            page's link (lib/capture-problems.mjs): open
//                            while a count is above zero; a weekly summary,
//                            emailed at most once in 7 days and only when a
//                            count rose since the last email (a quiet
//                            condition the other nights, below)
// Levels: ALERT_TRACTION (JSON, {"humanVotes": 300}). (The old visitor
// grader's "traction:people-grades" is retired with it, owner 2026-12-13.)
//
// Email: one interface, { send({ to, subject, text }) }, which throws when
// the email was not sent. It is Cloudflare Email Service behind the shared
// email gate with its hard caps (lib/email/gate.mjs, kind "owner-alert"),
// to OWNER_EMAIL, the owner's verified address (sends there are free). With
// no send_email binding, EMAIL_FROM or OWNER_EMAIL the sender is null:
// alerts are recorded and logged but not delivered, and a day's alert is
// only marked sent once the email went out.
//
// A condition may be `quiet`: it is recorded and stays open (the admin sees
// it), but no email goes out for it that run. Every email sent stores its
// title (owner_alerts.sent_title), so a condition can compare what holds now
// with what the owner was last told. `repeats: false` changes the email's
// last line, for a condition that is not emailed every day it holds.
//
// `everyDays: n` is for a condition that must not repeat itself: the same
// title is emailed again only n days later, from noon Pacific, so something
// found late in the evening does not arrive a second time after midnight. A
// new title (another failed run, a higher level) goes out the next day at once.
//
// The health check runs on GitHub, where there is no email: it records its
// alerts (keys "health-...", ./health.mjs) and the Worker's hourly tick emails
// them (emailStandingAlerts, worker/job-watch.ts).
import { ALERT_COLUMNS, ALERT_TABLES, applyTables } from "../lib/pipeline-schema.mjs";
import { pacificParts, quotaDay } from "./quota-day.mjs";
import { createEmailGate, emailCaps, emailTransport } from "../lib/email/gate.mjs";

export const DEFAULT_TRACTION = { humanVotes: 300 };

export function tractionLevels(raw = globalThis.process?.env?.ALERT_TRACTION) {
  try {
    return { ...DEFAULT_TRACTION, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return DEFAULT_TRACTION;
  }
}

/**
 * The line at the foot of every owner alert, so it is plain which system
 * sent it: site alerts go through Cloudflare Email Service, the newsletter
 * through Kit.
 * @param {string | null | undefined} from EMAIL_FROM
 */
export function alertFooter(from) {
  return `Site alert from PortfolioRank, sent through Cloudflare Email Service from ${from || "EMAIL_FROM"}. Newsletters go through Kit.`;
}

/**
 * The owner-alert sender: the shared email gate over the Worker's send_email
 * binding, or null while the binding, EMAIL_FROM or OWNER_EMAIL is missing.
 * `send` throws when the gate refused or the provider failed, so the alert
 * stays unsent for the day. Every email ends with alertFooter.
 * @param {any} env
 * @param {{ db?: { execute: Function, transaction: Function } }} [options]
 * @returns {null | { send(m: { to: string, subject: string, text: string, attachments?: import("../lib/email/gate.mjs").EmailAttachment[] }): Promise<void> }}
 */
export function emailSender(env, { db } = {}) {
  if (!db || !env?.OWNER_EMAIL) return null;
  const transport = emailTransport(env, { db });
  if (!transport) return null;
  const gate = createEmailGate({ db, transport, caps: emailCaps(env.EMAIL_CAPS), secret: env.AUTH_SECRET ?? globalThis.process?.env?.AUTH_SECRET });
  const footer = alertFooter(env.EMAIL_FROM);
  return {
    async send({ to, subject, text, attachments }) {
      const r = await gate.send({ kind: "owner-alert", to, subject, text: `${text}\n\n--\n${footer}\n`, attachments });
      if (!r.sent) throw new Error(`owner alert email not sent (${r.reason})`);
    },
  };
}

export async function ensureAlertSchema(db) {
  await applyTables(db, ALERT_TABLES, ALERT_COLUMNS);
}

/** The conditions an end-of-day run's summary (pipeline/night.mjs finishNight) shows. */
export function nightConditions(summary, plan) {
  const out = [];
  const reserve = plan.reserve;
  if (summary.estimate && summary.estimate.quotaLeft <= reserve) {
    out.push({
      key: "quota-before-night",
      kind: "problem",
      title: "Gemini 3.5's quota was used up before the end-of-day run",
      detail: `On ${summary.night} only ${summary.estimate.quotaLeft} request(s) were left at the start of the run (reserve ${reserve}); background work waited. People may be using more than the free quota allows.`,
    });
  }
  for (const s of summary.stages ?? []) {
    if (/^circuit breaker/.test(s.result ?? "")) {
      out.push({ key: `circuit-breaker:${s.key}`, kind: "problem", title: `${s.label} stopped by the circuit breaker`, detail: `On ${summary.night}: ${s.result}` });
    }
  }
  if (summary.parked?.length) {
    out.push({
      key: "parked",
      kind: "problem",
      title: `${summary.parked.length} item(s) parked after failing 3 nights in a row`,
      detail: summary.parked.map((p) => `${p.job}: ${p.item} (${p.reason})`).join("\n"),
    });
  }
  return out;
}

/**
 * address-rule-brake: the address rule's brake held removals for the owner
 * (lib/reviews/door.mjs addressBrake), read from the review queue itself, so
 * the alert stands and repeats daily while any row it held still waits
 * (signals.door.brake on a pending row), and clears once he has decided them all.
 */
export async function addressBrakeConditions(db) {
  let n;
  try {
    n = Number(
      (await db.execute("SELECT COUNT(*) AS n FROM status_reviews WHERE status = 'pending' AND COALESCE(json_valid(signals) AND json_extract(signals, '$.door.brake') = 1, 0)")).rows[0]?.n ?? 0
    );
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return [];
    throw e;
  }
  if (!n) return [];
  return [
    {
      key: "address-rule-brake",
      kind: "problem",
      title: `${n} site(s) the address rule would take off wait for you`,
      detail: `The address rule found more listed sites whose address is never a portfolio page than its limits allow without you (5 a night, 10 a week). So many usually means the host list or the list sync changed, not the sites, so none was taken off: ${n} row(s) wait on the review page. This alert stands until you have decided them.`,
    },
  ];
}

/** Days before GITHUB_DISPATCH_TOKEN expires that the owner is warned, every day until it is replaced. */
export const DISPATCH_TOKEN_WARN_DAYS = 14;
const DAY_MS = 86400000;

/**
 * The night's GitHub dispatch (worker/night.ts "start the free checks"):
 * a missing GITHUB_DISPATCH_TOKEN, or one that expires within
 * DISPATCH_TOKEN_WARN_DAYS (GitHub says when on every response), is a
 * problem alert, so the free checks never stop quietly.
 * @param {{ skipped?: string, tokenExpires?: string | null } | null | undefined} nightly the nightly dispatch's result
 * @param {{ now?: Date, warnDays?: number }} [options]
 */
export function dispatchTokenConditions(nightly, { now = new Date(), warnDays = DISPATCH_TOKEN_WARN_DAYS } = {}) {
  if (!nightly) return [];
  if (nightly.skipped) {
    return [
      {
        key: "dispatch-token:missing",
        kind: "problem",
        title: "The nightly checks were not started from Cloudflare: GITHUB_DISPATCH_TOKEN is not set",
        detail: `${nightly.skipped}. Add a fine-grained token for n8watkins/portfolio-rank with "Actions: Read and write" (DEPLOY.md, "Secrets").`,
      },
    ];
  }
  if (!nightly.tokenExpires) return [];
  const expires = Date.parse(nightly.tokenExpires);
  if (Number.isNaN(expires)) return [];
  const days = Math.floor((expires - now.getTime()) / DAY_MS);
  if (days >= warnDays) return [];
  // The day as the site counts days (Pacific, ./quota-day.mjs).
  const when = quotaDay(new Date(expires)).day;
  return [
    {
      key: "dispatch-token:expiring",
      kind: "problem",
      title: days < 0 ? `GITHUB_DISPATCH_TOKEN expired on ${when}` : `GITHUB_DISPATCH_TOKEN expires on ${when} (${days} day(s) left)`,
      detail:
        "Without it the nightly checks and grade captures stop starting from Cloudflare. " +
        'Make a new fine-grained token for n8watkins/portfolio-rank with "Actions: Read and write", store it with pass-env set portfolio-rank/GITHUB_DISPATCH_TOKEN, and send it to the Worker (DEPLOY.md, "Secrets").',
    },
  ];
}

/** Traction for the quota day that contains `now`: human votes. */
export async function tractionConditions(db, { now = new Date(), levels = tractionLevels() } = {}) {
  const { day, start, end } = quotaDay(now);
  const count = async (sql, args) => {
    try {
      return Number((await db.execute({ sql, args })).rows[0]?.n ?? 0);
    } catch {
      return 0; // a table that doesn't exist yet
    }
  };
  // votes.created_at is SQLite's "YYYY-MM-DD HH:MM:SS" in UTC.
  const sqlite = (d) => d.toISOString().replace("T", " ").slice(0, 19);
  const votes = await count("SELECT COUNT(*) AS n FROM votes WHERE rater_type = 'human' AND created_at >= ? AND created_at < ?", [sqlite(start), sqlite(end)]);
  const out = [];
  if (votes >= levels.humanVotes) {
    out.push({ key: "traction:human-votes", kind: "good", title: "PortfolioRank is doing well: human votes", detail: `${votes} human face-off vote(s) on ${day} (level ${levels.humanVotes}).` });
  }
  return out;
}

/** The nightly health check's alerts (./health.mjs), which only that check raises and clears. */
export const isHealthAlert = (key) => String(key).startsWith("health-");

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Whether an `everyDays` alert with this title was emailed too recently to repeat (`row`: its owner_alerts row). */
export function tooSoon(row, title, everyDays, now) {
  if (!everyDays || !row?.last_sent_day || row.sent_title !== title) return false;
  const days = daysBetween(String(row.last_sent_day), quotaDay(now).day);
  return days < everyDays || (days === everyDays && pacificParts(now).hour < 12);
}

/**
 * Emails one recorded alert unless it went out already today (or too recently,
 * `everyDays`), and marks it sent only once the email went out. `out` collects
 * its key under sent, unsent or quiet.
 */
async function sendDue(db, c, { now, email, to, log, out }) {
  const day = quotaDay(now).day;
  const row = (await db.execute({ sql: "SELECT last_sent_day, sent_title, first_seen FROM owner_alerts WHERE key = ?", args: [c.key] })).rows[0];
  if (row?.last_sent_day === day) return; // one email per condition per day
  if (tooSoon(row, c.title, c.everyDays, now)) {
    out.quiet.push(c.key);
    return;
  }
  if (!email || !to) {
    out.unsent.push(c.key);
    log(`owner alert (email off, no provider set up): ${c.title}`);
    return;
  }
  const since = quotaDay(new Date(String(row?.first_seen ?? now.toISOString()))).day;
  const repeats =
    c.repeats === false
      ? "This email comes at most once a week, and only when a count has gone up."
      : c.everyDays > 1
        ? `This email repeats every ${c.everyDays} days until it clears.`
        : "This email repeats once a day until it clears.";
  try {
    await email.send({
      to,
      subject: `${c.kind === "good" ? "" : "[PortfolioRank] "}${c.title}`,
      text: `${c.detail ?? ""}\n\nOngoing since ${since}. ${repeats}`,
    });
  } catch (e) {
    // Refused by the email gate's caps or failed at the provider: tried again on the next run.
    out.unsent.push(c.key);
    log(`owner alert not emailed: ${c.title} (${String(e?.message ?? e).slice(0, 120)})`);
    return;
  }
  await db.execute({ sql: "UPDATE owner_alerts SET last_sent_day = ?, sends = sends + 1, sent_title = ? WHERE key = ?", args: [day, c.title, c.key] });
  out.sent.push(c.key);
}

/**
 * Emails the open alerts in `scope` that another job recorded without being
 * able to send them. It raises and clears nothing.
 * @param {{ execute: Function }} db
 * @param {{ scope: (key: string) => boolean, everyDays?: number, now?: Date, email?: null | { send(m: { to: string, subject: string, text: string }): Promise<void> },
 *   to?: string | null, log?: (line: string) => void }} options
 */
export async function emailStandingAlerts(db, { scope, everyDays = 1, now = new Date(), email = null, to = null, log = () => {} }) {
  await ensureAlertSchema(db);
  const out = { sent: [], unsent: [], quiet: [] };
  const open = (await db.execute("SELECT key, kind, title, detail FROM owner_alerts WHERE cleared_at IS NULL ORDER BY key")).rows;
  for (const r of open) {
    if (!scope(String(r.key))) continue;
    const c = { key: String(r.key), kind: String(r.kind), title: String(r.title), detail: r.detail == null ? "" : String(r.detail), everyDays };
    await sendDue(db, c, { now, email, to, log, out });
  }
  return out;
}

/**
 * Records `conditions` (all that hold now among the keys `scope` covers),
 * sends each one that wasn't sent today (a `quiet` one only records), and
 * clears the ones in scope that no longer hold. Returns { sent, unsent,
 * quiet, active, cleared }.
 * @param {{ execute: Function }} db
 * @param {{ conditions: { key: string, kind: string, title: string, detail?: string, quiet?: boolean, repeats?: boolean, everyDays?: number }[], scope?: (key: string) => boolean, now?: Date,
 *   email?: null | { send(m: { to: string, subject: string, text: string }): Promise<void> }, to?: string | null, log?: (line: string) => void }} options
 */
export async function reconcileAlerts(db, { conditions, scope = () => true, now = new Date(), email = null, to = null, log = () => {} }) {
  await ensureAlertSchema(db);
  const at = now.toISOString();
  const holding = new Set(conditions.map((c) => c.key));
  const out = { sent: [], unsent: [], quiet: [], active: [...holding], cleared: [] };
  for (const c of conditions) {
    await db.execute({
      sql: `INSERT INTO owner_alerts (key, kind, title, detail, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, title = excluded.title, detail = excluded.detail, last_seen = excluded.last_seen,
              first_seen = CASE WHEN owner_alerts.cleared_at IS NULL THEN owner_alerts.first_seen ELSE excluded.first_seen END,
              cleared_at = NULL`,
      args: [c.key, c.kind, c.title, c.detail ?? "", at, at],
    });
    if (c.quiet) {
      out.quiet.push(c.key);
      continue;
    }
    await sendDue(db, c, { now, email, to, log, out });
  }
  const open = (await db.execute("SELECT key FROM owner_alerts WHERE cleared_at IS NULL")).rows.map((r) => String(r.key));
  for (const key of open) {
    if (holding.has(key) || !scope(key)) continue;
    await db.execute({ sql: "UPDATE owner_alerts SET cleared_at = ? WHERE key = ?", args: [at, key] });
    out.cleared.push(key);
  }
  return out;
}

/** Alerts that hold now, for the admin view. */
export async function activeAlerts(db) {
  const res = await db.execute("SELECT key, kind, title, detail, first_seen, last_seen, last_sent_day, sends FROM owner_alerts WHERE cleared_at IS NULL ORDER BY first_seen");
  return res.rows.map((r) => ({ ...r, sends: Number(r.sends) }));
}
