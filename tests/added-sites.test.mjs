// Sites added through "Add your portfolio" (/add) in the nightly run
// (pipeline/added.mjs): which ones tonight's capture takes, that the rows it
// writes stay off the list (so the roster sync never counts them as leaving
// it), the owner's review row, the daily Lighthouse queue taking them, and
// how far the profile says one is (lib/profile-next/added.mjs).
// In-process: a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { ACTIVE, ensureRosterSchema } from "../pipeline/roster.mjs";
import { DISCOVERY_TABLES, addPending } from "../lib/discovery/sites.mjs";
import { FRESHNESS_TABLES } from "../lib/freshness.mjs";
import { PSI_CALL_TABLES } from "../lib/psi-calls.mjs";
import { REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { listReviews, passesRule } from "../lib/reviews/store.mjs";
import { ADDED_BATCH, ADDED_PER_NIGHT, addOn, addedQueue, addedReview, markAdded, queueAddedReviews } from "../pipeline/added.mjs";
import { prewarmQueue } from "../scripts/lib/prewarm.mjs";
import { addedState } from "../lib/profile-next/added.mjs";

const NOW = new Date(Date.UTC(2026, 11, 13, 6, 0, 0));
const DAY = 86400000;

async function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "added-sites-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await ensureRosterSchema(db);
  for (const sql of [...DISCOVERY_TABLES, ...FRESHNESS_TABLES, ...PSI_CALL_TABLES]) await db.execute(sql);
  await db.execute(`CREATE TABLE IF NOT EXISTS portfolio_owner (url TEXT PRIMARY KEY, hide_grade INTEGER NOT NULL DEFAULT 0, removed_at TEXT, remove_after TEXT, removed_by TEXT, updated_at TEXT NOT NULL DEFAULT '')`);
  return db;
}
const add = (db, url, minutesAgo = 60) => addPending(db, { url, source: "tools", now: new Date(NOW.getTime() - minutesAgo * 60000) });
/** What a good capture writes (pipeline/capture.mjs). */
const captured = (db, url) =>
  db.execute({
    sql: "INSERT INTO portfolios (url, name, status, reason, shot_key, facts, captured_at) VALUES (?, ?, 'live', '', ?, '{}', datetime('now')) ON CONFLICT(url) DO UPDATE SET status = 'live', shot_key = excluded.shot_key",
    args: [url, url, `shots/${encodeURIComponent(url)}`],
  });
const urlsOf = (rows) => rows.map((r) => r.url);

test("tonight's capture takes added sites, oldest first, never a listed, captured, removed or waiting one", async () => {
  const db = await tempDb();
  await add(db, "https://older.example", 120);
  await add(db, "https://newer.example", 10);
  await add(db, "https://listed.example");
  await add(db, "https://done.example");
  await captured(db, "https://done.example");
  await add(db, "https://gone.example");
  await db.execute({ sql: "INSERT INTO portfolio_owner (url, removed_at) VALUES (?, ?)", args: ["https://gone.example", NOW.toISOString()] });
  // Not from /add: the discovery pipeline's own pending rows are not ours to capture.
  await addPending(db, { url: "https://found.example", source: "github", now: NOW });
  // A failed capture waits out its retry, then is taken again.
  await add(db, "https://failed-wait.example");
  await add(db, "https://failed-due.example");
  await db.execute({ sql: "INSERT INTO portfolios (url, status, retry_at) VALUES (?, 'failed', ?)", args: ["https://failed-wait.example", new Date(NOW.getTime() + DAY).toISOString()] });
  await db.execute({ sql: "INSERT INTO portfolios (url, status, retry_at) VALUES (?, 'failed', ?)", args: ["https://failed-due.example", new Date(NOW.getTime() - 1000).toISOString()] });

  const q = await addedQueue(db, { listed: new Set(["https://listed.example"]), now: NOW });
  assert.deepEqual(urlsOf(q), ["https://older.example", "https://failed-due.example", "https://newer.example"]);
  assert.ok(q.every((e) => e.added === true && e.name), "each entry is named and marked added");
  assert.equal((await addedQueue(db, { listed: new Set(), now: NOW, limit: 1 })).length, 1, "at most the night's limit");
  assert.ok(ADDED_PER_NIGHT > 0);
});

test("the nightly capture takes added sites only while /add is on (TOOLS_ENABLED, as the build reads it)", () => {
  const jsonc = (v) => () => `{ // the Worker\n "vars": { "TOOLS_ENABLED": "${v}" } }`;
  assert.equal(addOn({}, jsonc("false")), false);
  assert.equal(addOn({}, jsonc("true")), true);
  assert.equal(addOn({ TOOLS_ENABLED: "true" }, jsonc("false")), true, "the variable wins when set");
  assert.equal(addOn({ TOOLS_ENABLED: "false" }, jsonc("true")), false);
  assert.equal(addOn({}, () => { throw new Error("no file"); }), false);
  assert.equal(typeof addOn(), "boolean", "reads the repository's own wrangler.jsonc");
});

