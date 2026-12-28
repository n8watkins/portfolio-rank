// A signed-in account's own data: everything stored against its id, to
// download (accountData) or to delete at once (deleteAccount). The id is the
// rater id, "gh:<GitHub id number>" or "em:<email account id>" (lib/rater.ts).
//
// Kept on deletion, because they hold no one's identity: anonymous
// counts (game_totals, poll option counts; the vote count follows the log) and a
// portfolio's own state (a removal or hidden grade stays in force; the
// account is struck from who asked for it, and its GitHub name from the
// claim log's detail). The tier ranking drops the deleted
// votes at its next full rebuild, which replays the vote log
// (lib/tiers-store.mjs refreshTiers). A deleted grade's screenshots are the
// caller's to delete from the bucket (gradeShotKeys, before deleteAccount).
// The measurement events (lib/events) name the account only as a keyed hash
// of its id; the account's are found by that hash, downloaded and deleted
// with the rest.

import { keyedHash } from "./events/core.mjs";
import { manifestImages } from "./presence/audit/artifacts.mjs";
import { manifestPages } from "./presence/profile/pages.mjs";
import { OBJECT_KEYS, filesOf, getProfile } from "./presence/profile/store.mjs";

/** The rows that belong to an account, per table, as SQL over ?1 (the id). */
const OWN = [
  { table: "votes", where: "rater_id = ?1" },
  { table: "likes", where: "rater_id = ?1" },
  { table: "list_items", where: "list_id IN (SELECT id FROM lists WHERE owner = ?1)" },
  { table: "lists", where: "owner = ?1" },
  { table: "matchups", where: "rater_id = ?1" },
  { table: "poll_votes", where: "voter = ?1" },
  { table: "quiz_guesses", where: "player = ?1" },
  { table: "quiz_plays", where: "player = ?1" },
  { table: "player_counters", where: "player = ?1" },
  { table: "player_visits", where: "player = ?1" },
  { table: "gem_watch", where: "player = ?1" },
  { table: "badges", where: "player = ?1" },
  { table: "badge_checks", where: "player = ?1" },
  { table: "claims", where: "owner = ?1" },
  // Email accounts (lib/signin): pending sign-in links first, then the account with its address.
  // A GitHub account that an email account was merged into (lib/signin/link.mjs) takes both with it.
  { table: "email_signin_tokens", where: "email IN (SELECT email FROM email_accounts WHERE 'em:' || id = ?1 OR linked_to = ?1)" },
  { table: "email_accounts", where: "'em:' || id = ?1 OR linked_to = ?1" },
  { table: "github_emails", where: "gh_id = ?1" },
  // The presence profile and its uploads' records (lib/presence/profile). `files` is the keys of the files the rows
  // name in the private bucket: deleteAccount writes those down for deletion, and the caller deletes them there
  // (lib/presence/profile/store.mjs closeObjectKeys before deleteAccount, deleteClosedObjects after it).
  // The file's key in the bucket is never sent to a browser (lib/presence/profile/storage.ts), so the download leaves it out.
  { table: "presence_files", where: "rater_id = ?1", hide: ["object_key"], files: OBJECT_KEYS.presence_files },
  { table: "presence_upload_days", where: "rater_id = ?1" },
  { table: "presence_profiles", where: "rater_id = ?1" },
  // Times the admin took the public page down or allowed it again (lib/presence/profile/takedown.mjs); which admin stays out of the download.
  { table: "presence_takedowns", where: "rater_id = ?1", hide: ["actor"] },
  { table: "presence_invites", where: "rater_id = ?1" },
  // The account's presence audits (lib/presence/audit/tables.mjs), whose captures stored files too.
  { table: "presence_audit_steps", where: "audit_id IN (SELECT id FROM presence_audits WHERE rater_id = ?1)" },
  { table: "presence_audits", where: "rater_id = ?1", files: OBJECT_KEYS.presence_audits },
  { table: "presence_audit_days", where: "rater_id = ?1" },
];

