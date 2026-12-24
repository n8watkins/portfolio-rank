// The nightly count of the stored picture sets that belong to no site
// (pipeline/unmatched-pictures.mjs): a throwaway database, and a stand-in for
// the storage that can only be listed, two files a page. The last test runs
// the nightly script itself. Nothing here reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { addedQueue } from "../pipeline/added.mjs";
import { keyOf } from "../pipeline/capture.mjs";
import { KEYS_SHOWN, MAX_REQUESTS, MIN_AGE_HOURS, unmatchedPictures, unmatchedPicturesReport } from "../pipeline/unmatched-pictures.mjs";
import { ensureReviewSchema } from "../lib/reviews/store.mjs";
import { migrate } from "../lib/schema.mjs";
import { freshDb, site } from "./helpers/door-night.mjs";

const H = 3600000;
const D = 24 * H;
const NOW = Date.parse("2026-12-24T05:00:00Z");
const OLD = NOW - 40 * D;
/** The key of a set no site has: the old checks made theirs from more than the address. */
const stray = (name) => keyOf(`an old check|https://${name}.dev`);

/** Two stand-in buckets with upload times. `onPage` runs before each page is answered. */
function storage() {
  const files = { shots: new Map(), images: new Map() };
  const s = { files, requests: 0, onPage: async () => {} };
  s.put = (bucket, name, when = OLD) => files[bucket].set(name, when === null ? undefined : new Date(when));
  /** What a capture stores: two frames in one bucket, a version of the tall images in the other. */
  s.capture = (key, when = OLD, v = "aaaa") => {
    for (const f of ["hero.jpg", "mobile.jpg"]) s.put("shots", `${key}/${f}`, when);
    for (const f of ["desktop.avif", "phone.avif"]) s.put("images", `${key}/${v}/${f}`, when);
  };
  s.listPage = async (bucket, token, signal) => {
    s.requests++;
    await s.onPage(bucket, token, signal);
    const all = [...files[bucket]].sort(([a], [b]) => (a < b ? -1 : 1));
    const from = Number(token ?? 0);
    return { Contents: all.slice(from, from + 2).map(([Key, LastModified]) => ({ Key, LastModified })), IsTruncated: from + 2 < all.length, NextContinuationToken: String(from + 2) };
  };
  return s;
}
const FILES = 4;

/** A listed site. `named`: its row names its pictures. */
async function listed(db, url, { named = true } = {}) {
  await site(db, url);
  await db.execute({ sql: "UPDATE portfolios SET shot_key = ? WHERE url = ?", args: [named ? keyOf(url) : null, url] });
}

/** A database with one captured site, whose pictures are in storage. `app`: with every table the app has, as the live one. */
async function setup({ app = false } = {}) {
  const { db, dir, file } = await freshDb();
  if (app) {
    await ensureReviewSchema(db);
    await migrate(db);
  }
  const s = storage();
  await listed(db, "https://listed.dev");
  s.capture(keyOf("https://listed.dev"));
  const count = (over = {}) => unmatchedPictures(db, { buckets: ["shots", "images"], listPage: s.listPage, now: new Date(NOW), ...over });
  return { db, s, count, dir, file };
}
const keysOf = (r) => r.unmatched.map((u) => u.key);
/** The sets left out of the count: named elsewhere, too new, of a known site whose row names no pictures. */
const apart = (r) => [r.elsewhere, r.tooNew, r.bare];

test("a set that a site's row names is in use, whatever became of the site", async () => {
  const { db, s, count } = await setup();
  for (const name of ["hidden", "delisted", "archived"]) {
    await listed(db, `https://${name}.dev`);
    s.capture(keyOf(`https://${name}.dev`));
  }
  await db.execute("UPDATE portfolios SET health = 'down' WHERE url = 'https://hidden.dev'");
  await db.execute("UPDATE portfolios SET delisted_at = '2026-11-20T00:00:00.000Z' WHERE url = 'https://delisted.dev'");
  // The old row of an archived site that came back (pipeline/archive-return.mjs).
  await db.execute("UPDATE portfolios SET url = 'archived:2026-12-01:https://archived.dev' WHERE url = 'https://archived.dev'");
  s.capture(keyOf("https://listed.dev"), OLD - 60 * D, "bbbb"); // an older version, still under the site's key
  const r = await count();
  assert.deepEqual([r.sets, r.unmatched, apart(r)], [4, [], [0, 0, 0]]);
  const report = unmatchedPicturesReport(r);
  assert.match(report, /^0 of the 4 stored picture sets have a key that no row uses \(0 files\)\. Nothing was deleted: this only counts\.$/m);
  assert.doesNotMatch(report, /Not in that number|Not counted/);
});

