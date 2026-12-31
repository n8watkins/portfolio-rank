// lib/account.mjs: an account's data downloads whole and deletes at once,
// leaving other people's rows and the anonymous totals alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { accountData, accountFiles, deleteAccount, gradeShotKeys } from "../lib/account.mjs";
import { logClaim, openClaim } from "../lib/games/claims.mjs";
import { PEOPLE_TABLES, applyTables } from "../lib/pipeline-schema.mjs";
import { recordEvent } from "../lib/events/core.mjs";
import { addStep, queueAudit, setCapture } from "../lib/presence/audit/jobs.mjs";
import { AUDIT_KEY, auditKey } from "../lib/presence/keys.mjs";
import { LEAVE_ALONE_MS, deleteOrRemember, retryDeletes } from "../lib/presence/profile/deletes.mjs";
import { addInvite, isInvited } from "../lib/presence/profile/invites.mjs";
import { closeObjectKeys, countUpload, deleteClosedObjects, ensureProfile, presenceObjectKeys, updateProfile } from "../lib/presence/profile/store.mjs";
import { allowAgain, takeDown } from "../lib/presence/profile/takedown.mjs";
import { putFile } from "./helpers/presence-upload.mjs";

const ME = "gh:101";
const YOU = "gh:202";

async function seeded() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "account-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
  const now = new Date().toISOString();
  for (const who of [ME, YOU]) {
    await db.batch(
      [
        { sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES ('https://a.dev', 'https://b.dev', 'k', 'human', ?)", args: [who] },
        { sql: "INSERT INTO likes (rater_id, url) VALUES (?, 'https://a.dev')", args: [who] },
        { sql: "INSERT INTO lists (owner, name, slug) VALUES (?, 'Faves', ?)", args: [who, `s-${who}`] },
        { sql: "INSERT INTO list_items (list_id, url) SELECT id, 'https://a.dev' FROM lists WHERE owner = ?", args: [who] },
        { sql: "INSERT INTO matchups (rater_id, pair_key, issued_at, window_start, draws) VALUES (?, 'k', 1, 1, 1)", args: [who] },
        { sql: "INSERT INTO badges (player, badge, earned_at) VALUES (?, 'vote', ?)", args: [who, now] },
        { sql: "INSERT INTO player_counters (player, k, n) VALUES (?, 'shares', 2)", args: [who] },
        { sql: "INSERT INTO claims (url, owner, login, status, token, created_at, updated_at) VALUES ('https://a.dev', ?, 'me', 'verified', 't', ?, ?)", args: [who, now, now] },
        { sql: "INSERT INTO claim_log (at, url, actor, action) VALUES (?, 'https://a.dev', ?, 'verify')", args: [now, who] },
      ],
      "write"
    );
  }
  await db.execute("INSERT OR REPLACE INTO vote_totals (k, n) VALUES ('all', 2)");
  // A measurement event each, named only by a keyed hash of the account (lib/events).
  for (const who of [ME, YOU]) {
    await recordEvent(db, { name: "battle_completed", key: ["vote", who], actor: who, stage: "official", ua: "Mozilla/5.0 Chrome/131" }, { log: () => {} });
  }
  return db;
}

const count = async (db, sql, args) => Number((await db.execute({ sql, args })).rows[0].n);

test("download: everything held about the account, nobody else's", async () => {
  const db = await seeded();
  const data = await accountData(db, ME, { login: "me" });
  assert.equal(data.account.id, ME);
  for (const t of ["votes", "likes", "lists", "list_items", "matchups", "badges", "player_counters", "claims", "claim_log", "events"]) assert.equal(data.tables[t]?.length, 1, t);
  assert.ok(!JSON.stringify(data).includes(YOU));
});

