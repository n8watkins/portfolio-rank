// Makes a copy of a database snapshot (scripts/backup-db.mjs) with nothing
// personal in it, to hand to a collaborator. docs/SHARING-DATA.md is the
// procedure.
//   node scripts/scrub-snapshot.mjs SNAPSHOT.json.gz [--out FILE] [--sqlite FILE]
//   node scripts/scrub-snapshot.mjs --check SCRUBBED.json.gz
// The output is a snapshot scripts/restore-db.mjs loads into an empty
// database; --sqlite also writes it as a plain SQLite file.
//
// An allow-list, never a block-list: only the tables named in KEEP pass, and
// within them only the columns named there; a table or a column added later
// is left out (a table) or blanked (a column) until someone reads it and adds
// it here. Sites whose owners removed them, or hid their grade
// (portfolio_owner), are removed from every kept table. Email addresses
// inside kept text (a portfolio's page text can quote one) are replaced.
// The output is checked before it is written (--check does the same on a
// file): no email address, GitHub or email-account id, session token, or
// column that looks personal.
import { gunzipSync, gzipSync } from "node:zlib";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { listKey } from "../pipeline/list-key.mjs";
import { SNAPSHOT_FORMAT, countsOf, restoreSnapshot, upgradeSnapshot } from "./lib/snapshot.mjs";

/**
 * Every table that may leave, with its columns and why. A column of a kept
 * table that is not listed is blanked (set to NULL) and reported.
 */
export const KEEP = {
  portfolios: {
    why: "the sites themselves: address, name, status, capture facts, the grade, health marks (no owner or account column exists)",
    columns: ["url", "name", "status", "reason", "shot_key", "meta", "checked_at", "captured_at", "ai_rubric", "delisted_at", "health", "health_reason", "health_fails", "health_first_fail_at", "health_checked_at", "final_url", "capture_attempts", "retry_at", "signals", "needs_review", "page_text", "facts", "facts_at", "added_at"],
  },
  tier_ratings: { why: "each site's tier rating and place (counts only, no voter)", columns: ["url", "mu", "sigma", "rating", "bucket", "faceoffs", "votes", "wins", "member", "seeded", "points", "gkey", "first", "seed", "tier", "dirty", "updated_at", "basis"] },
  tier_hist: { why: "how many sites sit in each tier bucket", columns: ["bucket", "n"] },
  tier_meta: { why: "tier bookkeeping (key, value)", columns: ["k", "v", "at"] },
  ratings: { why: "per-site rating totals, an aggregate of the votes (no rater)", columns: ["url", "elo", "votes", "updated_at"] },
  vote_totals: { why: "vote counters (key, count)", columns: ["k", "n"] },
  star_counts: { why: "star counter per site", columns: ["url", "n"] },
  rubric_history: { why: "earlier AI grades of a site (tier, rubric)", columns: ["id", "url", "model", "tier", "is_portfolio", "rubric", "judged_at", "replaced_at", "replaced_by_model"] },
  capture_changes: { why: "measured capture changes per site", columns: ["id", "url", "at", "captured_at", "old_v", "new_v", "old_signs", "new_signs", "old_chars", "new_chars", "lost", "measuring", "cleared_at"] },
  health_marks: { why: "health and dead-site marks per site", columns: ["url", "last_fail_at", "unknown_weeks", "unknown_last_at", "unknown_since", "pool_stage", "pool_started_at", "pool_next_at", "pool_since", "pool_health", "pool_checked_at", "pool_unclear", "purge_pending", "answers_at", "pool_first_at", "pool_held", "pool_held_at"] },
  health_returns: { why: "sites that came back from the archive", columns: ["id", "url", "at", "from_where", "reason", "since", "hidden"] },
  second_looks: { why: "whether a listed site answers from Cloudflare's network", columns: ["url", "asked_at", "looked_at", "answer"] },
  picture_deletes: { why: "sites whose pictures were deleted after 30 days hidden", columns: ["url", "shot_key", "hidden_since", "claimed_at", "deleted_at", "files", "error"] },
  site_freshness: { why: "public change checks of each site (hash, etag, dates)", columns: ["url", "hash", "raw", "etag", "last_modified", "assets", "checked_at", "attempted_at", "changed_at", "change_reason", "forced_at", "error"] },
  refresh_failures: { why: "failed re-measure attempts per site", columns: ["url", "attempts", "failed_at", "retry_at", "reason"] },
  psi_attempts: { why: "PageSpeed attempts per site and device", columns: ["url", "device", "at", "fails"] },
  discovery_sites: {
    why: "candidate sites found by discovery, with status, the filter's notes (language, template), the trial tag and which rules admitted it, the page's name, who cleared it and when it was listed",
    columns: ["id", "status", "reason", "source", "first_seen", "checked_at", "recheck_at", "tries", "url", "notes", "trial", "trial_rules", "name", "decided_by", "listed_at"],
  },
  schema_meta: { why: "the schema fingerprint, so the copy migrates cleanly", columns: ["k", "v"] },
};

