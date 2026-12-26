// The admin's Capture problems list (lib/capture-problems.mjs): each group's
// rule on a migrated database, the record a worse re-capture writes (facts of
// the same version compared, a version change labelled as the measuring
// code), the plain-words reasons, the nightly alert (emailed only when a
// count rose since the last email), and the review row a blocked refresh
// writes (pipeline/capture.mjs refreshNeedsReview, lib/reviews/door.mjs
// blockedRefreshReview), which a later health check leaves in place; the
// phone-view-only bot check included.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import {
  ALERT_KEY,
  captureChange,
  captureProblemCondition,
  captureProblemConditions,
  captureProblemConditionsOrLog,
  alertBaseline,
  gapPassed,
  captureProblems,
  countsOfTitle,
  plainReason,
  recordCaptureChange,
} from "../lib/capture-problems.mjs";
import { recordRefreshFailure, refreshNeedsReview } from "../pipeline/capture.mjs";
import { BLOCKED_PREFIX, BOT_WALL_REASON, MEDIA_REVIEW_REASON, SHOWS_SITE_REASON } from "../pipeline/capture-blocked.mjs";
import { atTheDoor, closeBlockedRefreshReviews } from "../lib/reviews/door.mjs";
import { GROUPS, listReviews, decideReviews } from "../lib/reviews/store.mjs";
import { reconcileAlerts } from "../pipeline/alerts.mjs";
import { runHealthCheck } from "../pipeline/health.mjs";

let dir;
let db;
const SITE_TEXT = "Jane Doe, backend engineer. I build payment systems and developer tools that stay up at three in the morning. ".repeat(8);
const facts = (v, signs) => JSON.stringify({ v, resume: false, github: false, contact: false, internal_pages: 3, ...signs });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-problems-"));
  db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
});

after(() => {
  db?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const site = (url, cols) => {
  const row = { name: url.replace("https://", ""), status: "live", reason: "", shot_key: "k".repeat(16), captured_at: "2026-11-20 03:00:00", page_text: SITE_TEXT, facts: facts(2, {}), ...cols };
  const keys = Object.keys(row);
  return db.execute({ sql: `INSERT OR REPLACE INTO portfolios (url, ${keys.join(", ")}) VALUES (?, ${keys.map(() => "?").join(", ")})`, args: [url, ...keys.map((k) => row[k])] });
};
const urls = (rows) => rows.map((r) => r.url);

test("captureChange: a lost sign or most of the text is worse; the same facts are not", () => {
  const prev = { facts: facts(2, { resume: true, github: true }), chars: 2000 };
  assert.equal(captureChange(prev, { facts: facts(2, { resume: true, github: true }), chars: 1900 }), null);
  const c = captureChange(prev, { facts: facts(2, { resume: true }), chars: 400 });
  assert.deepEqual(c.lost, ["github", "text"]);
  assert.equal(c.measuring, false);
  // 30% of an old text over 500 characters.
  assert.equal(captureChange({ facts: null, chars: 501 }, { facts: null, chars: 151 }), null);
  assert.deepEqual(captureChange({ facts: null, chars: 501 }, { facts: null, chars: 150 }).lost, ["text"]);
  assert.equal(captureChange({ facts: null, chars: 500 }, { facts: null, chars: 10 }), null, "an old text of 500 characters or fewer is not compared");
  // A capture whose facts could not be measured keeps the old ones: nothing lost.
  assert.equal(captureChange(prev, { facts: null, chars: 2000 }), null);
});

test("captureChange: a loss that comes with a new facts version is the measuring code's", () => {
  const c = captureChange({ facts: facts(1, { contact: true }), chars: 900 }, { facts: facts(2, {}), chars: 900 });
  assert.deepEqual(c.lost, ["contact"]);
  assert.equal(c.measuring, true);
  assert.equal(c.oldV, 1);
  assert.equal(c.newV, 2);
});

test("recordCaptureChange: one open record per site, kept against its baseline, cleared when the sign is back", async () => {
  const url = "https://d-record.dev";
  await site(url, {});
  const now = 1_800_000_000_000;
  const had = { facts: facts(2, { resume: true }), chars: 1000 };
  const lost = { facts: facts(2, {}), chars: 1000 };
  assert.equal(await recordCaptureChange(db, { url, prev: had, next: lost, now }), "recorded");
  // The next capture still lacks it: compared with the open record's old values, it stays open (updated).
  assert.equal(await recordCaptureChange(db, { url, prev: lost, next: lost, now: now + 1 }), "recorded");
  let rows = (await db.execute({ sql: "SELECT * FROM capture_changes WHERE url = ?", args: [url] })).rows;
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].at), now + 1);
  assert.equal(rows[0].cleared_at, null);
  assert.deepEqual(JSON.parse(String(rows[0].lost)), ["resume"]);
  // Back again: cleared.
  assert.equal(await recordCaptureChange(db, { url, prev: lost, next: had, now: now + 2 }), "cleared");
  rows = (await db.execute({ sql: "SELECT * FROM capture_changes WHERE url = ? AND cleared_at IS NULL", args: [url] })).rows;
  assert.equal(rows.length, 0);
  assert.equal(await recordCaptureChange(db, { url, prev: had, next: had, now: now + 3 }), null);
});

