// Tiers kept incrementally (lib/tiers-db.mjs): a vote moves two rows, the
// histogram follows by trigger, the daily run finds the cutoffs with a few
// indexed reads and rewrites only the letters that changed, and every query
// it runs uses an index (no scan of the table).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { applyFaceoff, bucketOf, computeCutoffs, dailyTiers, ensureTierSchema, readSiteRow, readTierMeta, standingOf, undoFaceoff, writeTierMeta } from "../lib/tiers-db.mjs";
import { seedNewcomers } from "../lib/tiers-store.mjs";
import { orderLibrary, placingRating, rankLibrary, seedFromScore, tierForRating } from "../lib/tiers.mjs";

async function db() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-inc-"));
  const client = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(client);
  await ensureTierSchema(client);
  return client;
}

const url = (i) => `https://m${String(i).padStart(5, "0")}.dev/`;

/**
 * `n` members with starting ratings from their code scores, plus a graded grade each, so the daily run can write
 * the letter. Scores come in steps of a tenth, `tie` sites to a step, so sites with the same score tie.
 */
async function library(client, n, tie = 1) {
  const rows = [];
  const points = (i) => Math.round((100 - Math.floor(i / tie) * 0.1) * 10) / 10;
  const range = { lo: points(n - 1), hi: points(0) };
  for (let i = 0; i < n; i++) {
    const s = seedFromScore(points(i), range);
    const rating = placingRating({ ...s, seed: s.mu, votes: 0 });
    rows.push({
      sql: "INSERT INTO tier_ratings (url, mu, sigma, rating, bucket, member, seeded, points, seed) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)",
      args: [url(i), s.mu, s.sigma, rating, bucketOf(rating), points(i), s.mu],
    });
    rows.push({ sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?)", args: [url(i), JSON.stringify({ tier: "B", is_portfolio: true, rank: { tier: "B" } })] });
  }
  for (let k = 0; k < rows.length; k += 400) await client.batch(rows.slice(k, k + 400), "write");
}

const histMatches = async (client) => {
  const h = (await client.execute("SELECT bucket, n FROM tier_hist WHERE n != 0 ORDER BY bucket")).rows.map((r) => [Number(r.bucket), Number(r.n)]);
  const g = (await client.execute("SELECT bucket, COUNT(*) AS n FROM tier_ratings WHERE member = 1 GROUP BY bucket ORDER BY bucket")).rows.map((r) => [Number(r.bucket), Number(r.n)]);
  assert.deepEqual(h, g);
};

test("the histogram follows every insert, rating change, membership change and delete", async () => {
  const client = await db();
  await library(client, 300);
  await histMatches(client);
  await applyFaceoff(client, { winner: url(299), loser: url(0) });
  await histMatches(client);
  await client.execute({ sql: "UPDATE tier_ratings SET member = 0 WHERE url = ?", args: [url(5)] });
  await client.execute({ sql: "DELETE FROM tier_ratings WHERE url = ?", args: [url(6)] });
  await histMatches(client);
});

test("a vote moves its two portfolios at once and marks them; Undo takes it back exactly", async () => {
  const client = await db();
  await library(client, 50);
  const before = await readSiteRow(client, url(49));
  const after = await applyFaceoff(client, { winner: url(49), loser: url(0), voteId: 7 });
  assert.ok(after[url(49)].mu > before.mu);
  const row = await readSiteRow(client, url(49));
  assert.equal(row.votes, 1);
  assert.equal(row.faceoffs, 1);
  assert.equal(Number((await client.execute({ sql: "SELECT dirty FROM tier_ratings WHERE url = ?", args: [url(49)] })).rows[0].dirty), 1);
  // Undo, with nothing in between: exactly the rating before.
  assert.equal(await undoFaceoff(client, { voteId: 7, winner: url(49), loser: url(0) }), true);
  const back = await readSiteRow(client, url(49));
  assert.equal(back.mu, before.mu);
  assert.equal(back.sigma, before.sigma);
  assert.equal(back.votes, 0);
  assert.equal(await undoFaceoff(client, { voteId: 7, winner: url(49), loser: url(0) }), false);
  // A site with no row yet (not graded) gets one, outside the library.
  await applyFaceoff(client, { winner: "https://ungraded.dev/", loser: url(1) });
  const fresh = await readSiteRow(client, "https://ungraded.dev/");
  assert.equal(fresh.member, 0);
  assert.equal(fresh.votes, 1);
  await histMatches(client);
});

for (const tie of [1, 7, 60]) {
  test(`the cutoffs give every member the same tier as the full ranking (ties of ${tie})`, async () => {
    const client = await db();
    await library(client, 1500, tie);
    // Some votes, so the ratings are not just the seeds: ten sites from far down get 6 each (past the provisional 5).
    for (let k = 0; k < 60; k++) await applyFaceoff(client, { winner: url(1400 + (k % 10)), loser: url(k * 7) });
    const { n, cutoffs } = await computeCutoffs(client);
    assert.equal(n, 1500);
    const rows = (await client.execute("SELECT url, mu, sigma, votes, seed, points FROM tier_ratings WHERE member = 1")).rows.map((r) => ({
      url: String(r.url),
      mu: Number(r.mu),
      sigma: Number(r.sigma),
      votes: Number(r.votes),
      seed: Number(r.seed),
      points: Number(r.points),
      seeded: true,
    }));
    const full = rankLibrary(orderLibrary(rows));
    const wrong = rows.filter((r) => tierForRating(placingRating(r), cutoffs, r.points) !== full.get(r.url).tier).map((r) => [r.url, full.get(r.url).tier]);
    assert.deepEqual(wrong, []);
    // A tie never splits: every site with the same rating and score has the same letter.
    const letters = new Map();
    for (const r of rows) {
      const k = `${placingRating(r)}:${r.points}`;
      letters.set(k, new Set([...(letters.get(k) ?? []), full.get(r.url).tier]));
    }
    assert.ok([...letters.values()].every((t) => t.size === 1));
  });
}

/** Counts the rows each statement returns plus the rows an OFFSET skips: what a row-billed database reads. */
function counting(client) {
  const stats = { reads: 0, writes: 0, statements: [] };
  const offsetOf = (stmt) => {
    const sql = typeof stmt === "string" ? stmt : stmt.sql;
    if (!/OFFSET \?/i.test(sql)) return 0;
    const args = stmt.args ?? [];
    return Number(args[args.length - 1]) || 0;
  };
  const wrap = (stmt, res) => {
    stats.reads += res.rows.length + offsetOf(stmt);
    stats.writes += res.rowsAffected || 0;
    stats.statements.push(typeof stmt === "string" ? stmt : stmt.sql);
    return res;
  };
  return {
    stats,
    db: {
      execute: async (stmt) => wrap(stmt, await client.execute(stmt)),
      batch: async (stmts, mode) => {
        const out = await client.batch(stmts, mode);
        out.forEach((res, i) => wrap(stmts[i], res));
        return out;
      },
    },
  };
}

test("the daily run reads a few rows, rewrites only changed letters, and never scans the table", async () => {
  const client = await db();
  await library(client, 2000);
  // The first run: every member gets its letter.
  const first = await dailyTiers(client);
  assert.equal(first.n, 2000);
  assert.ok(first.changed > 1000, "the first run writes the letters that differ from the stored B");
  const meta = await readTierMeta(client);
  // A day of votes: 30 face-offs among the lowest-ranked, five each for six of them (past the provisional 5).
  for (let k = 0; k < 30; k++) await applyFaceoff(client, { winner: url(1999 - (k % 6)), loser: url(1500 + k) });
  const { db: counted, stats } = counting(client);
  // The schema is already there for this client; the counting wrapper is a new object, so mark it ready by running once.
  const second = await dailyTiers(counted, { purge: async (urls) => (counted.purged = urls) });
  assert.ok(second.candidates < 200, `looked at ${second.candidates}`);
  assert.ok(stats.reads < 1000, `read ${stats.reads} rows`);
  // Every letter now matches the cutoffs; the profiles that changed were purged.
  const after = await readTierMeta(client);
  const rows = (await client.execute("SELECT url, mu, sigma, faceoffs, votes, member, seeded, points, seed, tier FROM tier_ratings WHERE member = 1")).rows;
  for (const r of rows) {
    const s = standingOf({ mu: Number(r.mu), sigma: Number(r.sigma), faceoffs: Number(r.faceoffs), votes: Number(r.votes), member: 1, seeded: 1, points: Number(r.points), seed: Number(r.seed) }, after);
    assert.equal(String(r.tier), s.tier, String(r.url));
  }
  assert.equal((counted.purged ?? []).length, second.changed);
  // The stored grade follows the changed letters.
  const g = JSON.parse(String((await client.execute({ sql: "SELECT ai_rubric FROM portfolios WHERE url = ?", args: [url(1999)] })).rows[0].ai_rubric));
  assert.equal(g.rank.tier, rows.find((r) => String(r.url) === url(1999)).tier);
  // Nothing new: nothing changes, and little is read.
  const third = await dailyTiers(client);
  assert.equal(third.changed, 0);
  assert.equal(third.voted, 0);
  assert.ok(meta.at);
  // No statement of the daily run scans tier_ratings.
  for (const sql of new Set(stats.statements.filter((q) => /tier_ratings/.test(q) && /^\s*SELECT/i.test(q)))) {
    const args = (sql.match(/\?/g) ?? []).map(() => 0);
    const plan = (await client.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows.map((r) => String(r.detail)).join(" | ");
    assert.doesNotMatch(plan, /SCAN tier_ratings(?! USING)/, `${sql} -> ${plan}`);
  }
});

test("a site delisted, marked down or graded 'not a portfolio' leaves the cutoffs at once, and comes back at the next daily run when it recovers", async () => {
  const client = await db();
  await library(client, 100);
  const members = async () => Number((await client.execute("SELECT COALESCE(SUM(n), 0) AS n FROM tier_hist")).rows[0].n);
  const memberOf = async (u) => Number((await client.execute({ sql: "SELECT member FROM tier_ratings WHERE url = ?", args: [u] })).rows[0].member);
  assert.equal(await members(), 100);
  await client.execute({ sql: "UPDATE portfolios SET delisted_at = '2026-11-13' WHERE url = ?", args: [url(1)] });
  await client.execute({ sql: "UPDATE portfolios SET health = 'down' WHERE url = ?", args: [url(2)] });
  await client.execute({ sql: "UPDATE portfolios SET ai_rubric = json_set(ai_rubric, '$.is_portfolio', json('false')) WHERE url = ?", args: [url(3)] });
  assert.equal(await members(), 97);
  assert.deepEqual([await memberOf(url(1)), await memberOf(url(2)), await memberOf(url(3))], [0, 0, 0]);
  await histMatches(client);
  // The cutoffs no longer count them.
  assert.equal((await computeCutoffs(client)).n, 97);
  // Back: listed again, up again, a portfolio again.
  await client.execute({ sql: "UPDATE portfolios SET delisted_at = NULL WHERE url = ?", args: [url(1)] });
  await client.execute({ sql: "UPDATE portfolios SET health = 'live' WHERE url = ?", args: [url(2)] });
  await client.execute({ sql: "UPDATE portfolios SET ai_rubric = json_set(ai_rubric, '$.is_portfolio', json('true')) WHERE url = ?", args: [url(3)] });
  // The trigger only takes sites out; coming back goes through the membership rule, at the daily run (here its first step).
  assert.equal(await members(), 97);
  await writeTierMeta(client, { n: 97, cutoffs: [], hist: [], perPoint: 4, at: "2026-11-13T00:00:00Z" });
  const before = Number((await client.execute({ sql: "SELECT mu FROM tier_ratings WHERE url = ?", args: [url(2)] })).rows[0].mu);
  assert.deepEqual((await seedNewcomers(client)).sort(), [url(1), url(2), url(3)].sort());
  assert.equal(await members(), 100);
  assert.equal(Number((await client.execute({ sql: "SELECT mu FROM tier_ratings WHERE url = ?", args: [url(2)] })).rows[0].mu), before, "back with its rating");
  await histMatches(client);
  // A grade written in place (the daily letter) changes nothing; a removed portfolio leaves.
  await client.execute({ sql: "UPDATE portfolios SET ai_rubric = json_set(ai_rubric, '$.rank.tier', 'A') WHERE url = ?", args: [url(4)] });
  assert.equal(await members(), 100);
  await client.execute({ sql: "DELETE FROM portfolios WHERE url = ?", args: [url(5)] });
  assert.equal(await members(), 99);
  // The daily run rewrites the moved sites' letters (they were marked).
  const d = await dailyTiers(client);
  assert.equal(d.voted, 4);
});

test("the daily run purges exactly the profiles whose letter changed, by their tag, 100 at a time", async () => {
  const { purgeProfilesOf } = await import("../worker/tier-purge.ts");
  const { profileTag } = await import("../worker/edge-cache.ts");
  const client = await db();
  await library(client, 3000);
  await dailyTiers(client);
  const before = new Map((await client.execute("SELECT url, tier FROM tier_ratings")).rows.map((r) => [String(r.url), String(r.tier)]));
  // Enough votes that well over 100 letters change: 80 sites from the bottom win 5 each (past the provisional 5).
  for (let k = 0; k < 400; k++) await applyFaceoff(client, { winner: url(2999 - (k % 80)), loser: url(k) });
  const calls = [];
  const fake = async (tags) => (calls.push(tags), true);
  let changedUrls = [];
  const d = await dailyTiers(client, { purge: async (urls) => ((changedUrls = urls), purgeProfilesOf(urls, fake, profileTag)) });
  const after = new Map((await client.execute("SELECT url, tier FROM tier_ratings")).rows.map((r) => [String(r.url), String(r.tier)]));
  const changed = [...after].filter(([u, t]) => before.get(u) !== t).map(([u]) => u).sort();
  assert.ok(changed.length > 100, `${changed.length} changed`);
  assert.equal(d.changed, changed.length);
  assert.deepEqual([...changedUrls].sort(), changed);
  assert.deepEqual(calls.flat().sort(), changed.map(profileTag).sort());
  assert.ok(calls.every((c) => c.length <= 100));
  // Nothing changed: no purge at all; a failing purge never fails the run.
  calls.length = 0;
  await dailyTiers(client, { purge: async (urls) => purgeProfilesOf(urls, fake) });
  assert.equal(calls.length, 0);
  assert.equal(await purgeProfilesOf([url(1)], async () => { throw new Error("down"); }, profileTag), 0);
  assert.equal(await purgeProfilesOf([url(1)], undefined, profileTag), 0);
});

test("one win never carries a site into the top 10 (owner, 2026-12-13), whatever its opponent; five votes let them count", async () => {
  const client = await db();
  // 400 sites, the best 50 tied on the top score, as the real library has 315 tied at the top.
  await library(client, 400, 1);
  await client.execute({ sql: "UPDATE tier_ratings SET points = 100, mu = 37, seed = 37, rating = 37 - 2 * sigma, bucket = CAST((37 - 2 * sigma) * 4 AS INTEGER) WHERE url IN (SELECT url FROM tier_ratings ORDER BY rating DESC LIMIT 50)" });
  const placeOf = async (u) => {
    const me = (await client.execute({ sql: "SELECT rating, points FROM tier_ratings WHERE url = ?", args: [u] })).rows[0];
    const r = await client.execute({ sql: "SELECT COUNT(*) AS n FROM tier_ratings WHERE member = 1 AND (rating > ? OR (rating = ? AND points > ?))", args: [me.rating, me.rating, me.points] });
    return 1 + Number(r.rows[0].n);
  };
  assert.equal(await placeOf(url(0)), 1);
  assert.equal(await placeOf(url(49)), 1, "the 50 tied share the first place");
  assert.equal(await placeOf(url(50)), 51);
  const sites = [url(0), url(25), url(50), url(60), url(200), url(399)];
  let voteId = 1;
  for (const me of sites) {
    const before = await placeOf(me);
    for (const op of sites) {
      if (op === me) continue;
      await applyFaceoff(client, { winner: me, loser: op, voteId });
      const after = await placeOf(me);
      assert.equal(after, before, `${me} beat ${op}: from ${before} to ${after}`);
      if (before > 10) assert.ok(after > 10);
      await undoFaceoff(client, { voteId: voteId++, winner: me, loser: op });
    }
  }
  // The votes still count: at its fifth, a mid-table site that won them all moves up, past the tie at the top.
  const mid = url(200);
  const start = await placeOf(mid);
  for (let k = 0; k < 4; k++) await applyFaceoff(client, { winner: mid, loser: url(10 + k) });
  assert.equal(await placeOf(mid), start, "four wins: still placed by its code score");
  await applyFaceoff(client, { winner: mid, loser: url(14) });
  assert.ok((await placeOf(mid)) < start, "the fifth vote: all five count");
});

test("the daily run promotes to S on 3 wins in the top 1%, and takes it away when the site falls out", async () => {
  const client = await db();
  await library(client, 300);
  const tierOfUrl = async (u) => String((await client.execute({ sql: "SELECT tier FROM tier_ratings WHERE url = ?", args: [u] })).rows[0].tier);
  await dailyTiers(client);
  assert.equal(await tierOfUrl(url(0)), "A+", "no S at the start");
  // Three wins over sites near the bottom: still in the top 1% (3 places of 300), now S.
  for (let k = 0; k < 3; k++) await applyFaceoff(client, { winner: url(0), loser: url(290 + k) });
  assert.equal(Number((await readSiteRow(client, url(0))).wins), 3);
  await dailyTiers(client);
  const meta = await readTierMeta(client);
  assert.deepEqual(meta.sBand.holders, [url(0)]);
  assert.equal(await tierOfUrl(url(0)), "SSS");
  assert.equal(standingOf(await readSiteRow(client, url(0)), meta).tier, "SSS");
  // Losses push site 0 out of the top 1%: it loses S at the next daily run.
  for (let k = 0; k < 12; k++) await applyFaceoff(client, { winner: url(250 + k), loser: url(0) });
  await dailyTiers(client);
  const row = await readSiteRow(client, url(0));
  assert.equal(row.wins, 3);
  assert.notEqual(await tierOfUrl(url(0)), "SSS");
  assert.ok(!(await readTierMeta(client)).sBand?.holders?.includes(url(0)));
  // Undo takes a win back.
  await applyFaceoff(client, { winner: url(5), loser: url(6), voteId: 77 });
  assert.equal((await readSiteRow(client, url(5))).wins, 1);
  await undoFaceoff(client, { voteId: 77, winner: url(5), loser: url(6) });
  assert.equal((await readSiteRow(client, url(5))).wins, 0);
});
