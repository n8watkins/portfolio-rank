// The discovery seen-set: every site PortfolioRank has come across that is
// not on the list yet, one row per normalized address (docs/DISCOVERY.md).
//
// Two writers share it, so a site found twice is judged once: people
// ("tools": someone added an unlisted site through /add or checked it with a
// free tool) and the discovery pipeline (pipeline/discovery: GitHub
// topics, Hacker News, community lists).
//
// Kept small on purpose (the discovery plan's "Memory" design):
// - the key is the first 64 bits of SHA-256 of the normalized address, as
//   SQLite's rowid, so a seen-check is one primary-key read;
// - the address itself is kept only while a row will be looked at again
//   and after it is dropped (owner, 2026-12-14: "we should know we dropped it so if we see
//   it again we don't have to waste time regrading it, unless someone wants us to manually
//   check it"): a dropped row is never looked at again unless its reason is rechecked or
//   someone reopens it, but its address stays so the owner can see what was dropped;
//   Reads never return the id itself: the libSQL client refuses integers
//   past 2^53 unless it runs in bigint mode, so look rows up by it, or read
//   it as text (seenKey, CAST(id AS TEXT));
// - nothing here is public. A site shows on PortfolioRank only once it is
//   graded, never while it is waiting or dropped.
import { createHash } from "node:crypto";
import { siteKeyOf } from "../grader/url.mjs";

export const DISCOVERY_TABLES = [
  `CREATE TABLE IF NOT EXISTS discovery_sites (
    id INTEGER PRIMARY KEY,
    status TEXT NOT NULL,
    reason TEXT,
    source TEXT NOT NULL,
    first_seen TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    recheck_at TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    url TEXT,
    notes TEXT,
    trial TEXT,
    trial_rules TEXT,
    name TEXT,
    decided_by TEXT,
    listed_at TEXT
  )`,
  // The listing stage's queues and the trial's report read only their slice.
  `CREATE INDEX IF NOT EXISTS discovery_sites_approved_idx ON discovery_sites (first_seen) WHERE status = 'approved'`,
  `CREATE INDEX IF NOT EXISTS discovery_sites_review_idx ON discovery_sites (first_seen) WHERE status = 'review'`,
  // The recheck queue and every stage's queue read only their due slice.
  `CREATE INDEX IF NOT EXISTS discovery_sites_recheck_idx ON discovery_sites (recheck_at) WHERE recheck_at IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS discovery_sites_pending_idx ON discovery_sites (first_seen) WHERE status = 'pending'`,
  `CREATE INDEX IF NOT EXISTS discovery_sites_found_idx ON discovery_sites (first_seen) WHERE status = 'found'`,
  `CREATE INDEX IF NOT EXISTS discovery_sites_screen_idx ON discovery_sites (first_seen) WHERE status = 'screen'`,
  `CREATE INDEX IF NOT EXISTS discovery_sites_queued_idx ON discovery_sites (first_seen) WHERE status = 'queued'`,
  // A row's working data while it moves through the pipeline: the source's
  // context (a repo whose README is read), then the page evidence (older rows
  // may also hold the removed AI screen's answer). Deleted when the row is dropped
  // or handed to the grader, so it never grows past the queues.
  `CREATE TABLE IF NOT EXISTS discovery_work (
    id INTEGER PRIMARY KEY,
    data TEXT NOT NULL
  )`,
  // Every decision discovery made on its own (owner, 2026-12-14: "keeping track of all things
  // we put through discovering whether it passes or not or goes to review"): a site the rule
  // cleared for the list, dropped, or sent to the owner's review, with its address. The owner's own review decisions are not logged here.
  // scripts/discovery-decisions.mjs lists them; confirmed holds his later verdict.
  `CREATE TABLE IF NOT EXISTS discovery_decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_key TEXT NOT NULL,
    url TEXT NOT NULL,
    outcome TEXT NOT NULL,
    reason TEXT,
    decided_by TEXT NOT NULL,
    at TEXT NOT NULL,
    confirmed TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS discovery_decisions_at_idx ON discovery_decisions (at)`,
  // The trial week's closing email, once per week (pipeline/discovery/trial-end.mjs).
  `CREATE TABLE IF NOT EXISTS discovery_week_reports (
    week TEXT PRIMARY KEY,
    sent_at TEXT NOT NULL,
    counts TEXT NOT NULL
  )`,
  // One row per source: where its last run stopped (pipeline/discovery/watermark.mjs).
  `CREATE TABLE IF NOT EXISTS discovery_sources (
    source TEXT PRIMARY KEY,
    cursor TEXT,
    read_at TEXT,
    updated_at TEXT NOT NULL
  )`,
];

