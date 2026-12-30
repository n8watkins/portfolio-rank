// The pictures of a site hidden for 30 days (pipeline/hidden-pictures.mjs):
// a throwaway database, a stand-in for the storage that answers like S3's
// list and delete, a simulated clock, and the real health check to hide a
// site and bring it back. Nothing here reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as pictures from "../pipeline/hidden-pictures.mjs";
import * as health from "../pipeline/health.mjs";
import { runRecheck } from "../pipeline/recheck.mjs";
import { deleteAllShots, listShots } from "../pipeline/shot-store.mjs";
import { dueForCapture, purgeDelisted } from "../pipeline/roster.mjs";
import { pictureFiles } from "../pipeline/first-five.mjs";
import { ensureReviewSchema, listReviews } from "../lib/reviews/store.mjs";
import { deletedPictureKeys, withoutDeletedPictures } from "../lib/deleted-pictures.mjs";
import { migrate } from "../lib/schema.mjs";
import { getPost, listPublished } from "../lib/content/blog.mjs";
import { PORTFOLIO_HTML, answer, freshDb, site } from "./helpers/door-night.mjs";

const D = 86400000;
const H = 3600000;
const HIDDEN = Date.parse("2026-11-20T05:00:00Z");
const at = (ms) => new Date(ms);
const quiet = () => {};
const keyOf = (url) => createHash("sha1").update(url).digest("hex").slice(0, 16);
const one = async (db, sql, args = []) => (await db.execute({ sql, args })).rows[0];
const rowOf = (db, url) => one(db, "SELECT * FROM portfolios WHERE url = ?", [url]);

/** Two stand-in buckets with upload times. `broken(key)` makes that file's delete fail, as S3 reports it. */
function storage() {
  const buckets = { shots: new Map(), images: new Map() };
  const s = { buckets, broken: () => false, deletes: 0, lists: 0 };
  const commands = {
    DeleteObjectsCommand: class { constructor(input) { this.name = "delete"; this.input = input; } },
    ListObjectsV2Command: class { constructor(input) { this.name = "list"; this.input = input; } },
  };
  const send = async ({ name, input }) => {
    const b = buckets[input.Bucket];
    if (name === "list") {
      s.lists++;
      const all = [...b].filter(([k]) => k.startsWith(input.Prefix)).map(([Key, LastModified]) => ({ Key, LastModified }));
      const from = Number(input.ContinuationToken ?? 0);
      return { Contents: all.slice(from, from + 2), IsTruncated: from + 2 < all.length, NextContinuationToken: String(from + 2) };
    }
    s.deletes++;
    const Errors = [];
    for (const { Key } of input.Delete.Objects) {
      if (s.broken(Key)) Errors.push({ Key, Code: "InternalError", Message: "try again" });
      else b.delete(Key);
    }
    return { Errors };
  };
  s.deleteShots = async (shotKey, { before } = {}) => {
    let n = 0;
    for (const bucket of Object.keys(buckets)) n += await deleteAllShots({ send, commands, bucket, shotKey, before });
    return n;
  };
  s.countShots = async (shotKey) => {
    let n = 0;
    for (const bucket of Object.keys(buckets)) n += (await listShots({ send, commands, bucket, shotKey })).length;
    return n;
  };
  s.capture = (url, when, v = "aaaa") => {
    const k = keyOf(url);
    for (const f of ["hero.jpg", "mobile.jpg"]) buckets.shots.set(`${k}/${f}`, at(when));
    for (const f of ["desktop.avif", "phone.avif", "five-phone.avif"]) buckets.images.set(`${k}/${v}/${f}`, at(when));
  };
  s.filesOf = (url) => Object.values(buckets).flatMap((b) => [...b.keys()]).filter((k) => k.startsWith(`${keyOf(url)}/`)).sort();
  return s;
}
const FILES = 5;

const firstFive = { mobile: { state: "measured", at5: { ms: 5000, picture: { file: "aaaa/five-phone.avif", width: 390 } } }, desktop: { state: "blocked" } };

/** A captured, listed site with its pictures in storage. */
async function captured(db, s, url, when = HIDDEN - 40 * D) {
  await site(db, url, { rubric: answer(true) });
  await db.execute({
    sql: "UPDATE portfolios SET shot_key = ?, captured_at = ?, meta = ?, facts = json_set(facts, '$.first_five', json(?)) WHERE url = ?",
    args: [keyOf(url), at(when).toISOString().slice(0, 19).replace("T", " "), JSON.stringify({ motion: false, fullPage: { v: "aaaa", desktop: { w: 1 } } }), JSON.stringify(firstFive), url],
  });
  s.capture(url, when);
}