test("recordCaptureChange: a version change is written as measuring, never as a problem", async () => {
  const url = "https://d-measuring.dev";
  await site(url, {});
  assert.equal(await recordCaptureChange(db, { url, prev: { facts: facts(1, { github: true }), chars: 800 }, next: { facts: facts(2, {}), chars: 800 }, now: 1 }), "measuring");
  const { D, measuring } = await captureProblems(db);
  assert.ok(!urls(D).includes(url));
  const m = measuring.find((r) => r.url === url);
  assert.ok(m);
  assert.match(m.reason.text, /lost its GitHub link/);
  assert.match(m.reason.text, /new measuring code \(facts v1 to v2\), so it is the code, not the site/);
});

test("group A: every refresh failure, newest first, with attempts, times and the phone-view reason in plain words", async () => {
  await site("https://a-old.dev", {});
  await site("https://a-new.dev", {});
  await recordRefreshFailure(db, "https://a-old.dev", "error: HTTP 503", new Date("2026-11-20T04:00:00Z"));
  await recordRefreshFailure(db, "https://a-new.dev", `error: ${BOT_WALL_REASON} (phone view)`, new Date("2026-11-22T04:00:00Z"));
  await recordRefreshFailure(db, "https://a-new.dev", `error: ${BOT_WALL_REASON} (phone view)`, new Date("2026-11-22T05:00:00Z"));
  // Only listed, live sites: a delisted one, one that is no longer live and a row with no site are left out.
  await site("https://a-delisted.dev", { delisted_at: "2026-11-21" });
  await site("https://a-pending.dev", { status: "pending" });
  for (const url of ["https://a-delisted.dev", "https://a-pending.dev", "https://a-gone.dev"]) await recordRefreshFailure(db, url, "error: HTTP 503", new Date("2026-11-22T06:00:00Z"));
  const { A, counts } = await captureProblems(db);
  assert.deepEqual(urls(A), ["https://a-new.dev", "https://a-old.dev"]);
  assert.equal(counts.A, 2);
  const row = A[0];
  assert.equal(row.attempts, 2);
  assert.equal(row.at, "2026-11-22T05:00:00.000Z");
  assert.ok(Date.parse(row.retryAt) > Date.parse(row.at));
  assert.equal(row.reason.phoneOnly, true);
  assert.equal(row.reason.kind, "bot");
  assert.match(row.reason.text, /only on our second visit at phone size; the desktop view showed the site/);
  assert.equal(row.onReview, false);
  assert.equal(row.capturedAt, "2026-11-20T03:00:00.000Z");
  assert.equal(A[1].reason.text, "The site answered with an error (HTTP 503).");
});

test("group B: listed sites with no good capture, not delisted ones or live ones", async () => {
  await site("https://b-dead.dev", { status: "dead", reason: "HTTP 404", shot_key: null, page_text: null, facts: null, checked_at: "2026-11-21 04:00:00", capture_attempts: 3, retry_at: "2026-11-25T04:00:00.000Z" });
  await site("https://b-wall.dev", { status: "error", reason: BOT_WALL_REASON, shot_key: null, page_text: null, facts: null, checked_at: "2026-11-22 04:00:00", capture_attempts: 1, needs_review: 1 });
  await site("https://b-gone.dev", { status: "error", reason: "HTTP 500", delisted_at: "2026-11-01", checked_at: "2026-11-22 05:00:00" });
  let { B } = await captureProblems(db);
  assert.deepEqual(urls(B), ["https://b-wall.dev", "https://b-dead.dev"]);
  // The needs_review flag alone is not the review list (the health check rewrites it); an open row is.
  assert.equal(B[0].onReview, false);
  await db.execute(`INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES ('bot-wall', 'https://b-wall.dev', 'bot_wall', 'hidden', 'review', 0, '{}', '2026-11-22')`);
  ({ B } = await captureProblems(db));
  assert.equal(B[0].onReview, true);
  assert.ok(B[0].reviewId > 0);
  assert.equal(B[0].reason.text, "A bot or security check stood in for the site.");
  assert.equal(B[1].attempts, 3);
  assert.equal(B[1].retryAt, "2026-11-25T04:00:00.000Z");
  assert.equal(B[1].capturedAt, null);
});

