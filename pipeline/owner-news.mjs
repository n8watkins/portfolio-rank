// What people did on the site, told to the owner by email (worker/owner-news.ts,
// the hourly Cron Trigger). Two emails:
//
//   claims  at the next hourly run after somebody claims a site: they proved it
//           is theirs, or their claim waits for the owner's review. One claim is
//           told once, however often it is proven again or reviewed later.
//   daily   one email at DAILY_HOUR Pacific about the day before (midnight to
//           midnight, Pacific), only when something happened: sites added
//           through /add, votes and how many people cast them, claims started
//           and not proven, newsletter sign-ups, problem reports, removal
//           requests. Claims, and removals the owner already had an alert about
//           (lib/games/claims.mjs removalConditions), are counted in it but are
//           no reason to send it.
//
// Nothing is lost and nothing is told twice: owner_news keeps a mark, how far
// each email has covered. It moves only after the email went out (or when there
// was nothing to say), so a failed send is tried again (hourly at first, then
// every four hours), and a daily one that fails all day is part of the next
// day's email. Two runs that overlap, or
// one the cron starts twice, cannot both send: the first takes the turn
// (tried_at) and the other leaves it. The one gap: if the database cannot be
// written right after an email went out, that email comes once more.
//
// Who counts as people is what the site already decides, not a rule of its own:
//   - votes and adds: the measurement events' `traffic` (lib/events/core.mjs
//     trafficOf). "human" is told; "bot" and "internal" (the admin's account
//     and the site's own checks) are not. With EVENTS_ENABLED=false there are
//     no events, so neither is told;
//   - claims, removals, reports and sign-ups carry no such mark: the admin's
//     own (ADMIN_GITHUB_ID, OWNER_EMAIL) are left out by account or keyed hash.
//     All four need a sign-in or pass Turnstile first.
// What the owner does signed out looks like any visitor's, except a vote he
// later folds into his account by signing in.
import { createHmac } from "node:crypto";
import { OWNER_NEWS_TABLES, applyTables } from "../lib/pipeline-schema.mjs";
import { buildEvent } from "../lib/events/core.mjs";
import { AGAIN_SUFFIX, REMOVAL_ALERT, hostOf } from "../lib/games/claims.mjs";
import { reasonLabel } from "../lib/problem-reports/store.mjs";
import { normalizeEmail } from "../lib/signin/store.mjs";
import { QUOTA_TZ, pacificParts, quotaDay } from "./quota-day.mjs";

/** The Pacific hour from which the daily email goes out. */
export const DAILY_HOUR = 8;
/** Items listed under one heading; the counts are always whole. */
const LIST_MAX = 20;
const HOUR = 3600000;
/** An attempt holds the turn this long: more than any run takes, less than the hour to the next one. */
const TURN_MS = HOUR / 2;
/**
 * After this many failures the next try waits for the fourth hour instead of the
 * next: a failed send counts against the day's cap on owner alerts
 * (lib/email/gate.mjs), and the night's alerts need room in it too.
 */
const HOURLY_TRIES = 3;
const SLOW_TURN_MS = 3.5 * HOUR;

const iso = (d) => new Date(d).toISOString();
/** SQLite's datetime('now') form, which votes.created_at has. */
const sqlTime = (d) => iso(d).replace("T", " ").slice(0, 19);
const rowsOf = async (db, sql, args = []) => (await db.execute({ sql, args })).rows;

/** Text from the database on one line, cut short: nothing a visitor typed can add a line to an email. */
const flat = (v, max = 300) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dayText = (at) => new Intl.DateTimeFormat("en-US", { timeZone: QUOTA_TZ, weekday: "short", month: "short", day: "numeric" }).format(new Date(at));
const timeText = (at) => `${new Intl.DateTimeFormat("en-US", { timeZone: QUOTA_TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at))} Pacific`;
const listed = (items, line) => [...items.slice(0, LIST_MAX).map((x) => `- ${line(x)}`), ...(items.length > LIST_MAX ? [`- and ${items.length - LIST_MAX} more`] : [])];

// ---------------------------------------------------------------------------
// The mark

/** How far `key` has covered; the first run starts from `first()`. */
async function markOf(db, key, first) {
  const read = () => rowsOf(db, "SELECT mark FROM owner_news WHERE key = ?", [key]);
  const [row] = await read();
  if (row) return String(row.mark);
  await db.execute({ sql: "INSERT OR IGNORE INTO owner_news (key, mark) VALUES (?, ?)", args: [key, String(await first())] });
  return String((await read())[0].mark);
}