test("delete: the account's rows are gone in one go; others stay; audit rows lose the name", async () => {
  const db = await seeded();
  const totals = await db.execute("SELECT k, n FROM vote_totals ORDER BY k");
  const deleted = await deleteAccount(db, ME);
  assert.equal(deleted.votes, 1);
  for (const [table, col] of [
    ["votes", "rater_id"],
    ["likes", "rater_id"],
    ["lists", "owner"],
    ["matchups", "rater_id"],
    ["badges", "player"],
    ["player_counters", "player"],
    ["claims", "owner"],
    ["claim_log", "actor"],
  ]) {
    assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, [ME]), 0, table);
    assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, [YOU]), 1, `${table} (someone else)`);
  }
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM list_items", []), 1, "only the other list's item");
  assert.equal(deleted.events, 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM events", []), 1, "only the other account's event");
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM claim_log WHERE actor = 'deleted-account'", []), 1);
  // The running vote count follows the log (a trigger), so it drops the deleted vote.
  assert.equal(await count(db, "SELECT n FROM vote_totals WHERE k = 'all'", []), Number(totals.rows.find((r) => r.k === "all").n) - 1);
  assert.deepEqual((await accountData(db, ME)).tables, {});
  await assert.rejects(deleteAccount(db, "anon:x"), /not an account id/);
});

// The grader keys a signed-in request by an HMAC of the account id (lib/grader/server.ts keyed).
const MY_VISITOR = "kMyVisitorHash000000a";
const YOUR_VISITOR = "kYourVisitorHash00000b";

async function withGrades(db) {
  await applyTables(db, PEOPLE_TABLES);
  const now = new Date().toISOString();
  for (const [job, visitor] of [["job-me", MY_VISITOR], ["job-you", YOUR_VISITOR]]) {
    await db.batch(
      [
        { sql: "INSERT INTO grade_jobs (id, url, site_key, status, visitor, network, shot_key, created_at, updated_at) VALUES (?, 'https://me.dev', 'me.dev', 'done', ?, 'net', ?, ?, ?)", args: [job, visitor, `private/grades/${job}`, now, now] },
        { sql: "INSERT INTO grade_emails (job_id, email, email_hash, status, created_at) VALUES (?, 'a@example.com', ?, 'waiting', ?)", args: [job, `h-${job}`, now] },
        { sql: "INSERT INTO grade_links (nonce_hash, job_id, expires_at) VALUES (?, ?, ?)", args: [`n-${job}`, job, now] },
        { sql: "INSERT INTO people_requests (kind, url, email, meta, status, created_at, updated_at) VALUES ('grade', 'https://me.dev', 'a@example.com', ?, 'queued', ?, ?)", args: [JSON.stringify({ grade_job: job }), now, now] },
      ],
      "write"
    );
  }
  // An owner's re-grade request, not a grade job's: never the account's to delete.
  await db.execute({ sql: "INSERT INTO people_requests (kind, url, meta, status, created_at, updated_at) VALUES ('regrade', 'https://me.dev', 'not json', 'queued', ?, ?)", args: [now, now] });
}

test("delete: the claim log loses the GitHub name too, and keeps the rest of each record", async () => {
  const db = await seeded();
  const now = new Date();
  await openClaim(db, { url: "https://c.dev", owner: ME, login: "my-github-name", token: "tok_mine_aaaaaaaaaaaa", now });
  await openClaim(db, { url: "https://c.dev", owner: YOU, login: "their-github-name", token: "tok_theirs_aaaaaaaaaa", now });
  // A detail that is not JSON, or holds no name, is left as it is.
  await logClaim(db, { url: "https://c.dev", actor: ME, action: "claim_review", detail: { claim: 7, method: "manual" }, now });
  await db.execute({ sql: "INSERT INTO claim_log (at, url, actor, action, detail) VALUES (?, 'https://d.dev', ?, 'odd', 'not json')", args: [now.toISOString(), ME] });

  await deleteAccount(db, ME);

  const rows = (await db.execute("SELECT url, actor, action, detail FROM claim_log WHERE action != 'verify' ORDER BY id")).rows.map((r) => [r.url, r.actor, r.action, r.detail]);
  assert.deepEqual(rows, [
    ["https://c.dev", "deleted-account", "claim_started", JSON.stringify({ login: "deleted-account" })],
    ["https://c.dev", YOU, "claim_started", JSON.stringify({ login: "their-github-name" })],
    ["https://c.dev", "deleted-account", "claim_review", JSON.stringify({ claim: 7, method: "manual" })],
    ["https://d.dev", "deleted-account", "odd", "not json"],
  ]);
});