/**
 * Columns added after discovery_sites was first created: [table, column
 * definition]. lib/schema.mjs migrate() adds them to the site's database;
 * ensureDiscoveryTables() below to the one a discovery run or import uses.
 * - notes: what the filter noted on a site it kept (pipeline/discovery/filter.mjs
 *   notesOf: its language when not English, with whether it links an English
 *   version, and the template it was built from), as JSON. Kept while the
 *   row is live or graded; a drop clears it.
 * - trial, trial_rules: the trial of the rules of 2026-12-13 (owner: "a trial
 *   for the data that we can clean up later"): trial is the trial's name
 *   (pipeline/discovery/filter.mjs TRIAL) on a site kept only because of the
 *   new rules, and trial_rules the JSON list of the rules it needed
 *   (trialRules). Kept for good once the site is listed, so a listed trial
 *   site can always be found (scripts/discovery-trial-report.mjs).
 * - name: the person's name the page gave, for the list entry.
 * - decided_by: who cleared the site to be listed: the rule
 *   (pipeline/discovery/confidence.mjs, "rule:discovery-clear") or the owner
 *   on /admin/review ("admin:<login>").
 * - listed_at: when it went into data/additions.json (pipeline/discovery/list.mjs).
 */
export const DISCOVERY_COLUMNS = [
  ["discovery_sites", "notes TEXT"],
  ["discovery_sites", "trial TEXT"],
  ["discovery_sites", "trial_rules TEXT"],
  ["discovery_sites", "name TEXT"],
  ["discovery_sites", "decided_by TEXT"],
  ["discovery_sites", "listed_at TEXT"],
];

/** Indexes that need DISCOVERY_COLUMNS (lib/schema.mjs runs them after its columns too). */
export const DISCOVERY_AFTER = [`CREATE INDEX IF NOT EXISTS discovery_sites_trial_idx ON discovery_sites (trial) WHERE trial IS NOT NULL`];

