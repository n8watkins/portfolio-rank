// The tier letter beside the new profile's code score (lib/profile-next/code-tier.mjs):
// the letter the ranking system stored for a library member (tier_ratings.tier),
// with its place in the ranked list from the daily meta (tier_meta: n and the
// histogram; the page says it as a band, lib/profile-next/rank-band.mjs), read only; nothing for a site outside the library, one with no
// stored letter, or before the tier tables exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { bucketOf, ensureTierSchema, writeTierMeta } from "../lib/tiers-db.mjs";
import { cautious } from "../lib/tiers.mjs";
import { codeTier } from "../lib/profile-next/code-tier.mjs";

const fresh = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pn-tier-"));
  return { db: createClient({ url: `file:${path.join(dir, "db.sqlite")}` }), dir };
};

const MEMBER = "https://member.example";
const OUTSIDE = "https://outside.example";
const NO_LETTER = "https://no-letter.example";
const r = { mu: 30, sigma: 2 };
const rating = cautious(r);
const b = bucketOf(rating);

async function seeded() {
  const { db, dir } = fresh();
  await ensureTierSchema(db);
  const row = (url, member, tier) =>
    db.execute({
      sql: "INSERT INTO tier_ratings (url, mu, sigma, rating, bucket, member, seeded, points, tier) VALUES (?, ?, ?, ?, ?, ?, 1, 61.5, ?)",
      args: [url, r.mu, r.sigma, rating, b, member, tier],
    });
  await row(MEMBER, 1, "B+");
  // A site with face-offs that left the library keeps its row, never shown as a tier.
  await row(OUTSIDE, 0, "A");
  await row(NO_LETTER, 1, null);
  return { db, dir };
}

test("a library member: its stored letter (never a recomputed one), its place in the ranked list from the daily meta", async () => {
  const { db, dir } = await seeded();
  // 79 sites above, 21 in its bucket: place 80 of 200 (the first of its bucket, as a tie shares its first place).
  // The meta's cutoffs would put it in A; the stored letter is what shows.
  await writeTierMeta(db, { n: 200, cutoffs: [{ tier: "A", min: rating - 1 }], hist: [[b + 1, 79], [b, 21]], perPoint: 4, at: new Date().toISOString() });
  assert.deepEqual(await codeTier(db, MEMBER), { tier: "B+", place: 80, of: 200 });
  // A meta already read is used as given.
  assert.deepEqual(await codeTier(db, MEMBER, { n: 1000, hist: [[b, 1]], perPoint: 4 }), { tier: "B+", place: 1, of: 1000 });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("before the first daily run (no meta): the letter alone, no place", async () => {
  const { db, dir } = await seeded();
  assert.deepEqual(await codeTier(db, MEMBER), { tier: "B+", place: null, of: null });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("no letter for a site outside the library, a member with none stored, or an address with no row", async () => {
  const { db, dir } = await seeded();
  await writeTierMeta(db, { n: 200, hist: [[b, 1]], perPoint: 4 });
  assert.equal(await codeTier(db, OUTSIDE), null);
  assert.equal(await codeTier(db, NO_LETTER), null);
  assert.equal(await codeTier(db, "https://unknown.example"), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("before the tier tables exist: no letter, and nothing is created on the read", async () => {
  const { db, dir } = fresh();
  assert.equal(await codeTier(db, MEMBER), null);
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'tier_%'")).rows;
  assert.deepEqual(tables, []);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
