// The daily step that lets a fixed site climb (lib/ranking/reseed-run.mjs), on
// a database file: off it does not even read; on, a new site's guess is
// corrected as soon as its first measurements arrive, votes are kept, also one
// that arrives in the middle, a run that is cut off changes nothing, a drop gets
// its second measurement by itself, and all of it can be taken back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { RESEED_ON, SIGMA_UNSURE } from "../lib/ranking/config.mjs";
import { parseBasis, rowsTotal } from "../lib/ranking/basis.mjs";
import { approveReseed, reseedRun, reseedState, undoReseeds, waitingForLook } from "../lib/ranking/reseed-run.mjs";
import { ACTIVE } from "../pipeline/roster.mjs";
import { lighthouseDue } from "../lib/freshness.mjs";
import { dailyRun, loadFaceoffs, rankFromCode, refreshTiers } from "../lib/tiers-store.mjs";
import { readSiteRow, readTierMeta, rowOf, writeTierMeta } from "../lib/tiers-db.mjs";
import { rateFaceoffs } from "../lib/tiers-rating.mjs";
import { seedFromScore } from "../lib/tiers.mjs";
import { DAY, HOUR, NEW, NOW, cache, facts, insertStmt, inspect, iso, library, newcomer, psi, site, update, vote } from "./helpers/ranked-library.mjs";