/** Why a table is not in KEEP, for the table of left-out tables (anything else: "not on the allow-list"). */
export const LEFT_OUT_WHY = {
  votes: "rater ids",
  likes: "people's likes",
  lists: "people's lists",
  list_items: "people's lists",
  claims: "owner claims",
  claim_log: "claim log",
  portfolio_owner: "owner choices (used only to drop removed or hidden sites)",
  email_accounts: "email addresses",
  email_sends: "email log",
  email_outbox: "emails",
  email_signin_tokens: "sign-in links",
  newsletter_issues: "newsletter",
  newsletter_settings: "newsletter",
  newsletter_switch_log: "newsletter",
  grade_jobs: "visitor and network data",
  grade_emails: "email addresses",
  grade_links: "one-time links",
  grade_caps: "visitor counters",
  people_requests: "emails and names of requesters",
  poll_votes: "voter ids",
  polls: "poll data tied to votes",
  poll_options: "poll data tied to votes",
  poll_generations: "poll data",
  quizzes: "player data",
  quiz_guesses: "player data",
  quiz_plays: "player data",
  badges: "player data",
  badge_checks: "player data",
  player_counters: "player data",
  player_visits: "player data",
  gem_watch: "player data",
  problem_reports: "reporter ids",
  session_revocations: "session data",
  owner_alerts: "admin alerts",
  owner_news: "admin alerts",
  gemini_requests: "request log with prompts",
  gemini_daily: "admin log",
  status_reviews: "admin review queue",
  regrade_requests: "requester ids",
  rate_limits: "visitor counters",
  matchups: "rater state",
  tier_undo: "vote ids",
  site_ratings: "retired ranking table",
  rank_history: "retired ranking table",
  ranking_runs: "retired ranking table",
  comparisons: "retired ranking table",
  rating_resets: "retired ranking table",
  site_fingerprints: "retired ranking table",
  cache: "refetched on demand",
};

// Rows of kept tables that belong to a site are matched on these columns.
const URL_COLUMNS = ["url", "final_url"];

