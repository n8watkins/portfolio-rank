// Sites added through "Add your portfolio" (/add) when things go wrong
// (pipeline/added.mjs, pipeline/capture.mjs, pipeline/roster.mjs):
//   - a nightly run killed in the middle of its queue (the job's time limit or
//     a cancel): the real capture, in headless Chromium against local pages,
//     marks each added site's row added and off the list in its own write, so
//     the roster sync never counts it as a listed site leaving the list, it
//     is never counted as listed, and the next night reviews or retries it;
//     a row an older capture left unmarked is healed;
//   - a site we took off the list (data/excluded.json): the nightly capture
//     never takes it through /add, and the purge never deletes an added site
//     while it waits for the owner's review, so the old loop (purged after 30
//     days, captured again, purged again, the review left naming deleted
//     pictures) cannot start.
// A throwaway database; nothing leaves the machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { captureSite, recordBrowserCrash } from "../pipeline/capture.mjs";
import { LISTED_NOT_DOWN, MIN_ROSTER, ensureRosterSchema, purgeDelisted, syncRoster } from "../pipeline/roster.mjs";
import { ensureFreshnessSchema } from "../lib/freshness.mjs";
import { ensureCaptureProblemSchema } from "../lib/capture-problems.mjs";
import { DISCOVERY_TABLES, addPending } from "../lib/discovery/sites.mjs";
import { REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { ensureTierSchema, writeTierMeta } from "../lib/tiers-db.mjs";
import { ADDED_BATCH, addedQueue, addedReview, healAdded, queueAddedReviews, readExcluded } from "../pipeline/added.mjs";
import { exclusionIndex, exclusionMessage, exclusionOf } from "../lib/excluded-sites.mjs";

const DAY = 86400000;
const SITE = `<!doctype html><title>Jane Doe</title><body style="font:18px system-ui;max-width:800px;margin:40px auto">
<h1>Jane Doe</h1><h2>Backend engineer</h2>
<p>${"I build payment systems and developer tools that stay up at three in the morning. ".repeat(6)}</p>
<ul><li><a href="https://code.invalid/jane/ledger">Ledger</a>: a double-entry ledger in Go.</li></ul>
<p><a href="https://social.invalid/jane">Profile</a></p></body>`;

async function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "added-safety-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await ensureRosterSchema(db);
  await ensureFreshnessSchema(db);
  await ensureCaptureProblemSchema(db);
  for (const sql of [...DISCOVERY_TABLES, ...REVIEW_TABLES]) await db.execute(sql);
  await db.execute(`CREATE TABLE IF NOT EXISTS portfolio_owner (url TEXT PRIMARY KEY, hide_grade INTEGER NOT NULL DEFAULT 0, removed_at TEXT, remove_after TEXT, removed_by TEXT, updated_at TEXT NOT NULL DEFAULT '')`);
  return { db, dir };
}
/** A feed of MIN_ROSTER listed sites (the roster sync refuses a smaller one), all with rows. */
async function listedFeed(db) {
  const feed = Array.from({ length: MIN_ROSTER }, (_, i) => ({ name: `Person ${i}`, url: `https://listed${i}.example` }));
  for (const p of feed) await db.execute({ sql: "INSERT INTO portfolios (url, name, status) VALUES (?, ?, 'live')", args: [p.url, p.name] });
  return feed;
}
const row = async (db, url) => (await db.execute({ sql: "SELECT status, added_at, delisted_at, shot_key FROM portfolios WHERE url = ?", args: [url] })).rows[0];
const countedListed = async (db, url) => Number((await db.execute({ sql: `SELECT COUNT(*) AS n FROM portfolios WHERE url = ? AND ${LISTED_NOT_DOWN()}`, args: [url] })).rows[0].n);

let server;
let browser;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/jane") return res.writeHead(200, { "content-type": "text/html" }).end(SITE);
    res.writeHead(404, { "content-type": "text/html" }).end("not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ args: ["--mute-audio"] });
});
after(async () => {
  await browser?.close();
  server?.close();
});