test("group C: a stored bot check, no words or under 200 characters; a good long capture and an unmeasured one are not", async () => {
  const before = (await captureProblems(db)).unmeasured;
  await site("https://c-wall.dev", { page_text: "Just a moment...\nVerifying you are human. This may take a few seconds.", facts: facts(2, { internal_pages: 0 }), captured_at: "2026-11-21 03:00:00" });
  await site("https://c-empty.dev", { page_text: "  ", captured_at: "2026-11-19 03:00:00" });
  await site("https://c-short.dev", { page_text: "Sam Lee. Designer.", captured_at: "2026-11-18 03:00:00" });
  // Captured before captures stored page text (#57): never measured, so not a bad capture; counted apart.
  await site("https://c-unmeasured.dev", { page_text: null, captured_at: "2026-11-01 03:00:00" });
  // A real portfolio that jokes about robots is not a wall.
  await site("https://c-fine.dev", { page_text: `${SITE_TEXT} I am definitely not a robot.`, captured_at: "2026-11-22 03:00:00" });
  const { C, unmeasured } = await captureProblems(db);
  const mine = C.filter((r) => r.url.startsWith("https://c-"));
  assert.deepEqual(urls(mine), ["https://c-wall.dev", "https://c-empty.dev", "https://c-short.dev"]);
  assert.equal(mine[0].reason.kind, "bot");
  assert.equal(mine[1].reason.text, "The capture read no text on the page.");
  assert.equal(mine[2].reason.text, "Only 18 characters of page text were stored.");
  assert.equal(unmeasured, before + 1);
});

test("group D: open same-version records, newest first, with the grade, health and review state", async () => {
  await site("https://d-worse.dev", { ai_rubric: JSON.stringify({ tier: "B", is_portfolio: true }), health: "suspect", health_reason: "HTTP 500" });
  await db.execute(`INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES ('t', 'https://d-worse.dev', 'signals_collapsed', 'ranked', 'remove', 0, '{}', '2026-11-22')`);
  await recordCaptureChange(db, { url: "https://d-worse.dev", prev: { facts: facts(2, { resume: true, contact: true }), chars: 3000 }, next: { facts: facts(2, {}), chars: 300 }, now: Date.parse("2026-11-22T06:00:00Z") });
  const { D } = await captureProblems(db);
  const row = D.find((r) => r.url === "https://d-worse.dev");
  assert.equal(row.reason.text, "The new capture lost its résumé and contact links and kept 300 of 3,000 characters of text.");
  // An older grade's letter is never shown (rubric v3, owner 2026-11-22).
  assert.deepEqual(row.grade, { state: "portfolio" });
  assert.equal(row.health, "suspect");
  assert.equal(row.onReview, true);
  assert.ok(row.reviewId > 0);
  assert.equal(D[0].url, "https://d-worse.dev", "newest first");
});

test("group D: a delisted site's open record is not listed", async () => {
  await site("https://d-delisted.dev", { delisted_at: "2026-11-21" });
  await recordCaptureChange(db, { url: "https://d-delisted.dev", prev: { facts: facts(2, { github: true }), chars: 3000 }, next: { facts: facts(2, {}), chars: 3000 }, now: Date.parse("2026-11-22T07:00:00Z") });
  const { D } = await captureProblems(db);
  assert.ok(!urls(D).includes("https://d-delisted.dev"));
});

test("the page's open count counts a site in two groups once", async () => {
  // A site whose re-capture failed (A) and whose stored capture is short (C).
  await site("https://two-groups.dev", { page_text: "Too short.", captured_at: "2026-11-02 03:00:00" });
  await recordRefreshFailure(db, "https://two-groups.dev", "error: HTTP 503", new Date("2026-11-01T04:00:00Z"));
  const p = await captureProblems(db);
  assert.ok(urls(p.A).includes("https://two-groups.dev") && urls(p.C).includes("https://two-groups.dev"));
  const rows = [...p.A, ...p.B, ...p.C, ...p.D];
  assert.equal(p.sites, new Set(urls(rows)).size);
  assert.ok(p.sites < rows.length);
});

test("plainReason: every kind of failure the re-capture saw, in plain words", () => {
  assert.equal(plainReason(`error: ${BLOCKED_PREFIX}still a gate or loader after the click-through`).kind, "cover");
  assert.equal(plainReason(`error: ${BLOCKED_PREFIX}12 words and no outbound links`).text, "Only 12 words on the page and no links to other sites.");
  assert.equal(plainReason(`error: ${MEDIA_REVIEW_REASON}`).kind, "media");
  assert.equal(plainReason("dead: renders blank").kind, "blank");
  assert.equal(plainReason("error: capture timed out after 300s").text, "Our capture timed out after 5 minutes.");
  assert.equal(plainReason(`error: ${BLOCKED_PREFIX}1 words and no outbound links`).text, "Only 1 word on the page and no links to other sites.");
  assert.equal(plainReason("dead: DNS resolution failed").text, "The address no longer leads anywhere (DNS resolution failed).");
  assert.equal(plainReason("error: connect timeout (nothing answers at the address)").text, "Nothing answers at the address (connect timeout).");
  for (const raw of ["error: ECONNREFUSED", "error: fetch failed: ECONNREFUSED"]) assert.equal(plainReason(raw).text, "The address refuses the connection (ECONNREFUSED).");
  assert.equal(plainReason("error: redirect count exceeded").text, "The address keeps redirecting and never shows a page.");
  // A reason nobody put into words yet is shown as it is.
  assert.equal(plainReason("error: something new").text, "Something new.");
  assert.equal(plainReason(null).text, "No reason recorded.");
});