/** Puts a captured site in the temporary pool, hidden at `since`, as the ladder's own write does. */
async function hide(db, url, { since = HIDDEN, reason = "HTTP 402" } = {}) {
  const checked = at(since).toISOString();
  await db.batch(
    [
      { sql: "UPDATE portfolios SET health = 'down', health_reason = ?, health_first_fail_at = ?, health_checked_at = ? WHERE url = ?", args: [reason, at(since - D).toISOString(), checked, url] },
      {
        sql: `INSERT INTO health_marks (url, pool_stage, pool_started_at, pool_since, pool_next_at, pool_health, pool_checked_at) VALUES (?, 3, ?, ?, ?, 'down', ?)
              ON CONFLICT(url) DO UPDATE SET pool_stage = 3, pool_started_at = excluded.pool_started_at, pool_since = excluded.pool_since, pool_next_at = excluded.pool_next_at, pool_health = 'down', pool_checked_at = excluded.pool_checked_at`,
        args: [url, at(since - D).toISOString(), checked, at(since + D).toISOString(), checked],
      },
    ],
    "write"
  );
}

/** A list of `n` healthy sites, so a few hidden ones are a small share of it. */
async function setup(n = 60) {
  const { db } = await freshDb();
  await ensureReviewSchema(db);
  for (let i = 0; i < n; i++) await site(db, `https://filler-${i}.dev`, { rubric: answer(true) });
  const s = storage();
  const run = (now, over = {}) => pictures.cleanHiddenPictures(db, { now: at(now), enabled: true, deleteShots: s.deleteShots, countShots: s.countShots, log: quiet, ...over });
  return { db, s, run };
}

test("what the nightly job runs deletes them: the owner approved the first list on 2026-12-30", async () => {
  assert.equal(pictures.DELETE_HIDDEN_PICTURES, true);
  const { db, s } = await setup();
  const [url, recent] = ["https://dead.dev", "https://recent.dev"];
  await captured(db, s, url);
  await hide(db, url);
  await captured(db, s, recent, HIDDEN - 60 * D);
  await hide(db, recent, { since: HIDDEN + 20 * D });
  // No `enabled`: what the nightly job runs.
  const r = await pictures.cleanHiddenPictures(db, { now: at(HIDDEN + 45 * D), deleteShots: s.deleteShots, countShots: s.countShots, log: quiet });
  assert.equal(r.enabled, true);
  assert.deepEqual(r.deleted.map((d) => d.url), [url]);
  assert.equal(s.filesOf(url).length, 0);
  assert.equal(s.filesOf(recent).length, FILES, "hidden for 25 days: its pictures stay");
  assert.match(pictures.hiddenPicturesReport(r), /1 site\(s\) done \(5 files\)/);
});

test("switched off it deletes nothing: it lists the sites and counts, and changes no row and no file", async () => {
  const { db, s } = await setup();
  const url = "https://dead.dev";
  await captured(db, s, url);
  await hide(db, url);
  const before = await rowOf(db, url);
  const lines = [];
  const r = await pictures.cleanHiddenPictures(db, { now: at(HIDDEN + 45 * D), enabled: false, deleteShots: s.deleteShots, countShots: s.countShots, log: (l) => lines.push(l) });
  assert.equal(r.enabled, false);
  assert.deepEqual(r.due, [{ url, hiddenSince: at(HIDDEN).toISOString(), files: FILES }]);
  assert.deepEqual([r.deleted, r.failed], [[], []]);
  assert.equal(s.deletes, 0);
  assert.equal(s.filesOf(url).length, FILES);
  assert.deepEqual(await rowOf(db, url), before);
  assert.equal(Number((await one(db, "SELECT COUNT(*) AS n FROM picture_deletes")).n), 0);
  assert.match(lines.join("\n"), /would delete the pictures of https:\/\/dead\.dev \(hidden since 2026-11-20, 5 files\)/);
  const report = pictures.hiddenPicturesReport(r);
  assert.match(report, /Deleting is off: nothing was deleted\. It would delete the pictures of 1 site\(s\) \(5 files counted\)/);
  assert.match(report, /- https:\/\/dead\.dev: hidden since 2026-11-20, 5 file\(s\)/);
  // --dry-run wins over the switch.
  const dry = await pictures.cleanHiddenPictures(db, { now: at(HIDDEN + 45 * D), enabled: true, dryRun: true, deleteShots: s.deleteShots, log: quiet });
  assert.equal(dry.enabled, false);
  assert.equal(s.deletes, 0);
});

