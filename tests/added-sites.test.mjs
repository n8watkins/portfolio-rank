// Sites added through "Add your portfolio" (/add) in the nightly run
// (pipeline/added.mjs): which ones tonight's capture takes, that the rows it
// writes stay off the list (so the roster sync never counts them as leaving
// it), the owner's review row, the daily Lighthouse queue taking them, and
// how far the profile says one is (lib/profile-next/added.mjs); and what
// adding a site does when discovery had it already (lib/discovery/sites.mjs).
// In-process: a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { ACTIVE, ensureRosterSchema } from "../pipeline/roster.mjs";
import { DISCOVERY_TABLES, STATUSES, TRIAL, addFound, addPending, adoptRedirects, reopenDue, seenForAdd, seenId, seenKey } from "../lib/discovery/sites.mjs";
import { FRESHNESS_TABLES } from "../lib/freshness.mjs";
import { PSI_CALL_TABLES } from "../lib/psi-calls.mjs";
import { REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { DISCOVERY_BATCH, confirmedRelists, decideReviews, ensureReviewSchema, listReviews, passesRule } from "../lib/reviews/store.mjs";
import { ADDED_BATCH, ADDED_PER_NIGHT, ADDED_REASON, addOn, addedQueue, addedReview, markAdded, queueAddedReviews } from "../pipeline/added.mjs";
import { recordCaptureFailure } from "../pipeline/capture.mjs";
import { cleanupTrial } from "../scripts/discovery-trial-cleanup.mjs";
import { prewarmQueue } from "../scripts/lib/prewarm.mjs";
import { addedState } from "../lib/profile-next/added.mjs";
import { purgeAddedProfiles } from "../lib/reviews/added.mjs";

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
const tonight = async (db) => urlsOf(await addedQueue(db, { listed: new Set(), excluded: [], now: NOW }));

test("a site discovery had only found, added through /add, is captured that night", async () => {
  const db = await tempDb();
  await ensureReviewSchema(db);
  const url = "https://alexkim.example/";
  await addFound(db, [{ url, source: "github" }], { now: new Date(NOW.getTime() - 5 * DAY) });
  assert.deepEqual(await tonight(db), [], "found is not added");
  // The two calls POST /api/add makes: is it on its way already, and, once its checks are done, add it.
  assert.equal(await seenForAdd(db, url), "not_added", "its checks run");
  assert.deepEqual(await add(db, url), { status: "pending", added: true });
  assert.deepEqual(await tonight(db), [url]);
  assert.equal(await seenForAdd(db, url), "added", "adding it again runs nothing");
});

// What discovery can have for a site: every status, who decided, and the owner's answer on its review row. Then what
// /add makes of it (docs/TOOLS.md "What happens to an added site").
const KNOWN = [
  ["found, never opened", { status: "found" }, "not_added"],
  ["found, and turned down in another review", { status: "found", review: "rejected", batch: "recheck" }, "not_added"],
  ["kept for the AI screen (retired)", { status: "screen" }, "not_added"],
  ["handed to the old grader (retired)", { status: "queued" }, "not_added"],
  ["graded by the old grader (retired)", { status: "graded" }, "not_added"],
  ["through discovery's checks", { status: "pending" }, "not_added"],
  ["cleared by discovery's rule", { status: "approved", by: "rule:discovery-clear" }, "not_added"],
  ["cleared by another rule", { status: "approved", by: "rule:another" }, "not_added"],
  ["held back by the trial's cleanup", { status: "held", by: "rule:discovery-clear" }, "not_added"],
  ["held back after the owner approved it", { status: "held", by: "admin:owner", review: "confirmed" }, "not_added"],
  ["dropped by a rule", { status: "dropped" }, "not_added"],
  ["waiting for the owner", { status: "review", review: "pending" }, "not_added"],
  ["its review row closed by a rule", { status: "review", review: "closed" }, "not_added"],
  ["ruled out by the owner, then undone", { status: "dropped", review: "pending" }, "not_added"],
  ["added before", { status: "pending", source: "tools" }, "added"],
  ["confirmed in another review only", { status: "review", review: "confirmed", batch: "recheck" }, "not_added"],
  ["listed", { status: "listed", by: "rule:discovery-clear" }, "joining"],
  ["listed after the owner had ruled it out", { status: "listed", review: "rejected" }, "joining"],
  ["approved by the owner", { status: "approved", by: "admin:owner" }, "joining"],
  ["approved, no decider kept", { status: "approved" }, "joining"],
  ["confirmed by the owner, not read yet", { status: "review", review: "confirmed" }, "joining"],
  ["applied on the review page, not read yet", { status: "review", review: "auto_applied" }, "joining"],
  ["ruled out by the owner, not read yet", { status: "review", review: "rejected" }, "left_off"],
  ["ruled out by the owner", { status: "dropped", review: "rejected" }, "left_off"],
  ["dropped as another row's site, or one the list has", { status: "dropped", reason: "duplicate" }, "left_off"],
];
const DAY_BEFORE = new Date(NOW.getTime() - DAY).toISOString();
/** A row of KNOWN with everything a stage can leave on it, its working data and its review row. */
async function put(db, url, { status, reason = "dead", source = "github", by = null, review = null, batch = DISCOVERY_BATCH }) {
  await db.execute({
    sql: `INSERT INTO discovery_sites (id, status, reason, source, first_seen, checked_at, recheck_at, tries, url, name, decided_by, trial, trial_rules)
          VALUES (?, ?, ?, ?, ?, ?, ?, 2, ?, 'Alex Kim', ?, ?, '["field:video"]')`,
    args: [seenId(url), status, reason, source, DAY_BEFORE, DAY_BEFORE, DAY_BEFORE, url, by, TRIAL],
  });
  await db.execute({ sql: "INSERT INTO discovery_work (id, data) VALUES (?, '{}')", args: [seenId(url)] });
  if (!review) return;
  await db.execute({
    sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, status, created_at) VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', ?, ?)",
    args: [batch, url, review, DAY_BEFORE],
  });
}
const row = async (db) => ({ ...(await db.execute("SELECT status, reason, source, first_seen, checked_at, recheck_at, tries, url, name, decided_by, trial, trial_rules FROM discovery_sites")).rows[0] });
const reviewRow = async (db) => (await db.execute("SELECT status, decided_by FROM status_reviews")).rows.map((r) => ({ ...r }));
const working = async (db) => (await db.execute("SELECT 1 FROM discovery_work")).rows.length;