/** Creates the discovery tables and adds any DISCOVERY_COLUMNS an older table lacks. Safe to repeat. */
export async function ensureDiscoveryTables(db) {
  await db.batch(DISCOVERY_TABLES, "write");
  for (const [table, column] of DISCOVERY_COLUMNS) {
    const name = column.split(" ")[0];
    const have = await db.execute({ sql: "SELECT 1 FROM pragma_table_info(?) WHERE name = ?", args: [table, name] });
    if (have.rows.length) continue;
    try {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column}`);
    } catch (e) {
      if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
    }
  }
  for (const sql of DISCOVERY_AFTER) await db.execute(sql);
}

/**
 * found: collected, waiting for the page fetch and the code checks;
 * screen: rows that waited for the AI screen removed on 2026-11-22; they stay
 *   as they are, readable and inert, and settle() never writes this status again
 *   (docs/DISCOVERY.md says how to put them through the code checks by hand);
 * pending: passed the code checks, waiting for the route; or an added site
 *   (source "tools": /add or a free tool), which pipeline/added.mjs measures
 *   and the route never takes;
 * queued: old rows only, handed to the retired visitor grader's queue (the hand-off is gone);
 * graded: old rows only, graded by it; dropped: judged and left out (see reason).
 * Since 2026-12-13 (owner: listed automatically unless there is a question):
 * approved: cleared to be listed, by the rule or the owner, waiting for its
 *   day's place (pipeline/discovery/list.mjs);
 * review: waiting for the owner on /admin/review (a status_reviews row,
 *   batch "discovery");
 * listed: in data/additions.json; kept for good, with its trial tag;
 * held: cleared once, held back from the list by the trial's cleanup
 *   (scripts/discovery-trial-cleanup.mjs); its address and tags stay, so
 *   --restore puts it back to approved.
 * queued and graded are the old grader hand-off's; nothing writes them now.
 * Someone adding the site makes a row of any of these statuses an added site
 * (takeOver), unless it is on its way to the list already or left off it for
 * good (seenForAdd).
 */
export const STATUSES = ["found", "screen", "pending", "queued", "graded", "dropped", "approved", "review", "listed", "held"];

/** Statuses that are only read: nothing settles a row into them. */
export const RETIRED_STATUSES = ["screen"];

/** The statuses that are a stage's queue (queue() below). */
export const QUEUES = ["found", "screen", "pending", "queued", "approved", "review"];

/** The trial a site kept only by the rules of 2026-12-13 belongs to (pipeline/discovery/filter.mjs trialRules). */
export const TRIAL = "scope-2026-12";

/** The statuses of a site discovery is keeping: it waits for the route, for the owner or for its day's place, or the trial's cleanup holds it back. */
export const KEPT_STATUSES = ["pending", "review", "approved", "held"];

/** Drop reasons that are looked at again, so their row keeps the address. Any other reason is permanent. */
export const RECHECKED_REASONS = new Set(["dead", "empty", "parked", "blocked", "unsure"]);

/**
 * Drop reasons nothing writes any more: since 2026-12-13 a template and a
 * page not in English are notes on a kept site, not reasons to leave it out
 * (docs/DISCOVERY.md). Rows dropped for them before then stay as they are
 * (only their hash is left, so they can't be looked at again).
 */
export const RETIRED_REASONS = new Set(["template", "not_english"]);

/** Days until a rechecked reason is looked at again, times the failures so far (the discovery plan's table). */
export const RECHECK_DAYS = { dead: 90, empty: 90, parked: 90, blocked: 30, unsure: 180 };

/** A rechecked row that has failed this many checks in all is dropped for good. */
export const MAX_TRIES = 3;

/** Where a site was found. */
export const SOURCES = new Set(["tools", "github", "hn", "personalsites", "uses", "is-a-dev", "devto", "curated", "upstream", "owner"]);

/**
 * The seen-set key of an address: the first 64 bits of SHA-256 of its site
 * key (host without www, path without the trailing slash, lower case, no
 * query or fragment; lib/grader/url.mjs siteKeyOf), as a signed 64-bit
 * integer for SQLite's rowid.
 * @param {string | URL} url
 * @returns {bigint}
 */
export function seenId(url) {
  const digest = createHash("sha256").update(siteKeyOf(url)).digest();
  return digest.readBigInt64BE(0);
}

/** seenId as a decimal string, the form reads return (CAST(id AS TEXT)), safe past 2^53. */
export const seenKey = (url) => seenId(url).toString();

/**
 * The seen-check for many addresses: one primary-key read per address, 500
 * to a query. Returns a Map of seenKey to status for the ones seen.
 * @param {any} db
 * @param {string[]} urls
 */
export async function seenMany(db, urls) {
  const ids = [...new Set(urls.map(seenKey))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const r = await db.execute({
      sql: `SELECT CAST(id AS TEXT) AS k, status FROM discovery_sites WHERE id IN (${part.map(() => "?").join(",")})`,
      args: part.map((k) => BigInt(k)),
    });
    for (const row of r.rows) out.set(String(row.k), String(row.status));
  }
  return out;
}

/**
 * The addresses of the sites discovery is keeping (KEPT_STATUSES). A listed site is not
 * here: its address is in the list's files. Reads only those statuses' slices: each has its
 * partial index, and a held row, which always has a trial tag, is read through the trial's.
 * @param {any} db
 * @returns {Promise<string[]>}
 */
export async function keptUrls(db) {
  const res = await db.batch(
    KEPT_STATUSES.map((s) => ({ sql: `SELECT url FROM discovery_sites WHERE status = '${s}' ${s === "held" ? "AND trial IS NOT NULL" : ""} AND url IS NOT NULL`, args: [] })),
    "read"
  );
  return res.flatMap((r) => r.rows.map((row) => String(row.url)));
}

/**
 * Adds addresses never seen before as `found` (a site already in the table
 * is left alone), with their source's context in discovery_work. One write
 * transaction per 200 addresses. Returns how many were new.
 * @param {any} db
 * @param {{ url: string, source: string, context?: object | null }[]} items
 * @param {{ now?: Date }} [o]
 */
export async function addFound(db, items, { now = new Date() } = {}) {
  const at = now.toISOString();
  let added = 0;
  for (let i = 0; i < items.length; i += 200) {
    const stmts = [];
    const isRow = [];
    for (const it of items.slice(i, i + 200)) {
      if (!SOURCES.has(it.source)) throw new Error(`unknown discovery source: ${it.source}`);
      const id = seenId(it.url);
      stmts.push({
        sql: `INSERT INTO discovery_sites (id, status, source, first_seen, checked_at, url) VALUES (?, 'found', ?, ?, ?, ?)
              ON CONFLICT(id) DO NOTHING`,
        args: [id, it.source, at, at, it.url],
      });
      isRow.push(true);
      if (it.context) {
        stmts.push({ sql: "INSERT INTO discovery_work (id, data) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", args: [id, JSON.stringify(it.context)] });
        isRow.push(false);
      }
    }
    const res = await db.batch(stmts, "write");
    res.forEach((r, j) => {
      if (isRow[j]) added += r.rowsAffected;
    });
  }
  return added;
}

/**
 * SQL over discovery_sites: not a site someone added. A run reads its rows,
 * then fetches for minutes; one added meanwhile (takeOver) is no longer
 * discovery's to move, so the stages' writes (below, and the route's review
 * rows in pipeline/discovery/route.mjs) ask first.
 */
export const NOT_ADDED = "NOT (status = 'pending' AND source = 'tools')";

/**
 * A page that redirected to another address is one site with that address.
 * The row is kept at the address the visitor ends on (its source, first-seen
 * date and the address itself carried over, status `found` until the stage
 * settles it), and the address it was found at becomes a permanent
 * `duplicate` drop (only its hash is kept). So finding either address again
 * is a seen-check hit, and a later recheck of the live row fetches the final
 * address directly and never sees a redirect. A final address that already
 * has a row is left alone. Returns a Map of old key to new key (decimal
 * strings, as `queue` gives them) for the rows that moved.
 * @param {any} db
 * @param {{ from: string, url: string }[]} moves from: the row's key; url: the normalized final address
 * @param {{ now?: Date }} [o]
 */
export async function adoptRedirects(db, moves, { now = new Date() } = {}) {
  const at = now.toISOString();
  const moved = new Map();
  for (const m of moves) {
    const to = seenId(m.url);
    const from = BigInt(m.from);
    if (to === from) continue;
    // One write, so someone adding the site meanwhile finds it before the move or after it, never under both
    // addresses. The second and third do something only when the one before them did (changes() is its count).
    const res = await db.batch(
      [
        {
          sql: `INSERT INTO discovery_sites (id, status, source, first_seen, checked_at, url)
                SELECT ?, 'found', source, first_seen, ?, ? FROM discovery_sites WHERE id = ? AND ${NOT_ADDED}
                ON CONFLICT(id) DO NOTHING`,
          args: [to, at, m.url, from],
        },
        { sql: "UPDATE discovery_sites SET status = 'dropped', reason = 'duplicate', checked_at = ?, recheck_at = NULL, url = NULL WHERE id = ? AND changes() > 0", args: [at, from] },
        { sql: "DELETE FROM discovery_work WHERE id = ? AND changes() > 0", args: [from] },
      ],
      "write"
    );
    if (res[0].rowsAffected) moved.set(m.from, seenKey(m.url));
  }
  return moved;
}

/**
 * The oldest rows of one status with their working data: a stage's queue.
 * Reads only that status's partial index.
 * @param {any} db
 * @param {"found" | "screen" | "pending" | "queued" | "approved" | "review"} status
 * @param {number} limit
 * @param {{ notSource?: string, source?: string, after?: { key: string, firstSeen: string } | null }} [o] leave out
 *   one source's rows (the route skips /add's, source "tools"), or give only one source's; `after`: the last row
 *   already read, to go on from there (rows found at the same moment are in the order of their keys)
 */
export async function queue(db, status, limit, { notSource, source, after } = {}) {
  if (!QUEUES.includes(status)) throw new Error(`not a queue: ${status}`);
  const r = await db.execute({
    sql: `SELECT CAST(s.id AS TEXT) AS k, s.url, s.source, s.first_seen, s.tries, w.data
          FROM discovery_sites s LEFT JOIN discovery_work w ON w.id = s.id
          WHERE s.status = ? ${notSource ? "AND s.source != ?" : ""} ${source ? "AND s.source = ?" : ""}
            ${after ? "AND (s.first_seen, s.id) > (?, ?)" : ""} ORDER BY s.first_seen, s.id LIMIT ?`,
    args: [status, ...(notSource ? [notSource] : []), ...(source ? [source] : []), ...(after ? [after.firstSeen, BigInt(after.key)] : []), limit],
  });
  return r.rows.map((row) => ({
    key: String(row.k),
    url: row.url == null ? null : String(row.url),
    source: String(row.source),
    firstSeen: String(row.first_seen),
    tries: Number(row.tries ?? 0),
    work: row.data == null ? null : JSON.parse(String(row.data)),
  }));
}

/**
 * Moves rows on after a stage, in one write transaction per 100. Each
 * outcome is { key, status, reason?, work? }. A drop with a rechecked
 * reason keeps the address and gets a recheck date, until its MAX_TRIES-th
 * failed check makes it final; every drop keeps the address. `work`
 * replaces the row's working data; a row that leaves the pipeline
 * (dropped, queued, graded) loses it. `notes` (or work.notes) is kept on
 * the row itself, so it outlives the working data; a drop clears it. A
 * retired reason (template, not_english) is refused.
 * @param {any} db
 * @param {{ key: string, status: string, reason?: string | null, work?: object | null, notes?: object | null }[]} outcomes
 * @param {{ now?: Date }} [o]
 */
/** Who decides a drop when no one is named: the pipeline's own rules. */
export const RULE_DROP = "rule:discovery";
/** Who sent a site to the owner's review: the rule that was unsure. */
export const RULE_REVIEW = "rule:discovery-unsure";

/**
 * The discovery_decisions row for an outcome discovery reached on its own, or null:
 * a site cleared by a rule ("listed"), dropped by one ("dropped"), or sent to the owner's
 * review because the rule was unsure ("review", with the reasons). The owner's own
 * decisions are not logged; the week's report reads them from status_reviews. Written before the
 * row's update, with the address as it was then.
 * @param {{ status: string, reason?: string | null, decidedBy?: string | null }} o
 * @param {bigint} id
 * @param {string} at
 */
export function decisionLog(o, id, at) {
  const by = o.decidedBy ?? (o.status === "dropped" ? RULE_DROP : o.status === "review" ? RULE_REVIEW : null);
  if (!by || !String(by).startsWith("rule:")) return null;
  const outcome = { dropped: "dropped", approved: "listed", review: "review" }[o.status];
  if (!outcome) return null;
  return {
    sql: `INSERT INTO discovery_decisions (site_key, url, outcome, reason, decided_by, at)
          SELECT CAST(id AS TEXT), url, ?, ?, ?, ? FROM discovery_sites WHERE id = ? AND url IS NOT NULL AND ${NOT_ADDED}`,
    args: [outcome, o.reason ?? null, String(by), at, id],
  };
}

export async function settle(db, outcomes, { now = new Date() } = {}) {
  const at = now.toISOString();
  for (let i = 0; i < outcomes.length; i += 100) {
    const stmts = [];
    for (const o of outcomes.slice(i, i + 100)) {
      if (!STATUSES.includes(o.status)) throw new Error(`unknown discovery status: ${o.status}`);
      if (RETIRED_STATUSES.includes(o.status)) throw new Error(`discovery status ${o.status} is no longer written`);
      if (o.status === "dropped" && RETIRED_REASONS.has(String(o.reason))) throw new Error(`discovery reason ${o.reason} is a note now, not a drop`);
      const id = BigInt(o.key);
      const logged = decisionLog(o, id, at);
      if (logged) stmts.push(logged);
      if (o.status === "dropped") {
        const again = RECHECKED_REASONS.has(String(o.reason)) ? 1 : 0;
        // The wait grows with each failure: 3 months, then 6, for a dead site.
        const days = again ? RECHECK_DAYS[String(o.reason)] : 0;
        stmts.push({
          sql: `UPDATE discovery_sites SET status = 'dropped', reason = ?, checked_at = ?, tries = tries + 1,
                  recheck_at = CASE WHEN ? = 1 AND tries + 1 < ? THEN strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+' || (? * (tries + 1)) || ' days') ELSE NULL END,
                  notes = NULL, trial = NULL, trial_rules = NULL, name = NULL
                WHERE id = ? AND ${NOT_ADDED}`,
          args: [o.reason ?? null, at, again, MAX_TRIES, at, days, id],
        });
      } else {
        // Notes and the trial's rules given with the outcome (or in its working data) replace the row's;
        // none leaves them as they are. So do who decided and when it was listed. A page that was read
        // gives the row its name, or takes away the one it had, which may be from an older, looser reading.
        const notes = o.notes ?? o.work?.notes;
        const json = notes && Object.keys(notes).length ? JSON.stringify(notes) : null;
        const rules = o.trialRules ?? o.work?.trialRules;
        const name = o.name ?? o.work?.evidence?.person ?? null;
        const read = name !== null || (o.work?.evidence && !o.work.evidence.unreadable);
        stmts.push({
          sql: `UPDATE discovery_sites SET status = ?, reason = NULL, checked_at = ?, recheck_at = NULL,
                  notes = CASE WHEN ? = 1 THEN ? ELSE notes END,
                  trial = CASE WHEN ? = 1 THEN ? ELSE trial END,
                  trial_rules = CASE WHEN ? = 1 THEN ? ELSE trial_rules END,
                  name = CASE WHEN ? = 1 THEN ? ELSE name END,
                  decided_by = COALESCE(?, decided_by),
                  listed_at = COALESCE(?, listed_at)
                WHERE id = ? AND ${NOT_ADDED}`,
          args: [
            o.status,
            at,
            notes ? 1 : 0,
            json,
            rules ? 1 : 0,
            rules?.length ? TRIAL : null,
            rules ? 1 : 0,
            rules?.length ? JSON.stringify(rules) : null,
            read ? 1 : 0,
            name,
            o.decidedBy ?? null,
            o.listedAt ?? null,
            id,
          ],
        });
      }
      if (["dropped", "queued", "graded"].includes(o.status)) stmts.push({ sql: "DELETE FROM discovery_work WHERE id = ?", args: [id] });
      else if (o.work) {
        stmts.push({
          sql: `INSERT INTO discovery_work (id, data) SELECT id, ? FROM discovery_sites WHERE id = ? AND ${NOT_ADDED}
                ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
          args: [JSON.stringify(o.work), id],
        });
      }
    }
    await db.batch(stmts, "write");
  }
}