test("a set whose key no row names is counted, once over both buckets, and listed newest first", async () => {
  const { s, count } = await setup();
  s.capture(stray("both"), OLD);
  s.put("shots", `${stray("frames")}/hero.jpg`, OLD - 2 * D);
  s.put("shots", `${stray("frames")}/mobile.jpg`, OLD - D);
  s.put("images", `${stray("tall")}/aaaa/desktop.avif`, OLD - 5 * D);
  const r = await count();
  assert.equal(r.sets, 4);
  assert.deepEqual(r.unmatched, [
    { key: stray("both"), files: FILES, last: OLD },
    { key: stray("frames"), files: 2, last: OLD - D },
    { key: stray("tall"), files: 1, last: OLD - 5 * D },
  ]);
  assert.deepEqual(apart(r), [0, 0, 0]);
  assert.equal(
    unmatchedPicturesReport(r),
    `### Picture sets that belong to no site

3 of the 4 stored picture sets have a key that no row uses (7 files). Nothing was deleted: this only counts.

- ${stray("both")}: 4 file(s), last upload 2026-11-14
- ${stray("frames")}: 2 file(s), last upload 2026-11-13
- ${stray("tall")}: 1 file(s), last upload 2026-11-09

2 bucket(s) listed with 6 request(s).
`
  );
  // Six files in one bucket and five in the other, two a page: every page was read, and counted.
  assert.deepEqual([s.files.shots.size, s.files.images.size, r.requests, s.requests], [6, 5, 6, 6]);
});

test("a set named outside the sites' rows is in use: a review, a blog post, an unfinished delete, any table with a shot_key", async () => {
  const { db, s, count } = await setup({ app: true });
  const named = ["review", "decided", "post-image", "post-fact", "deleting", "later-table"];
  for (const name of [...named, "deleted"]) s.capture(stray(name));
  for (const [name, status] of [["review", "pending"], ["decided", "confirmed"]]) {
    await db.execute({
      sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, shot_key, verdicts, status, created_at) VALUES ('b', ?, 'g', 'x', 'remove', 0, ?, '{}', ?, '2026-11-14T00:00:00.000Z')",
      args: [`https://${name}.dev`, stray(name), status],
    });
  }
  await db.execute({
    sql: `INSERT INTO posts (id, slug, kind, title, body, tags, images, claims, facts, checks, status, publish_at, created_at, data_as_of, ai_line, ai_note, mode, updated_at)
          VALUES ('00000000000000aa', 'a-post', 'k', 'T', 'body', '[]', ?, '[]', ?, '{}', 'published', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'a', 'b', 'dry-run', '2026-11-01T00:00:00.000Z')`,
    args: [
      JSON.stringify([{ slot: "inline-1", kind: "screenshot", key: `${stray("post-image")}/hero.jpg`, url: `/shots/${stray("post-image")}/hero.jpg` }]),
      JSON.stringify({ screenshots: [{ url: "https://post-fact.dev", name: "Ann", shotKey: stray("post-fact") }] }),
    ],
  });
  for (const [name, done] of [["deleting", null], ["deleted", "2026-12-20T00:00:00.000Z"]]) {
    await db.execute({
      sql: "INSERT INTO picture_deletes (url, shot_key, hidden_since, claimed_at, deleted_at) VALUES (?, ?, '2026-11-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', ?)",
      args: [`https://${name}.dev`, stray(name), done],
    });
  }
  await db.execute("CREATE TABLE added_next_year (id INTEGER PRIMARY KEY, shot_key TEXT)");
  await db.execute({ sql: "INSERT INTO added_next_year (shot_key) VALUES (?), (NULL)", args: [stray("later-table")] });
  const r = await count();
  // Files left behind by a delete that was recorded as finished are a leftover.
  assert.deepEqual(keysOf(r), [stray("deleted")]);
  assert.deepEqual(apart(r), [named.length, 0, 0]);
  assert.match(unmatchedPicturesReport(r), /^Not in that number: 6 set\(s\) named only by a review, a blog post or an unfinished delete\.$/m);
});