test("day 29 keeps every picture, day 30 deletes all of them, counted from the day it was hidden", async () => {
  const { db, s, run } = await setup();
  const [url, slow] = ["https://dead.dev", "https://slow.dev"];
  await captured(db, s, url);
  await hide(db, url);
  // Failing for 40 days, hidden only for 10: a held site is counted from its hiding.
  await captured(db, s, slow, HIDDEN - 60 * D);
  await hide(db, slow, { since: HIDDEN + 20 * D });
  await db.execute({ sql: "UPDATE portfolios SET health_first_fail_at = ? WHERE url = ?", args: [at(HIDDEN - 10 * D).toISOString(), slow] });
  await db.execute({ sql: "INSERT INTO votes (winner, loser, rater_id) VALUES (?, 'https://filler-1.dev', 'someone')", args: [url] });
  const before = await rowOf(db, url);

  const day29 = await run(HIDDEN + 30 * D - 1000);
  assert.deepEqual(day29.due, []);
  assert.equal(s.filesOf(url).length, FILES);

  const day30 = await run(HIDDEN + 30 * D);
  assert.deepEqual(day30.deleted, [{ url, files: FILES }]);
  assert.deepEqual(s.filesOf(url), []);
  assert.equal(s.filesOf(slow).length, FILES);

  // Nothing names a deleted picture; everything else is as it was.
  const after = await rowOf(db, url);
  assert.equal(after.shot_key, null);
  assert.deepEqual(JSON.parse(after.meta), { motion: false });
  const facts = JSON.parse(after.facts);
  assert.deepEqual(pictureFiles(facts.first_five), []);
  assert.equal(facts.first_five.mobile.at5.picture.notStored, true);
  assert.equal(facts.first_five.mobile.at5.ms, 5000);
  const same = ["url", "name", "reason", "health", "health_reason", "health_first_fail_at", "health_checked_at", "captured_at", "ai_rubric", "page_text", "delisted_at", "signals"];
  for (const c of same) assert.equal(after[c], before[c], c);
  assert.equal(Number((await one(db, "SELECT COUNT(*) AS n FROM votes")).n), 1);
  // The ladder still holds, so checks go on to day 90.
  assert.equal(Number((await one(db, "SELECT m.pool_stage FROM health_marks m JOIN portfolios p ON p.url = m.url WHERE p.url = ? AND m.pool_health IS p.health AND m.pool_checked_at IS p.health_checked_at", [url])).pool_stage), 3);
  const done = await one(db, "SELECT * FROM picture_deletes WHERE url = ?", [url]);
  assert.equal(done.hidden_since, at(HIDDEN).toISOString());
  assert.equal(Number(done.files), FILES);
  assert.ok(done.deleted_at);

  // Nothing left to do the next night.
  const next = await run(HIDDEN + 31 * D);
  assert.deepEqual([next.due, next.unfinished, next.deleted], [[], 0, []]);
});

/** The real health check over one site whose answers the test sets. */
function checks(db, url) {
  const w = { up: true };
  const page = (u) => ({ status: 200, finalUrl: `${u}/`, title: "Ann Lee | Engineer", text: "Ann Lee builds web apps. Projects, about and contact.", media: false, html: PORTFOLIO_HTML });
  const down = (u) => !w.up && u.startsWith(url);
  const fetchImpl = async (u) => (down(u) ? { status: 402, ok: false, url: u, text: async () => "paused" } : { status: 200, ok: true, url: u, text: async () => PORTFOLIO_HTML });
  const render = async (u) => (down(u) ? { status: 402, finalUrl: `${u}/`, title: "", text: "paused", media: false, html: "" } : page(u));
  w.nightly = async (now) => {
    const feed = (await db.execute("SELECT url, name FROM portfolios WHERE delisted_at IS NULL")).rows.map((r) => ({ url: String(r.url), name: String(r.name) }));
    return health.runHealthCheck({ db, feed, fetchImpl, render, now: at(now), log: quiet });
  };
  w.hourly = (now) => runRecheck({ db, fetchImpl, render, now: at(now), log: quiet });
  return w;
}