test("adding a site discovery had: the checks run and tonight's capture takes it, unless it is on its way or the owner ruled it out", async () => {
  assert.deepEqual([...new Set(KNOWN.map(([, k]) => k.status))].sort(), [...STATUSES].sort(), "every status is in the table");
  const url = "https://alexkim.example/";
  for (const [what, known, stands] of KNOWN) {
    const db = await tempDb();
    await ensureReviewSchema(db);
    await put(db, url, known);
    const [before, review] = [await row(db), await reviewRow(db)];
    assert.equal(await seenForAdd(db, url), stands, what);
    const at = new Date(NOW.getTime() - 60 * 60000).toISOString();
    const answer = await add(db, url);
    if (stands === "not_added") {
      assert.deepEqual(answer, { status: "pending", added: true }, what);
      const clean = { reason: null, recheck_at: null, tries: 0, decided_by: null, trial: null, trial_rules: null };
      assert.deepEqual(await row(db), { ...before, ...clean, status: "pending", source: "tools", first_seen: at, checked_at: at }, what);
      assert.equal(await working(db), 0, `${what}: its working data is gone`);
      const closed = [{ status: "closed", decided_by: "rule:added-site" }];
      assert.deepEqual(await reviewRow(db), known.review === "pending" ? closed : review, `${what}: only a waiting review row is closed`);
      assert.equal(await seenForAdd(db, url), "added", `${what}: added once`);
    } else {
      assert.deepEqual(answer, { status: known.status, added: false }, what);
      assert.deepEqual(await row(db), stands === "added" ? { ...before, checked_at: at } : before, `${what}: left as it is`);
      assert.deepEqual([await reviewRow(db), await working(db)], [review, 1], `${what}: the owner's answer and its working data stay`);
    }
    assert.deepEqual(await tonight(db), stands === "not_added" || stands === "added" ? [url] : [], `${what}: tonight's capture`);
  }
});

test("discovery meeting a site of its own again that nobody added renews the day it was checked, and nothing else", async () => {
  const db = await tempDb();
  const again = (now) => addPending(db, { url: "https://alexkim.example/", source: "github", now });
  await again(new Date(DAY_BEFORE));
  const before = await row(db);
  assert.deepEqual(await again(NOW), { status: "pending", added: false });
  assert.deepEqual(await row(db), { ...before, checked_at: NOW.toISOString() });
});