/**
 * Rechecked drops whose date has come go back to `found`, oldest first, at
 * most `limit`. Reads only the recheck index's due slice.
 * @param {any} db
 * @param {{ now?: Date, limit?: number }} [o]
 */
export async function reopenDue(db, { now = new Date(), limit = 200 } = {}) {
  const r = await db.execute({
    sql: `UPDATE discovery_sites SET status = 'found', recheck_at = NULL
          WHERE id IN (SELECT id FROM discovery_sites WHERE recheck_at IS NOT NULL AND recheck_at <= ? ORDER BY recheck_at LIMIT ?)
            AND url IS NOT NULL`,
    args: [now.toISOString(), limit],
  });
  return r.rowsAffected;
}

/**
 * One primary-key read: the row for an address, or null. Only the table's
 * first columns, so the site's own reads never depend on the newer ones; what
 * a row means to someone adding the site is seenForAdd's to say.
 * @param {any} db
 * @param {string} url
 */
export async function seen(db, url) {
  const r = await db.execute({
    sql: "SELECT status, reason, source, first_seen, checked_at FROM discovery_sites WHERE id = ?",
    args: [seenId(url)],
  });
  const row = r.rows[0];
  return row ? { status: String(row.status), reason: row.reason == null ? null : String(row.reason), source: String(row.source), firstSeen: String(row.first_seen), checkedAt: String(row.checked_at) } : null;
}