test("download and delete: grade requests made while signed in are the account's too", async () => {
  const db = await seeded();
  await withGrades(db);
  const data = await accountData(db, ME, { gradeVisitor: MY_VISITOR });
  for (const t of ["grade_jobs", "grade_emails", "grade_links", "people_requests"]) assert.equal(data.tables[t]?.length, 1, t);
  assert.equal(data.tables.grade_jobs[0].id, "job-me");
  assert.ok(!JSON.stringify(data).includes("job-you"));

  // The screenshots to delete from the bucket, read before the rows go.
  assert.deepEqual(await gradeShotKeys(db, MY_VISITOR), ["private/grades/job-me"]);
  const deleted = await deleteAccount(db, ME, { gradeVisitor: MY_VISITOR });
  assert.equal(deleted.grade_jobs, 1);
  for (const [table, col] of [
    ["grade_jobs", "id"],
    ["grade_emails", "job_id"],
    ["grade_links", "job_id"],
    ["people_requests", "CASE WHEN json_valid(meta) THEN json_extract(meta, '$.grade_job') END"],
  ]) {
    assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = 'job-me'`, []), 0, table);
    assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = 'job-you'`, []), 1, `${table} (someone else)`);
  }
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM people_requests WHERE kind = 'regrade'", []), 1);
  assert.deepEqual((await accountData(db, ME, { gradeVisitor: MY_VISITOR })).tables, {});
});

test("delete: Most Loved star counts drop the deleted account's starred votes", async () => {
  const db = await seeded();
  await db.batch(
    [
      { sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred) VALUES ('https://c.dev', 'https://b.dev', 'k2', 'human', ?, 1)", args: [ME] },
      { sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred) VALUES ('https://c.dev', 'https://a.dev', 'k3', 'human', ?, 1)", args: [YOU] },
    ],
    "write"
  );
  assert.equal(await count(db, "SELECT n FROM star_counts WHERE url = 'https://c.dev'", []), 2);
  await deleteAccount(db, ME);
  assert.equal(await count(db, "SELECT n FROM star_counts WHERE url = 'https://c.dev'", []), 1);
});

// ---------------------------------------------------------------------------
// The presence profile and its audits (docs/legal/privacy.md "Your choices")
// ---------------------------------------------------------------------------

/** A profile with every kind of row an account can have, as the profile's and the audit's own code writes them. */
async function withPresence(db, who, login) {
  await addInvite(db, login);
  assert.equal(await isInvited(db, { raterId: who, login }), true);
  await ensureProfile(db, { raterId: who, login });
  await updateProfile(db, who, { display_name: `Name of ${login}`, headline: "One line." });
  await countUpload(db, who);
  await takeDown(db, { raterId: who, reason: `Reason about ${login}`, actor: "admin:owner" });
  await allowAgain(db, { raterId: who, actor: "admin:owner" });
  for (const [slot, format, text] of [["photo", "jpeg", null], ["resume", "pdf", `Resume text of ${login}`], ["linkedin", "linkedin-text", `LinkedIn text of ${login}`]]) {
    const { id, key } = fileKey(login, slot);
    await putFile(db, { id, raterId: who, slot, format, objectKey: key, name: `${slot}.${format === "linkedin-text" ? "zip" : format}`, bytes: 10, text });
  }
  const queued = await queueAudit(db, { raterId: who, plan: ["site"] });
  const shot = auditKey("test", queued.id, "site-desktop-top.jpg");
  const page = auditKey("test", queued.id, "site.html");
  await setCapture(db, queued.id, {
    status: "ready",
    manifest: { version: 1, site: { url: "https://www.ada.example/work", html: page, desktopTop: { id: "site-desktop-top", label: "First screen", key: shot }, phoneTop: null, desktopSections: [], phoneSections: [], portraits: [] }, also: [], keys: [shot, page] },
  });
  await addStep(db, queued.id, { seq: 0, stage: "site", kind: "log", by: "code", log: `Looking at ${login}'s site` });
  await db.execute({ sql: "UPDATE presence_audits SET result = ? WHERE id = ?", args: [JSON.stringify({ headline: `Verdict on ${login}` }), queued.id] });
  return { audit: queued.id, keys: [...["photo", "resume", "linkedin"].map((slot) => fileKey(login, slot).key), shot, page] };
}
const fileKey = (login, slot) => ({ id: `${login}-${slot}-id`.padEnd(22, "x"), key: `private/presence/test/${`${login}-${slot}`.padEnd(43, "x")}` });