test("plainReason: the browser's own error becomes one short sentence, without its address or call log", () => {
  const log = (what) => `error: page.goto: ${what}\nCall log:\n  - navigating to "https://jane.dev/", waiting until "load"\n`;
  assert.equal(plainReason(log("net::ERR_SSL_UNRECOGNIZED_NAME_ALERT at https://jane.dev/")).text, "The site's secure connection (https) fails (SSL_UNRECOGNIZED_NAME_ALERT).");
  assert.equal(plainReason(log("net::ERR_CERT_AUTHORITY_INVALID at https://jane.dev/")).text, "The site's secure connection (https) fails (CERT_AUTHORITY_INVALID).");
  assert.equal(plainReason(log("net::ERR_CONNECTION_RESET at https://jane.dev/")).text, "The site does not load (CONNECTION_RESET).");
  assert.equal(plainReason(log("Timeout 30000ms exceeded.")).text, "The page had not finished loading after 30 seconds.");
  const shot = plainReason("error: page.screenshot: Timeout 30000ms exceeded.\nCall log:\n  - taking page screenshot\n");
  assert.deepEqual([shot.text, shot.kind], ["The page loaded, but our browser could not take its picture.", "ours"]);
});

// The phone view never fails a capture any more (pipeline/capture.mjs narrowView), so none of its verdicts reaches here.
test("refreshNeedsReview: only a bot check or a dialog still covering the page", () => {
  assert.equal(refreshNeedsReview({ reason: BOT_WALL_REASON }), true);
  assert.equal(refreshNeedsReview({ reason: `${BLOCKED_PREFIX}still a dialog on top after the click` }), true);
  // What the owner did not ask for stays a refresh failure (group A lists it with its reason).
  for (const reason of [
    `${BLOCKED_PREFIX}still a gate or loader after the click-through`,
    `${BLOCKED_PREFIX}still a mode picker after the click`,
    MEDIA_REVIEW_REASON,
    `${SHOWS_SITE_REASON} (HTTP 403)`,
    `${BLOCKED_PREFIX}12 words and no outbound links`,
    "HTTP 503",
  ]) {
    assert.equal(refreshNeedsReview({ reason }), false, reason);
  }
});

/** The pending review rows of a site. */
const pendingOf = async (d, url) => (await d.execute({ sql: "SELECT * FROM status_reviews WHERE url = ? AND status = 'pending' ORDER BY id", args: [url] })).rows;