/**
 * The filter's notes on an address (settle's `notes`), or null. Separate
 * from seen() so the site's own reads never depend on the newer column.
 * @param {any} db
 * @param {string} url
 */
export async function seenNotes(db, url) {
  const r = await db.execute({ sql: "SELECT notes FROM discovery_sites WHERE id = ?", args: [seenId(url)] });
  const v = r.rows[0]?.notes;
  return v == null ? null : JSON.parse(String(v));
}

/**
 * SQL over a discovery_sites row `s`: where it stands when someone adds the
 * site. The one rule for POST /api/add, takeOver() and the profile.
 * added: someone added it already (pending, source "tools");
 * joining: on its way to the list: listed, approved by the owner (a rule's
 *   approval waits while automatic listing is off, pipeline/discovery/list.mjs),
 *   or confirmed on their review page and not read by the daily listing yet;
 * left_off: the owner ruled it out there, so it is never captured and never put in
 *   front of them again; or it was dropped as a duplicate: the list or another
 *   row has the site already, and adding this address too would make it two;
 * not_added: anything else. Nobody added it, and adding it takes it over.
 * A rule is a decider named "rule:..." (lib/reviews/keep.mjs isRuleActor). The
 * review rows are discovery's (lib/reviews/store.mjs DISCOVERY_BATCH), under
 * the row's own address.
 */
