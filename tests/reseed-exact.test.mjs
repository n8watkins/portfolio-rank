// One truth behind every place (lib/ranking/reseed.mjs): after any order of
// days, votes and outages, each site stands exactly where one replay of all
// votes over the present starts puts it, and the undo gives back exactly the
// ratings of before, plus the votes given since. The first tests are an
// independent review's; they failed while a move was a shift of one site.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESEED_ON, SIGMA_UNSURE } from "../lib/ranking/config.mjs";
import { reseedRows } from "../lib/ranking/reseed.mjs";
import { reseedRun, reseedState, undoReseeds } from "../lib/ranking/reseed-run.mjs";
import { dailyRun, loadFaceoffs, refreshTiers } from "../lib/tiers-store.mjs";
import { rowOf, undoFaceoff } from "../lib/tiers-db.mjs";
import { rateFaceoffs } from "../lib/tiers-rating.mjs";
import { placingRating, seedFromScore } from "../lib/tiers.mjs";
import { DAY, HOUR, NOW, REBUILT, cache, cacheStmt, grade, insertStmt, inspect, iso, library, psi, site, vote } from "./helpers/ranked-library.mjs";

const step = (db, now = NOW) => reseedRun(db, { now, enabled: true });
const daily = (db, now) => dailyRun(db, { now, reseed: (d, x) => step(d, x.now) });
const all = async (db) => new Map((await db.execute("SELECT * FROM tier_ratings ORDER BY url")).rows.map((r) => [String(r.url), { ...rowOf(r), rating: Number(r.rating) }]));
const health = (db, url, h) => db.execute({ sql: "UPDATE portfolios SET health = ? WHERE url = ?", args: [h, url] });

/** The same numbers every run. */
function random(seed) {
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  return { rnd, int: (n) => Math.floor(rnd() * n) };
}

/** Every vote, replayed at once over the starts of `rows`. */
async function replay(db, rows) {
  const seeds = new Map([...rows.values()].filter((r) => r.seed != null).map((r) => [r.url, { mu: r.seed, sigma: SIGMA_UNSURE }]));
  return rateFaceoffs(await loadFaceoffs(db), { seeds });
}
/** The sites whose stored rating is not that replay's. */
async function off(db, starts) {
  const now = await all(db);
  const truth = await replay(db, starts ?? now);
  return [...now.values()].flatMap((r) => {
    const x = truth.get(r.url);
    const same = Math.abs(r.mu - x.mu) < 1e-9 && Math.abs(r.sigma - x.sigma) < 1e-9 && r.votes === x.wins + x.losses && r.wins === x.won && Math.abs(r.rating - placingRating(r)) < 1e-9;
    return same ? [] : [`${r.url} mean ${r.mu}, one replay ${x.mu}`];
  });
}

/** 40 and 41 meet six times and have other votes: both are placed by their votes. Then each gets a faster page, on two days. */
async function twoDays() {
  const { db } = await library();
  for (let k = 0; k < 6; k++) await vote(db, k % 2 ? site(40) : site(41), k % 2 ? site(41) : site(40));
  for (let k = 0; k < 3; k++) await vote(db, site(40), site(100 + k));
  for (let k = 0; k < 3; k++) await vote(db, site(110 + k), site(41));
  const before = await all(db);
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  assert.deepEqual((await step(db, NOW)).urls, [site(40)]);
  await cache(db, `psi:${site(41)}`, psi(96), NOW + DAY - HOUR);
  assert.deepEqual((await step(db, NOW + DAY)).urls, [site(41)]);
  return { db, before };
}

test("two sites that faced each other and moved on two days stand where one replay puts them, and the undo brings both back", async () => {
  assert.equal(RESEED_ON, false);
  const { db, before } = await twoDays();
  assert.deepEqual(await off(db), []);
  assert.deepEqual(await undoReseeds(db, { apply: true, now: NOW + 2 * DAY }), { sites: 2, undone: 2 });
  const after = await all(db);
  for (const [url, a] of before) {
    const b = after.get(url);
    for (const k of ["points", "seed", "mu", "sigma", "rating"]) assert.ok(Math.abs(b[k] - a[k]) < 1e-9, `${url} ${k}: ${a[k]} before, ${b[k]} after`);
    assert.deepEqual([b.votes, b.wins], [a.votes, a.wins]);
  }
  db.close();
});

