// The gap seen on 2026-12-09: a profile page cached while it named image
// version A, a capture that moves the row to version B, and a visitor who
// still gets the cached page. The pictures of A must load until the cache
// can no longer hold that page, and only then be swept
// (pipeline/old-images.mjs, pipeline/shot-store.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { ALL_IMAGE_FILES, IMAGE_FILES } from "../pipeline/fullpage.mjs";
import { RETAIN_DAYS, namedFiles, sweepOldImages } from "../pipeline/old-images.mjs";
import { imageKey, storeVersion } from "../pipeline/shot-store.mjs";

// Shot keys are 16 hex characters; built at run time so a secret scanner does not read them as a key.
const KEY = ["01234567", "89abcdef"].join("");
const OTHER = ["fedcba98", "76543210"].join("");
const DAY = 86400000;

/** A stand-in bucket that keeps objects with their upload times, and answers like S3's list and delete. */
function fakeR2(now) {
  const objects = new Map();
  const commands = {
    PutObjectCommand: class { constructor(input) { this.name = "put"; this.input = input; } },
    DeleteObjectsCommand: class { constructor(input) { this.name = "delete"; this.input = input; } },
    ListObjectsV2Command: class { constructor(input) { this.name = "list"; this.input = input; } },
  };
  const bucket = {
    objects,
    now,
    commands,
    send: async (c) => {
      if (c.name === "put") objects.set(c.input.Key, new Date(bucket.now));
      if (c.name === "delete") for (const o of c.input.Delete.Objects) objects.delete(o.Key);
      if (c.name === "list") {
        // Two pages, to cover the continuation.
        const all = [...objects].map(([Key, LastModified]) => ({ Key, LastModified })).sort((a, b) => a.Key.localeCompare(b.Key));
        const from = c.input.ContinuationToken ? Number(c.input.ContinuationToken) : 0;
        const page = all.slice(from, from + 5);
        return { Contents: page, IsTruncated: from + 5 < all.length, NextContinuationToken: String(from + 5) };
      }
      return {};
    },
  };
  return bucket;
}

const files = Object.fromEntries(Object.values(IMAGE_FILES).flatMap((f) => [[f.tall, Buffer.from("t")], [f.thumb, Buffer.from("s")]]));
const row = (v, firstFive) => ({ shot_key: KEY, meta: JSON.stringify({ fullPage: { v } }), facts: JSON.stringify(firstFive ? { first_five: firstFive } : {}) });
const exists = (r2, v, f) => r2.objects.has(imageKey(KEY, v, f));
const sweep = (r2, rows) => sweepOldImages({ send: r2.send, commands: r2.commands, bucket: "b", rows, now: r2.now });

test("a page cached while it named version A still finds A's pictures after a capture moves the row to B", async () => {
  const r2 = fakeR2(Date.parse("2026-12-09T03:00:00Z"));
  await storeVersion({ send: r2.send, commands: r2.commands, bucket: "b", shotKey: KEY, v: "aaaa", files });
  // The profile is rendered and cached now: it names A.
  const cachedPage = { names: "aaaa" };

  // The capture stores B and points the row at it.
  r2.now += 60000;
  await storeVersion({ send: r2.send, commands: r2.commands, bucket: "b", shotKey: KEY, v: "bbbb", files });
  const rows = [row("bbbb")];

  // 20 minutes later (the observed window), and the same night's sweep: every picture the cached page names loads.
  r2.now += 20 * 60000;
  const same = await sweep(r2, rows);
  assert.equal(same.deleted, 0);
  for (const f of ALL_IMAGE_FILES) assert.ok(exists(r2, cachedPage.names, f), `A/${f} must still load`);

  // 8 days on (the edge cache's day plus its week of stale serving): still there.
  r2.now += 8 * DAY;
  assert.equal((await sweep(r2, rows)).deleted, 0);
  for (const f of ALL_IMAGE_FILES) assert.ok(exists(r2, "aaaa", f));

  // Past RETAIN_DAYS A is swept; B, the row's version, never.
  r2.now += (RETAIN_DAYS - 8) * DAY;
  const late = await sweep(r2, rows);
  assert.equal(late.deleted, ALL_IMAGE_FILES.length);
  for (const f of ALL_IMAGE_FILES) {
    assert.equal(exists(r2, "aaaa", f), false);
    assert.ok(exists(r2, "bbbb", f));
  }
});

test("the sweep keeps what a row names however old, the first five pictures it names, and other shot keys without a row", async () => {
  const r2 = fakeR2(Date.parse("2026-01-01T00:00:00Z"));
  const ff = { mobile: { state: "measured", at5: { picture: { file: "p1/five-phone.avif" } } }, desktop: { state: "measured", at5: { picture: { file: "p1/five-desktop.avif" } } } };
  await storeVersion({ send: r2.send, commands: r2.commands, bucket: "b", shotKey: KEY, v: "bbbb", files });
  for (const f of ["p0/five-phone.avif", "p1/five-phone.avif", "p1/five-desktop.avif"]) r2.objects.set(`${KEY}/${f}`, new Date(r2.now));
  r2.objects.set(`${OTHER}/zzzz/desktop.avif`, new Date(r2.now));
  r2.objects.set(`${KEY}/hero.jpg`, new Date(r2.now));
  r2.now += 400 * DAY;
  const out = await sweep(r2, [row("bbbb", ff)]);
  assert.equal(out.deleted, 1, "only the picture no row names (p0)");
  assert.equal(r2.objects.has(`${KEY}/p0/five-phone.avif`), false);
  assert.ok(r2.objects.has(`${KEY}/p1/five-phone.avif`) && r2.objects.has(`${KEY}/p1/five-desktop.avif`));
  assert.ok(r2.objects.has(`${OTHER}/zzzz/desktop.avif`), "no row for that shot key: left to the purge of delisted sites");
  assert.ok(r2.objects.has(`${KEY}/hero.jpg`));
  for (const f of ALL_IMAGE_FILES) assert.ok(exists(r2, "bbbb", f));
});

test("a row whose version cannot be read, or an object with no upload time, is never swept", async () => {
  const r2 = fakeR2(Date.parse("2026-01-01T00:00:00Z"));
  await storeVersion({ send: r2.send, commands: r2.commands, bucket: "b", shotKey: KEY, v: "aaaa", files });
  r2.now += 400 * DAY;
  assert.equal((await sweep(r2, [{ shot_key: KEY, meta: "not json", facts: null }])).deleted, 0);
  assert.equal((await sweep(r2, [{ shot_key: KEY, meta: "{}", facts: null }])).deleted, 0);
  assert.equal(namedFiles([{ shot_key: KEY, meta: "{}", facts: null }]).size, 0);
  r2.objects.set(`${KEY}/old0/desktop.avif`, undefined);
  const out = await sweep(r2, [row("bbbb")]);
  assert.equal(out.deleted, ALL_IMAGE_FILES.length, "the real old version goes");
  assert.ok(r2.objects.has(`${KEY}/old0/desktop.avif`), "an object with no upload time stays");
});