const FOR_ADD = `CASE
    WHEN s.status = 'pending' AND s.source = 'tools' THEN 'added'
    WHEN s.status = 'listed' OR (s.status = 'approved' AND COALESCE(s.decided_by, '') NOT LIKE 'rule:%') THEN 'joining'
    WHEN s.status = 'review' AND EXISTS (SELECT 1 FROM status_reviews r WHERE r.batch = 'discovery' AND r.url = s.url AND r.status IN ('confirmed', 'auto_applied')) THEN 'joining'
    WHEN EXISTS (SELECT 1 FROM status_reviews r WHERE r.batch = 'discovery' AND r.url = s.url AND r.status = 'rejected') THEN 'left_off'
    WHEN s.status = 'dropped' AND s.reason = 'duplicate' THEN 'left_off'
    ELSE 'not_added' END`;

/**
 * Where an address stands when someone adds the site (FOR_ADD), or null for
 * one never seen. Separate from seen(): it needs who decided a row, a newer
 * column, and the owner's review rows.
 * @param {any} db
 * @param {string} url
 * @returns {Promise<"added" | "joining" | "left_off" | "not_added" | null>}
 */
export async function seenForAdd(db, url) {
  const r = await db.execute({ sql: `SELECT ${FOR_ADD} AS stands FROM discovery_sites s WHERE s.id = ?`, args: [seenId(url)] });
  return r.rows[0]?.stands ?? null;
}