test("a set still being uploaded is not judged until its newest file has been there a day", async () => {
  const { s, count } = await setup();
  assert.equal(MIN_AGE_HOURS, 24);
  s.capture(stray("a-day"), NOW - D);
  s.capture(stray("under-a-day"), NOW - D + 1);
  s.capture(stray("just-now"), NOW + H); // stored while the job was running
  // Old pictures with one new file, whether it is the last or the first of them to be listed.
  s.capture(stray("new-last"));
  s.put("images", `${stray("new-last")}/bbbb/desktop.avif`, NOW - H);
  s.capture(stray("new-first"));
  s.put("shots", `${stray("new-first")}/hero.jpg`, NOW - H);
  // A file with no upload time, whatever the others say.
  s.capture(stray("no-time"));
  s.put("shots", `${stray("no-time")}/hero.jpg`, null);
  const r = await count();
  assert.deepEqual(keysOf(r), [stray("a-day")]);
  assert.deepEqual(apart(r), [0, 5, 0]);
  assert.match(unmatchedPicturesReport(r), /^Not in that number: 5 set\(s\) with a file stored in the last 24 hours\.$/m);
  // Two nights later they are old enough, except the one whose age is unknown.
  const later = await count({ now: new Date(NOW + 2 * D) });
  assert.deepEqual([later.unmatched.length, apart(later)], [5, [0, 1, 0]]);
});

test("a capture that writes its row while the storage is being listed is in use", async () => {
  const { db, s, count } = await setup();
  s.capture(keyOf("https://racing.dev"));
  assert.equal((await count()).unmatched.length, 1, "its age would not save it");
  let pages = 0;
  s.onPage = async () => {
    if (++pages === 4) await listed(db, "https://racing.dev");
  };
  const r = await count();
  assert.equal(pages, 4, "the row was written during the last page");
  assert.deepEqual([r.sets, r.unmatched, apart(r)], [2, [], [0, 0, 0]]);
});

test("the pictures of a site we know, whose row names none, are not said to belong to no site", async () => {
  const { db, s, count } = await setup();
  await listed(db, "https://unfinished.dev", { named: false });
  s.capture(keyOf("https://unfinished.dev"));
  const r = await count();
  assert.deepEqual([r.unmatched, apart(r)], [[], [0, 0, 1]]);
  assert.match(unmatchedPicturesReport(r), /^Not in that number: 1 set\(s\) of a site we know that has no pictures on record\.$/m);
});

test("nor are those of a site added through /add that has no row yet, unlike a site we only once looked at", async () => {
  const { db, s, count } = await setup({ app: true });
  const seen = async (id, url, status, source) => {
    await db.execute({
      sql: "INSERT INTO discovery_sites (id, status, source, first_seen, checked_at, url) VALUES (?, ?, ?, ?, ?, ?)",
      args: [id, status, source, "2026-12-22T00:00:00.000Z", "2026-12-22T00:00:00.000Z", url],
    });
    if (url) s.capture(keyOf(url));
  };
  await seen(1, "https://added.dev", "pending", "tools");
  await seen(2, "https://turned-down.dev", "dropped", "tools");
  await seen(3, "https://only-found.dev", "pending", "github");
  await seen(4, null, "pending", "tools");
  const queue = await addedQueue(db, { listed: new Set(["https://listed.dev"]), excluded: [], now: new Date(NOW) });
  assert.deepEqual(queue.map((q) => q.url), ["https://added.dev"], "the one the next capture takes");
  const r = await count();
  assert.deepEqual(keysOf(r).sort(), [keyOf("https://turned-down.dev"), keyOf("https://only-found.dev")].sort());
  assert.deepEqual(apart(r), [0, 0, 1]);
});

test("files under other prefixes are never picture sets", async () => {
  const { s, count } = await setup();
  const key = stray("other");
  for (const name of [
    `content/production/${key}/hero.svg`,
    `private/library/production/${key}.png`,
    `private/grades/${key}/desktop.jpg`,
    `backup/${key}/hero.jpg`,
    `${key}`,
    `${key}0/hero.jpg`,
    `${key.slice(1)}/hero.jpg`,
    `${key.toUpperCase()}/hero.jpg`,
    `/${key}/hero.jpg`,
  ]) s.put("shots", name);
  const r = await count();
  assert.deepEqual([r.sets, r.unmatched, apart(r)], [1, [], [0, 0, 0]]);
});

