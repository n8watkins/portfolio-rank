// The roster in the database: which `portfolios` rows are still on the list
// (data/feed.json), which are healthy, and cleanup of rows that left it.
//
// Owner decisions (2026-11-10): background jobs only work on sites on the
// current list, and PortfolioRank runs its own cleanup instead of trusting the
// community list to be right. Since 2026-11-22 a site the community list
// drops stays on feed.json (pipeline/build-feed.mjs LEFT_LIST), so a row is
// delisted only by our own removals (data/excluded.json) or a respelling.
//
//   delisted_at   set when a row's URL is no longer in feed.json; cleared when
//                 it comes back. Rows delisted for PURGE_AFTER_DAYS that we
//                 removed lose their screenshots and their row (votes and
//                 ratings stay; purgeDelisted).
//   health        weekly health check state: live -> suspect -> down
//                 (pipeline/health.mjs). NULL until first checked.
//   retry_at      when capture may try a site again after a failed capture
//                 (backoff), so one transient error never hides a site forever.
//
// The feed build keeps a site's spelling when the list respells it in a way
// that cannot name another site (pipeline/build-feed.mjs stickySpelling), so
// most respellings never reach this sync. When another one does
// (pipeline/list-key.mjs: same key), the old row is delisted and the new
// spelling gets a row of its own, as for any new site. The old row holds the site's grade, votes and screenshots, so it is never
// purged while its key is listed (a split site), and the sync counts split
// sites in the job summary every night until they are merged.

import { createClient } from "@libsql/client";
import path from "path";
import { HIDDEN_INDEX } from "../lib/hidden.mjs";
import { NOT_ANSWERING_SQL, VALID_MARKS, ensureHealthSchema } from "./not-working.mjs";
import { isWebAddress, listKey, spellingKey, splitSites } from "./list-key.mjs";
import { CLEANUP_SHARE_ENV, DELIST_MAX_SHARE, allowedShare, excludedUrl, jobSummary } from "./list-util.mjs";
import { ADDED_BATCH } from "../lib/reviews/added.mjs";

export const PURGE_AFTER_DAYS = 30;
// Refuse to purge when this share of all rows would go at once: something
// upstream of the purge (a broken feed) is more likely than a real cleanup.
export const PURGE_MAX_SHARE = 0.2;
// A roster this small is a broken feed, not a real list.
export const MIN_ROSTER = 500;
// The job that owns the roster sync: the nightly upstream sync (its workflow
// name, .github/workflows/sync-upstream.yml). Only there does a mass delist
// fail the job; elsewhere it is logged and skipped (see syncRoster).
export const SYNC_OWNER_WORKFLOW = "Sync upstream + ingest";
const ownsSync = (env = process.env) => env.ROSTER_SYNC_OWNER === "1" || env.GITHUB_WORKFLOW === SYNC_OWNER_WORKFLOW;

/** Pipeline DB client: Turso when TURSO_DATABASE_URL is set, else a local file. */
export function pipelineDb(root) {
  return process.env.TURSO_DATABASE_URL
    ? createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
      })
    : createClient({
        url: `file:${process.env.LOCAL_DB_FILE ?? path.join(root, "data", "portfoliorank.db")}`,
        timeout: 5000, // wait for another connection's lock instead of SQLITE_BUSY
      });
}

// Additive and idempotent: safe to run against the live database on every
// start, by every job and by the app (lib/db.ts adds the same columns).
const COLUMNS = [
  "ai_rubric TEXT",
  "delisted_at TEXT",
  "health TEXT",
  "health_reason TEXT",
  "health_fails INTEGER NOT NULL DEFAULT 0",
  "health_first_fail_at TEXT",
  "health_checked_at TEXT",
  "final_url TEXT",
  "capture_attempts INTEGER NOT NULL DEFAULT 0",
  "retry_at TEXT",
  "signals TEXT",
  "needs_review INTEGER NOT NULL DEFAULT 0",
  // Pipeline-only (the app never reads them; lib/schema.mjs adds them too,
  // from lib/pipeline-schema.mjs): the page's visible text (capped, pipeline/rubric.mjs
  // PAGE_TEXT_MAX) and the facts measured by code (pipeline/facts.mjs),
  // both input to the AI grade.
  "page_text TEXT",
  "facts TEXT",
  "facts_at TEXT",
  // A site added through /add, captured while not on the list (pipeline/added.mjs): kept delisted. Purged only
  // when it is also one of our own removals (data/excluded.json) and not waiting for the owner's review
  // (purgeDelisted); /add and its nightly capture never take an excluded site again.
  "added_at TEXT",
];