test("a site that is out of the library on the day of the undo is put back too", async () => {
  const { db } = await library();
  const before = (await all(db)).get(site(40));
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  await step(db);
  await health(db, site(40), "down");
  assert.deepEqual(await undoReseeds(db, { apply: true, now: NOW + DAY }), { sites: 1, undone: 1 });
  assert.equal((await all(db)).get(site(40)).member, 0, "it stays out until it works again");
  await health(db, site(40), "live");
  await dailyRun(db, { now: NOW + 2 * DAY });
  const after = (await all(db)).get(site(40));
  assert.deepEqual([after.member, after.points, after.seed, after.rating], [1, before.points, before.seed, before.rating]);
  db.close();
});

test("two runs started together leave what one run leaves", async () => {
  const [one, two] = [await library(), await library()];
  for (const { db } of [one, two]) {
    for (let k = 0; k < 6; k++) await vote(db, site(40), site(100 + k));
    for (const i of [40, 41]) await cache(db, `psi:${site(i)}`, psi(96), NOW - HOUR);
  }
  await step(one.db);
  const both = await Promise.allSettled([step(two.db), step(two.db)]);
  assert.ok(both.some((r) => r.status === "fulfilled"));
  const b = await all(two.db);
  for (const [url, row] of await all(one.db)) assert.deepEqual(b.get(url), row, url);
  one.db.close();
  two.db.close();
});

test("a vote taken back after a move counts for nothing from the next run on", async () => {
  const { db } = await library();
  for (let k = 0; k < 6; k++) await vote(db, site(40), site(100 + k));
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  await step(db);
  // The third of six: on the spot it is only taken back approximately (lib/tiers-db.mjs undoFaceoff).
  await takeBack(db, 3);
  await step(db, NOW + DAY);
  assert.equal((await all(db)).get(site(40)).votes, 5);
  assert.deepEqual(await off(db), []);
  db.close();
});

/** Takes the n-th newest vote back, as app/api/rank/undo does. */
async function takeBack(db, n = 0) {
  const v = (await db.execute({ sql: "SELECT id, winner, loser FROM votes ORDER BY id DESC LIMIT 1 OFFSET ?", args: [n] })).rows[0];
  await db.execute({ sql: "DELETE FROM votes WHERE id = ?", args: [v.id] });
  await undoFaceoff(db, { voteId: Number(v.id), winner: String(v.winner), loser: String(v.loser), at: iso(NOW) });
}

test("three weeks of new measurements, votes and outages in a random order, then the undo", async () => {
  const { rnd, int } = random(20261230);
  const { db } = await library();
  // Ten sites that meet each other again and again.
  const pick = () => site(40 + int(10));
  const meet = async (n) => {
    for (let k = 0; k < n; k++) {
      const [a, b] = [pick(), pick()];
      if (a !== b) await vote(db, a, b);
    }
  };
  await meet(40);
  const before = await all(db);
  let [moves, votes, outages] = [0, 0, 0];
  for (let day = 1; day <= 21; day++) {
    const now = NOW + day * DAY;
    for (let k = 0; k < 3; k++) await cache(db, `psi:${pick()}`, psi(int(101)), now - HOUR);
    const n = int(4);
    await meet(n);
    votes += n;
    if (rnd() < 0.2) await takeBack(db, int(5));
    const url = pick();
    const down = rnd() < 0.3;
    if (down) outages++;
    await health(db, url, down ? "down" : "live");
    const r = await daily(db, now);
    moves += r.reseed.up + r.reseed.down;
    assert.deepEqual(await off(db), [], `day ${day}`);
  }
  assert.ok(moves >= 10 && votes >= 20 && outages >= 3, `${moves} moves, ${votes} votes, ${outages} outages`);

  const { sites, undone } = await undoReseeds(db, { apply: true, now: NOW + 22 * DAY });
  assert.ok(sites >= 8 && undone === sites, `${undone} of ${sites}`);
  assert.deepEqual(await off(db, before), [], "the votes of now over the starts of before");
  for (const [url, row] of await all(db)) assert.deepEqual([row.points, row.seed], [before.get(url).points, before.get(url).seed], url);
  db.close();
});