const cover = (db, key, from, to) => db.execute({ sql: "UPDATE owner_news SET mark = ?, tried_at = NULL, tries = 0 WHERE key = ? AND mark = ?", args: [String(to), key, String(from)] });

/**
 * Sends one email for what `key` covers between two marks, and moves the mark
 * once it went out. "sent", "unsent" (tried again) or "busy" (another run has
 * it, or it failed too recently to try again).
 */
async function sendOnce(db, { key, from, upTo, message, now, email, to, log }) {
  if (!email || !to) {
    log(`${key}: email off, no provider set up`);
    return "unsent";
  }
  const turn = await db.execute({
    sql: `UPDATE owner_news SET tried_at = ?, tries = tries + 1
          WHERE key = ? AND mark = ? AND (tried_at IS NULL OR tried_at <= CASE WHEN tries < ? THEN ? ELSE ? END)`,
    args: [iso(now), key, String(from), HOURLY_TRIES, iso(now.getTime() - TURN_MS), iso(now.getTime() - SLOW_TURN_MS)],
  });
  if (!turn.rowsAffected) return "busy";
  try {
    await email.send({ to, ...message });
  } catch (e) {
    // Refused by the email gate's caps or failed at the provider.
    log(`${key}: not emailed (${String(e?.message ?? e).slice(0, 120)})`);
    return "unsent";
  }
  await cover(db, key, from, upTo);
  return "sent";
}

// ---------------------------------------------------------------------------
// Claims

const CLAIM_ID = (l) => `(CASE WHEN json_valid(${l}.detail) THEN json_extract(${l}.detail, '$.claim') END)`;
const CLAIMED = "('claim_verified', 'claim_review')";

/**
 * Claims people made, oldest first: each at the first time it was proven or
 * sent to review. The owner's own claims and his reviews of others' are left
 * out. `where` narrows the claim_log rows (`l`).
 */
async function claimsMade(db, { where, args, admin }) {
  const rows = await rowsOf(
    db,
    `SELECT l.id AS log_id, l.at, c.id, c.url, c.owner, c.login, c.status, c.method
     FROM claim_log l JOIN claims c ON c.id = ${CLAIM_ID("l")}
     WHERE ${where} AND l.action IN ${CLAIMED} AND l.actor NOT LIKE 'admin:%' AND c.owner IS NOT ?
       AND NOT EXISTS (SELECT 1 FROM claim_log e WHERE e.url = l.url AND e.id < l.id AND e.action IN ${CLAIMED} AND ${CLAIM_ID("e")} = c.id)
     ORDER BY l.id`,
    [...args, admin]
  );
  return rows.map((r) => ({
    logId: Number(r.log_id),
    at: String(r.at),
    id: Number(r.id),
    url: flat(r.url, 2048),
    owner: String(r.owner),
    login: flat(r.login, 80),
    status: String(r.status),
    method: String(r.method ?? ""),
  }));
}

/** What each proof is, in words (lib/events/core.mjs CLAIM_METHODS). */
const PROOF = {
  meta: "a meta tag on the page",
  file: "a file on the site",
  github_pages: "it is their account's own GitHub Pages address",
  github_link: "a link from the page to their GitHub profile (a weak proof: it does not let them remove the site)",
  manual: "your own review",
};

function claimText(c, siteUrl) {
  const waits = c.status === "review";
  return [
    `@${c.login} claimed ${c.url}`,
    `Their GitHub: https://github.com/${encodeURIComponent(c.login)}`,
    `The site's profile: ${siteUrl}/p/${encodeURIComponent(c.url)}`,
    `When: ${timeText(c.at)}`,
    ...(waits
      ? [
          "It waits for your yes or no: they asked for a review, their GitHub account is new, or they have several sites already.",
          `What they wrote: ${siteUrl}/api/admin/claims (signed in as the admin)`,
          `To answer: POST /api/admin/claims {"id": ${c.id}, "decision": "verified"}, or "rejected"`,
        ]
      : c.status === "verified"
        ? [`Proof: ${PROOF[c.method] ?? c.method}`, "Nothing is needed from you."]
        : [`The claim is ${flat(c.status, 40)} now.`]),
  ].join("\n");
}