test("the address a site was found at, once discovery moved it to the site's own one, is checked and never added as a second site", async () => {
  const db = await tempDb();
  await ensureReviewSchema(db);
  const [typed, own] = ["https://alexkim.example/", "https://alexkim.example/en"];
  await addFound(db, [{ url: typed, source: "github" }], { now: new Date(DAY_BEFORE) });
  await adoptRedirects(db, [{ from: seenKey(typed), url: own }], { now: new Date(DAY_BEFORE) });
  assert.equal(await seenForAdd(db, typed), "left_off", "its checks run");
  assert.deepEqual(await add(db, typed), { status: "dropped", added: false });
  assert.deepEqual(await tonight(db), []);
  // The site itself is the other row, which nobody added yet.
  assert.equal(await seenForAdd(db, own), "not_added");
  assert.deepEqual(await add(db, own), { status: "pending", added: true });
  assert.deepEqual(await add(db, typed), { status: "dropped", added: false });
  assert.deepEqual(await tonight(db), [own], "one site");
});

test("discovery's own jobs leave an added site alone: a due recheck and the trial's cleanup", async () => {
  const url = "https://alexkim.example/";
  for (const known of [{ status: "dropped" }, { status: "pending" }, { status: "review", review: "pending" }]) {
    const db = await tempDb();
    await ensureReviewSchema(db);
    await put(db, url, known);
    await add(db, url);
    assert.equal(await reopenDue(db, { now: NOW }), 0, `${known.status}: no recheck`);
    assert.equal((await cleanupTrial(db, { write: true, now: NOW })).counts.hold, 0, `${known.status}: not a trial site any more`);
    assert.deepEqual(await tonight(db), [url], known.status);
  }
});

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

test("an added site the nightly browser cannot take goes to the owner after its third try, without pictures, and gets them once a try works", async () => {
  const db = await tempDb();
  const [url, second] = ["https://blank.example", "https://covered.example"];
  const fail = (u) => recordCaptureFailure(db, u, u, "error", "renders blank", { added: true });
  for (const n of [1, 2]) {
    await fail(url);
    await fail(second);
    assert.equal(await queueAddedReviews(db, { now: NOW }), 0, `try ${n}`);
  }
  await fail(url);
  assert.equal(await queueAddedReviews(db, { now: NOW }), 1);
  await fail(url);
  assert.equal(await queueAddedReviews(db, { now: NOW }), 0, "asked once");
  const [r] = (await listReviews(db)).pending;
  assert.deepEqual([r.url, r.batch, r.proposed, r.agreed, r.shotKey], [url, ADDED_BATCH, "relist", false, null]);
  assert.match(r.reason, /could not take its pictures.*open the site yourself/);
  // A later try that works puts the pictures on the same row.
  await captured(db, url);
  assert.equal(await queueAddedReviews(db, { now: NOW }), 1);
  assert.equal(await queueAddedReviews(db, { now: NOW }), 0);
  const [same, ...others] = (await listReviews(db)).pending;
  assert.deepEqual([same.id, same.shotKey, same.reason, others.length], [r.id, `shots/${encodeURIComponent(url)}`, ADDED_REASON, 0]);

  // Confirmed without pictures it is listed like any other; its pictures never open the answered row again.
  await fail(second);
  await queueAddedReviews(db, { now: NOW });
  const { id } = (await listReviews(db)).pending.find((x) => x.url === second);
  assert.equal((await decideReviews(db, { ids: [id], action: "confirm", actor: "admin:owner", onFeed: () => false, now: NOW }))[0].ok, true);
  assert.deepEqual((await confirmedRelists(db)).map((x) => x.url), [second]);
  assert.equal(await addedReview(db, second), "approved");
  await captured(db, second);
  assert.equal(await queueAddedReviews(db, { now: NOW }), 0);
  assert.equal(await addedReview(db, second), "approved");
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
  assert.equal(addedState({ listed: true, captured: true, addedAt: null, checkedAt: {} }), null);
  const base = { listed: false, addedAt: "2026-12-12T09:00:00.000Z", checkedAt: { quick: Date.UTC(2026, 11, 12, 9, 1) } };
  assert.deepEqual(addedState({ ...base, captured: false }), { stage: "waiting", review: null, addedOn: "12 Dec 2026", checked: "The basics", checkedOn: "12 Dec 2026", retryOn: null });
  assert.equal(addedState({ ...base, captured: false, failedUntil: "2026-12-14 03:00:00" }).retryOn, "14 Dec 2026");
  assert.equal(addedState({ ...base, captured: true }).review, "waiting");
  assert.equal(addedState({ ...base, captured: true, review: "declined" }).review, "declined");
  // Without pictures the owner's answer counts all the same; that they were asked is not said, the browser tries again.
  const retrying = { ...base, captured: false, failedUntil: "2026-12-14 03:00:00" };
  assert.deepEqual(["waiting", "approved", "declined"].map((review) => addedState({ ...retrying, review }).review), [null, "approved", "declined"]);
  assert.equal(addedState({ ...retrying, review: "approved" }).stage, "retrying");
});