test("a blocked refresh writes one review row for a listed, graded site and leaves its capture alone", async () => {
  const url = "https://refresh-review.dev";
  await site(url, { ai_rubric: JSON.stringify({ tier: "B", is_portfolio: true }), captured_at: "2026-11-20 03:00:00" });
  const before = (await db.execute({ sql: "SELECT shot_key, page_text, facts, status, ai_rubric FROM portfolios WHERE url = ?", args: [url] })).rows[0];
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-22T04:00:00Z"), { needsReview: true });
  const row = (await db.execute({ sql: "SELECT shot_key, page_text, facts, status, ai_rubric, needs_review FROM portfolios WHERE url = ?", args: [url] })).rows[0];
  for (const k of ["shot_key", "page_text", "facts", "status", "ai_rubric"]) assert.equal(row[k], before[k], k);
  let rows = await pendingOf(db, url);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].grp, "recapture_blocked");
  assert.equal(GROUPS.recapture_blocked, "Re-capture blocked", "its own true label, not the never-captured bot wall's");
  assert.equal(rows[0].proposed, "review");
  assert.equal(rows[0].current, "ranked");
  assert.equal(rows[0].shot_key, before.shot_key, "the review page shows the stored capture");
  assert.match(String(rows[0].reason), /^A nightly re-capture of this listed site met a bot or security check instead of the site\. The stored capture from 2026-11-20 is kept, so the site stays listed with its grade/);
  assert.doesNotMatch(String(rows[0].reason), /never|no grader/);
  // It is on the review page and on the Capture problems page as such.
  assert.ok((await listReviews(db)).pending.some((r) => r.url === url));
  assert.equal((await captureProblems(db)).A.find((r) => r.url === url)?.onReview, true);
  // The next blocked refresh adds nothing while the row is open.
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-23T04:00:00Z"), { needsReview: true });
  assert.equal((await pendingOf(db, url)).length, 1);
  // Mark checked: decided. Another block of the same stored capture is the same episode: no new row.
  const [decided] = await decideReviews(db, { ids: [Number(rows[0].id)], action: "confirm", actor: "admin:test", onFeed: () => true, now: new Date("2026-11-23T05:00:00Z") });
  assert.equal(decided.ok, true);
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-24T04:00:00Z"), { needsReview: true });
  assert.equal((await pendingOf(db, url)).length, 0);
  // A later capture got through (captured_at moves), then a re-capture meets the wall again: the owner marked
  // this site's wall checked, so it holds and nothing is written (owner, 2026-11-23).
  await db.execute({ sql: "UPDATE portfolios SET captured_at = '2026-11-25 03:00:00' WHERE url = ?", args: [url] });
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-26T04:00:00Z"), { needsReview: true });
  assert.equal((await pendingOf(db, url)).length, 0, "his Mark checked holds");
  // The site then failed a real health check and came back from the temporary pool: he is asked once more.
  await db.execute({ sql: "INSERT INTO health_returns (url, at, from_where) VALUES (?, '2026-11-26T05:00:00.000Z', 'pool')", args: [url] });
  await db.execute({ sql: "UPDATE portfolios SET captured_at = '2026-11-26 06:00:00' WHERE url = ?", args: [url] });
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-26T07:00:00Z"), { needsReview: true });
  rows = await pendingOf(db, url);
  assert.equal(rows.length, 1);
  // And once a capture gets through, that row closes by itself.
  assert.equal(await closeBlockedRefreshReviews(db, url, { now: new Date("2026-11-27T04:00:00Z") }), 1);
  assert.equal((await pendingOf(db, url)).length, 0);
  assert.equal((await captureProblems(db)).A.find((r) => r.url === url)?.onReview, false);
});