test("a database without the seen-set has no added sites", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "added-sites-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  assert.deepEqual(await addedQueue(db, { listed: new Set(), now: NOW }), []);
});

test("the rows an added site's capture writes stay off the list, so the list's jobs leave them alone", async () => {
  const db = await tempDb();
  await captured(db, "https://mine.example");
  await captured(db, "https://onlist.example");
  assert.equal(await markAdded(db, ["https://mine.example", "https://onlist.example"], { listed: new Set(["https://onlist.example"]), now: NOW }), 1);
  const row = (await db.execute("SELECT added_at, delisted_at FROM portfolios WHERE url = 'https://mine.example'")).rows[0];
  assert.equal(row.added_at, NOW.toISOString());
  assert.equal(row.delisted_at, NOW.toISOString());
  const listed = (await db.execute("SELECT added_at, delisted_at FROM portfolios WHERE url = 'https://onlist.example'")).rows[0];
  assert.equal(listed.added_at, null, "a listed site is never marked");
  // Marked again later: the first date stays.
  await markAdded(db, ["https://mine.example"], { listed: new Set(), now: new Date(NOW.getTime() + DAY) });
  assert.equal((await db.execute("SELECT added_at FROM portfolios WHERE url = 'https://mine.example'")).rows[0].added_at, NOW.toISOString());
  // The list's own jobs (ACTIVE) skip it.
  const active = await db.execute(`SELECT url FROM portfolios WHERE ${ACTIVE("portfolios")}`);
  assert.deepEqual(active.rows.map((r) => r.url), ["https://onlist.example"]);
});

test("a captured added site waits once for the owner's OK, and no rule applies it by itself", async () => {
  const db = await tempDb();
  await captured(db, "https://mine.example");
  await db.execute({ sql: "INSERT INTO portfolios (url, status, reason) VALUES (?, 'failed', 'timeout')", args: ["https://broken.example"] });
  await markAdded(db, ["https://mine.example", "https://broken.example"], { listed: new Set(), now: NOW });
  assert.equal(await queueAddedReviews(db, { now: NOW }), 1, "only the captured one");
  assert.equal(await queueAddedReviews(db, { now: NOW }), 0, "never twice");
  const { pending } = await listReviews(db);
  assert.equal(pending.length, 1);
  const r = pending[0];
  assert.equal(r.url, "https://mine.example");
  assert.equal(r.batch, ADDED_BATCH);
  assert.equal(r.proposed, "relist");
  assert.equal(r.current, "delisted");
  assert.equal(r.agreed, false, "not pre-ticked");
  assert.equal(passesRule(r).pass, false, "no model verdicts, so the owner decides");
  assert.equal(await addedReview(db, "https://mine.example"), "waiting");
  await db.execute("UPDATE status_reviews SET status = 'confirmed' WHERE url = 'https://mine.example'");
  assert.equal(await addedReview(db, "https://mine.example"), "approved");
  await db.execute("UPDATE status_reviews SET status = 'rejected' WHERE url = 'https://mine.example'");
  assert.equal(await addedReview(db, "https://mine.example"), "declined");
  assert.equal(await addedReview(db, "https://other.example"), null);
});

test("the daily Lighthouse refresh measures added sites (without the list-only polish lookup), not declined ones", async () => {
  const db = await tempDb();
  for (const sql of REVIEW_TABLES) await db.execute(sql);
  await captured(db, "https://mine.example");
  await captured(db, "https://declined.example");
  await markAdded(db, ["https://mine.example", "https://declined.example"], { listed: new Set(), now: NOW });
  await queueAddedReviews(db, { now: NOW });
  await db.execute("UPDATE status_reviews SET status = 'rejected' WHERE url = 'https://declined.example'");
  const q = await prewarmQueue(db, { active: ACTIVE, now: NOW.getTime() });
  assert.deepEqual(q, [{ url: "https://mine.example", devices: ["mobile", "desktop"], inspect: false }]);
});

test("the profile's steps: waiting, a failed capture with its retry date, then measured and the owner's answer", () => {
  assert.equal(addedState({ listed: true, captured: true, addedAt: null, checkedAt: null }), null);
  const base = { listed: false, addedAt: "2026-12-12T09:00:00.000Z", checkedAt: Date.UTC(2026, 11, 12, 9, 1) };
  assert.deepEqual(addedState({ ...base, captured: false }), { stage: "waiting", review: null, addedOn: "12 Dec 2026", checkedOn: "12 Dec 2026", retryOn: null });
  assert.equal(addedState({ ...base, captured: false, failedUntil: "2026-12-14 03:00:00" }).retryOn, "14 Dec 2026");
  assert.equal(addedState({ ...base, captured: true }).review, "waiting");
  assert.equal(addedState({ ...base, captured: true, review: "declined" }).review, "declined");
});