export async function ensureRosterSchema(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS portfolios (
    url TEXT PRIMARY KEY,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT,
    shot_key TEXT,
    meta TEXT,
    checked_at TEXT,
    captured_at TEXT
  )`);
  // The app creates this too (lib/db.ts); the purge deletes from it.
  await db.execute(`CREATE TABLE IF NOT EXISTS cache (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    at INTEGER NOT NULL
  )`);
  const have = new Set(
    (await db.execute("PRAGMA table_info(portfolios)")).rows.map((r) => String(r.name))
  );
  for (const col of COLUMNS) {
    if (have.has(col.split(" ")[0])) continue;
    try {
      await db.execute(`ALTER TABLE portfolios ADD COLUMN ${col}`);
    } catch (e) {
      // Another job added it between the PRAGMA and here.
      if (!/duplicate column/i.test(String(e?.message))) throw e;
    }
  }
  // Needs the health column above (lib/hidden.mjs).
  await db.execute(HIDDEN_INDEX);
  // The health check's own table, which ACTIVE reads (pipeline/not-working.mjs).
  await ensureHealthSchema(db);
}

/**
 * SQL condition for rows the free background jobs may work on (captures and
 * their retries, the screenshot refresh, tall images,
 * Lighthouse, link checks, PageSpeed prewarm, the door's review rows): the
 * rule main has always had (on the list, not taken off it: 'down', which
 * includes the temporary pool), less the failing sites on the ladder that do
 * not answer, while its marks hold (pipeline/not-working.mjs VALID_MARKS,
 * NOT_ANSWERING_SQL). Everything else keeps its capture work: a site failing
 * for a blocked capture or a page with the wrong thing (that is how it
 * recovers), and one whose row something else changed since (the review
 * queue's confirm, which queues a capture). A site hidden in the temporary
 * pool for a blocked capture keeps its capture retries too: only a capture
 * that gets through can bring it back (#292 review, F3). Reads the
 * health_marks table, which ensureRosterSchema creates (as lib/schema.mjs
 * does). `p` is the table alias.
 */
export const ACTIVE = (p = "portfolios") => {
  const onLadder = `EXISTS (SELECT 1 FROM health_marks lm WHERE lm.url = ${p}.url AND ${VALID_MARKS("lm", p)})`;
  return `${p}.delisted_at IS NULL
   AND (COALESCE(${p}.health, '') != 'down' OR (substr(COALESCE(${p}.health_reason, ''), 1, 17) = 'capture blocked: ' AND ${onLadder}))
   AND NOT (${NOT_ANSWERING_SQL(`${p}.health_reason`)} AND ${onLadder})`;
};

/**
 * SQL condition for rows the AI may spend on (grading, re-grading, polls, blog facts, page evidence for a grade, the grader's
 * comparison pool): on the list and passing its last health check, or not
 * checked yet. A site that failed its last check ('suspect', for any reason)
 * is out at once, while it is still shown to visitors (owner, 2026-11-16: the
 * AI never spends a comparison on a site that does not work).
 */
export const AI_WORK = (p = "portfolios") =>
  `${p}.delisted_at IS NULL AND COALESCE(${p}.health, '') IN ('', 'live')`;

/**
 * SQL condition: on the list and not taken off it by the health check
 * ('down': not working, or confirmed down). A failing ('suspect') site still
 * counts: it is still shown to visitors, in the library and its tiers
 * (lib/tiers-store.mjs, the same rule as lib/tiers-db.mjs's trigger).
 */
export const LISTED_NOT_DOWN = (p = "portfolios") =>
  `${p}.delisted_at IS NULL AND COALESCE(${p}.health, '') != 'down'`;

/** SQL condition (never NULL): the AI rubric said this is not a portfolio. A CASE, so json_extract never runs on text that is not JSON. */
export const NOT_PORTFOLIO = (p = "portfolios") =>
  `(CASE WHEN json_valid(${p}.ai_rubric) THEN COALESCE(json_extract(${p}.ai_rubric, '$.is_portfolio') = 0, 0) ELSE 0 END)`;

const chunks = (arr, n = 400) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/**
 * Mark rows whose URL left the roster as delisted (with the date), and restore
 * rows that came back.
 *
 * More than DELIST_MAX_SHARE of the list at once (unless LIST_CLEANUP_SHARE
 * allows it) is a broken or rewritten feed; the feed build refuses such a feed
 * first. A community list removal no longer delists (the feed build keeps the
 * site), so what this guards is our own removals and respellings reaching
 * feed.json, and a feed.json damaged on its way here. In the job that owns the sync (`owner`, default: the nightly sync
 * workflow) it fails the job; in every other job (judge, compare, prewarm,
 * the health check) nothing is delisted or relisted this run, a loud warning
 * is logged, and the job carries on with the rows as they are, so one upstream
 * event does not fail five jobs every night.
 *
 * Writes the split sites (pipeline/list-key.mjs splitSites) to the job
 * summary. Returns { delisted, relisted, listed, split, skipped }.
 */
export async function syncRoster(
  db,
  feed,
  { now = new Date(), maxDelistShare = allowedShare(DELIST_MAX_SHARE), owner = ownsSync(), log = console.warn } = {}
) {
  if (!Array.isArray(feed) || feed.length < MIN_ROSTER) {
    throw new Error(
      `syncRoster: refusing a roster of ${feed?.length ?? 0} entries (minimum ${MIN_ROSTER}); the feed looks broken`
    );
  }
  await ensureRosterSchema(db);
  const roster = new Set(feed.map((p) => p.url));
  const rows = (await db.execute("SELECT url, delisted_at FROM portfolios")).rows;
  const toDelist = [];
  const toRelist = [];
  let listed = 0;
  let listedBefore = 0;
  for (const r of rows) {
    const url = String(r.url);
    const onList = roster.has(url);
    if (onList) listed++;
    if (r.delisted_at == null) listedBefore++;
    if (!onList && r.delisted_at == null) toDelist.push(url);
    else if (onList && r.delisted_at != null) toRelist.push(url);
  }
  const base = Math.max(feed.length, listedBefore);
  if (toDelist.length > base * maxDelistShare) {
    const msg =
      `syncRoster: ${toDelist.length} of ${base} listed sites would be delisted at once, more than ` +
      `${Math.round(maxDelistShare * 100)}%; refusing (check data/feed.json: did upstream rewrite the addresses?). ` +
      `For a real upstream cleanup, run the sync once with ${CLEANUP_SHARE_ENV} set to the share to allow (for example 0.3).`;
    if (owner) throw new Error(msg);
    log(`::warning::${msg} This job leaves the roster as it is and carries on.`);
    return { delisted: 0, relisted: 0, listed, split: 0, skipped: true };
  }
  const stamp = now.toISOString();
  const stmts = [];
  for (const part of chunks(toDelist)) {
    stmts.push({
      sql: `UPDATE portfolios SET delisted_at = ? WHERE url IN (${part.map(() => "?").join(",")})`,
      args: [stamp, ...part],
    });
  }
  for (const part of chunks(toRelist)) {
    stmts.push({
      sql: `UPDATE portfolios SET delisted_at = NULL WHERE url IN (${part.map(() => "?").join(",")})`,
      args: part,
    });
  }
  if (stmts.length) await db.batch(stmts, "write");
  const delisted = new Set(toDelist);
  const relisted = new Set(toRelist);
  const { splits, unclear } = splitSites(
    rows.map((r) => {
      const url = String(r.url);
      return { url, delistedAt: relisted.has(url) ? null : delisted.has(url) ? stamp : r.delisted_at };
    })
  );
  if (splits.length || unclear.length) {
    const once = splits.filter((s) => s.from.length === 1);
    const more = splits.filter((s) => s.from.length > 1);
    jobSummary(
      [
        `### Split sites waiting for a merge: ${splits.length}`,
        "",
        "The list respelled these sites: each old row holds the site's grade, votes and screenshots and is never purged until it is merged into the listed row (AUTOMATION.md, \"Respelled sites\").",
        "",
        ...once.map((s) => `- ${s.from[0]} -> ${s.to}`),
        ...(more.length ? ["", `Respelled more than once (${more.length}):`, ...more.map((s) => `- ${s.from.join(", ")} -> ${s.to}`)] : []),
        ...(unclear.length ? ["", `Unclear, two listed rows for one key (${unclear.length}):`, ...unclear.map((u) => `- ${u.join(", ")}`)] : []),
        "",
      ].join("\n")
    );
  }
  return { delisted: toDelist.length, relisted: toRelist.length, listed, split: splits.length, skipped: false };
}