const step = (db, now = NOW, o = {}) => reseedRun(db, { now, enabled: true, ...o });
const daily = (db, now = NOW, o = {}) => dailyRun(db, { now, reseed: (d, x) => step(d, x.now, o) });
const basisOf = async (db, url) => parseBasis((await db.execute({ sql: "SELECT basis FROM tier_ratings WHERE url = ?", args: [url] })).rows[0].basis);
const all = async (db) => new Map((await db.execute("SELECT * FROM tier_ratings ORDER BY url")).rows.map((r) => [String(r.url), { ...rowOf(r), rating: Number(r.rating) }]));
const close = (a, b, what = "") => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} is not ${b}`);
const errors = (db, url, n, at) => db.execute({ sql: "UPDATE portfolios SET meta = ?, captured_at = ? WHERE url = ?", args: [JSON.stringify({ overflow390: false, consoleErrors: n }), iso(at), url] });

/** The rating a site has when every vote is replayed over the starting ratings stored now. */
async function replayed(db, url) {
  const rows = await all(db);
  const seeds = new Map([...rows.values()].filter((r) => r.seed != null).map((r) => [r.url, { mu: r.seed, sigma: SIGMA_UNSURE }]));
  return rateFaceoffs(await loadFaceoffs(db), { seeds }).get(url);
}

/** `db`, with `opening()` awaited before each write transaction, and `ending()` when all of it is written but not committed. */
const watched = (db, { opening = async () => {}, ending = async () => {} }) => ({
  execute: (s) => db.execute(s),
  batch: (s, mode) => db.batch(s, mode),
  async transaction(mode) {
    await opening();
    const tx = await db.transaction(mode);
    const commit = async () => {
      await ending();
      await tx.commit();
    };
    return { execute: (s) => tx.execute(s), batch: (s) => tx.batch(s), commit, close: () => tx.close() };
  },
});

test("off, the step does not read, and the daily run is what it was", async () => {
  assert.equal(RESEED_ON, false);
  const none = { execute: () => assert.fail("a read"), batch: () => assert.fail("a write"), transaction: () => assert.fail("a transaction") };
  assert.equal(await reseedRun(none), null);

  const { db } = await library();
  await newcomer(db);
  const before = await all(db);
  // As the hourly job calls it (worker/tiers.ts).
  const r = await dailyRun(db, { now: NOW, reseed: reseedRun });
  assert.equal("reseed" in r, false);
  const after = await all(db);
  for (const [url, row] of before) assert.deepEqual({ ...after.get(url), tier: null }, { ...row, tier: null });
  assert.equal(await reseedState(db), null);
  db.close();
});

test("a site placed after the switch goes on is corrected as soon as its first measurements arrive", async () => {
  const { db } = await library();
  // It joins with nothing but its screenshot: Lighthouse and the share card count as the library's median.
  await db.execute(insertStmt(NEW, { at: NOW - HOUR }));
  assert.equal(await rankFromCode(db, NEW, { now: NOW }), true);
  const joined = await readSiteRow(db, NEW);
  const guessed = (await basisOf(db, NEW)).rows.filter((r) => !r[2]).map((r) => r[0]);
  assert.deepEqual(guessed, ["perfMobile", "perfDesktop", "accessibility", "seoBest", "shareText", "shareImage", "domain"]);

  // The daily run before they arrive: nothing to correct.
  const early = await daily(db, NOW + HOUR);
  assert.equal(early.reseed.corrected, 0);
  assert.equal((await readSiteRow(db, NEW)).points, joined.points);

  // They arrive, and it is a slow page without a share image: one run, no second measurement, however large the drop.
  await cache(db, `psi:${NEW}`, psi(10, { scores: { performance: 10, accessibility: 30, seo: 30, "best-practices": 30 } }), NOW + 2 * HOUR);
  await cache(db, `psi-desktop:${NEW}`, psi(10), NOW + 2 * HOUR);
  await cache(db, `inspect:${NEW}`, inspect({ ogImageLoads: false }), NOW + 3 * HOUR);
  const r = await daily(db, NOW + DAY);
  assert.deepEqual({ corrected: r.reseed.corrected, confirm: r.reseed.confirm, look: r.reseed.look }, { corrected: 1, confirm: 0, look: 0 });
  const row = await readSiteRow(db, NEW);
  assert.ok(row.points < joined.points - 20, `${joined.points} to ${row.points}`);
  const meta = await readTierMeta(db);
  close(row.seed, seedFromScore(row.points, meta.scoreRange).mu);
  close(row.mu, row.seed);
  const basis = await basisOf(db, NEW);
  assert.ok(basis.rows.every((x) => x[2] === 1), "every check has been made now");
  close(rowsTotal(basis.rows), row.points);
  assert.notEqual(row.tier, joined.tier, "the letter follows in the same run");

  // Exactly where it would have joined with everything measured.
  const twin = "https://twin.example/";
  await db.execute(insertStmt(twin, { at: NOW - HOUR }));
  for (const k of ["psi", "psi-desktop", "inspect"]) await db.execute({ sql: "INSERT INTO cache (k, v, at) SELECT ?, v, at FROM cache WHERE k = ?", args: [`${k}:${twin}`, `${k}:${NEW}`] });
  await rankFromCode(db, twin, { now: NOW + DAY });
  assert.equal((await readSiteRow(db, twin)).points, row.points);
  close((await readSiteRow(db, twin)).seed, row.seed);

  // And once: the next run has nothing to do for it.
  assert.equal((await daily(db, NOW + 2 * DAY)).reseed.looked, 0);
  db.close();
});

test("a place from before the column is recognised and corrected; the others only get their basis", async () => {
  const { db } = await library();
  await newcomer(db);
  await db.execute("UPDATE tier_ratings SET basis = NULL");
  const before = await all(db);
  const r = await step(db);
  assert.equal(r.looked, 151);
  assert.equal(r.corrected, 1);
  assert.deepEqual(r.urls, [NEW]);
  const after = await all(db);
  assert.ok(after.get(NEW).points < before.get(NEW).points);
  for (const [url, row] of before) if (url !== NEW) assert.deepEqual(after.get(url), row);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM tier_ratings WHERE basis IS NULL")).rows[0].n, 0);
  assert.equal((await step(db, NOW + DAY)).looked, 0);
  db.close();
});

test("votes are kept, and the new rating is the one all votes give over the new start", async () => {
  const { db } = await library();
  for (let k = 0; k < 7; k++) await vote(db, k % 3 ? site(40) : site(100 + k), k % 3 ? site(100 + k) : site(40));
  await newcomer(db);
  await vote(db, NEW, site(60));
  await vote(db, site(61), NEW);
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  const before = await all(db);
  const log = await loadFaceoffs(db);

  const r = await step(db);
  assert.deepEqual(new Set(r.urls), new Set([site(40), NEW]));
  assert.equal(r.up, 1);
  assert.equal(r.corrected, 1);
  const after = await all(db);
  for (const url of [site(40), NEW]) {
    const [a, b] = [before.get(url), after.get(url)];
    assert.deepEqual([b.votes, b.wins, b.faceoffs, b.first, b.member], [a.votes, a.wins, a.faceoffs, a.first, a.member]);
    const truth = await replayed(db, url);
    close(b.mu, truth.mu, url);
    close(b.sigma, truth.sigma, url);
  }
  assert.ok(after.get(site(40)).rating > before.get(site(40)).rating);
  assert.ok(after.get(NEW).rating < before.get(NEW).rating);
  // Whoever met them in a vote follows a little, with the same score, start and votes; nobody else is written.
  const met = new Set(log.flatMap((f) => f.ranking.flat()));
  for (const [url, row] of before) {
    if (r.urls.includes(url)) continue;
    if (!met.has(url)) assert.deepEqual(after.get(url), row);
    else {
      close(after.get(url).mu, (await replayed(db, url)).mu, url);
      for (const k of ["points", "seed", "votes", "wins", "faceoffs"]) assert.equal(after.get(url)[k], row[k], `${url} ${k}`);
    }
  }
  assert.deepEqual(await loadFaceoffs(db), log);
  db.close();
});

test("a site that came back without a stored start stands where a full rebuild puts it once its score changes", async () => {
  const { db } = await library();
  for (let k = 0; k < 6; k++) await vote(db, k % 3 ? site(7) : site(60 + k), k % 3 ? site(60 + k) : site(7));
  await db.execute({ sql: "UPDATE tier_ratings SET seed = NULL, mu = mu + 5, basis = NULL WHERE url IN (?, ?)", args: [site(7), site(8)] });
  const [lost, same] = [await readSiteRow(db, site(7)), await readSiteRow(db, site(8))];
  await cache(db, `inspect:${site(7)}`, inspect(), NOW - HOUR);
  await update(db, site(7), facts(), NOW - HOUR);
  await step(db);
  const fixed = await readSiteRow(db, site(7));
  assert.equal(fixed.points, lost.points + 10);
  assert.deepEqual([fixed.votes, fixed.wins, fixed.faceoffs], [6, 4, 6]);
  // Nothing new about the other one: its rating is not touched, and from now on it is its start.
  assert.deepEqual(await readSiteRow(db, site(8)), { ...same, seed: same.mu });
  await refreshTiers(db, { now: NOW });
  const rebuilt = await readSiteRow(db, site(7));
  close(fixed.mu, rebuilt.mu, "mu");
  close(fixed.sigma, rebuilt.sigma, "sigma");
  close(fixed.seed, rebuilt.seed, "seed");
  db.close();
});

test("a vote that arrives in the middle of a run is counted, once", async () => {
  const { db } = await library();
  await vote(db, site(40), site(100));
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  const before = await readSiteRow(db, site(40));
  // After the run read the measurements, before it reads the votes. Later it can not: it would wait for the transaction.
  const r = await step(watched(db, { opening: () => vote(db, site(40), site(101)) }));
  assert.deepEqual([r.urls, r.skipped], [[site(40)], 0]);
  const row = await readSiteRow(db, site(40));
  assert.equal(row.votes, before.votes + 1);
  assert.ok(row.points > before.points);
  for (const url of [site(40), site(100), site(101)]) close((await readSiteRow(db, url)).mu, (await replayed(db, url)).mu, url);
  // A vote after it builds on the new rating.
  await vote(db, site(40), site(102));
  close((await readSiteRow(db, site(40))).mu, (await replayed(db, site(40))).mu);
  db.close();
});

test("a site something else wrote in the middle of a run is left for the next one", async () => {
  const { db } = await library();
  for (const i of [40, 41]) await cache(db, `psi:${site(i)}`, psi(95), NOW - HOUR);
  const other = watched(db, { opening: () => db.execute({ sql: "UPDATE tier_ratings SET basis = json_set(basis, '$.seen', 1) WHERE url = ?", args: [site(40)] }) });
  const r = await step(other);
  assert.deepEqual([r.urls, r.skipped], [[site(41)], 1]);
  assert.deepEqual((await step(db)).urls, [site(40)]);
  db.close();
});

test("a run that is cut off changes nothing, and can be repeated", async () => {
  const { db } = await library();
  await vote(db, site(13), site(14));
  for (let i = 10; i < 130; i++) await cache(db, `psi:${site(i)}`, psi(99), NOW - HOUR);
  const before = await all(db);
  const cut = watched(db, { ending: async () => Promise.reject(new Error("cut off")) });
  await assert.rejects(step(cut), /cut off/);
  assert.deepEqual(await all(db), before);
  assert.ok((await step(db)).urls.length > 100);
  assert.deepEqual((await step(db)).urls, [], "repeated once more: nothing left to do");
  db.close();
});

test("a site whose Lighthouse keeps failing stands still while the medians move", async () => {
  const { db } = await library();
  await newcomer(db);
  for (const k of ["psi", "psi-desktop"]) await cache(db, `${k}:${NEW}`, { ok: false, error: "timeout" }, NOW - 3 * DAY);
  const before = await readSiteRow(db, NEW);
  const meta = await readTierMeta(db);
  await step(db, NOW - 2 * DAY);
  await writeTierMeta(db, { ...meta, medians: { ...meta.medians, perfMobile: 0.2, perfDesktop: 0.2, accessibility: 0.2 } }, NOW - DAY);
  for (const k of ["psi", "psi-desktop"]) await cache(db, `${k}:${NEW}`, { ok: false, error: "timeout" }, NOW - DAY);
  assert.equal((await step(db)).looked, 1);
  assert.equal((await readSiteRow(db, NEW)).points, before.points);
  // The day it works, only the real result counts.
  await cache(db, `psi:${NEW}`, psi(100), NOW + HOUR);
  assert.equal((await step(db, NOW + DAY)).corrected, 1);
  const rows = new Map((await basisOf(db, NEW)).rows.map((r) => [r[0], r]));
  assert.deepEqual(rows.get("perfMobile"), ["perfMobile", 15, 1]);
  assert.equal(rows.get("perfDesktop")[2], 0);
  db.close();
});

test("a drop waits for a second measurement of the same check, a day later", async () => {
  const { db } = await library();
  const before = await readSiteRow(db, site(20));
  await errors(db, site(20), 4, NOW - HOUR);
  assert.equal((await step(db)).confirm, 1);
  assert.deepEqual(await readSiteRow(db, site(20)), before);
  // The next day without a new screenshot, and with a new speed result only: still waiting.
  assert.equal((await step(db, NOW + DAY, { asks: 0 })).looked, 0);
  await cache(db, `psi:${site(20)}`, psi(40), NOW + DAY);
  assert.equal((await step(db, NOW + 2 * DAY)).confirm, 1);
  await errors(db, site(20), 4, NOW + 2 * DAY);
  const r = await step(db, NOW + 3 * DAY);
  assert.equal(r.down, 1);
  close((await readSiteRow(db, site(20))).points, before.points - 3.5);
  // Fixed again: up the next day at the earliest, without a wait for a second one.
  await errors(db, site(20), 0, NOW + 3 * DAY + HOUR);
  assert.equal((await step(db, NOW + 3 * DAY + 2 * HOUR)).up, 0);
  assert.equal((await step(db, NOW + 4 * DAY)).up, 1);
  close((await readSiteRow(db, site(20))).points, before.points);
  db.close();
});

test("the second measurement of a drop is asked for by itself: once, a day later, a few sites a day", async () => {
  const { db } = await library();
  const forced = async () => new Map((await db.execute("SELECT url, forced_at FROM site_freshness")).rows.map((r) => [String(r.url), Number(r.forced_at)]));
  // Five sites fell, one an hour; 20 first.
  for (let i = 20; i < 25; i++) await errors(db, site(i), 4, NOW - (30 - i) * HOUR);
  const ask = (now) => step(db, now, { asks: 2 }).then((r) => r.asked);
  // Not before a second result would count: a drop is at least 20 hours old by then.
  assert.equal(await ask(NOW), 0);
  assert.equal(await ask(NOW + DAY), 2);
  assert.deepEqual(await forced(), new Map([[site(20), NOW + DAY], [site(21), NOW + DAY]]), "the longest wait first");
  assert.equal(await ask(NOW + DAY + HOUR), 0, "no more on the same day");
  assert.equal(await ask(NOW + 2 * DAY), 2);
  assert.equal(await ask(NOW + 3 * DAY), 1);
  assert.equal(await ask(NOW + 4 * DAY), 0, "nobody is asked twice");
  assert.equal((await forced()).get(site(20)), NOW + DAY);
  assert.equal((await reseedState(db)).asked, 0);

  // The night's jobs take it before anything that is only old, and the drop counts.
  const next = await lighthouseDue(db, { now: NOW + 4 * DAY, limit: 5, active: ACTIVE });
  assert.deepEqual(new Set(next), new Set([20, 21, 22, 23, 24].map(site)));
  const before = await readSiteRow(db, site(20));
  await errors(db, site(20), 4, NOW + 4 * DAY);
  const r = await step(db, NOW + 4 * DAY + HOUR);
  assert.deepEqual(r.urls, [site(20)]);
  close((await readSiteRow(db, site(20))).points, before.points - 3.5);
  assert.equal((await basisOf(db, site(20))).lower, undefined);
  db.close();
});

test("a jump above the limit waits, is counted for the owner, and applies once it is approved", async () => {
  const { db, file } = await library();
  await cache(db, `inspect:${site(9)}`, inspect(), NOW - HOUR);
  await update(db, site(9), facts(), NOW - HOUR);
  const before = await readSiteRow(db, site(9));
  assert.equal((await step(db)).look, 1);
  assert.equal((await reseedState(db)).look, 1);
  const [w] = await waitingForLook(db);
  assert.equal(w.url, site(9));
  assert.equal(w.from, before.points);
  close(w.to, before.points + 35);
  // It stays, and stays counted, until somebody says yes.
  assert.equal((await step(db, NOW + DAY)).look, 1);
  assert.deepEqual(await readSiteRow(db, site(9)), before);

  const run = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "scripts", "reseed.mjs"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH, LOCAL_DB_FILE: file } });
  assert.match(run().stdout, /The step is off\.\nLast run .*1 for a look.*\n {2}https:\/\/p009\.example\/: code score/);
  assert.match(run("--approve", site(9)).stdout, /Add --apply/);
  assert.equal((await waitingForLook(db)).length, 1, "without --apply nothing is written");
  assert.match(run("--approve", site(10), "--apply").stderr, /not waiting/);
  assert.match(run("--approve", site(9), "--apply").stdout, /approved/);

  assert.equal(await approveReseed(db, site(9)), false, "already approved");
  const r = await step(db, NOW + 2 * DAY);
  assert.deepEqual([r.up, r.look], [1, 0]);
  close((await readSiteRow(db, site(9))).points, w.to);
  assert.match(run("--undo").stdout, /1 site\(s\) were moved/);
  db.close();
});

test("everything the step did can be taken back", async () => {
  const { db } = await library();
  for (let k = 0; k < 6; k++) await vote(db, site(40), site(100 + k));
  await newcomer(db);
  await dailyRun(db, { now: NOW - DAY });
  const before = await all(db);
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  await cache(db, `inspect:${site(7)}`, inspect(), NOW - HOUR);
  const r = await daily(db);
  assert.equal(r.reseed.corrected + r.reseed.up, 3);
  // A second move of the same site: the undo goes back to the start, not to the move before.
  await update(db, site(7), facts(), NOW + HOUR);
  assert.equal((await daily(db, NOW + DAY)).reseed.up, 1);

  assert.deepEqual(await undoReseeds(db), { sites: 3, undone: 0 });
  assert.deepEqual(await undoReseeds(db, { apply: true, now: NOW + DAY }), { sites: 3, undone: 3 });
  assert.deepEqual(await undoReseeds(db, { apply: true }), { sites: 0, undone: 0 });
  await dailyRun(db, { now: NOW + 2 * DAY });
  const after = await all(db);
  for (const [url, row] of before) {
    for (const k of ["points", "seed", "mu", "sigma", "rating"]) close(after.get(url)[k], row[k], `${url} ${k}`);
    assert.deepEqual([after.get(url).votes, after.get(url).tier], [row.votes, row.tier]);
  }
  db.close();
});

test("a site that got votes after it moved keeps them when the move is taken back", async () => {
  const { db } = await library();
  const before = await readSiteRow(db, site(40));
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  await step(db);
  for (let k = 0; k < 6; k++) await vote(db, site(40), site(100 + k));
  // One more in the middle of the undo.
  let left = 1;
  const during = watched(db, { opening: async () => void (left-- > 0 && (await vote(db, site(41), site(40)))) });
  assert.deepEqual(await undoReseeds(during, { apply: true, now: NOW + HOUR }), { sites: 1, undone: 1 });
  const row = await readSiteRow(db, site(40));
  assert.deepEqual([row.points, row.seed, row.votes, row.wins], [before.points, before.seed, 7, 6]);
  close(row.mu, (await replayed(db, site(40))).mu);
  db.close();
});

test("a library larger than one run is done in parts, and a result stored late is not missed", async () => {
  const { db } = await library();
  await db.execute("UPDATE tier_ratings SET basis = NULL");
  const seen = [];
  for (let left = 1; left > 0; ) {
    const r = await step(db, NOW, { limit: 60 });
    seen.push(r.looked);
    left = r.left;
    assert.equal((await reseedState(db)).left, left);
  }
  assert.deepEqual(seen, [60, 60, 30]);
  // Measured before the newest result that was judged, stored after it.
  await cache(db, `psi:${site(40)}`, psi(95), NOW - 60 * DAY);
  assert.deepEqual((await step(db)).urls, [site(40)]);
  db.close();
});

test("letters are still brought up to date when the step fails", async () => {
  const { db } = await library();
  await vote(db, site(5), site(6));
  const r = await dailyRun(db, { now: NOW, reseed: async () => Promise.reject(new Error("no answer")) });
  assert.deepEqual(r.reseed, { failed: "no answer" });
  assert.equal(r.voted, 2);
  db.close();
});

test("a full rebuild stores the breakdown it placed everyone by, and a second one writes nothing", async () => {
  const { db } = await library();
  await cache(db, `psi:${site(40)}`, psi(95), NOW - HOUR);
  await step(db);
  assert.ok((await basisOf(db, site(40))).was);
  await refreshTiers(db, { now: NOW + DAY });
  const basis = await basisOf(db, site(40));
  assert.deepEqual(Object.keys(basis), ["at", "rows"], "nothing to take back or to wait for from before it");
  close(rowsTotal(basis.rows), (await readSiteRow(db, site(40))).points);
  // Nor for a site that is out of the library that day.
  await cache(db, `psi:${site(41)}`, psi(96), NOW + DAY + HOUR);
  await step(db, NOW + 2 * DAY);
  await db.execute({ sql: "UPDATE portfolios SET health = 'down' WHERE url = ?", args: [site(41)] });
  await refreshTiers(db, { now: NOW + 2 * DAY });
  assert.deepEqual(await undoReseeds(db), { sites: 0, undone: 0 });
  assert.equal((await refreshTiers(db, { now: NOW + 2 * DAY })).rows, 0);
  assert.equal((await step(db, NOW + 2 * DAY)).looked, 0);
  db.close();
});