/** What stays when an account goes: what each audit cost (lib/presence/audit/tables.mjs), and files the bucket has yet to delete (lib/presence/profile/schema.mjs). */
const NO_ACCOUNT = ["presence_audit_spend", "presence_file_deletes"];

/** Every presence table there is, but the ones that name no account. */
async function presenceTables(db) {
  const r = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'presence_%' ORDER BY name");
  return r.rows.map((x) => String(x.name)).filter((name) => !NO_ACCOUNT.includes(name));
}

test("download: the profile, uploads, their text, audits, steps and invite, whole and nobody else's", async () => {
  const db = await seeded();
  const mine = await withPresence(db, ME, "me-login");
  await withPresence(db, YOU, "you-login");
  const data = await accountData(db, ME, { login: "me-login" });
  // A presence table added later fails here until the download covers it.
  for (const table of await presenceTables(db)) assert.ok(data.tables[table]?.length, `${table} is in the download`);
  assert.equal(data.tables.presence_profiles[0].display_name, "Name of me-login");
  assert.deepEqual(data.tables.presence_files.map((f) => f.text).sort(), ["LinkedIn text of me-login", "Resume text of me-login", null].sort());
  assert.match(String(data.tables.presence_audits[0].result), /Verdict on me-login/);
  assert.match(String(data.tables.presence_audit_steps[0].step), /Looking at me-login's site/);
  assert.equal(data.tables.presence_invites[0].login, "me-login");
  const text = JSON.stringify(data);
  assert.ok(!text.includes("you-login") && !text.includes(YOU));
  assert.ok(!text.includes(fileKey("me-login", "resume").key), "an upload's key in the bucket stays on the server");

  // The files the JSON cannot hold, by the routes that serve them.
  const files = await accountFiles(db, ME);
  assert.equal(files.profile, true);
  assert.deepEqual(files.files.map((f) => [f.label, f.name, f.url]), [
    ["Photo", "photo.jpeg", `/api/presence/files/${fileKey("me-login", "photo").id}`],
    ["Resume", "resume.pdf", `/api/presence/files/${fileKey("me-login", "resume").id}`],
    ["LinkedIn", "linkedin-profile.txt", `/api/presence/files/${fileKey("me-login", "linkedin").id}`],
  ]);
  assert.deepEqual(files.audits.map((a) => a.pictures), [[{ label: "First screen", name: "site-desktop-top.jpg", url: `/api/presence/audit/shots/${mine.audit}/site-desktop-top` }]]);
  assert.deepEqual(files.audits.map((a) => a.pages), [[{ label: "Copy of the page, ada.example", name: "site.html", url: `/api/presence/audit/shots/${mine.audit}/page-copy-1` }]]);
  assert.deepEqual(await accountFiles(db, "gh:303"), { profile: false, publicPage: null, files: [], audits: [] });
  // The address of the page, only while it is public.
  await db.execute({ sql: "UPDATE presence_profiles SET visibility = 'private' WHERE rater_id = ?", args: [ME] });
  assert.equal((await accountFiles(db, ME)).publicPage, null);
  await db.execute({ sql: "UPDATE presence_profiles SET visibility = 'public' WHERE rater_id = ?", args: [ME] });
  assert.equal((await accountFiles(db, ME)).publicPage, "/u/me-login");
});

test("delete: no presence table keeps a row of the account, and every stored file is named for deletion", async () => {
  const db = await seeded();
  const mine = await withPresence(db, ME, "me-login");
  const yours = await withPresence(db, YOU, "you-login");
  assert.deepEqual((await presenceObjectKeys(db, ME)).sort(), [...mine.keys].sort());
  const before = await accountData(db, YOU);
  const spend = await count(db, "SELECT COUNT(*) AS n FROM presence_audit_spend");
  await deleteAccount(db, ME);
  for (const table of await presenceTables(db)) {
    const rows = JSON.stringify((await db.execute(`SELECT * FROM ${table}`)).rows.map((r) => ({ ...r })));
    for (const trace of [ME, "me-login", mine.audit]) assert.ok(!rows.includes(trace), `${table} still holds ${trace}`);
  }
  assert.deepEqual((await accountData(db, ME)).tables, {});
  assert.deepEqual((await accountData(db, YOU)).tables, before.tables, "someone else's data is untouched");
  assert.deepEqual((await presenceObjectKeys(db, YOU)).sort(), [...yours.keys].sort());
  // What each audit cost stays, and names no account.
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM presence_audit_spend"), spend);
  for (const table of NO_ACCOUNT) {
    const columns = (await db.execute(`PRAGMA table_info(${table})`)).rows.map((r) => String(r.name));
    assert.ok(columns.length > 0, table);
    assert.deepEqual(columns.filter((c) => /rater|login|email|name/.test(c)), [], table);
  }
});

/** The files written down for deletion from the bucket (lib/presence/profile/deletes.mjs). */
const writtenDown = async (db) => (await db.execute("SELECT object_key FROM presence_file_deletes ORDER BY object_key")).rows.map((r) => String(r.object_key));

/** When the hourly task may delete a file written down now. */
const later = () => Date.now() + LEAVE_ALONE_MS + 60_000;

/** A bucket holding a file for each key: what is left in it, the bucket as a store, and as one that refuses. */
function bucketOf(keys) {
  const left = new Set(keys);
  const refuses = async () => {
    throw new Error("the bucket is down");
  };
  return { left: () => [...left].sort(), store: { delete: async (gone) => gone.forEach((k) => left.delete(k)) }, down: { delete: refuses } };
}

test("delete: stopped right after the rows go, the account's files are written down, and the hourly clean-up deletes them", async () => {
  const db = await seeded();
  const mine = await withPresence(db, ME, "me-login");
  const yours = await withPresence(db, YOU, "you-login");
  // A capture that was cut off names its files in `keys`, some of them in its manifest too; one that is not JSON names none.
  const cutOff = "k".repeat(22);
  const [a, b, c] = ["a.jpg", "b.jpg", "c.html"].map((name) => auditKey("test", cutOff, name));
  for (const [id, capture] of [[cutOff, JSON.stringify({ status: "failed", keys: [a, b, null], manifest: { keys: [b, c] } })], ["n".repeat(22), "not json"]]) {
    await db.execute({ sql: "INSERT INTO presence_audits (id, rater_id, status, capture, created_at) VALUES (?, ?, 'failed', ?, ?)", args: [id, ME, capture, new Date().toISOString()] });
  }
  const files = [...mine.keys, a, b, c].sort();
  const bucket = bucketOf([...files, ...yours.keys]);

  assert.deepEqual((await closeObjectKeys(db, ME)).sort(), files);
  const deleted = await deleteAccount(db, ME);
  assert.deepEqual([deleted.presence_files, deleted.presence_audits], [3, 3], "the counts are of the rows deleted");
  // Nothing after that write ran.
  assert.deepEqual(await writtenDown(db), files, "each file once, and nobody else's");
  assert.equal(await retryDeletes(db, bucket.store, { now: later() }), files.length);
  assert.deepEqual([bucket.left(), await writtenDown(db)], [[...yours.keys].sort(), []]);
  assert.deepEqual((await presenceObjectKeys(db, YOU)).sort(), [...yours.keys].sort());
});

test("delete: an ordinary deletion empties the bucket, and only the audits' files are deleted once more; what the bucket refuses stays for the hourly clean-up", async () => {
  const db = await seeded();
  const mine = await withPresence(db, ME, "me-login");
  const yours = await withPresence(db, YOU, "you-login");
  const bucket = bucketOf([...mine.keys, ...yours.keys]);
  // A file a third person removed, which the bucket has yet to delete.
  const other = fileKey("third-login", "photo").key;
  await deleteOrRemember(db, null, [other]);
  /** As app/api/account/route.ts deletes an account. */
  const remove = async (who, store) => {
    const keys = await closeObjectKeys(db, who);
    await deleteAccount(db, who);
    return deleteClosedObjects(db, store, keys);
  };

  assert.equal(await remove(ME, bucket.store), null);
  // The audit was running, so its capture job may still be storing them (tests/presence-audit-job.test.mjs).
  const again = mine.keys.filter((key) => AUDIT_KEY.test(key));
  assert.equal(again.length, 2);
  assert.deepEqual([bucket.left(), await writtenDown(db)], [[...yours.keys].sort(), [...again, other].sort()]);

  assert.match((await remove(YOU, bucket.down)).message, /the bucket is down/);
  assert.deepEqual([bucket.left(), await writtenDown(db)], [[...yours.keys].sort(), [...yours.keys, ...again, other].sort()]);
  assert.equal(await retryDeletes(db, bucket.store, { now: later() }), yours.keys.length + again.length + 1);
  assert.deepEqual([bucket.left(), await writtenDown(db)], [[], []]);
});

test("delete: the rows go and their files are written down in one write, or neither happens", async () => {
  const db = await seeded();
  const mine = await withPresence(db, ME, "me-login");
  const before = await accountData(db, ME);
  await db.execute("CREATE TRIGGER refuse BEFORE DELETE ON presence_audit_days BEGIN SELECT RAISE(ABORT, 'refused'); END");
  await assert.rejects(deleteAccount(db, ME), /refused/);
  assert.deepEqual([(await accountData(db, ME)).tables, await writtenDown(db)], [before.tables, []]);
  await db.execute("DROP TRIGGER refuse");
  await deleteAccount(db, ME);
  assert.deepEqual([(await accountData(db, ME)).tables, await writtenDown(db)], [{}, [...mine.keys].sort()]);
});

test("delete: an account without uploads writes nothing down, and a database without the newer tables still deletes", async () => {
  const db = await seeded();
  const yours = await withPresence(db, YOU, "you-login");
  await ensureProfile(db, { raterId: ME, login: "me-login" });
  const none = await closeObjectKeys(db, ME);
  assert.equal((await deleteAccount(db, ME)).presence_profiles, 1);
  assert.deepEqual([none, await deleteClosedObjects(db, null, none), await writtenDown(db)], [[], null, []], "no bucket is asked either");

  for (const table of ["presence_audit_steps", "presence_audits"]) await db.execute(`DROP TABLE ${table}`);
  await deleteAccount(db, YOU);
  assert.deepEqual(await writtenDown(db), yours.keys.slice(0, 3).sort(), "without the audits' tables: the uploads");

  await ensureProfile(db, { raterId: ME, login: "me-login" });
  const { id, key } = fileKey("me-login", "resume");
  await putFile(db, { id, raterId: ME, slot: "resume", format: "pdf", objectKey: key, name: "cv.pdf", bytes: 10 });
  await db.execute("DROP TABLE presence_file_deletes");
  const deleted = await deleteAccount(db, ME);
  assert.deepEqual([deleted.presence_files, deleted.presence_profiles], [1, 1], "without the table to write them down in");
});