/** The email about new claims. */
export function claimMessage(claims, { siteUrl }) {
  const people = new Set(claims.map((c) => c.owner)).size;
  const waiting = claims.filter((c) => c.status === "review").length;
  const what =
    claims.length === 1
      ? `@${claims[0].login} claimed ${hostOf(claims[0].url)} on PortfolioRank`
      : people === claims.length
        ? `${people} people claimed their sites on PortfolioRank`
        : `${plural(people, "person", "people")} claimed ${claims.length} sites on PortfolioRank`;
  const wait = !waiting ? "" : claims.length === 1 ? ": it waits for you" : `: ${waiting} waiting for you`;
  const shown = claims.slice(0, LIST_MAX).map((c) => claimText(c, siteUrl));
  if (claims.length > LIST_MAX) shown.push(`And ${claims.length - LIST_MAX} more.`);
  return { subject: `${what}${wait}`, text: shown.join("\n\n") };
}

/**
 * Tells the owner about claims made since the last time. The first run starts
 * from yesterday, so claims from before it are not told.
 * @param {any} db
 * @param {NewsOptions} o
 */
export async function sendClaimNews(db, { now, email, to, siteUrl, admin, log }) {
  const from = Number(await markOf(db, "claims", async () => (await rowsOf(db, "SELECT COALESCE(MAX(id), 0) AS n FROM claim_log WHERE at < ?", [iso(yesterday(now))]))[0].n));
  const upTo = Number((await rowsOf(db, "SELECT COALESCE(MAX(id), 0) AS n FROM claim_log"))[0].n);
  if (upTo <= from) return { state: "quiet", claims: 0 };
  const claims = await claimsMade(db, { where: "l.id > ? AND l.id <= ?", args: [from, upTo], admin });
  if (!claims.length) {
    await cover(db, "claims", from, upTo);
    return { state: "quiet", claims: 0 };
  }
  return { state: await sendOnce(db, { key: "claims", from, upTo, message: claimMessage(claims, { siteUrl }), now, email, to, log }), claims: claims.length };
}

// ---------------------------------------------------------------------------
// The day

/** The midnight (Pacific) that started the day before `now`'s. */
const yesterday = (now) => quotaDay(new Date(quotaDay(now).start.getTime() - 1)).start;

/** The keyed hashes the site's routes keep instead of who a visitor is (lib/grader/server.ts keyed, lib/newsletter/server.ts keyed). */
const hashOf = (text, secret) => createHmac("sha256", String(secret)).update(text).digest("base64url").slice(0, 22);
const reporterHash = (voter, secret) => hashOf(`grader-report-visitor\n${voter}`, secret);
const signUpKey = (address, secret) => `nl:ad:${hashOf(`newsletter-addr\n${address}`, secret)}`;

/**
 * Votes people cast in the window and still stand: the event says whether a
 * person cast it, the vote's row says whose it is now. A vote undone has no row
 * any more, and practice votes folded into an account at sign-in are that
 * account's, so one person counts once.
 */
async function votesIn(db, { from, to, admin, secret }) {
  const cast = new Set((await rowsOf(db, "SELECT id FROM events WHERE name = 'battle_completed' AND at >= ? AND at < ? AND traffic = 'human'", [from, to])).map((r) => String(r.id)));
  if (!cast.size) return { votes: 0, people: 0, signedIn: 0, signedOut: 0 };
  // An hour early: the row is written a moment before its event.
  const rows = await rowsOf(db, "SELECT id, rater_type, rater_id FROM votes WHERE created_at >= ?", [sqlTime(Date.parse(from) - HOUR)]);
  const mine = rows.filter((r) => r.rater_id !== admin && cast.has(buildEvent({ name: "battle_completed", key: ["vote", Number(r.id)], stage: "official" }, { secret }).id));
  const signedIn = mine.filter((r) => r.rater_type === "human").length;
  return { votes: mine.length, people: new Set(mine.map((r) => String(r.rater_id))).size, signedIn, signedOut: mine.length - signedIn };
}