test("a listing that fails on any page is said, never shown as 0", async () => {
  const { s, count } = await setup();
  s.capture(stray("unseen"));
  const pages = (await count()).requests;
  assert.equal(pages, 4);
  for (let failing = 1; failing <= pages; failing++) {
    let page = 0;
    s.onPage = async () => {
      if (++page === failing) throw new Error("connect ETIMEDOUT\n::error::two lines");
    };
    const r = await count();
    assert.deepEqual(r, { error: "connect ETIMEDOUT ::error::two lines" }, `page ${failing}`);
    assert.equal(
      unmatchedPicturesReport(r),
      "### Picture sets that belong to no site\n\nNot counted (connect ETIMEDOUT ::error::two lines), so how many there are is unknown. The next night tries again.\n"
    );
  }
});

test("a failure that comes without a message is still said", async () => {
  const { s, count } = await setup();
  // Node's own error when no address of a host takes the connection: a code and an empty message.
  const refused = Object.assign(new AggregateError([new Error("connect ECONNREFUSED 127.0.0.1:443")]), { code: "ECONNREFUSED" });
  assert.equal(refused.message, "");
  for (const [thrown, said] of [[refused, "ECONNREFUSED"], [new AggregateError([]), "AggregateError"], ["", "no reason given"], [undefined, "no reason given"]]) {
    s.onPage = async () => {
      throw thrown;
    };
    const r = await count();
    assert.deepEqual(r, { error: said });
    assert.ok(unmatchedPicturesReport(r).includes(`Not counted (${said}), so how many there are is unknown.`));
  }
});

test("a listing that never ends or never answers is stopped, and gives no count", async () => {
  const { db, s, count } = await setup();
  assert.equal(MAX_REQUESTS, 500);
  let asked = 0;
  const endless = async () => (asked++, { Contents: [{ Key: `${stray("endless")}/hero.jpg`, LastModified: new Date(OLD) }], IsTruncated: true, NextContinuationToken: "more" });
  const r = await unmatchedPictures(db, { buckets: ["shots", "images"], listPage: endless, now: new Date(NOW) });
  assert.deepEqual([r, asked], [{ error: "the storage listing was not done after 500 requests" }, 500]);

  s.onPage = (bucket, token, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("Request aborted"))));
  const awake = setTimeout(() => {}, 10000); // an open connection keeps Node running; a waiting promise does not
  const hung = await count({ maxMinutes: 0.0005 });
  clearTimeout(awake);
  assert.deepEqual(hung, { error: "the storage listing took more than 0.0005 minutes" });
});

test("a database or storage that cannot be right gives no count", async () => {
  const { db, s, count } = await setup({ app: true });
  s.capture(stray("unseen"));
  // Any table that cannot be read, not only the sites'.
  for (const table of ["portfolios", "status_reviews", "posts", "discovery_sites", "sqlite_master"]) {
    const failing = { execute: async (sql) => (new RegExp(`FROM "?${table}\\b`).test(sql) ? Promise.reject(new Error(`cannot read ${table}`)) : db.execute(sql)) };
    assert.deepEqual(await unmatchedPictures(failing, { buckets: ["shots", "images"], listPage: s.listPage, now: new Date(NOW) }), { error: `cannot read ${table}` });
  }
  // An empty database would make every set look like a leftover, and an empty storage would look like none.
  await db.execute("UPDATE portfolios SET shot_key = NULL");
  assert.deepEqual(await count(), { error: "no site in the database names a picture" });
  for (const bucket of Object.values(s.files)) bucket.clear();
  assert.deepEqual(await count(), { error: "the storage listing showed no picture sets at all" });
});