test("a run killed mid-queue: each added site's row is already marked, so the sync, the stats and the next night treat it right", async () => {
  const { db, dir } = await tempDb();
  await ensureTierSchema(db);
  await writeTierMeta(db, { n: 0, cutoffs: [], hist: [], perPoint: 4, medians: null, pointsHist: [], at: "2026-11-22T00:00:00Z" });
  const feed = await listedFeed(db);
  const listed = new Set(feed.map((p) => p.url));
  const good = `${base}/jane`;
  const broken = `${base}/missing`;
  const crashed = "https://crashed.example";
  for (const u of [good, broken, crashed]) await addPending(db, { url: u, source: "tools", now: new Date(Date.now() - DAY) });
  const queue = await addedQueue(db, { listed, excluded: [] });
  assert.deepEqual(queue.map((e) => e.url).sort(), [broken, crashed, good].sort());

  // The night's captures, one good and one failed, and a site that took the browser down; then the job is
  // killed: markAdded and queueAddedReviews after the queue never run.
  const entry = (u) => queue.find((e) => e.url === u);
  const out = await captureSite(browser, entry(good), { db, s3: null, root: dir });
  assert.match(out, /^live/, out);
  const failed = await captureSite(browser, entry(broken), { db, s3: null, root: dir });
  assert.doesNotMatch(failed, /^live/, failed);
  await recordBrowserCrash(db, entry(crashed));

  for (const u of [good, broken, crashed]) {
    const r = await row(db, u);
    assert.ok(r.added_at, `${u}: added_at in the capture's own write`);
    assert.equal(r.delisted_at, r.added_at, `${u}: off the list in the same write`);
    assert.equal(await countedListed(db, u), 0, `${u}: never counted as a listed site`);
  }
  assert.equal((await row(db, good)).status, "live");

  // The next job's roster sync: no listed site is leaving the list.
  const sync = await syncRoster(db, feed, { owner: false, log: () => {} });
  assert.equal(sync.delisted, 0, "the added sites are not counted as leaving the list");
  // The next night: the captured one is not captured again and gets its review; the failed ones wait out their retry.
  assert.deepEqual(await addedQueue(db, { listed, excluded: [] }), []);
  assert.deepEqual((await addedQueue(db, { listed, excluded: [], now: new Date(Date.now() + 3 * DAY) })).map((e) => e.url).sort(), [broken, crashed].sort());
  assert.equal(await healAdded(db, { listed }), 0, "nothing left to heal");
  assert.equal(await queueAddedReviews(db), 1);
  assert.equal(await addedReview(db, good), "waiting");
});

test("a listed site's capture is never marked added", async () => {
  const { db, dir } = await tempDb();
  const out = await captureSite(browser, { url: `${base}/jane`, name: "Jane Doe" }, { db, s3: null, root: dir });
  assert.match(out, /^live/, out);
  const r = await row(db, `${base}/jane`);
  assert.equal(r.added_at, null);
  assert.equal(r.delisted_at, null);
});

test("self-healing: a row an older capture left unmarked (and the sync then delisted) is marked and reaches the review", async () => {
  const { db } = await tempDb();
  const feed = await listedFeed(db);
  const listed = new Set(feed.map((p) => p.url));
  const url = "https://unmarked.example";
  const onList = feed[0].url;
  await addPending(db, { url, source: "tools" });
  // On the list now (confirmed), still pending in the seen-set: never marked.
  await addPending(db, { url: onList, source: "tools" });
  // The capture wrote its row and the run was killed before marking it.
  await db.execute({ sql: "INSERT INTO portfolios (url, name, status, shot_key, captured_at) VALUES (?, 'x', 'live', 'k1', datetime('now'))", args: [url] });
  assert.equal(await countedListed(db, url), 1, "the bug: counted as listed");
  // Another job's sync took it for a listed site leaving the list.
  assert.equal((await syncRoster(db, feed, { owner: false, log: () => {} })).delisted, 1);
  assert.equal((await row(db, url)).added_at, null);
  assert.equal(await queueAddedReviews(db), 0, "the bug: never reaches the review");

  assert.equal(await healAdded(db, { listed }), 1);
  const r = await row(db, url);
  assert.ok(r.added_at && r.delisted_at);
  assert.equal((await row(db, onList)).added_at, null, "a listed site is never marked");
  assert.equal(await queueAddedReviews(db), 1);
  assert.equal(await addedReview(db, url), "waiting");
  assert.equal(await healAdded(db, { listed }), 0, "once");
});

test("self-healing also marks a row waiting for its review that lost its marks", async () => {
  const { db } = await tempDb();
  const url = "https://reviewed.example";
  await db.execute({ sql: "INSERT INTO portfolios (url, name, status, shot_key) VALUES (?, 'x', 'live', 'k')", args: [url] });
  await db.execute({
    sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, verdicts, created_at) VALUES (?, ?, 'added', 'delisted', 'relist', 0, 'r', '{}', ?)",
    args: [ADDED_BATCH, url, new Date().toISOString()],
  });
  assert.equal(await healAdded(db, { listed: new Set() }), 1);
  assert.ok((await row(db, url)).added_at);
});

