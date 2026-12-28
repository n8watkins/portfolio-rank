// The database schema, applied by scripts/migrate.mjs at deploy time (before
// the new code serves) and by lib/db.ts ensureSchema() whenever a database is
// behind - a fresh local file, the end-to-end tests' throwaway database, or a
// deploy whose migration step didn't run. Plain JavaScript so both can import it.
//
// Changing the schema: add the statement or column below (only additive,
// idempotent changes). Every database applies it once: ensureSchema() compares
// the database's recorded fingerprint (a hash of every statement here,
// schemaFingerprint()) with this file's, so a change is noticed without anyone
// picking a number, and branches that each add tables combine without a
// version to agree on. Applying is safe to repeat: tables and indexes use IF
// NOT EXISTS and an existing column is skipped.
// SCHEMA_VERSION is kept as a record of the schema's history (what each number
// added); raising it is optional and no longer decides whether to migrate.

import { SESSION_TABLES } from "./session-revocation.mjs";
import { HIDDEN_INDEX } from "./hidden.mjs";
import { POLL_TABLES } from "./polls/schema.mjs";
import { GRADER_TABLES } from "./grader/schema.mjs";
import { GAME_TABLES } from "./games/schema.mjs";
import { CONTENT_TABLES } from "./content/schema.mjs";
import { SIGNIN_TABLES } from "./signin/schema.mjs";
import { NEWSLETTER_COLUMNS, NEWSLETTER_TABLES } from "./newsletter/schema.mjs";
import { PIPELINE_AFTER, PIPELINE_COLUMNS, PIPELINE_TABLES } from "./pipeline-schema.mjs";
import { GOAL_TABLES } from "./goals/schema.mjs";
import { DISCOVERY_AFTER, DISCOVERY_COLUMNS, DISCOVERY_TABLES } from "./discovery/sites.mjs";
import { TIER_COLUMNS, TIER_SCHEMA } from "./tiers-db.mjs";
import { SNAPSHOT_TABLE as LIMIT_SNAPSHOTS } from "./admin/limits.mjs";
import { FRESHNESS_TABLES } from "./freshness.mjs";
import { PSI_CALL_TABLES } from "./psi-calls.mjs";
import { REVIEW_COLUMNS, REVIEW_TABLES } from "./reviews/schema.mjs";
import { PROBLEM_REPORT_TABLES } from "./problem-reports/schema.mjs";
import { EVENT_TABLES } from "./events/schema.mjs";
import { PRESENCE_AUDIT_COLUMNS, PRESENCE_AUDIT_TABLES } from "./presence/audit/tables.mjs";
import { PRESENCE_PROFILE_TABLES } from "./presence/profile/schema.mjs";

// 2: the vote counters (COUNTERS below); 3: the polls tables (lib/polls/schema.mjs);
// 4: "grade my portfolio" (lib/grader/schema.mjs); 5: games, badges and
// claims (lib/games/schema.mjs), and the scope of one-time links; 6: the
// content engine's posts and content_runs (lib/content/schema.mjs); 7: a
// portfolio's latest face-offs by winner and by loser (/me); 8: the content
// engine's monthly Tavily credit counter (lib/content/tavily-credits.mjs); 9:
// the blog image library, the Workers AI neuron guard and the Pexels search
// counter (lib/content/schema.mjs); 10: an owner's removal is held a day
// first (portfolio_owner.remove_after); 11: the image library's queue edits
// and the posts that considered an image (lib/content/library.mjs); 12: "Write
// a draft now" jobs and the editor's guidelines (lib/content/jobs.mjs,
// lib/content/guidelines.mjs); 14: the blog automation's settings and topic
// queue (lib/content/automation.mjs); 15: a site's starting rating from its code score (tier_ratings.seed, lib/tiers.mjs seedFromScore). (13 is email sign-in's, on its own
// branch; whichever lands second takes the next number.) 16: the measurement
// events (lib/events/schema.mjs).
export const SCHEMA_VERSION = 16;