/** Who closes a waiting review row of discovery's when someone adds the site. */
export const RULE_ADDED = "rule:added-site";

/**
 * Makes a site discovery had an added site, as if it were new: pending, source
 * "tools", at the address as typed (its profile, its saved results and the
 * nightly capture all go by that one) and dated now ("Added on"). What
 * discovery left on the row is cleared, so a due recheck or the trial's
 * cleanup never moves it again, and its waiting review row is closed: a site
 * has one open case at most, and this one comes back to the owner after the
 * nightly capture (pipeline/added.mjs). The checks before it take about a minute, so
 * each statement asks what the row is now: one listed, confirmed, ruled out
 * or added in the meantime stays as it is. One write transaction. Returns
 * whether it took the row.
 * @param {any} db
 * @param {{ url: string, now: Date }} o
 */
async function takeOver(db, { url, now }) {
  const at = now.toISOString();
  const id = seenId(url);
  const its = (column) => `(SELECT s.${column} FROM discovery_sites s WHERE s.id = ? AND ${FOR_ADD} = 'not_added')`;
  const res = await db.batch(
    [
      {
        sql: `UPDATE status_reviews SET status = 'closed', decided_at = ?, decided_by = ?, applied = ?
              WHERE batch = 'discovery' AND url = ${its("url")} AND status = 'pending'`,
        args: [at, RULE_ADDED, JSON.stringify({ closed: "someone added the site, so it comes back as an added site" }), id],
      },
      { sql: `DELETE FROM discovery_work WHERE id = ${its("id")}`, args: [id] },
      {
        sql: `UPDATE discovery_sites SET status = 'pending', source = 'tools', url = ?, first_seen = ?, checked_at = ?,
                reason = NULL, recheck_at = NULL, tries = 0, decided_by = NULL, trial = NULL, trial_rules = NULL
              WHERE id = ${its("id")}`,
        args: [url, at, at, id],
      },
    ],
    "write"
  );
  return res[2].rowsAffected > 0;
}