test("a blocked refresh: a covering dialog is worded as such; phone-only, delisted and already-open sites get no new row", async () => {
  const dialog = "https://refresh-dialog.dev";
  await site(dialog, {});
  await recordRefreshFailure(db, dialog, `error: ${BLOCKED_PREFIX}still a dialog on top after the click`, new Date(), { needsReview: true });
  const [row] = await pendingOf(db, dialog);
  assert.match(String(row.reason), /was still covered by a dialog after we tried to close it\. The stored capture from 2026-11-20 is kept, so the site stays listed and nothing about it changes/);
  assert.equal(row.current, "listed", "not graded yet: listed, not ranked");
  const phone = "https://refresh-phone.dev";
  await site(phone, {});
  await recordRefreshFailure(db, phone, `error: ${BOT_WALL_REASON} (phone view)`, new Date(), { needsReview: false });
  assert.equal(Number((await db.execute({ sql: "SELECT needs_review FROM portfolios WHERE url = ?", args: [phone] })).rows[0].needs_review), 0);
  assert.equal((await pendingOf(db, phone)).length, 0);
  const delisted = "https://refresh-delisted.dev";
  await site(delisted, { delisted_at: "2026-11-21" });
  await recordRefreshFailure(db, delisted, `error: ${BOT_WALL_REASON}`, new Date(), { needsReview: true });
  assert.equal((await pendingOf(db, delisted)).length, 0);
  // One open case per site: a site already waiting on another row gets no second one.
  const open = "https://refresh-open.dev";
  await site(open, {});
  await db.execute({ sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES ('t', ?, 'signals_collapsed', 'ranked', 'remove', 0, '{}', '2026-11-22')`, args: [open] });
  await recordRefreshFailure(db, open, `error: ${BOT_WALL_REASON}`, new Date(), { needsReview: true });
  const rows = await pendingOf(db, open);
  assert.deepEqual(rows.map((r) => r.grp), ["signals_collapsed"]);
});

test("a grade at the door, read from the old stored capture, leaves a blocked re-capture's row open", async () => {
  // Listed and captured, not graded yet; its re-capture met a bot check.
  const url = "https://door-after-block.dev";
  await site(url, { captured_at: "2026-11-20 03:00:00" });
  await recordRefreshFailure(db, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-22T04:00:00Z"), { needsReview: true });
  assert.equal((await pendingOf(db, url)).length, 1);
  const row = (await db.execute({ sql: "SELECT url, name, shot_key, captured_at, meta, ai_rubric, page_text, facts, signals FROM portfolios WHERE url = ?", args: [url] })).rows[0];
  // Gemini says portfolio: a settled grade. It read the stored capture, so the block is not over.
  const door = await atTheDoor(db, {
    grade: { is_portfolio: true, tier: "B", judged_at: "2026-11-23T04:00:00.000Z" },
    row,
    now: new Date("2026-11-23T04:00:00Z"),
    autoApply: true,
    captureChecked: true,
    gradeStatements: async () => [],
  });
  assert.equal(door.outcome, "portfolio");
  const rows = await pendingOf(db, url);
  assert.deepEqual(rows.map((r) => r.grp), ["recapture_blocked"], "still pending");
  assert.equal(Number((await db.execute({ sql: "SELECT needs_review FROM portfolios WHERE url = ?", args: [url] })).rows[0].needs_review), 1, "and still marked");
});

test("a weekly health check after a blocked refresh leaves the site on the review list", async () => {
  // Its own database: the health check reads the whole feed it is given.
  const hdir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-problems-health-"));
  const hdb = createClient({ url: `file:${path.join(hdir, "db.sqlite")}` });
  try {
    await migrate(hdb);
    const url = "https://health-after-block.dev";
    await hdb.execute({
      sql: `INSERT INTO portfolios (url, name, status, reason, shot_key, captured_at, page_text, facts, ai_rubric, health)
            VALUES (?, 'Jane Doe', 'live', '', 'k0k0k0k0k0k0k0k0', '2026-11-20 03:00:00', ?, ?, ?, 'live')`,
      args: [url, SITE_TEXT, facts(2, {}), JSON.stringify({ tier: "B", is_portfolio: true })],
    });
    await recordRefreshFailure(hdb, url, `error: ${BOT_WALL_REASON}`, new Date("2026-11-22T04:00:00Z"), { needsReview: true });
    assert.equal(Number((await hdb.execute({ sql: "SELECT needs_review FROM portfolios WHERE url = ?", args: [url] })).rows[0].needs_review), 1);
    // The plain fetch gets the site with good signals, so the check writes needs_review = 0.
    const page = "<html><head><title>Jane Doe - Developer</title></head><body><h1>Jane Doe</h1><p>Hi, I'm Jane Doe. I build things for the web. <a href='https://github.com/x'>GitHub</a> Projects, resume, contact me.</p></body></html>";
    const fetchImpl = async (u) => ({ status: 200, ok: true, url: u, text: async () => page });
    await runHealthCheck({ db: hdb, feed: [{ name: "Jane Doe", url }], fetchImpl, now: new Date("2026-11-23T00:00:00Z"), log: () => {}, alerts: false, doorLimit: 0 });
    assert.equal(Number((await hdb.execute({ sql: "SELECT needs_review FROM portfolios WHERE url = ?", args: [url] })).rows[0].needs_review), 0, "the health check rewrote the flag");
    // The row is the record: still pending, and the page still says so.
    assert.equal((await pendingOf(hdb, url)).length, 1);
    const { A } = await captureProblems(hdb);
    assert.equal(A.find((r) => r.url === url)?.onReview, true);
  } finally {
    hdb.close();
    fs.rmSync(hdir, { recursive: true, force: true });
  }
});

test("the alert condition: the weekly summary with each group's count, its change and the link; quiet unless a count rose and the week is over", () => {
  const zero = { A: 0, B: 0, C: 0, D: 0 };
  assert.deepEqual(captureProblemCondition(zero, null), []);
  assert.deepEqual(captureProblemCondition(zero, { A: 5, B: 0, C: 0, D: 0 }), [], "all zero: nothing holds, the alert clears");
  const [c] = captureProblemCondition({ A: 70, B: 10, C: 9, D: 11 }, null, "https://portfoliorank.dev/");
  assert.equal(c.key, ALERT_KEY);
  assert.equal(c.kind, "problem");
  assert.equal(c.quiet, false, "never emailed before: it goes out");
  assert.equal(c.repeats, false);
  assert.equal(c.title, "Capture problems: A 70 · B 10 · C 9 · D 11 (weekly summary)");
  assert.equal(
    c.detail,
    "The weekly summary of capture problems.\nA. Refresh failed, old capture kept: 70.\nB. First capture failed: 10.\nC. Stored capture is bad: 9.\nD. Got worse on a re-capture: 11.\nhttps://portfoliorank.dev/admin/capture-problems"
  );
  assert.deepEqual(countsOfTitle(c.title), { A: 70, B: 10, C: 9, D: 11 });
  const told = { A: 70, B: 10, C: 9, D: 11 };
  assert.equal(captureProblemCondition(told, told)[0].quiet, true, "the same counts: quiet");
  assert.equal(captureProblemCondition({ A: 40, B: 10, C: 9, D: 11 }, told)[0].quiet, true, "a fall: quiet");
  const [up] = captureProblemCondition({ A: 60, B: 10, C: 9, D: 12 }, told, "", { sent: told });
  assert.equal(up.quiet, false, "D rose, even though A fell");
  assert.match(up.detail, /^The weekly summary of capture problems, with the change since the last email\.\n/);
  assert.match(up.detail, /\nA\. Refresh failed, old capture kept: 60, 10 fewer than in the last email \(70\)\.\n/);
  assert.match(up.detail, /\nB\. First capture failed: 10, the same as in the last email\.\n/);
  assert.match(up.detail, /\nD\. Got worse on a re-capture: 12, 1 more than in the last email \(11\)\.\n/);
  assert.equal(captureProblemCondition({ A: 60, B: 10, C: 9, D: 12 }, told, "", { sent: told, gapOver: false })[0].quiet, true, "inside the week: held");
});

test("gapPassed: seven days from the last email sent, by quota day", () => {
  assert.equal(gapPassed(null, "2026-11-23"), true);
  assert.equal(gapPassed("2026-11-23", "2026-11-29"), false);
  assert.equal(gapPassed("2026-11-23", "2026-11-30"), true);
});

test("alertBaseline: zero before any email and after a clear, the last email's counts after a send, else the lowest since", () => {
  const zero = { A: 0, B: 0, C: 0, D: 0 };
  const title = "Capture problems: A 100 · B 0 · C 0 · D 5 (weekly summary)";
  assert.deepEqual(alertBaseline(null, null), zero);
  assert.deepEqual(alertBaseline({ sent_title: null, sends: 0, cleared_at: null }, null), zero, "never emailed");
  assert.deepEqual(alertBaseline({ sent_title: title, sends: 1, cleared_at: "2026-11-24T05:00:00Z" }, { low: JSON.stringify({ A: 100, B: 0, C: 0, D: 5 }), sends: 1 }), zero, "cleared since");
  assert.deepEqual(alertBaseline({ sent_title: title, sends: 2, cleared_at: null }, { low: JSON.stringify({ A: 20, B: 0, C: 0, D: 0 }), sends: 1 }), { A: 100, B: 0, C: 0, D: 5 }, "an email went out since");
  assert.deepEqual(alertBaseline({ sent_title: title, sends: 2, cleared_at: null }, { low: JSON.stringify({ A: 20, B: 0, C: 0, D: 1 }), sends: 2 }), { A: 20, B: 0, C: 0, D: 1 }, "the lowest since");
});

/**
 * A database of its own and a run of nights, one a day from night 1 (2026-11-23): `night(n)` runs the
 * night's alert step for night n, `set(group, count)` sets a group's open problems to `count`.
 */
async function alertWorld(t, { failFirst = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-problems-week-"));
  const adb = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  t.after(() => {
    adb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await migrate(adb);
  const sent = [];
  let failures = failFirst;
  const email = { send: async (m) => (failures-- > 0 ? Promise.reject(new Error("gate refused")) : void sent.push(m)) };
  const set = async (g, n) => {
    if (g === "A") {
      await adb.execute("DELETE FROM refresh_failures");
      for (let i = 0; i < n; i++) {
        const url = `https://a${i}.dev`;
        await adb.execute({ sql: "INSERT OR IGNORE INTO portfolios (url, name, status, reason, shot_key, page_text) VALUES (?, 'x', 'live', '', 'k', ?)", args: [url, SITE_TEXT] });
        await recordRefreshFailure(adb, url, "error: HTTP 503", new Date("2026-11-22T04:00:00Z"));
      }
    } else if (g === "B") {
      await adb.execute("DELETE FROM portfolios WHERE url LIKE 'https://b%'");
      for (let i = 0; i < n; i++) await adb.execute({ sql: "INSERT INTO portfolios (url, name, status, reason) VALUES (?, 'x', 'error', 'HTTP 500')", args: [`https://b${i}.dev`] });
    } else {
      await adb.execute("DELETE FROM capture_changes");
      for (let i = 0; i < n; i++) {
        const url = `https://d${i}.dev`;
        await adb.execute({ sql: "INSERT OR IGNORE INTO portfolios (url, name, status, reason, shot_key, page_text) VALUES (?, 'x', 'live', '', 'k', ?)", args: [url, SITE_TEXT] });
        await recordCaptureChange(adb, { url, prev: { facts: facts(2, { github: true }), chars: 3000 }, next: { facts: facts(2, {}), chars: 3000 } });
      }
    }
  };
  // Noon UTC is the same quota day (Pacific) as its date.
  const night = async (n) => {
    const now = Date.parse("2026-11-23T12:00:00Z") + (n - 1) * 86400000;
    const { conditions } = await captureProblemConditionsOrLog(adb, { siteUrl: "https://portfoliorank.dev", now });
    return reconcileAlerts(adb, { conditions, now: new Date(now), email, to: "owner@example.com" });
  };
  return { set, night, sent };
}