test("the profile's first step names the checks that have a result, and the day of the newest", () => {
  const of = (checkedAt) => {
    const { checked, checkedOn } = addedState({ listed: false, captured: false, addedAt: "2026-12-12T09:00:00.000Z", checkedAt });
    return [checked, checkedOn];
  };
  const [first, later] = [Date.UTC(2026, 11, 12, 9, 1), Date.UTC(2026, 11, 14, 9, 30)];
  assert.deepEqual(of({ quick: first, share: first, inspect: first, mobile: later, desktop: later }), ["The basics, the link preview and speed on a phone and a laptop", "14 Dec 2026"], "the daily refresh measures its speed again");
  assert.deepEqual(of({ quick: first, share: first, inspect: first, mobile: null, desktop: null }), ["The basics and the link preview", "12 Dec 2026"], "added past the day's speed checks");
  // Added by one free tool: that check alone.
  assert.deepEqual(of({ share: first }), ["The link preview", "12 Dec 2026"]);
  assert.deepEqual(of({ desktop: later }), ["Speed on a laptop", "14 Dec 2026"]);
  assert.deepEqual(of({ share: null, mobile: later }), ["Speed on a phone", "14 Dec 2026"]);
  assert.deepEqual(of({ quick: null }), [null, null], "no result is saved");
});

test("the profile of a site nobody added: no day it was added, no capture to come, checked only when checks are saved", () => {
  const base = { listed: false, captured: false, addedAt: null, checkedAt: {} };
  for (const forAdd of ["not_added", "joining", "left_off", "taken_off"]) {
    const none = { stage: forAdd, review: null, addedOn: null, checkedOn: null, retryOn: null, measured: false };
    assert.deepEqual(addedState({ ...base, forAdd }), none);
    assert.deepEqual(addedState({ ...base, forAdd, failedUntil: "2026-12-14 03:00:00" }), none, "no retry is promised");
    assert.deepEqual(addedState({ ...base, forAdd, captured: true, checkedAt: { mobile: Date.UTC(2026, 11, 12, 9, 1) } }), { ...none, checkedOn: "12 Dec 2026", measured: true });
  }
  assert.equal(addedState({ ...base, listed: true, forAdd: "joining" }), null, "on the list");
});

test("the profiles of sites added in the last two hours: each hour the app is asked for them, then the edge drops its copies", async () => {
  const db = await tempDb();
  await ensureReviewSchema(db);
  const url = (name) => `https://${name}.example/`;
  let calls = [];
  const hourly = (o = {}) => purgeAddedProfiles(db, { now: NOW, origin: async (u) => void calls.push(["ask", u]), purge: async (urls) => (calls.push(["drop", ...urls]), true), ...o });
  // Added before, found by discovery, and left off the list: none of them was added in the last two hours.
  await add(db, url("yesterday"), 121);
  await addPending(db, { url: url("discovery"), source: "github", now: new Date(NOW.getTime() - 10 * 60000) });
  await put(db, url("left-off"), { status: "dropped", reason: "duplicate" });
  await add(db, url("left-off"), 10);
  assert.deepEqual([await hourly(), calls], [{ purged: [], failed: [] }, []], "nothing to do");
  // Added within the two hours, one of them a site discovery had.
  await add(db, url("alexkim"), 119);
  await addFound(db, [{ url: url("danareyes"), source: "github" }], { now: new Date(NOW.getTime() - 5 * DAY) });
  await add(db, url("danareyes"), 1);
  const both = [url("danareyes"), url("alexkim")];
  const inOrder = [["ask", both[0]], ["ask", both[1]], ["drop", ...both]];
  assert.deepEqual([await hourly(), calls], [{ purged: both, failed: [] }, inOrder], "asked first: that is what renders an old page again");
  // A page the app fails to answer is dropped all the same, and a purge that is refused is told.
  calls = [];
  const down = async () => {
    throw new Error("no answer");
  };
  assert.deepEqual([await hourly({ origin: down }), calls], [{ purged: both, failed: [] }, [["drop", ...both]]]);
  assert.deepEqual(await hourly({ purge: async () => false }), { purged: [], failed: both });
  // The Worker's hourly purge calls it (worker/index.ts).
  const worker = fs.readFileSync(path.join(import.meta.dirname, "..", "worker", "index.ts"), "utf8");
  assert.match(worker, /await purgeAddedSites\(purgeTags, env, ctx, scheduledTime\);/);
  assert.match(worker, /purgeAddedProfiles\(database\(\), \{ now: new Date\(scheduledTime\), origin/);
});