test("a library of 3,183 from before the column is done within a day, and a run stays small", async () => {
  const { db } = await library();
  const old = REBUILT - DAY;
  const url = (i) => `https://q${i}.example/`;
  const stmts = [];
  for (let i = 150; i < 3183; i++) {
    stmts.push(insertStmt(url(i), { rubric: grade, at: old }), cacheStmt(`psi:${url(i)}`, psi(20 + (i % 76)), old));
    stmts.push(cacheStmt(`psi-desktop:${url(i)}`, psi(60 + (i % 40)), old), cacheStmt(`inspect:${url(i)}`, inspect(), old));
  }
  await db.batch(stmts, "write");
  for (let k = 0; k < 120; k++) await vote(db, site(k % 50), site(50 + (k % 90)));
  await refreshTiers(db, { now: REBUILT });
  await db.execute("UPDATE tier_ratings SET basis = NULL");
  // A third of them were measured again since.
  await db.batch(Array.from({ length: 1011 }, (_, k) => cacheStmt(`psi:${url(150 + 3 * k)}`, psi(30 + (k % 60)), NOW - HOUR)), "write");

  let requests = 0;
  const count = (d) => ({
    execute: (s) => (requests++, d.execute(s)),
    batch: (s, mode) => (requests++, d.batch(s, mode)),
    transaction: async (mode) => {
      const tx = await d.transaction(mode);
      return { ...count(tx), commit: () => (requests++, tx.commit()), close: () => tx.close() };
    },
  });
  let runs = 0;
  for (let left = 1; left > 0; runs++) {
    requests = 0;
    left = (await daily(count(db), NOW + runs * HOUR)).reseed.left;
    assert.ok(requests < 150, `${requests} requests in one run`);
    assert.ok(runs < 12, `not done after ${runs} hourly runs`);
  }
  assert.equal((await reseedState(db)).left, 0);
  assert.deepEqual(await off(db), []);
  db.close();
});

test("random libraries, each site measured on its own day: everybody stands where one replay puts them, and back", () => {
  const { rnd, int } = random(12345);
  const range = { lo: 20, hi: 95 };
  const url = (i) => `https://s${i}.example/`;
  const score = () => Math.round((20 + rnd() * 75) * 10) / 10;
  const placed = (scores, faceoffs) => {
    const seeds = new Map(scores.map((p, i) => [url(i), seedFromScore(p, range)]));
    const rated = rateFaceoffs(faceoffs, { seeds });
    return new Map(scores.map((points, i) => {
      const x = rated.get(url(i));
      return [url(i), { url: url(i), points, seed: seeds.get(url(i)).mu, mu: x.mu, sigma: x.sigma, votes: x.wins + x.losses, faceoffs: x.faceoffs, wins: x.won, member: 1, seeded: 1 }];
    }));
  };
  const equal = (a, b, what) => {
    for (const [u, r] of a) for (const k of ["points", "seed", "mu", "sigma", "votes", "wins"]) assert.ok(Math.abs(r[k] - b.get(u)[k]) < 1e-9, `${what}: ${u} ${k} ${r[k]}, one replay ${b.get(u)[k]}`);
  };
  for (let n = 0; n < 200; n++) {
    const size = 12 + int(30);
    const first = Array.from({ length: size }, score);
    const log = Array.from({ length: 20 + int(200) }, (_, k) => {
      const a = int(size);
      const b = (a + 1 + int(size - 1)) % size;
      return { id: k + 1, created_at: iso(REBUILT + k * 60000), rater_type: "human", ranking: [[url(a)], [url(b)]], starred: rnd() < 0.1 ? 1 : 0 };
    });
    // Votes come in between the days.
    let given = Math.ceil(log.length / 2);
    const rows = placed(first, log.slice(0, given));
    const next = [...first];
    for (let day = 0; day < 2 + int(8); day++) {
      const i = int(size);
      next[i] = score();
      given = Math.min(log.length, given + int(20));
      for (const [u, r] of reseedRows({ rows, faceoffs: log.slice(0, given), scores: new Map([[url(i), next[i]]]), range })) rows.set(u, r);
    }
    const faceoffs = log.slice(0, given);
    equal(rows, placed(next, faceoffs), `library ${n}`);
    const back = reseedRows({ rows, faceoffs, scores: new Map(first.map((p, i) => [url(i), p])), range });
    equal(new Map([...rows, ...back]), placed(first, faceoffs), `library ${n}, back`);
  }
});