/** Sites people put through /add in the window: `sites` as they stand now, and how many addresses were not taken as a new site. */
async function addsIn(db, { from, to, secret }) {
  const hashes = new Set(
    (await rowsOf(db, "SELECT site FROM events WHERE name = 'grade_completed' AND stage = 'add' AND at >= ? AND at < ? AND traffic = 'human'", [from, to])).map((r) => String(r.site))
  );
  if (!hashes.size) return { sites: [], notNew: 0 };
  // An hour early: the site is written before the checks' event.
  const rows = await rowsOf(db, "SELECT url, status, reason FROM discovery_sites WHERE source = 'tools' AND first_seen >= ? ORDER BY first_seen", [iso(Date.parse(from) - HOUR)]);
  const sites = [];
  for (const r of rows) {
    const { site } = buildEvent({ name: "grade_completed", key: ["add"], stage: "add", site: String(r.url) }, { secret });
    if (hashes.delete(String(site))) sites.push({ url: flat(r.url, 2048), dropped: r.status === "dropped" ? flat(r.reason, 60) : null });
  }
  return { sites, notNew: hashes.size };
}

/**
 * What people did between two times, the owner's own actions, bots and the
 * site's checks left out (the top of this file).
 * @param {any} db
 * @param {{ from: string, to: string, admin: string | null, ownerEmail: string | null, secret: string }} o
 */
export async function peopleNews(db, { from, to, admin, ownerEmail, secret }) {
  const at = "l.at >= ? AND l.at < ?";
  const [mark] = await rowsOf(db, "SELECT mark FROM owner_news WHERE key = 'claims'");
  const claims = await claimsMade(db, { where: at, args: [from, to], admin });
  const started = await rowsOf(
    db,
    `SELECT DISTINCT c.id, c.url, c.login FROM claim_log l JOIN claims c ON c.url = l.url AND c.owner = l.actor
     WHERE ${at} AND l.action = 'claim_started' AND c.status = 'pending' AND c.owner IS NOT ? ORDER BY c.id`,
    [from, to, admin]
  );
  const removals = await rowsOf(
    db,
    `SELECT l.url, l.at, (SELECT MAX(a.last_sent_day) FROM owner_alerts a WHERE a.key IN (? || l.url, ? || l.url || ?)) AS told_day
     FROM claim_log l WHERE ${at} AND l.action = 'remove_requested' AND l.actor IS NOT ? ORDER BY l.id`,
    [REMOVAL_ALERT, REMOVAL_ALERT, AGAIN_SUFFIX, from, to, admin]
  );
  const reports = await rowsOf(db, "SELECT url, reason FROM problem_reports WHERE status = 'open' AND created_at >= ? AND created_at < ? AND reporter IS NOT ? ORDER BY id", [
    from,
    to,
    admin ? reporterHash(admin, secret) : null,
  ]);
  // Kit keeps the list. What the site has is one counter per address that asked (app/api/newsletter/subscribe),
  // pruned after a day (lib/polls/store.mjs prunePolls), so only the last day of a longer window is counted.
  const own = normalizeEmail(ownerEmail);
  const signUps = (await rowsOf(db, "SELECT k FROM rate_limits WHERE k >= 'nl:ad:' AND k < 'nl:ad;' AND window_start >= ? AND window_start < ?", [Date.parse(from), Date.parse(to)])).filter(
    (r) => !own || r.k !== signUpKey(own, secret)
  ).length;
  return {
    ...(await votesIn(db, { from, to, admin, secret })),
    adds: await addsIn(db, { from, to, secret }),
    claims: claims.length,
    // Told already: the claims email has covered them.
    claimsTold: claims.every((c) => c.logId <= Number(mark?.mark ?? 0)),
    started: started.map((r) => ({ url: flat(r.url, 2048), login: flat(r.login, 80) })),
    signUps,
    reports: reports.map((r) => ({ url: flat(r.url, 2048), reason: flat(reasonLabel(r.reason), 80) })),
    removals: removals.map((r) => ({ url: flat(r.url, 2048), told: r.told_day != null && String(r.told_day) >= quotaDay(new Date(String(r.at))).day })),
  };
}

/** Whether a day is worth an email: something happened that the owner has not been told about. */
export const worthTelling = (n) => Boolean(n.votes || n.adds.sites.length || n.adds.notNew || n.started.length || n.signUps || n.reports.length || n.removals.some((r) => !r.told));