/**
 * Grade requests made while signed in: the grader stores only a keyed hash
 * of the requester (lib/grader/server.ts keyed("visitor", id)), so these are
 * SQL over ?1 = that hash. The job's waiting emails, one-time links and
 * Gemini queue request (which can hold an email address) go with it, and are
 * listed before it so they are deleted first.
 */
const JOBS = "SELECT id FROM grade_jobs WHERE visitor = ?1";
const GRADE_OWN = [
  { table: "grade_emails", where: `job_id IN (${JOBS})` },
  { table: "grade_links", where: `job_id IN (${JOBS})` },
  { table: "people_requests", where: `(CASE WHEN json_valid(meta) THEN json_extract(meta, '$.grade_job') END) IN (${JOBS})` },
  { table: "grade_jobs", where: "visitor = ?1" },
];

/** Columns that name who did something to a portfolio: struck out, the record kept. */
const ACTORS = [
  { table: "claim_log", column: "actor" },
  { table: "regrade_requests", column: "requested_by" },
  { table: "portfolio_owner", column: "removed_by" },
];

const DELETED = "deleted-account";

async function hasTable(db, table) {
  const r = await db.execute({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", args: [table] });
  return r.rows.length > 0;
}

/** The screenshot keys of the account's grade requests (gradeVisitor as for accountData). */
export async function gradeShotKeys(db, gradeVisitor) {
  if (!gradeVisitor || !(await hasTable(db, "grade_jobs"))) return [];
  const r = await db.execute({ sql: "SELECT shot_key FROM grade_jobs WHERE visitor = ?1 AND shot_key IS NOT NULL", args: [gradeVisitor] });
  return r.rows.map((row) => String(row.shot_key));
}

/** The account's own rows as [{ table, where, args }]: by its id, and its grade requests by gradeVisitor. */
async function ownRows(db, id, gradeVisitor) {
  const out = [];
  for (const o of OWN) if (await hasTable(db, o.table)) out.push({ ...o, args: [id] });
  // The measurement events this account did, by the same keyed hash of its id that recorded them.
  if (await hasTable(db, "events")) out.push({ table: "events", where: "actor = ?1", args: [keyedHash("actor", id)] });
  if (gradeVisitor && (await hasTable(db, "grade_jobs"))) {
    for (const o of GRADE_OWN) if (await hasTable(db, o.table)) out.push({ ...o, args: [gradeVisitor] });
  }
  return out;
}

/**
 * Everything held about an account, as plain JSON: { account, exportedAt,
 * tables: { <table>: rows } }. Tables with nothing for it are left out.
 * gradeVisitor is the account's keyed grader id (keyed("visitor", id)).
 * @param {any} db
 * @param {string} id
 * @param {{ login?: string, now?: Date, gradeVisitor?: string }} [opts]
 */
export async function accountData(db, id, { login, now = new Date(), gradeVisitor } = {}) {
  const tables = {};
  for (const { table, where, args, hide = [] } of await ownRows(db, id, gradeVisitor)) {
    const r = await db.execute({ sql: `SELECT * FROM ${table} WHERE ${where}`, args });
    if (r.rows.length) tables[table] = r.rows.map((row) => Object.fromEntries(Object.entries({ ...row }).filter(([column]) => !hide.includes(column))));
  }
  for (const { table, column } of ACTORS) {
    if (!(await hasTable(db, table))) continue;
    const r = await db.execute({ sql: `SELECT * FROM ${table} WHERE ${column} = ?`, args: [id] });
    if (r.rows.length) tables[table] = r.rows.map((row) => ({ ...row }));
  }
  return { account: { id, login: login ?? null }, exportedAt: now.toISOString(), tables };
}

const FILE_LABELS = { photo: "Photo", resume: "Resume", linkedin: "LinkedIn" };

/**
 * What the account's data download cannot hold because it is a file: its
 * uploads, and the pictures and page copies its audits kept, each with the
 * address of the route that serves it to its owner. For the settings page.
 * @typedef {{ label: string, name: string, url: string }} StoredFile
 * @param {any} db
 * @param {string} id
 * @returns {Promise<{ profile: boolean, publicPage: string | null, files: StoredFile[], audits: { startedAt: string, pictures: StoredFile[], pages: StoredFile[] }[] }>}
 */
export async function accountFiles(db, id) {
  const slots = await filesOf(db, id);
  const files = Object.entries(FILE_LABELS)
    .map(([slot, label]) => ({ label, file: slots[slot] }))
    .filter(({ file }) => file)
    // Of a LinkedIn export only the text of its profile tables is stored, whatever the upload was called.
    .map(({ label, file }) => ({ label, name: file.format === "linkedin-text" ? "linkedin-profile.txt" : file.name, url: `/api/presence/files/${file.id}` }));
  const rows = (await db.execute({ sql: "SELECT id, capture, created_at FROM presence_audits WHERE rater_id = ? AND capture IS NOT NULL ORDER BY created_at DESC", args: [id] })).rows;
  const audits = rows
    .map((row) => {
      const { manifest } = JSON.parse(String(row.capture));
      const listed = (/** @type {Map<string, { id: string, label: string, key: string }>} */ kept) =>
        [...kept.values()].map(({ id: name, label, key }) => ({ label, name: key.slice(key.lastIndexOf("/") + 1), url: `/api/presence/audit/shots/${row.id}/${name}` }));
      return { startedAt: String(row.created_at), pictures: listed(manifestImages(manifest)), pages: listed(manifestPages(manifest)) };
    })
    .filter((audit) => audit.pictures.length + audit.pages.length > 0);
  const profile = await getProfile(db, id);
  return { profile: Boolean(profile), publicPage: profile?.visibility === "public" && !profile.takenDown ? `/u/${profile.handle}` : null, files, audits };
}

/**
 * Deletes an account's data in one transaction (a write batch: all of it or
 * none). Returns the rows deleted per table. gradeVisitor as for
 * accountData. Counters over votes (vote_totals, star_counts) follow the
 * deleted votes through their triggers (lib/schema.mjs COUNTERS), in the
 * same transaction. That transaction also writes down the files the rows name
 * in the private bucket (presence_file_deletes), so the hourly retry deletes
 * any the caller does not get to (lib/presence/profile/deletes.mjs).
 * @param {any} db
 * @param {string} id
 * @param {{ gradeVisitor?: string }} [opts]
 */
export async function deleteAccount(db, id, { gradeVisitor } = {}) {
  if (!/^(gh:\d+|em:[A-Za-z0-9_-]{16})$/.test(String(id))) throw new Error("not an account id");
  const own = await ownRows(db, id, gradeVisitor);
  const actors = [];
  for (const a of ACTORS) if (await hasTable(db, a.table)) actors.push(a);
  const withFiles = (await hasTable(db, "presence_file_deletes")) ? own.filter((o) => o.files) : [];
  const at = new Date().toISOString();
  const res = await db.batch(
    [
      // First, while the rows that name the files are still there.
      ...withFiles.map(({ files, args }) => ({ sql: `INSERT OR IGNORE INTO presence_file_deletes (object_key, added_at) SELECT object_key, ?2 FROM (${files})`, args: [...args, at] })),
      ...own.map(({ table, where, args }) => ({ sql: `DELETE FROM ${table} WHERE ${where}`, args })),
      // The claim log's detail also holds the GitHub name (lib/games/claims.mjs openClaim): struck while the rows still carry the id.
      ...(actors.some((a) => a.table === "claim_log")
        ? [{ sql: "UPDATE claim_log SET detail = json_set(detail, '$.login', ?1) WHERE actor = ?2 AND (CASE WHEN json_valid(detail) THEN json_extract(detail, '$.login') END) IS NOT NULL", args: [DELETED, id] }]
        : []),
      ...actors.map(({ table, column }) => ({ sql: `UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, args: [DELETED, id] })),
    ],
    "write"
  );
  return Object.fromEntries(own.map((o, i) => [o.table, res[withFiles.length + i].rowsAffected]));
}