test("weekly: 100 old problems are emailed once, then nothing while nothing rises", async (t) => {
  const w = await alertWorld(t);
  await w.set("A", 100);
  assert.deepEqual((await w.night(1)).sent, [ALERT_KEY]);
  assert.match(w.sent[0].subject, /^\[PortfolioRank\] Capture problems: A 100 · B 0 · C 0 · D 0 \(weekly summary\)$/);
  assert.match(w.sent[0].text, /This email comes at most once a week, and only when a count has gone up\./);
  for (let n = 2; n <= 15; n++) {
    const r = await w.night(n);
    assert.deepEqual(r.sent, [], `night ${n}`);
    assert.deepEqual(r.quiet, [ALERT_KEY], "shown to the admin as quiet");
    assert.deepEqual(r.cleared, []);
  }
  assert.equal(w.sent.length, 1);
});

test("weekly: rises on nights 1, 2 and 3 give one email", async (t) => {
  const w = await alertWorld(t);
  for (const n of [1, 2, 3]) {
    await w.set("B", n);
    await w.night(n);
  }
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].subject, /B 1 /);
});

test("weekly: a rise on night 2 that persists is emailed on night 8, with its change", async (t) => {
  const w = await alertWorld(t);
  await w.set("B", 1);
  await w.night(1);
  await w.set("B", 2);
  for (let n = 2; n <= 7; n++) assert.deepEqual((await w.night(n)).sent, [], `held on night ${n}`);
  assert.deepEqual((await w.night(8)).sent, [ALERT_KEY]);
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1].text, /B\. First capture failed: 2, 1 more than in the last email \(1\)\./);
});