test("an excluded site is never captured through /add, under any spelling", async () => {
  const { db } = await tempDb();
  const excluded = [
    { url: "http://gone.example", kind: "dead" },
    { url: "https://dupe.example", kind: "duplicate", duplicate_of: "https://kept.example" },
    "https://bare-string.example",
  ];
  for (const u of ["https://www.gone.example/", "https://dupe.example", "https://bare-string.example/", "https://fine.example"]) await addPending(db, { url: u, source: "tools" });
  const q = await addedQueue(db, { listed: new Set(), excluded });
  assert.deepEqual(q.map((e) => e.url), ["https://fine.example"]);
  // The repository's own file is read when none is given.
  assert.ok(Array.isArray(readExcluded()) && readExcluded().length > 0);
  assert.deepEqual(readExcluded(() => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); }), []);
});

test("the purge/recapture loop is closed: an added excluded site waiting for review is kept, and once purged it is never captured again", async () => {
  const { db } = await tempDb();
  for (let i = 0; i < 20; i++) await db.execute({ sql: "INSERT INTO portfolios (url, status) VALUES (?, 'live')", args: [`https://keep${i}.example`] });
  const now = new Date("2027-01-20T00:00:00Z");
  const old = new Date(now - 40 * DAY).toISOString();
  const url = "https://excluded-added.example";
  const excluded = [{ url, kind: "not_portfolio" }];
  // Added before the fix, captured, marked and waiting for the owner's review, 40 days ago.
  await addPending(db, { url, source: "tools", now: new Date(old) });
  await db.execute({ sql: "INSERT INTO portfolios (url, status, shot_key, added_at, delisted_at) VALUES (?, 'live', 'shot1', ?, ?)", args: [url, old, old] });
  assert.equal(await queueAddedReviews(db, { now: new Date(old) }), 1);

  const deleted = [];
  const deleteShots = async (k) => deleted.push(k);
  const first = await purgeDelisted(db, { now, excluded, deleteShots, log: () => {} });
  assert.equal(first.purged, 0, "kept while the review shows its pictures");
  assert.deepEqual(deleted, []);
  assert.equal((await row(db, url)).shot_key, "shot1");

  // The owner rejects it: our own removal is purged as any other.
  await db.execute({ sql: "UPDATE status_reviews SET status = 'rejected' WHERE url = ?", args: [url] });
  const second = await purgeDelisted(db, { now, excluded, deleteShots, log: () => {} });
  assert.equal(second.purged, 1);
  assert.deepEqual(deleted, ["shot1"]);
  assert.equal(await row(db, url), undefined);
  // The next night: the row is gone (p.url IS NULL), but the site is ours to keep off, so it is not captured again.
  assert.deepEqual(await addedQueue(db, { listed: new Set(), excluded, now }), []);
  // Without the exclusion check this is exactly where the loop restarted.
  assert.deepEqual((await addedQueue(db, { listed: new Set(), excluded: [], now })).map((e) => e.url), [url]);
});

test("an added site that is not excluded is never purged, whatever its review says", async () => {
  const { db } = await tempDb();
  for (let i = 0; i < 20; i++) await db.execute({ sql: "INSERT INTO portfolios (url, status) VALUES (?, 'live')", args: [`https://keep${i}.example`] });
  const now = new Date("2027-01-20T00:00:00Z");
  const old = new Date(now - 40 * DAY).toISOString();
  await db.execute({ sql: "INSERT INTO portfolios (url, status, shot_key, added_at, delisted_at) VALUES ('https://mine.example', 'live', 's', ?, ?)", args: [old, old] });
  const r = await purgeDelisted(db, { now, excluded: [], deleteShots: async () => {}, log: () => {} });
  assert.deepEqual([r.purged, r.notOurs], [0, 1]);
});

test("exclusions match every spelling of a site, and /add says why in plain words", () => {
  const index = exclusionIndex([{ url: "http://Sparshkamat.me", kind: "dead" }, { url: "https://a.example", kind: "duplicate", duplicate_of: "https://b.example" }, "https://c.example", { kind: "dead" }, null]);
  for (const u of ["https://sparshkamat.me/", "http://www.sparshkamat.me", "https://SPARSHKAMAT.me//?utm_source=x"]) assert.equal(exclusionOf(index, u)?.kind, "dead", u);
  assert.equal(exclusionOf(index, "https://sparshkamat.me/blog"), null, "another page is another site");
  assert.equal(exclusionOf(index, "https://c.example")?.kind, null);
  assert.match(exclusionMessage(exclusionOf(index, "https://sparshkamat.me")), /stopped working/);
  assert.match(exclusionMessage(exclusionOf(index, "https://a.example")), /already on PortfolioRank: https:\/\/b\.example\./);
  assert.match(exclusionMessage({ kind: "not_portfolio" }), /isn't a portfolio/);
  assert.match(exclusionMessage({ kind: "owner_request" }), /owner of this site/);
  assert.match(exclusionMessage(exclusionOf(index, "https://c.example")), /took this site off its list/);
});