export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const CELL_PATTERNS = [
  ["an email address", EMAIL_RE],
  ["a GitHub or email-account id (gh:123, em:123)", /\b(?:gh|em):\d+/],
  // A token's value, not a cookie's name: the cookie check stores the names
  // of the cookies a portfolio sets (a site on Auth.js sets one called
  // "__Secure-next-auth.session-token"), and a name alone is no secret.
  ["a session token", /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|\b(?:pr_session|pr_anon|session-token)=[^;\s"',]+/i],
];
const COLUMN_PATTERN = /(^|_)(email|oauth|github_id|gh_id|login|rater_id|rater|session|token|password|secret|owner)(_|$)/i;

/** What looks personal in a snapshot: [{ where, what }], empty when clean. */
export function checkSnapshot(snap) {
  const found = [];
  for (const [table, t] of Object.entries(snap.tables ?? {})) {
    for (const c of t.columns) if (COLUMN_PATTERN.test(c)) found.push({ where: `${table}.${c}`, what: "a column that looks personal" });
    const seen = new Set();
    for (const row of t.rows) {
      row.forEach((cell, i) => {
        if (typeof cell !== "string") return;
        for (const [what, re] of CELL_PATTERNS) {
          const key = `${t.columns[i]}|${what}`;
          if (!seen.has(key) && new RegExp(re.source, re.flags.replace("g", "")).test(cell)) {
            seen.add(key);
            found.push({ where: `${table}.${t.columns[i]}`, what });
          }
        }
      });
    }
  }
  for (const s of snap.schema ?? []) if (!(s.table in (snap.tables ?? {}))) found.push({ where: s.name, what: "schema of a table that is not in the output" });
  return found;
}

/** The site keys whose owners removed them (or asked to), or hid their grade. */
export function removedSites(snap) {
  const t = snap.tables.portfolio_owner;
  if (!t) throw new Error("the snapshot has no portfolio_owner table, so removed sites cannot be found: refusing to scrub it");
  const ix = (c) => t.columns.indexOf(c);
  const keys = new Set();
  for (const r of t.rows) {
    const gone = r[ix("removed_at")] != null || r[ix("remove_after")] != null || Number(r[ix("hide_grade")] ?? 0) === 1;
    if (gone) keys.add(listKey(String(r[ix("url")])));
  }
  return keys;
}

/**
 * The scrubbed snapshot and a report: { snap, kept: {table: rows}, leftOut:
 * [{ table, why }], blanked: [{ table, column, why }], droppedRows, redacted }.
 */
export function scrubSnapshot(raw) {
  const input = upgradeSnapshot(raw);
  const removed = removedSites(input);
  const tables = {};
  const report = { kept: {}, leftOut: [], blanked: [], droppedRows: {}, redacted: {}, removedSites: removed.size };
  for (const [name, t] of Object.entries(input.tables)) {
    const rule = KEEP[name];
    if (!rule) {
      report.leftOut.push({ table: name, why: LEFT_OUT_WHY[name] ?? "not on the allow-list" });
      continue;
    }
    const ddl = input.schema.find((s) => s.type === "table" && s.name === name)?.sql ?? "";
    const columns = t.columns;
    const unlisted = columns.filter((c) => !rule.columns.includes(c));
    for (const c of unlisted) {
      if (new RegExp(`"?${c}"?\\s+\\w+[^,]*NOT NULL(?![^,]*DEFAULT)`, "i").test(ddl)) throw new Error(`${name}.${c} is not on the allow-list and cannot be blanked (NOT NULL): read it and add it to KEEP in scripts/scrub-snapshot.mjs`);
      report.blanked.push({ table: name, column: c, why: "new column, not on the allow-list" });
    }
    const urlAt = URL_COLUMNS.map((c) => columns.indexOf(c)).filter((i) => i >= 0);
    let dropped = 0;
    const rows = [];
    for (const row of t.rows) {
      if (urlAt.some((i) => typeof row[i] === "string" && removed.has(listKey(row[i])))) {
        dropped++;
        continue;
      }
      rows.push(
        row.map((cell, i) => {
          if (unlisted.includes(columns[i])) return null;
          if (typeof cell !== "string") return cell;
          const clean = cell.replace(EMAIL_RE, "[email removed]");
          if (clean !== cell) report.redacted[`${name}.${columns[i]}`] = (report.redacted[`${name}.${columns[i]}`] ?? 0) + 1;
          return clean;
        })
      );
    }
    if (dropped) report.droppedRows[name] = dropped;
    tables[name] = { columns, rows };
  }
  const schema = input.schema.filter((s) => s.table in tables && !(s.type === "trigger" && referencesOther(s.sql, tables)));
  const snap = { format: SNAPSHOT_FORMAT, exported_at: input.exported_at, scrubbed: true, schema, tables };
  report.kept = countsOf(snap);
  return { snap, report };
}

// A trigger that writes to a table the copy does not have would fail when it
// fires; the restore's migration puts the table back empty, but the trigger is
// the owner's bookkeeping for data that is not here, so it stays out.
function referencesOther(sql, tables) {
  const names = [...sql.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+"?(\w+)"?/gi)].map((m) => m[1]);
  return names.some((n) => !(n in tables));
}

export function formatReport({ report }) {
  const lines = ["KEPT (table, rows)"];
  for (const [t, n] of Object.entries(report.kept)) lines.push(`  ${t.padEnd(22)} ${String(n).padStart(8)}${report.droppedRows[t] ? `   (${report.droppedRows[t]} rows of removed or hidden sites dropped)` : ""}`);
  lines.push("", "LEFT OUT (table, reason)");
  for (const { table, why } of report.leftOut) lines.push(`  ${table.padEnd(22)} ${why}`);
  lines.push("", "BLANKED COLUMNS");
  if (!report.blanked.length) lines.push("  none");
  for (const b of report.blanked) lines.push(`  ${b.table}.${b.column}  ${b.why}`);
  lines.push("", "EMAIL ADDRESSES REPLACED IN TEXT (column, cells)");
  const red = Object.entries(report.redacted);
  if (!red.length) lines.push("  none");
  for (const [c, n] of red) lines.push(`  ${c}  ${n}`);
  lines.push("", `sites removed or hidden by their owners: ${report.removedSites}`);
  return lines.join("\n");
}

const readSnapshot = (file) => {
  const buf = readFileSync(file);
  return JSON.parse((file.endsWith(".gz") ? gunzipSync(buf) : buf).toString("utf8"));
};

async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const flagValues = new Set(["--out", "--sqlite", "--check"].map(arg).filter(Boolean));
  const positional = argv.find((a) => !a.startsWith("--") && !flagValues.has(a));
  const checkFile = arg("--check");
  if (checkFile) {
    const found = checkSnapshot(readSnapshot(checkFile));
    for (const f of found) console.error(`FOUND ${f.what} in ${f.where}`);
    console.log(found.length ? `${found.length} problem(s): do not hand this file out` : "clean: nothing that looks personal");
    return found.length ? 1 : 0;
  }
  if (!positional) {
    console.error("usage: node scripts/scrub-snapshot.mjs SNAPSHOT.json.gz [--out FILE] [--sqlite FILE]\n       node scripts/scrub-snapshot.mjs --check SCRUBBED.json.gz");
    return 1;
  }
  const out = arg("--out") ?? positional.replace(/(\.json(\.gz)?)?$/, ".scrubbed.json.gz");
  const sqlite = arg("--sqlite");
  for (const f of [out, sqlite].filter(Boolean)) {
    if (existsSync(f)) {
      console.error(`${f} already exists: remove it or choose another name`);
      return 1;
    }
  }
  const { snap, report } = scrubSnapshot(readSnapshot(positional));
  console.log(formatReport({ report }));
  const found = checkSnapshot(snap);
  if (found.length) {
    for (const f of found) console.error(`FOUND ${f.what} in ${f.where}`);
    console.error("the scrubbed copy still holds something personal: nothing was written");
    return 1;
  }
  const json = JSON.stringify(snap);
  writeFileSync(out, out.endsWith(".gz") ? gzipSync(json, { level: 9 }) : json);
  console.log(`\nchecked clean, wrote ${out}`);
  if (sqlite) {
    const db = createClient({ url: `file:${sqlite}` });
    await restoreSnapshot(db, snap, { migrate });
    db.close();
    console.log(`wrote ${sqlite}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.argv.slice(2)));
}