test("weekly: a rise that is gone by night 8 sends nothing", async (t) => {
  const w = await alertWorld(t);
  await w.set("B", 2);
  await w.night(1);
  await w.set("B", 3);
  await w.night(2);
  await w.set("B", 2);
  for (let n = 3; n <= 10; n++) assert.deepEqual((await w.night(n)).sent, [], `night ${n}`);
  assert.equal(w.sent.length, 1);
});

test("weekly: a fall then a rise inside the week is emailed when the week is over", async (t) => {
  const w = await alertWorld(t);
  await w.set("A", 100);
  await w.night(1);
  await w.set("A", 20);
  await w.night(2);
  await w.set("A", 60);
  for (let n = 3; n <= 7; n++) assert.deepEqual((await w.night(n)).sent, [], `held on night ${n}`);
  assert.deepEqual((await w.night(8)).sent, [ALERT_KEY]);
  assert.match(w.sent[1].text, /A\. Refresh failed, old capture kept: 60, 40 fewer than in the last email \(100\)\./);
});

test("weekly: clear then reappear inside the week waits for the week", async (t) => {
  const w = await alertWorld(t);
  await w.set("D", 5);
  await w.night(1);
  await w.set("D", 0);
  assert.deepEqual((await w.night(2)).cleared, [ALERT_KEY], "it clears at zero");
  await w.set("D", 3);
  for (let n = 3; n <= 7; n++) assert.deepEqual((await w.night(n)).sent, [], `held on night ${n}`);
  assert.deepEqual((await w.night(8)).sent, [ALERT_KEY]);
  assert.match(w.sent[1].subject, /D 3 /);
  assert.deepEqual((await w.night(9)).sent, []);
});

test("weekly: a failed email is tried the next night and does not start the week", async (t) => {
  const w = await alertWorld(t, { failFirst: 1 });
  await w.set("B", 1);
  assert.deepEqual((await w.night(1)).unsent, [ALERT_KEY]);
  assert.deepEqual((await w.night(2)).sent, [ALERT_KEY], "tried again the next night");
  await w.set("B", 2);
  for (let n = 3; n <= 8; n++) assert.deepEqual((await w.night(n)).sent, [], `held on night ${n}: the week runs from night 2`);
  assert.deepEqual((await w.night(9)).sent, [ALERT_KEY]);
  assert.equal(w.sent.length, 2);
});

test("the alert: a failed read gives no conditions and says so, for the night to leave the alert as it was", async () => {
  const errors = [];
  const broken = { execute: async () => Promise.reject(new Error("D1 is down")) };
  const r = await captureProblemConditionsOrLog(broken, { log: (e) => errors.push(e) });
  assert.deepEqual(r, { conditions: [], failed: true });
  assert.deepEqual(errors, ["D1 is down"]);
  // On the shared database it reads the counts.
  const ok = await captureProblemConditionsOrLog(db, { siteUrl: "https://portfoliorank.dev" });
  assert.equal(ok.failed, false);
  assert.equal(ok.conditions[0].kind, "problem");
  assert.equal(ok.conditions[0].quiet, false);
  assert.deepEqual(ok.conditions, await captureProblemConditions(db, { siteUrl: "https://portfoliorank.dev" }));
});
