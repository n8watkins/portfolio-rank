// Sites added through "Add your portfolio" (/add, docs/TOOLS.md) in the
// nightly run: measured like a listed site, with no AI, then put in front of
// the owner (owner, 2026-12-13: measured by the nightly free capture and the
// daily Lighthouse refresh; joins the face-offs once he OKs it on
// /admin/review).
//
//   1. addedQueue: the added sites the capture takes tonight (pipeline/capture.mjs
//      main), oldest first, ADDED_PER_NIGHT at most: pending in the discovery
//      seen-set with source "tools", not on the list, not removed by their
//      owner, not captured yet, and not waiting out a failed capture's retry.
//   2. The capture itself is the listed sites' (captureSite): pictures, page
//      text, facts, the first five seconds and the design reading.
//   3. markAdded: each row it wrote is marked added_at and kept delisted, so
//      the roster sync never counts it as a site leaving the list, no job that
//      works on the list touches it, and the purge keeps it (only our own
//      removals are purged, pipeline/roster.mjs purgeDelisted).
//   4. queueAddedReviews: a captured one gets one review row (batch "added",
//      proposed "relist", never pre-ticked, no grader verdicts, so no rule
//      applies it). Confirm lists it the way every relist is listed
//      (pipeline/review-additions.mjs: data/additions.json, then the roster
//      sync), and from there its code score seeds its tier and people's votes
//      move it. Reject leaves it unlisted; its page says so.
//
// The daily Lighthouse refresh takes added rows too (scripts/lib/prewarm.mjs
// prewarmQueue, ADDED_SQL).
import { REVIEW_COLUMNS, REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { ownerMarks } from "../lib/ownership/same-site.mjs";

/** At most this many added sites are captured a night, so a burst of adds never crowds out the list's own work. */
export const ADDED_PER_NIGHT = 100;
/** The review batch and group of an added site's row (components/admin/StatusReviewQueue.tsx labels it). */
export const ADDED_BATCH = "added";
export const ADDED_GROUP = "added";
/** What the review row says. */
export const ADDED_REASON = "Added through Add your portfolio and measured by the nightly capture. Confirm to list it and put it in the face-offs; reject if it is not a portfolio.";

/** SQL: a portfolios row (alias `p`) that is an added site, not on the list. */
export const ADDED_SQL = (p = "portfolios") => `(${p}.added_at IS NOT NULL AND ${p}.delisted_at IS NOT NULL)`;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/**
 * Tonight's added sites to capture: [{ url, name, added: true }].
 * @param {any} db
 * @param {{ listed: Set<string>, now?: Date, limit?: number }} o `listed`: the addresses on data/feed.json
 */
export async function addedQueue(db, { listed, now = new Date(), limit = ADDED_PER_NIGHT }) {
  let rows;
  try {
    rows = (
      await db.execute({
        sql: `SELECT d.url FROM discovery_sites d
              LEFT JOIN portfolios p ON p.url = d.url
              WHERE d.status = 'pending' AND d.source = 'tools' AND d.url IS NOT NULL
                AND (p.url IS NULL OR (p.status != 'live' AND p.retry_at IS NOT NULL AND p.retry_at <= ?))
              ORDER BY d.first_seen, d.url`,
        args: [now.toISOString()],
      })
    ).rows;
  } catch (e) {
    // A database that never had the seen-set has no added sites.
    if (/no such table/i.test(String(e?.message ?? e))) return [];
    throw e;
  }
  const marks = await ownerMarks(db, { fresh: true });
  return rows
    .map((r) => String(r.url))
    .filter((url) => !listed.has(url) && !marks.isRemoved(url) && !marks.isHeld(url))
    .slice(0, limit)
    .map((url) => ({ url, name: hostOf(url), added: true }));
}

/**
 * Marks the rows the capture wrote for added sites: added_at (kept from the first time) and delisted_at, so the
 * roster sync and the list's jobs leave them alone. A site on the list is never marked.
 * @param {any} db
 * @param {string[]} urls
 * @param {{ listed: Set<string>, now?: Date }} o
 */
export async function markAdded(db, urls, { listed, now = new Date() }) {
  const at = now.toISOString();
  const mine = urls.filter((u) => !listed.has(u));
  for (let i = 0; i < mine.length; i += 100) {
    const part = mine.slice(i, i + 100);
    await db.execute({
      sql: `UPDATE portfolios SET added_at = COALESCE(added_at, ?), delisted_at = COALESCE(delisted_at, ?)
            WHERE url IN (${part.map(() => "?").join(",")})`,
      args: [at, at, ...part],
    });
  }
  return mine.length;
}

/**
 * One review row for each captured added site that has none yet. Returns how many were written.
 * @param {any} db
 * @param {{ now?: Date }} [o]
 */
export async function queueAddedReviews(db, { now = new Date() } = {}) {
  for (const sql of REVIEW_TABLES) await db.execute(sql);
  for (const [table, col] of REVIEW_COLUMNS) {
    try {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col}`);
    } catch (e) {
      if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
    }
  }
  const r = await db.execute({
    sql: `INSERT OR IGNORE INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, shot_key, verdicts, signals, created_at)
          SELECT ?, p.url, ?, 'delisted', 'relist', 0, ?, p.shot_key, '{}', NULL, ?
          FROM portfolios p
          WHERE ${ADDED_SQL("p")} AND p.status = 'live' AND p.shot_key IS NOT NULL`,
    args: [ADDED_BATCH, ADDED_GROUP, ADDED_REASON, now.toISOString()],
  });
  return r.rowsAffected;
}

/**
 * Where an added site stands with the owner, for its profile: "waiting" (its row is pending), "approved"
 * (confirmed: it is listed with the next daily list update), "declined" (rejected), or null (no row yet).
 * @param {any} db
 * @param {string} url
 */
export async function addedReview(db, url) {
  try {
    const row = (
      await db.execute({
        sql: "SELECT status FROM status_reviews WHERE batch = ? AND url = ? ORDER BY id DESC LIMIT 1",
        args: [ADDED_BATCH, url],
      })
    ).rows[0];
    if (!row) return null;
    const s = String(row.status);
    return s === "pending" ? "waiting" : s === "confirmed" || s === "auto_applied" ? "approved" : s === "rejected" ? "declined" : null;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}