/**
 * Delete rows delisted for at least `days` days, and their screenshots, when
 * we removed the site (owner, 2026-11-22: a community list removal changes
 * nothing on our side):
 *   - its key is in our exclusions (`excluded`: data/excluded.json's entries;
 *     dead, down, duplicate, not a portfolio, an owner's removal), or
 *   - it is an old spelling of a listed row (the same spellingKey under
 *     another list key), or not a web address at all (a README line an older
 *     parser misread, fixed upstream since).
 * Any other delisted row (one the community list dropped before the feed
 * build kept such sites) is kept and counted as `notOurs`.
 * Votes and ratings are kept: the vote log is the source of truth for ELO and
 * the leaderboard only shows roster URLs, so rankings stay consistent.
 * `deleteShots(shotKey)` removes a capture's files from R2; when it throws,
 * that row is kept and retried on the next run. A row whose key is listed
 * under another address (a split site) is never purged: it holds the site's
 * history until it is merged into the listed row. Nor is a site added through
 * /add (added_at set) while it waits for the owner's review (a pending row of
 * the "added" batch): the review shows its pictures.
 */
export async function purgeDelisted(
  db,
  { now = new Date(), days = PURGE_AFTER_DAYS, excluded, deleteShots, dryRun = false, log = console.log } = {}
) {
  if (!Array.isArray(excluded)) throw new Error("purgeDelisted: needs our exclusions (data/excluded.json) to know which sites we removed");
  await ensureRosterSchema(db);
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  const ours = new Set(excluded.map((e) => excludedUrl(e)).filter(Boolean).map((u) => listKey(String(u))));
  const listed = (await db.execute("SELECT url FROM portfolios WHERE delisted_at IS NULL")).rows.map((r) => String(r.url));
  const listedKeys = new Set(listed.map(listKey));
  const listedSpellings = new Set(listed.map(spellingKey).filter(Boolean));
  const due = [];
  let notOurs = 0;
  // An added site waiting for the owner's review (pipeline/added.mjs): the review row names its pictures.
  const reviews = (await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'status_reviews'")).rows.length > 0;
  const waiting = reviews
    ? `(p.added_at IS NOT NULL AND EXISTS (SELECT 1 FROM status_reviews r WHERE r.url = p.url AND r.batch = '${ADDED_BATCH}' AND r.status = 'pending'))`
    : "0";
  for (const r of (
    await db.execute({
      sql: `SELECT p.url, p.shot_key, ${waiting} AS waiting FROM portfolios p WHERE p.delisted_at IS NOT NULL AND p.delisted_at <= ?`,
      args: [cutoff],
    })
  ).rows) {
    const url = String(r.url);
    const key = listKey(url);
    if (Number(r.waiting)) log(`kept ${url}: added through /add and waiting for your review`);
    else if (listedKeys.has(key)) log(`kept ${url}: its site is listed under another address (a split site, kept until it is merged)`);
    else if (ours.has(key) || !isWebAddress(url) || listedSpellings.has(spellingKey(url))) due.push({ url, shotKey: r.shot_key == null ? null : String(r.shot_key) });
    else {
      notOurs++;
      log(`kept ${url}: delisted but not removed by us (not in data/excluded.json); only our own removals are purged`);
    }
  }
  const total = Number((await db.execute("SELECT COUNT(*) AS n FROM portfolios")).rows[0].n);
  if (due.length && due.length > total * PURGE_MAX_SHARE) {
    throw new Error(
      `purgeDelisted: ${due.length} of ${total} rows are due, more than ${PURGE_MAX_SHARE * 100}%; refusing (check data/feed.json)`
    );
  }
  let purged = 0;
  let failed = 0;
  for (const row of due) {
    if (dryRun) {
      log(`would purge ${row.url}`);
      continue;
    }
    try {
      if (row.shotKey && deleteShots) await deleteShots(row.shotKey);
      await db.batch(
        [
          { sql: "DELETE FROM portfolios WHERE url = ? AND delisted_at IS NOT NULL", args: [row.url] },
          { sql: "DELETE FROM cache WHERE k IN (?, ?)", args: [`psi:${row.url}`, `inspect:${row.url}`] },
        ],
        "write"
      );
      purged++;
    } catch (e) {
      failed++;
      log(`purge failed for ${row.url}: ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
  return { due: due.length, purged, failed, notOurs };
}

// Capture retry backoff after an `error`: 1, 2, 4, 8, 16 days, then 30 days.
export function captureRetryAt(attempts, now = new Date()) {
  const days = Math.min(30, 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + days * 86400000).toISOString();
}

/**
 * The feed entries capture.mjs should work on: new sites, and failed captures
 * whose retry date has come. Skips sites already captured, delisted or
 * confirmed down. A failed capture with no retry date waits for the health
 * check to pass it (which sets retry_at). The check also sets it when a site
 * that was failing passes again; any other pass leaves the backoff's date.
 *
 * A retry counts as due when it falls within RETRY_SLACK_MS of now: the
 * nightly run starts at the same time each night, so a retry set while
 * last night's run was in progress lands minutes after tonight's start and
 * would otherwise wait a whole extra night.
 */
import { RETRY_SLACK_MS } from "../lib/freshness.mjs";

export async function dueForCapture(db, entries, now = new Date()) {
  const notDue = await db.execute({
    sql: `SELECT url FROM portfolios
          WHERE status = 'live'
             OR NOT (${ACTIVE()})
             OR (status != 'pending' AND (retry_at IS NULL OR retry_at > ?))`,
    args: [new Date(now.getTime() + RETRY_SLACK_MS).toISOString()],
  });
  const skip = new Set(notDue.rows.map((r) => String(r.url)));
  return entries.filter((p) => !skip.has(p.url));
}

/** Load data/feed.json. */
export async function loadFeed(root) {
  const fs = await import("fs");
  return JSON.parse(fs.readFileSync(path.join(root, "data", "feed.json"), "utf8"));
}