/** Takes a site down through the real ladder. Returns when it was hidden. */
async function takeDown(db, w, url) {
  w.up = false;
  const first = HIDDEN - D;
  await w.nightly(first);
  await w.hourly(first + H);
  await w.hourly(first + D + H);
  const marks = await one(db, "SELECT pool_stage, pool_since FROM health_marks WHERE url = ?", [url]);
  assert.equal(Number(marks.pool_stage), 3, "hidden by the ladder itself");
  return Date.parse(String(marks.pool_since));
}

test("a site that returns before the delete keeps its pictures, also when it returns after the list was read", async () => {
  const { db, s, run } = await setup();
  const url = "https://back.dev";
  await captured(db, s, url);
  const w = checks(db, url);
  const since = await takeDown(db, w, url);
  assert.deepEqual((await run(since + 30 * D, { enabled: false })).due.map((d) => d.url), [url]);

  // The check that brings it back lands between the run's list and its delete.
  const racing = {
    execute: async (q) => {
      const r = await db.execute(q);
      if (/ORDER BY julianday\(m\.pool_since\)/.test(q.sql ?? "")) {
        assert.equal(r.rows.length, 1, "it was on the list");
        w.up = true;
        await db.execute({ sql: "UPDATE health_marks SET pool_next_at = ? WHERE url = ?", args: [at(since + 30 * D).toISOString(), url] });
        await w.hourly(since + 30 * D);
      }
      return r;
    },
    batch: (...a) => db.batch(...a),
  };
  const r = await pictures.cleanHiddenPictures(racing, { now: at(since + 30 * D), enabled: true, deleteShots: s.deleteShots, log: quiet });
  assert.deepEqual([r.due.length, r.back, r.deleted, r.failed], [1, 1, [], []]);
  assert.equal(s.deletes, 0);
  const row = await rowOf(db, url);
  assert.deepEqual([row.health, row.status, row.shot_key], ["live", "live", keyOf(url)]);
  assert.equal(s.filesOf(url).length, FILES);
  assert.equal(await one(db, "SELECT 1 FROM picture_deletes WHERE url = ?", [url]), undefined);
  assert.deepEqual((await run(since + 31 * D)).due, []);
});

test("a site that returns after the delete is sent for a new capture, and its new pictures are never touched", async () => {
  const { db, s, run } = await setup();
  const url = "https://back.dev";
  await captured(db, s, url);
  const w = checks(db, url);
  const since = await takeDown(db, w, url);
  assert.equal((await run(since + 30 * D)).deleted.length, 1);
  assert.deepEqual(await dueForCapture(db, [{ url }], at(since + 30 * D)), [], "not captured while it is hidden");

  w.up = true;
  await db.execute({ sql: "UPDATE health_marks SET pool_next_at = ? WHERE url = ?", args: [at(since + 40 * D).toISOString(), url] });
  await w.hourly(since + 40 * D);
  const back = await rowOf(db, url);
  assert.equal(back.health, "live");
  assert.ok(back.ai_rubric, "its grade came back with it");
  assert.deepEqual(await dueForCapture(db, [{ url }], at(since + 40 * D)), [{ url }]);

  // The capture stores new pictures under the same key and points the row at them.
  s.capture(url, since + 40 * D + H, "bbbb");
  await db.execute({ sql: "UPDATE portfolios SET status = 'live', shot_key = ?, captured_at = ? WHERE url = ?", args: [keyOf(url), "2026-12-30 07:00:00", url] });
  assert.deepEqual((await run(since + 41 * D)).due, []);
  assert.equal(s.filesOf(url).length, FILES);
  assert.deepEqual([...(await deletedPictureKeys(db, [keyOf(url)]))], [], "its key counts as there again");
});

test("a delete that fails halfway is finished by the next run, without touching a newer capture", async () => {
  const { db, s, run } = await setup();
  const url = "https://dead.dev";
  await captured(db, s, url);
  await hide(db, url);
  s.broken = (k) => k.endsWith("phone.avif");
  const first = await run(HIDDEN + 30 * D);
  assert.equal(first.failed.length, 1);
  assert.match(first.failed[0].error, /InternalError/);
  const left = s.filesOf(url);
  assert.ok(left.length > 0 && left.length < FILES, "it stopped halfway");
  assert.equal((await rowOf(db, url)).shot_key, null, "no row names the pictures while some are gone");
  assert.equal((await one(db, "SELECT deleted_at FROM picture_deletes WHERE url = ?", [url])).deleted_at, null);

  // Switched off in between: nothing is deleted, and the run says it is unfinished.
  const off = await run(HIDDEN + 31 * D, { enabled: false });
  assert.equal(off.unfinished, 1);
  assert.deepEqual(s.filesOf(url), left);

  // The site came back and was captured again before the retry: same key, new files.
  await db.execute({ sql: "UPDATE portfolios SET health = 'live', status = 'live', shot_key = ? WHERE url = ?", args: [keyOf(url), url] });
  s.capture(url, HIDDEN + 31 * D, "bbbb");
  s.broken = () => false;
  const second = await run(HIDDEN + 32 * D);
  assert.equal(second.deleted.length, 1);
  assert.deepEqual(s.filesOf(url).filter((k) => k.includes("/aaaa/")), [], "the old ones are gone");
  assert.equal(s.filesOf(url).length, FILES, "the new capture is whole");
  assert.equal((await run(HIDDEN + 33 * D)).unfinished, 0);
});

