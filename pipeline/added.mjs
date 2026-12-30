// Sites added through "Add your portfolio" (/add, docs/TOOLS.md) in the
// nightly run: measured like a listed site, with no AI, then put in front of
// the owner (owner, 2026-12-13: measured by the nightly free capture and the
// daily Lighthouse refresh; joins the face-offs once he OKs it on
// /admin/review).
//
//   0. healAdded: an added site's row that is captured but not marked (written
//      before captures marked their own rows, say) is marked now, so it is
//      not counted as listed and reaches the owner's review.
//   1. addedQueue: the added sites the capture takes tonight (pipeline/capture.mjs
//      main), oldest first, ADDED_PER_NIGHT at most: pending in the discovery
//      seen-set with source "tools", not on the list under any spelling
//      (./list-key.mjs), not removed by their owner, not taken off the list by
//      us (data/excluded.json, lib/excluded-sites.mjs), not captured yet, and
//      not waiting out a failed capture's retry.
//   2. The capture itself is the listed sites' (captureSite): pictures, page
//      text, facts, the first five seconds and the design reading. Each row
//      it writes for an added site is marked added_at and kept delisted in the
//      same write (capture.mjs addedMark), so a run killed mid-queue (the
//      job's time limit, a cancel) never leaves one looking listed: the roster
//      sync never counts it as a site leaving the list and no job that works
//      on the list touches it.
//   3. markAdded: the same marks once more after the queue, for every row
//      the run took.
//      The purge (pipeline/roster.mjs purgeDelisted) deletes only our own
//      removals, and never an added row that is waiting for the owner's review.
//   4. queueAddedReviews: a captured one gets one review row (batch "added",
//      proposed "relist", never pre-ticked, no grader verdicts, so no rule
//      applies it), and so does one the browser could not take ADDED_TRIES
//      times, without pictures. Confirm lists it the way every relist is listed
//      (pipeline/review-additions.mjs: data/additions.json, then the roster
//      sync), and from there its code score seeds its tier and people's votes
//      move it. Reject leaves it unlisted; its page says so.
//
// The daily Lighthouse refresh takes added rows too (scripts/lib/prewarm.mjs
// prewarmQueue, ADDED_SQL).
import { readFileSync } from "node:fs";
import { REVIEW_COLUMNS, REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { ownerMarks } from "../lib/ownership/same-site.mjs";
import { parseJsonc } from "../scripts/check-worker-exports.mjs";
import { ADDED_BATCH, ADDED_GROUP, ADDED_SQL } from "../lib/reviews/added.mjs";
import { exclusionIndex, exclusionOf } from "../lib/excluded-sites.mjs";
import { listKey } from "./list-key.mjs";

export { ADDED_BATCH, ADDED_GROUP, ADDED_SQL, addedReview } from "../lib/reviews/added.mjs";

/**
 * Whether /add is on: the TOOLS_ENABLED variable when set (the test runs), else wrangler.jsonc's value, as the
 * build reads it (next.config.ts launchSwitch). While it is off the nightly capture takes no added sites.
 */
export function addOn(env = process.env, read = () => readFileSync("wrangler.jsonc", "utf8")) {
  if (env.TOOLS_ENABLED !== undefined) return /^true$/i.test(String(env.TOOLS_ENABLED));
  try {
    return /^true$/i.test(String(parseJsonc(read())?.vars?.TOOLS_ENABLED ?? ""));
  } catch {
    return false;
  }
}

/** At most this many added sites are captured a night, so a burst of adds never crowds out the list's own work. */
export const ADDED_PER_NIGHT = 100;
/** What the review row says. */
export const ADDED_REASON = "Added through Add your portfolio and measured by the nightly capture. Confirm to list it and put it in the face-offs; reject if it is not a portfolio.";
/** After this many failed captures the owner is asked about the site without pictures. */
export const ADDED_TRIES = 3;
/** What the review row says then. */
export const NO_PICTURES_REASON = `Added through Add your portfolio. The nightly browser could not take its pictures in ${ADDED_TRIES} tries, so open the site yourself. Confirm to list it and put it in the face-offs; reject if it is not a portfolio.`;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** data/excluded.json, the sites we took off the list (an empty list when the file is missing). */
export function readExcluded(read = () => readFileSync(new URL("../data/excluded.json", import.meta.url), "utf8")) {
  try {
    return JSON.parse(read());
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
}

/**
 * Tonight's added sites to capture: [{ url, name, added: true }].
 * @param {any} db
 * @param {{ listed: Set<string>, excluded?: unknown[], now?: Date, limit?: number }} o `listed`: the addresses on
 *   data/feed.json; `excluded`: data/excluded.json's entries (read from the file when not given)
 */
export async function addedQueue(db, { listed, excluded = readExcluded(), now = new Date(), limit = ADDED_PER_NIGHT }) {
  const ours = exclusionIndex(excluded);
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
  const onList = new Set([...listed].map(listKey));
  return rows
    .map((r) => String(r.url))
    // An excluded site is never captured through /add: its row would be purged and captured again every month.
    .filter((url) => !onList.has(listKey(url)) && !marks.isRemoved(url) && !marks.isHeld(url) && !exclusionOf(ours, url))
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
 * Self-healing: marks (as markAdded) every row that is an added site's but is not marked: captured (status
 * 'live'), not on the list, missing added_at or delisted_at, and either pending in the seen-set from /add
 * (source "tools") or waiting for the owner's review as an added site. Such a row was written by a capture
 * that did not mark it (before captures marked their own rows); left as it is, it counts as listed, or, once
 * the roster sync delists it, never reaches the review and is never taken again. Returns how many it marked.
 * @param {any} db
 * @param {{ listed: Set<string>, now?: Date }} o
 */
export async function healAdded(db, { listed, now = new Date() }) {
  const has = async (table) => (await db.execute({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", args: [table] })).rows.length > 0;
  // Each side starts from its own few rows and looks the row up by its key (portfolios.url), never a scan per row.
  const unmarked = "p.status = 'live' AND (p.added_at IS NULL OR p.delisted_at IS NULL)";
  const from = [];
  if (await has("discovery_sites")) {
    from.push({ sql: `SELECT p.url FROM discovery_sites d JOIN portfolios p ON p.url = d.url WHERE d.status = 'pending' AND d.source = 'tools' AND ${unmarked}`, args: [] });
  }
  if (await has("status_reviews")) {
    from.push({ sql: `SELECT p.url FROM status_reviews r JOIN portfolios p ON p.url = r.url WHERE r.batch = ? AND r.status = 'pending' AND ${unmarked}`, args: [ADDED_BATCH] });
  }
  if (!from.length) return 0;
  const rows = (await db.execute({ sql: from.map((f) => f.sql).join(" UNION "), args: from.flatMap((f) => f.args) })).rows;
  const urls = rows.map((r) => String(r.url)).filter((u) => !listed.has(u));
  if (urls.length) await markAdded(db, urls, { listed, now });
  return urls.length;
}

/**
 * One review row for each added site that is captured, or failed ADDED_TRIES captures, and has none yet; a waiting
 * row written without pictures gets them once a capture works. Returns how many were written.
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
  const last = Number((await db.execute("SELECT COALESCE(MAX(id), 0) AS id FROM status_reviews")).rows[0].id);
  const r = await db.execute({
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, shot_key, verdicts, signals, created_at)
          SELECT ?, p.url, ?, 'delisted', 'relist', 0, CASE WHEN p.status = 'live' THEN ? ELSE ? END, CASE WHEN p.status = 'live' THEN p.shot_key END, '{}', NULL, ?
          FROM portfolios p
          WHERE ${ADDED_SQL("p")} AND ((p.status = 'live' AND p.shot_key IS NOT NULL) OR (p.status != 'live' AND p.capture_attempts >= ?))
          ON CONFLICT (batch, url) DO UPDATE SET reason = excluded.reason, shot_key = excluded.shot_key
            WHERE status_reviews.status = 'pending' AND status_reviews.shot_key IS NULL AND excluded.shot_key IS NOT NULL`,
    args: [ADDED_BATCH, ADDED_GROUP, ADDED_REASON, NO_PICTURES_REASON, now.toISOString(), ADDED_TRIES],
  });
  return r.rowsAffected - (await unask(db, last));
}

/**
 * One open question about a site, whichever batch asks it (lib/reviews/store.mjs OPEN_CASE_SQL), and none about a
 * site its verified owner removed or asked to remove. Of the rows queueAddedReviews has just written (after id
 * `last`; nobody saw them yet) the ones against that go again, and a later night writes them once nothing is in the
 * way. A row that was there before is never touched. Returns how many went.
 */
async function unask(db, last) {
  const open = (await db.execute("SELECT id, batch, url FROM status_reviews WHERE status = 'pending'")).rows.map((r) => ({ id: Number(r.id), batch: String(r.batch), url: String(r.url) }));
  const isNew = (r) => r.batch === ADDED_BATCH && r.id > last;
  if (!open.some(isNew)) return 0;
  const asked = new Set(open.filter((r) => !isNew(r)).map((r) => listKey(r.url)));
  const marks = await ownerMarks(db, { fresh: true });
  let gone = 0;
  for (const r of open) {
    if (!isNew(r) || !(asked.has(listKey(r.url)) || marks.isRemoved(r.url) || marks.isHeld(r.url))) continue;
    gone += (await db.execute({ sql: "DELETE FROM status_reviews WHERE id = ? AND status = 'pending'", args: [r.id] })).rowsAffected;
  }
  return gone;
}