/** The daily email for the window. */
export function dailyMessage(n, { from, to, siteUrl }) {
  const last = new Date(Date.parse(to) - 1);
  const oneDay = quotaDay(new Date(from)).day === quotaDay(last).day;
  const when = oneDay ? `on ${dayText(from)}` : `from ${dayText(from)} to ${dayText(last)}`;
  const parts = [];
  const blocks = [];
  /** One heading, its number first, with what belongs under it. */
  const tell = (count, headline, ...lines) => {
    parts.push(count);
    blocks.push([headline, ...lines].join("\n"));
  };
  const { sites, notNew } = n.adds;
  const waiting = sites.filter((s) => s.dropped === null).length;
  if (sites.length || notNew) {
    const count = sites.length ? `${plural(sites.length, "portfolio")} added` : `${plural(notNew, "site")} checked on /add`;
    tell(
      count,
      count,
      ...listed(sites, (s) => `${s.url}${s.dropped === null ? "" : ` (already set aside by our checks: ${s.dropped})`}\n  Profile: ${siteUrl}/p/${encodeURIComponent(s.url)}`),
      ...(notNew ? [`${notNew}${sites.length ? " more" : ""} ${notNew === 1 ? "site" : "sites"} went through the /add page and ${notNew === 1 ? "was" : "were"} not added as new (on its way to the list already, or ruled out before).`] : []),
      ...(waiting ? [`${waiting === 1 ? "It waits" : "They wait"} for your yes or no here once the night has taken the pictures: ${siteUrl}/admin/review`] : [])
    );
  }
  if (n.votes) {
    const count = plural(n.votes, "vote");
    tell(
      count,
      `${count} by ${plural(n.people, "person", "people")}`,
      ...(n.signedIn ? [`- ${n.signedIn} signed in (these count for the ranking)`] : []),
      ...(n.signedOut ? [`- ${n.signedOut} signed out (practice, these do not count)`] : [])
    );
  }
  if (n.claims) tell(plural(n.claims, "claim"), `${plural(n.claims, "claim")} (${n.claimsTold ? "you already had an email about it" : "its own email is still on its way"})`);
  if (n.started.length) {
    const count = `${plural(n.started.length, "claim")} started`;
    tell(count, `${count}, not proven yet`, ...listed(n.started, (c) => `@${c.login} (https://github.com/${encodeURIComponent(c.login)}): ${c.url}`));
  }
  if (n.signUps) {
    const count = plural(n.signUps, "newsletter sign-up");
    tell(count, `${count} (each still has to confirm by email)`, `The list: ${siteUrl}/admin/blog/newsletter`);
  }
  if (n.reports.length) {
    const count = plural(n.reports.length, "problem report");
    tell(count, count, ...listed(n.reports, (r) => `${r.reason}: ${r.url}`), `Read and answer them: ${siteUrl}/admin/review`);
  }
  if (n.removals.length) {
    const count = plural(n.removals.length, "removal request");
    tell(count, count, ...listed(n.removals, (r) => `${r.url}${r.told ? " (you already had an email about it)" : " (it was cancelled, or its own email is still on its way)"}`));
  }
  return {
    subject: `PortfolioRank ${when}: ${parts.join(", ")}`,
    text: [`What people did on PortfolioRank ${when} (Pacific time).`, ...blocks, "Your own account, bots and the site's own checks are left out. A day when nothing happens sends no email."].join("\n\n"),
  };
}

/**
 * Tells the owner about the days that ended since the last time, from
 * DAILY_HOUR on. The first run starts from yesterday.
 * @param {any} db
 * @param {NewsOptions} o
 */
export async function sendDailyNews(db, { now, email, to, siteUrl, admin, secret, log }) {
  const from = await markOf(db, "daily", () => iso(yesterday(now)));
  const upTo = iso(quotaDay(now).start);
  if (from >= upTo || pacificParts(now).hour < DAILY_HOUR) return { state: "not-due" };
  const news = await peopleNews(db, { from, to: upTo, admin, ownerEmail: to, secret });
  if (!worthTelling(news)) {
    await cover(db, "daily", from, upTo);
    return { state: "quiet" };
  }
  return { state: await sendOnce(db, { key: "daily", from, upTo, message: dailyMessage(news, { from, to: upTo, siteUrl }), now, email, to, log }) };
}

/**
 * @typedef {{ now: Date, email: null | { send(m: { to: string, subject: string, text: string }): Promise<void> }, to: string | null,
 *   siteUrl: string, admin: string | null, secret: string, log: (line: string) => void }} NewsOptions
 *   admin: the owner's account id (lib/session-revocation.mjs adminRaterId); secret: AUTH_SECRET, which the hashes are keyed with
 */

export const ensureOwnerNewsSchema = (db) => applyTables(db, OWNER_NEWS_TABLES);