test("it has no way to delete: it reads pages of a listing, only selects, and imports nothing else", async () => {
  const { db, s } = await setup({ app: true });
  s.capture(stray("kept"));
  const statements = [];
  const watched = { execute: async (sql) => (statements.push(sql), db.execute(sql)) };
  const r = await unmatchedPictures(watched, { buckets: ["shots", "images"], listPage: s.listPage, now: new Date(NOW) });
  assert.deepEqual(keysOf(r), [stray("kept")]);
  assert.ok(statements.length >= 5);
  for (const sql of statements) assert.match(sql, /^SELECT [^;]*$/);
  const source = fs.readFileSync("pipeline/unmatched-pictures.mjs", "utf8");
  assert.deepEqual([...source.matchAll(/^import .*|\bimport\(.*|\brequire\(.*/gm)].map((m) => m[0]), ['import { createHash } from "node:crypto";']);
});

test("the summary lists the first keys only, and counts the rest", async () => {
  const { s, count } = await setup();
  for (let i = 0; i < 1203; i++) s.put("shots", `${stray(`old-${i}`)}/hero.jpg`, OLD - i * 1000);
  const r = await count({ maxRequests: 1000 });
  const report = unmatchedPicturesReport(r);
  assert.match(report, /^1,203 of the 1,204 stored picture sets have a key that no row uses \(1,203 files\)\./m);
  const lines = report.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(KEYS_SHOWN, 10);
  assert.equal(lines.length, 11);
  assert.ok(lines[0].startsWith(`- ${stray("old-0")}: 1 file(s)`) && lines[9].startsWith(`- ${stray("old-9")}:`), "newest first");
  assert.equal(lines[10], "- and 1,193 more");
});

test("the nightly script writes the count after its own summary, asks the storage only for listings, and stays green when the count fails", async () => {
  const { s, dir, file } = await setup({ app: true });
  s.capture(stray("left"));
  s.capture(stray("uploading"), Date.now());
  const stored = path.join(dir, "stored.json");
  fs.writeFileSync(stored, JSON.stringify(Object.fromEntries(Object.entries(s.files).map(([bucket, files]) => [bucket, Object.fromEntries(files)]))));
  const run = (name, extra = {}) => {
    const out = { summary: path.join(dir, `${name}.md`), log: path.join(dir, `${name}.log`) };
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(R2_|TURSO_)/.test(k)));
    const r = spawnSync(process.execPath, ["--import", "./tests/helpers/mock-s3.mjs", "pipeline/purge-delisted.mjs"], {
      env: {
        ...env,
        LOCAL_DB_FILE: file,
        R2_ACCOUNT_ID: "test",
        R2_ACCESS_KEY_ID: "test",
        R2_SECRET_ACCESS_KEY: "test",
        R2_BUCKET: "shots",
        R2_IMAGES_BUCKET: "images",
        GITHUB_STEP_SUMMARY: out.summary,
        MOCK_S3: stored,
        MOCK_S3_LOG: out.log,
        ...extra,
      },
      encoding: "utf8",
    });
    const asked = fs.readFileSync(out.log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    return { ...r, summary: fs.readFileSync(out.summary, "utf8"), asked };
  };

  const ok = run("ok");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.summary, /### Purge[\s\S]*### Pictures of sites hidden[\s\S]*Old image versions[\s\S]*### Picture sets that belong to no site/);
  assert.match(ok.summary, new RegExp(`1 of the 3 stored picture sets have a key that no row uses \\(4 files\\)[\\s\\S]*- ${stray("left")}: 4 file\\(s\\)`));
  assert.match(ok.summary, /Not in that number: 1 set\(s\) with a file stored in the last 24 hours\./);
  assert.ok(ok.stdout.includes("### Picture sets that belong to no site"));
  assert.doesNotMatch(ok.stdout, /::warning::/);
  assert.deepEqual([...new Set(ok.asked.map((a) => a.name))], ["ListObjectsV2Command"]);
  // The count's own requests are the ones with a time limit: three pages of each bucket.
  assert.deepEqual(ok.asked.filter((a) => a.signal).map((a) => a.bucket), ["shots", "shots", "shots", "images", "images", "images"]);

  // Only the count lists the shots bucket here: the parts before it are done and said, and the job stays green.
  const down = run("down", { MOCK_S3_DOWN: "shots" });
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.summary, /### Purge[\s\S]*Old image versions[\s\S]*### Picture sets that belong to no site\n\nNot counted \(connect ETIMEDOUT\)/);
  assert.match(down.stdout, /^::warning::The picture sets that belong to no site were not counted: connect ETIMEDOUT$/m);
});