/** Tables and indexes, in order. */
const CREATE = [
  // Append-only vote log: source of truth, ELO is recomputable from it.
  // pair_key = direction-independent matchup id (see lib/elo.pairKey).
  `CREATE TABLE IF NOT EXISTS votes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    winner TEXT NOT NULL,
    loser TEXT NOT NULL,
    pair_key TEXT,
    rater_type TEXT NOT NULL DEFAULT 'anon',
    rater_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS votes_rater_idx ON votes (rater_id, created_at)`,
  // A portfolio's latest face-offs (/me) without reading the whole log.
  `CREATE INDEX IF NOT EXISTS votes_winner_idx ON votes (winner, id)`,
  `CREATE INDEX IF NOT EXISTS votes_loser_idx ON votes (loser, id)`,
  `CREATE TABLE IF NOT EXISTS ratings (
    url TEXT PRIMARY KEY,
    elo INTEGER NOT NULL DEFAULT 1200,
    votes INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS ratings_elo_idx ON ratings (elo DESC)`,
  // Per-site pipeline state: gate result + capture artifacts + diagnostics.
  // Written by pipeline/capture.mjs; feed.json stays the roster source.
  `CREATE TABLE IF NOT EXISTS portfolios (
    url TEXT PRIMARY KEY,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT,
    shot_key TEXT,
    meta TEXT,
    checked_at TEXT,
    captured_at TEXT
  )`,
  // Generic diagnostics cache (inspect:<url>, psi:<url>).
  `CREATE TABLE IF NOT EXISTS cache (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  // A "like" = a personal bookmark of a portfolio. Deliberately its own
  // table, separate from lists and from the ⭐ super-vote (lib/rater):
  // liking is a free, private signal that never touches ELO.
  `CREATE TABLE IF NOT EXISTS likes (
    rater_id TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (rater_id, url)
  )`,
  `CREATE INDEX IF NOT EXISTS likes_url_idx ON likes (url)`,
  `CREATE INDEX IF NOT EXISTS likes_rater_idx ON likes (rater_id, created_at)`,
  // Named, user-created collections. Every list gets a random slug so it
  // can be shared read-only at /list/<slug> when is_public = 1.
  `CREATE TABLE IF NOT EXISTS lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS lists_owner_idx ON lists (owner)`,
  // Membership rows: one (list_id, url) per entry, newest-first by added_at.
  `CREATE TABLE IF NOT EXISTS list_items (
    list_id INTEGER NOT NULL,
    url TEXT NOT NULL,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (list_id, url)
  )`,
  `CREATE INDEX IF NOT EXISTS list_items_list_idx ON list_items (list_id, added_at)`,
  // The matchup most recently served to each rater (practice visitors too),
  // and how many they drew in the current hour and day: a vote must be for
  // this pair, and redrawing is capped so nobody can fish for a chosen site.
  `CREATE TABLE IF NOT EXISTS matchups (
    rater_id TEXT PRIMARY KEY,
    pair_key TEXT,
    issued_at INTEGER,
    window_start INTEGER NOT NULL,
    draws INTEGER NOT NULL,
    day_start INTEGER,
    day_draws INTEGER NOT NULL DEFAULT 0
  )`,
  // Sessions an account ended early: "Sign out everywhere" and account deletion (lib/session-revocation.mjs).
  ...SESSION_TABLES,
  // Polls: tables, indexes and the vote-count trigger (lib/polls/schema.mjs).
  ...POLL_TABLES,
  // "Grade my portfolio": jobs, caps, report emails and links, the email gate (lib/grader/schema.mjs).
  ...GRADER_TABLES,
  // Games, badges and claims (lib/games/schema.mjs).
  ...GAME_TABLES,
  // The content engine: posts and each night's content work (lib/content/schema.mjs).
  ...CONTENT_TABLES,
  // Not here any more (owner, 2026-12-13, docs/DECISIONS.md): the retired AI comparison boards' tables
  // (site_ratings, rank_history, ranking_runs, comparisons) and the removed change detection's
  // (rating_resets, site_fingerprints). Nothing creates or reads them; a database that still has them
  // keeps them until scripts/retire-ai-ranking.mjs drops them.
  // The pipeline: end-of-day runs, owner alerts, the Gemini log and its
  // roll-up, replaced grades, people's grade requests and the model watch
  // (lib/pipeline-schema.mjs). Every table lives here, so a fresh restore
  // has the same tables as production.
  ...PIPELINE_TABLES,
  // The owner's goals: weekly progress and when each was reached (lib/goals/schema.mjs).
  ...GOAL_TABLES,
  // Sites found but not listed yet, one row each (lib/discovery/sites.mjs).
  ...DISCOVERY_TABLES,
  // Tiers by ELO: ratings, the histogram, the daily cutoffs and undo (lib/tiers-db.mjs; its triggers stay there).
  ...TIER_SCHEMA,
  // The admin Limits page's last measured values (lib/admin/limits.mjs).
  LIMIT_SNAPSHOTS,
  // Email sign-in: accounts and one-time links (lib/signin/schema.mjs).
  ...SIGNIN_TABLES,
  // Each site's re-measure request and refresh backoff, for when checks re-run (lib/freshness.mjs).
  ...FRESHNESS_TABLES,
  // PageSpeed calls made per Pacific day, for the admin limits page (lib/psi-calls.mjs).
  ...PSI_CALL_TABLES,
  // The blog newsletter: which posts became a Kit broadcast, and the owner's switch (lib/newsletter/schema.mjs; Kit keeps the list).
  ...NEWSLETTER_TABLES,
  // The owner's review queue of proposed status changes (lib/reviews/schema.mjs).
  ...REVIEW_TABLES,
  // Visitors' "Report a problem" notes about a profile, for the owner only (lib/problem-reports/schema.mjs).
  ...PROBLEM_REPORT_TABLES,
  // The measurement events: what people did, with nothing that names them (lib/events/schema.mjs).
  ...EVENT_TABLES,
  // Presence profiles: a signed-in GitHub account's profile and the files it uploaded (lib/presence/profile/schema.mjs).
  ...PRESENCE_PROFILE_TABLES,
  // Presence audits: an account's audits, the steps a running one narrates, and the daily count (lib/presence/audit/tables.mjs).
  ...PRESENCE_AUDIT_TABLES,
  // Which schema version this database has (see SCHEMA_VERSION).
  `CREATE TABLE IF NOT EXISTS schema_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`,
];

/** Columns added after a table was first created: [table, column definition]. */
const COLUMNS = [
  // Vote tables from before pair_key existed.
  ["votes", "pair_key TEXT"],
  // ELO points this vote moved, so undo reverts exactly what it applied.
  ["votes", "delta INTEGER"],
  // 1 for a Superstar super-vote (double weight, counts toward Most Loved).
  ["votes", "starred INTEGER NOT NULL DEFAULT 0"],
  // 1 for a practice vote converted at sign-in (/api/claim).
  ["votes", "claimed INTEGER NOT NULL DEFAULT 0"],
  // 1 when cast on the pair last drawn for its rater; only those can be claimed.
  ["votes", "served INTEGER NOT NULL DEFAULT 0"],
  // A list deleted moments ago, still restorable from the Undo toast.
  ["lists", "deleted_at TEXT"],
  // Written by the pipeline (pipeline/roster.mjs adds the same ones).
  ["portfolios", "ai_rubric TEXT"],
  ["portfolios", "delisted_at TEXT"],
  ["portfolios", "health TEXT"],
  ["portfolios", "health_reason TEXT"],
  ["portfolios", "health_fails INTEGER NOT NULL DEFAULT 0"],
  ["portfolios", "health_first_fail_at TEXT"],
  ["portfolios", "health_checked_at TEXT"],
  ["portfolios", "final_url TEXT"],
  ["portfolios", "capture_attempts INTEGER NOT NULL DEFAULT 0"],
  ["portfolios", "retry_at TEXT"],
  ["portfolios", "signals TEXT"],
  ["portfolios", "needs_review INTEGER NOT NULL DEFAULT 0"],
  // A site added through /add and captured by the nightly run while not on the list (pipeline/added.mjs).
  ["portfolios", "added_at TEXT"],
  ["email_accounts", "linked_to TEXT"],
  ["matchups", "day_start INTEGER"],
  ["matchups", "day_draws INTEGER NOT NULL DEFAULT 0"],
  // What a one-time link opens (lib/grader/links.mjs): a grade report or, for the games, a printable report.
  ["grade_links", "scope TEXT NOT NULL DEFAULT 'grade-link'"],
  // When an owner's removal takes effect: it is held a day first (lib/games/claims.mjs REMOVAL_HOLD_MS).
  ["portfolio_owner", "remove_after TEXT"],
  // When a removal's profile left the edge cache; null until the hourly purge works (lib/games/claims.mjs purgeRemovedProfiles).
  ["portfolio_owner", "purged_at TEXT"],
  // The pipeline's (lib/pipeline-schema.mjs).
  ...PIPELINE_COLUMNS,
  // A post's Kit broadcast and when Kit sends it (lib/newsletter/schema.mjs).
  ...NEWSLETTER_COLUMNS,
  // Tiers by ELO: face-off wins (lib/tiers-db.mjs).
  ...TIER_COLUMNS,
  // The owner's review queue: who undid an automatic apply, and when (lib/reviews/schema.mjs).
  ...REVIEW_COLUMNS,
  // Discovery's notes on a site it kept: not English, built from a template (lib/discovery/sites.mjs).
  ...DISCOVERY_COLUMNS,
  // The address to email when an audit ends (lib/presence/audit/tables.mjs).
  ...PRESENCE_AUDIT_COLUMNS,
];

/** Indexes that need the columns above. */
const AFTER = [
  // One vote per (rater, matchup), enforced by the database so concurrent
  // inserts can't slip past a check-then-insert race. NULL pair_keys (legacy
  // rows) are distinct under SQLite, so the index won't reject them.
  "CREATE UNIQUE INDEX IF NOT EXISTS votes_rater_pair_idx ON votes (rater_id, pair_key)",
  // The pipeline's (lib/pipeline-schema.mjs): the not-working pool's re-check times.
  ...PIPELINE_AFTER,
  // Only the hidden sites, so the app's hidden set never scans portfolios (lib/hidden.mjs).
  HIDDEN_INDEX,
  // Discovery's trial sites (lib/discovery/sites.mjs).
  ...DISCOVERY_AFTER,
];

/** The version recorded in this database; 0 when it has none yet. */
export async function schemaVersion(client) {
  try {
    const row = (await client.execute("SELECT v FROM schema_meta WHERE k = 'version'")).rows[0];
    return row ? Number(row.v) : 0;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return 0;
    throw e;
  }
}

// Vote counters (schema version 2): /top and the portfolio pages used to
// count rows of votes on every render, which reads the whole table each time
// (Turso bills every row scanned; docs/COSTS.md section C). Triggers keep the
// counts in the same transaction as every insert, delete or update of a
// vote, whoever writes it (the app, the AI judge, a claim or an undo), so
// they can't drift. The first migration fills them from the votes already
// there, in the same transaction that creates the triggers, guarded so it
// runs once.
//   vote_totals  k = 'all': every row of votes, practice ones too (pages show countedVotes, lib/leaderboard.ts)
//   star_counts  per site: votes it won with a star (Most Loved)
export const COUNTERS = [
  `CREATE TABLE IF NOT EXISTS vote_totals (k TEXT PRIMARY KEY, n INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS star_counts (url TEXT PRIMARY KEY, n INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS star_counts_n_idx ON star_counts (n DESC)`,
  `INSERT INTO star_counts (url, n)
     SELECT winner, COUNT(*) FROM votes
     WHERE starred = 1 AND NOT EXISTS (SELECT 1 FROM vote_totals WHERE k = 'all')
     GROUP BY winner`,
  // The count sits in a subquery: an aggregate always yields a row, so the
  // guard must decide whether there is a row at all (and the scan is skipped).
  `INSERT INTO vote_totals (k, n)
     SELECT 'all', (SELECT COUNT(*) FROM votes)
     WHERE NOT EXISTS (SELECT 1 FROM vote_totals WHERE k = 'all')`,
  `CREATE TRIGGER IF NOT EXISTS votes_count_insert AFTER INSERT ON votes BEGIN
     INSERT INTO vote_totals (k, n) VALUES ('all', 1) ON CONFLICT(k) DO UPDATE SET n = n + 1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS votes_count_delete AFTER DELETE ON votes BEGIN
     UPDATE vote_totals SET n = n - 1 WHERE k = 'all';
   END`,
  `CREATE TRIGGER IF NOT EXISTS votes_star_insert AFTER INSERT ON votes WHEN NEW.starred = 1 BEGIN
     INSERT INTO star_counts (url, n) VALUES (NEW.winner, 1) ON CONFLICT(url) DO UPDATE SET n = n + 1;
   END`,
  `CREATE TRIGGER IF NOT EXISTS votes_star_delete AFTER DELETE ON votes WHEN OLD.starred = 1 BEGIN
     UPDATE star_counts SET n = n - 1 WHERE url = OLD.winner;
   END`,
  `CREATE TRIGGER IF NOT EXISTS votes_star_update AFTER UPDATE OF starred, winner ON votes
     WHEN OLD.starred IS NOT NEW.starred OR OLD.winner IS NOT NEW.winner BEGIN
     UPDATE star_counts SET n = n - 1 WHERE OLD.starred = 1 AND url = OLD.winner;
     INSERT INTO star_counts (url, n) SELECT NEW.winner, 1 WHERE NEW.starred = 1
       ON CONFLICT(url) DO UPDATE SET n = n + 1;
   END`,
];

// FNV-1a over every statement, as text that can never read as a number (the
// schema_meta value column is an INTEGER column).
let fingerprint = null;
/** This file's schema, as a short hash of every statement and column. */
export function schemaFingerprint() {
  if (fingerprint) return fingerprint;
  const text = JSON.stringify([CREATE, COLUMNS, AFTER, COUNTERS]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  fingerprint = `s${h.toString(16).padStart(8, "0")}`;
  return fingerprint;
}

/** The fingerprint recorded in this database; null when it has none yet. */
export async function recordedFingerprint(client) {
  try {
    const row = (await client.execute("SELECT v FROM schema_meta WHERE k = 'fingerprint'")).rows[0];
    return row ? String(row.v) : null;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/** Whether this database already has exactly this file's schema applied. */
export async function schemaIsCurrent(client) {
  return (await recordedFingerprint(client)) === schemaFingerprint();
}

/** Brings a database up to this file's schema. Returns the columns it added. */
export async function migrate(client) {
  await client.batch(CREATE, "write");
  const added = [];
  for (const [table, column] of COLUMNS) {
    const name = column.split(" ")[0];
    const have = await client.execute({
      sql: "SELECT 1 FROM pragma_table_info(?) WHERE name = ?",
      args: [table, name],
    });
    if (have.rows.length > 0) continue;
    try {
      await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column}`);
      added.push(`${table}.${name}`);
    } catch (e) {
      // Another process added it between the check and the ALTER.
      if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
    }
  }
  for (const sql of AFTER) await client.execute(sql);
  // One transaction: the counters, their first fill and their triggers.
  await client.batch(COUNTERS, "write");
  await client.execute({
    sql: "INSERT INTO schema_meta (k, v) VALUES ('version', ?) ON CONFLICT(k) DO UPDATE SET v = MAX(v, excluded.v)",
    args: [SCHEMA_VERSION],
  });
  await client.execute({
    sql: "INSERT INTO schema_meta (k, v) VALUES ('fingerprint', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
    args: [schemaFingerprint()],
  });
  return added;
}