test("a delete left unfinished is finished even when the site's row has gone", async () => {
  const { db, s, run } = await setup();
  const url = "https://dead.dev";
  await captured(db, s, url);
  await hide(db, url);
  s.broken = () => true;
  assert.equal((await run(HIDDEN + 30 * D)).failed.length, 1);
  await db.execute({ sql: "UPDATE portfolios SET delisted_at = ? WHERE url = ?", args: [at(HIDDEN + 90 * D).toISOString(), url] });
  const purge = await purgeDelisted(db, { now: at(HIDDEN + 121 * D), excluded: [{ url }], deleteShots: s.deleteShots, log: quiet });
  assert.equal(purge.purged, 1, "the purge of archived rows works on a row with no pictures");
  s.broken = () => false;
  assert.equal((await run(HIDDEN + 121 * D)).deleted.length, 1);
  assert.deepEqual(s.filesOf(url), []);
});

test("the cap: so many sites a run, the longest hidden first, retries included", async () => {
  const { db, s, run } = await setup();
  const urls = ["https://d0.dev", "https://d1.dev", "https://d2.dev", "https://d3.dev", "https://d4.dev"];
  for (const [i, u] of urls.entries()) {
    await captured(db, s, u);
    await hide(db, u, { since: HIDDEN + i * H });
  }
  const opts = { limit: 2, maxShare: 1 };
  s.broken = (k) => k.startsWith(keyOf(urls[0]));
  const a = await run(HIDDEN + 31 * D, opts);
  assert.deepEqual([a.failed.map((f) => f.url), a.deleted.map((d) => d.url), a.left], [[urls[0]], [urls[1]], 3]);
  s.broken = () => false;
  const b = await run(HIDDEN + 32 * D, opts);
  assert.deepEqual([b.deleted.map((d) => d.url), b.left], [[urls[0], urls[2]], 2]);
  const c = await run(HIDDEN + 33 * D, opts);
  assert.deepEqual([c.deleted.map((d) => d.url), c.left], [[urls[3], urls[4]], 0]);
  assert.equal(pictures.HIDDEN_PER_RUN, 20);
});

test("far more sites due than expected: the run refuses and deletes nothing", async () => {
  const { db, s, run } = await setup(20);
  for (const u of ["https://d0.dev", "https://d1.dev"]) {
    await captured(db, s, u);
    await hide(db, u);
  }
  const r = await run(HIDDEN + 31 * D); // 2 of 22, over 5%
  assert.equal(r.refused, true);
  assert.deepEqual([r.deleted, s.deletes], [[], 0]);
  assert.equal((await rowOf(db, "https://d0.dev")).shot_key, keyOf("https://d0.dev"));
  assert.match(pictures.hiddenPicturesReport(r), /Refused: 2 of 22 listed sites are due/);
  const off = await run(HIDDEN + 31 * D, { enabled: false });
  assert.match(pictures.hiddenPicturesReport(off), /this run would refuse/);
});