/**
 * Adds an address as pending, or refreshes the check date of one pending
 * already. From "tools" (someone added the site through /add, or checked it
 * with a free tool) that makes it an added site: a row discovery had is taken
 * over (takeOver), unless it is on its way to the list or left off it
 * (FOR_ADD). Any other row is left as it is. Returns the row's status
 * after the call and whether this call added the site.
 * @param {any} db
 * @param {{ url: string, source: string, now?: Date }} o
 */
export async function addPending(db, { url, source, now = new Date() }) {
  if (!SOURCES.has(source)) throw new Error(`unknown discovery source: ${source}`);
  const at = now.toISOString();
  const r = await db.execute({
    sql: `INSERT INTO discovery_sites (id, status, source, first_seen, checked_at, url)
          VALUES (?, 'pending', ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at
            WHERE discovery_sites.status = 'pending' AND (discovery_sites.source = 'tools' OR excluded.source != 'tools')
          RETURNING status, first_seen`,
    args: [seenId(url), source, at, at, url],
  });
  const row = r.rows[0];
  if (row) return { status: String(row.status), added: String(row.first_seen) === at };
  if (source === "tools" && (await takeOver(db, { url, now }))) return { status: "pending", added: true };
  const existing = await seen(db, url);
  return { status: existing?.status ?? "pending", added: false };
}

/**
 * Marks a row dropped. A rechecked reason keeps the address and sets when to
 * look again; any other reason is final, and the address is kept.
 * @param {any} db
 * @param {{ url: string, reason: string, recheckAt?: Date | null, now?: Date }} o
 */
export async function drop(db, { url, reason, recheckAt = null, now = new Date() }) {
  const keep = RECHECKED_REASONS.has(reason);
  const logged = decisionLog({ status: "dropped", reason }, seenId(url), now.toISOString());
  if (logged) await db.execute(logged);
  await db.execute({
    sql: `UPDATE discovery_sites SET status = 'dropped', reason = ?, checked_at = ?, tries = tries + 1,
            recheck_at = ?
          WHERE id = ?`,
    args: [reason, now.toISOString(), keep && recheckAt ? recheckAt.toISOString() : null, seenId(url)],
  });
}