test("duplicates, sites waiting for review, failing, archived and just captured sites are left as they are", async () => {
  const { db, s, run } = await setup(100);
  const u = (n) => `https://${n}.dev`;
  for (const n of ["dupe", "review", "failing", "archived", "fresh", "void"]) {
    await captured(db, s, u(n));
    await hide(db, u(n));
  }
  await db.execute({ sql: "UPDATE portfolios SET health_reason = 'duplicate of https://filler-1.dev' WHERE url = ?", args: [u("dupe")] });
  await db.execute({
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, shot_key, verdicts, status, created_at) VALUES ('b', ?, 'g', 'x', 'remove', 0, ?, '{}', 'pending', ?)`,
    args: [u("review"), keyOf(u("review")), at(HIDDEN).toISOString()],
  });
  await db.execute({ sql: "UPDATE health_marks SET pool_stage = 2 WHERE url = ?", args: [u("failing")] });
  await db.execute({ sql: "UPDATE portfolios SET delisted_at = ? WHERE url = ?", args: [at(HIDDEN).toISOString(), u("archived")] });
  await db.execute({ sql: "UPDATE portfolios SET captured_at = '2026-12-10 00:00:00' WHERE url = ?", args: [u("fresh")] });
  // Something else changed the row since the ladder wrote it (an owner's decision, a hand edit).
  await db.execute({ sql: "UPDATE portfolios SET health_checked_at = '2026-12-01T00:00:00.000Z' WHERE url = ?", args: [u("void")] });
  const r = await run(HIDDEN + 31 * D);
  assert.deepEqual([r.due, r.deleted, s.deletes], [[], [], 0]);
  // Decided: it is due like any other.
  await db.execute("UPDATE status_reviews SET status = 'confirmed', decided_at = '2026-12-01T00:00:00.000Z'");
  assert.deepEqual((await run(HIDDEN + 31 * D)).deleted.map((d) => d.url), [u("review")]);
  // The decided row on the review page kept its key; the page blanks the ones in this set.
  const { decided } = await listReviews(db);
  assert.deepEqual([...(await deletedPictureKeys(db, decided.map((d) => d.shotKey)))], [keyOf(u("review"))]);
});

test("a blog post drops a deleted screenshot at once, and the file waits until no cached page can name it", async () => {
  const { db, s, run } = await setup();
  await migrate(db);
  const url = "https://dead.dev";
  await captured(db, s, url);
  await hide(db, url);
  const key = keyOf(url);
  const images = [{ slot: "hero", kind: "chart", key: "content/x/hero.svg" }, { slot: "inline-1", kind: "screenshot", key: `${key}/hero.jpg`, creditUrl: url }];
  await db.execute({
    sql: `INSERT INTO posts (id, slug, kind, title, body, tags, images, claims, facts, checks, status, publish_at, created_at, data_as_of, ai_line, ai_note, mode, updated_at)
          VALUES ('00000000000000aa', 'a-post', 'k', 'T', 'body', '[]', ?, '[]', '{}', '{}', 'published', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'a', 'b', 'dry-run', '2026-11-01T00:00:00.000Z')`,
    args: [JSON.stringify(images)],
  });
  const slots = async () => [(await getPost(db, "00000000000000aa")).images, (await listPublished(db, { now: HIDDEN + 60 * D }))[0].images].map((l) => l.map((i) => i.slot));
  assert.deepEqual(await slots(), [["hero", "inline-1"], ["hero", "inline-1"]]);

  const first = await run(HIDDEN + 30 * D);
  assert.deepEqual([first.waitingForCache, first.deleted], [1, []]);
  assert.deepEqual(await slots(), [["hero"], ["hero"]]);
  assert.equal(s.filesOf(url).length, FILES);
  assert.equal((await run(HIDDEN + 43 * D)).waitingForCache, 1);
  const last = await run(HIDDEN + 44 * D);
  assert.deepEqual([last.waitingForCache, last.deleted], [0, [{ url, files: FILES }]]);
  assert.deepEqual(s.filesOf(url), []);
});

test("a database from before the table has no deleted pictures", async () => {
  const { db } = await freshDb();
  await db.execute("DROP TABLE picture_deletes");
  const posts = [{ images: [{ slot: "hero", kind: "screenshot", key: `${keyOf("https://a.dev")}/hero.jpg` }] }];
  assert.equal(await withoutDeletedPictures(db, posts), posts);
});

test("deleting files up to a time needs every file's upload time", async () => {
  const s = storage();
  const k = keyOf("https://a.dev");
  s.buckets.shots.set(`${k}/hero.jpg`, undefined);
  await assert.rejects(s.deleteShots(k, { before: at(HIDDEN) }), /no upload time/);
  assert.equal(s.deletes, 0);
  assert.equal(await s.deleteShots(k), 1, "without a time everything goes, as the purge of delisted rows does");
});

test("the nightly script never runs without storage credentials", () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(R2_|TURSO_)/.test(k)) delete env[k];
  const r = spawnSync(process.execPath, ["pipeline/purge-delisted.mjs", "--dry-run"], { env, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /R2_\* credentials are needed/);
});
