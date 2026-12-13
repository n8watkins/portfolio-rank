// The owner's one-time cleanup after the AI comparison job was retired
// (scripts/retire-ai-ranking.mjs, owner 2026-12-13), end to end on a throwaway
// SQLite file, through the real command lines: the backup, the dry run, the
// refusals, the apply and a second apply.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { BASE_ELO, K, K_STARRED, eloUpdate } from "../lib/elo-core.mjs";
import { planEloRebuild, rebuildElo } from "../lib/elo-rebuild.mjs";
import { refreshTiers } from "../lib/tiers-store.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { OLD_TABLES, checkBackup, nothingLeft, planRetire } from "../scripts/lib/retire-ai-ranking.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retire-ai-"));
const file = (name) => path.join(dir, name);
const SCRIPT = path.resolve("scripts/retire-ai-ranking.mjs");

/** Runs a script against a database file, as the owner does (the address in TURSO_DATABASE_URL). */
function run(script, args, dbFile, { cwd } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env: { PATH: process.env.PATH, TURSO_DATABASE_URL: `file:${dbFile}` }, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const site = (i) => `https://site${i}.example/`;
const grade = (quality) => JSON.stringify({ tier: "B", is_portfolio: true, quality_score: quality, checks_score: 60, rubric_version: 2, model: "gemini-3.5-flash-lite", judged_at: "2026-11-12T00:00:00.000Z" });

// People's votes, in the order cast: [winner, loser, starred].
const PEOPLE = [
  [0, 1, 0],
  [0, 2, 1],
  [3, 0, 0],
  [1, 2, 0],
  [4, 5, 0],
  [0, 1, 0],
];
// The retired AI judge's votes: against people's (1 over 0), and for sites no person voted on (6, 7, 8).
const AI = [
  [1, 0],
  [1, 0],
  [2, 0],
  [6, 7],
  [6, 8],
  [7, 8],
  [6, 0],
  [5, 4],
  [8, 3],
];
// Practice votes of signed-out visitors: they never counted and they stay.
const PRACTICE = [
  [9, 0],
  [9, 1],
  [2, 9],
];

/**
 * A database as production is before the cleanup: graded portfolios, a vote
 * log with people's, practice and AI judge rows interleaved, an ELO board and
 * a tier ranking that the AI rows have moved, and the six old tables with
 * rows. `withAi: false` gives the same database as if the AI judge had never
 * voted and the old tables had never been made: what the cleanup must leave.
 */
async function seed(dbFile, { withAi = true } = {}) {
  const db = createClient({ url: `file:${dbFile}` });
  await migrate(db);
  await ensureRosterSchema(db);
  await db.batch(
    Array.from({ length: 12 }, (_, i) => ({ sql: "INSERT INTO portfolios (url, name, status, ai_rubric) VALUES (?, ?, 'live', ?)", args: [site(i), `Site ${i}`, grade(4.6 - 0.2 * i)] })),
    "write"
  );
  // Interleaved, so ids and times mix the three kinds.
  const log = [];
  const longest = Math.max(PEOPLE.length, AI.length, PRACTICE.length);
  for (let k = 0; k < longest; k++) {
    if (AI[k] && withAi) log.push([...AI[k], 0, "ai", "ai:flash-lite"]);
    if (PEOPLE[k]) log.push([...PEOPLE[k], "human", `gh:${100 + k}`]);
    if (PRACTICE[k]) log.push([...PRACTICE[k], 0, "anon", `anon:${k}`]);
  }
  await db.batch(
    log.map(([w, l, starred, type, rater], i) => ({
      // The stored delta is what the board gave at the time: wrong for a replay of people's votes alone.
      sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred, delta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('2026-11-01', ?))",
      args: [site(w), site(l), `${site(w)}\n${site(l)}\n${i}`, type, rater, starred, type === "anon" ? null : 7, `+${i} minutes`],
    })),
    "write"
  );
  if (!withAi) {
    await rebuildElo(db);
    await refreshTiers(db);
    return db;
  }
  // The ELO board as the app left it: every site a person or the AI judge voted on, at numbers the AI moved.
  await db.batch(
    [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ sql: "INSERT INTO ratings (url, elo, votes) VALUES (?, ?, ?)", args: [site(i), 1150 + 13 * i, 2 + i] })),
    "write"
  );
  // The tier ranking, then the AI judge's marks on it, as the code before the cleanup wrote them: a quarter of a
  // face-off a vote, and a moved rating.
  await refreshTiers(db);
  await db.batch(
    [6, 7, 8, 0].map((i) => ({ sql: "UPDATE tier_ratings SET mu = mu + 1.5, rating = rating + 40, faceoffs = faceoffs + 0.75, votes = votes + 3, wins = wins + 2 WHERE url = ?", args: [site(i)] })),
    "write"
  );
  // The six old tables, with rows.
  await db.batch(
    [
      "CREATE TABLE site_ratings (view TEXT NOT NULL, url TEXT NOT NULL, rank INTEGER, mu REAL, sigma REAL, PRIMARY KEY (view, url))",
      "CREATE TABLE rank_history (view TEXT NOT NULL, url TEXT NOT NULL, day TEXT NOT NULL, rank INTEGER)",
      "CREATE TABLE ranking_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, summary TEXT)",
      "CREATE TABLE comparisons (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, rater_type TEXT NOT NULL, ranking TEXT NOT NULL)",
      "CREATE INDEX comparisons_created ON comparisons (created_at)",
      "CREATE TABLE rating_resets (url TEXT NOT NULL, at TEXT NOT NULL, reason TEXT)",
      "CREATE TABLE site_fingerprints (url TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, at TEXT NOT NULL)",
      { sql: "INSERT INTO site_ratings (view, url, rank, mu, sigma) VALUES ('merged', ?, 1, 30, 2), ('ai', ?, 1, 31, 2), ('people', ?, 2, 24, 6)", args: [site(6), site(6), site(6)] },
      { sql: "INSERT INTO rank_history (view, url, day, rank) VALUES ('merged', ?, '2026-11-20', 1), ('merged', ?, '2026-11-21', 2)", args: [site(6), site(6)] },
      "INSERT INTO ranking_runs (at, summary) VALUES ('2026-11-20T05:00:00Z', '{}')",
      { sql: "INSERT INTO comparisons (created_at, rater_type, ranking) VALUES ('2026-11-20T05:00:00Z', 'ai', ?), ('2026-11-20T05:01:00Z', 'ai', ?), ('2026-11-20T05:02:00Z', 'ai', ?), ('2026-11-20T05:03:00Z', 'ai', ?)", args: [0, 1, 2, 3].map((i) => JSON.stringify([[site(6)], [site(i)]])) },
      { sql: "INSERT INTO rating_resets (url, at, reason) VALUES (?, '2026-11-09T00:00:00.000Z', 'page_changed')", args: [site(2)] },
      { sql: "INSERT INTO site_fingerprints (url, fingerprint, at) VALUES (?, 'abc', '2026-11-09T00:00:00.000Z'), (?, 'def', '2026-11-09T00:00:00.000Z')", args: [site(2), site(3)] },
    ],
    "write"
  );
  return db;
}

const all = async (db, sql) => (await db.execute(sql)).rows.map((r) => ({ ...r }));
const tablesOf = async (db) => (await all(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => String(r.name));
const votesOf = (db) => all(db, "SELECT id, winner, loser, pair_key, rater_type, rater_id, starred, delta, created_at FROM votes ORDER BY id");
const eloOf = (db) => all(db, "SELECT url, elo, votes FROM ratings ORDER BY url");
// Everything a place is made of; not the time the row was written.
const tiersOf = (db) => all(db, "SELECT url, mu, sigma, rating, faceoffs, votes, wins, member, seeded, bucket, points, tier FROM tier_ratings ORDER BY url");

/** Everything the cleanup may change, to prove a run that must write nothing wrote nothing. */
async function state(db, { meta = true } = {}) {
  const tables = await tablesOf(db);
  const old = {};
  for (const t of OLD_TABLES) if (tables.includes(t)) old[t] = await all(db, `SELECT * FROM ${t}`);
  return { tables, votes: await votesOf(db), elo: await eloOf(db), tiers: await tiersOf(db), meta: meta ? await all(db, "SELECT * FROM tier_meta") : null, totals: await all(db, "SELECT * FROM vote_totals ORDER BY 1"), old };
}

/** The ELO board people's votes alone give, by the app's own step. */
function expectedElo() {
  const board = new Map();
  const of = (u) => board.get(u) ?? { elo: BASE_ELO, votes: 0 };
  for (const [w, l, starred] of PEOPLE) {
    const [a, b] = [of(site(w)), of(site(l))];
    const step = eloUpdate(a.elo, b.elo, starred ? K_STARRED : K);
    board.set(site(w), { elo: step.winner, votes: a.votes + 1 });
    board.set(site(l), { elo: step.loser, votes: b.votes + 1 });
  }
  return [...board].map(([url, r]) => ({ url, ...r })).sort((x, y) => (x.url < y.url ? -1 : 1));
}

/** A copy of a backup file with its snapshot changed. */
function rewriteBackup(from, to, change) {
  const snap = JSON.parse(gunzipSync(fs.readFileSync(from)).toString("utf8"));
  change(snap);
  fs.writeFileSync(to, gzipSync(JSON.stringify(snap)));
}

test("the cleanup, as the owner runs it: backup, dry run, refusals, apply, and a second apply that changes nothing", async () => {
  const dbFile = file("prod.db");
  const db = await seed(dbFile);
  const before = await state(db);
  assert.equal(before.votes.filter((v) => v.rater_type === "ai").length, AI.length);
  for (const t of OLD_TABLES) assert.ok(before.tables.includes(t), `${t} is there before`);

  // The dry run is the default: it prints what it would do and writes nothing. No backup is needed to look.
  const dry = run(SCRIPT, [], dbFile);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /^retire-ai-ranking: dry run \(nothing is written; --apply writes\)$/m);
  assert.match(dry.out, /^database: the one in TURSO_DATABASE_URL$/m);
  assert.ok(!dry.out.includes(dbFile), "the address of the database is never printed");
  assert.match(dry.out, /^votes: 18 rows\. Delete: 9 AI judge rows \(ai:flash-lite 9\)\. Stay: 6 people's votes and 3 practice votes\.$/m);
  assert.match(dry.out, /^ELO board \(ratings\): 9 rows now\. Rebuilt from 6 people's votes: 6 sites on the board, 3 sites to leave it, 6 rows to write, 6 stored vote deltas to correct\.$/m);
  assert.match(dry.out, /^tier ranking \(tier_ratings\): 12 rows, \d+ of them with votes in them now\. The full rebuild replays 6 people's votes and no AI vote\.$/m);
  assert.match(dry.out, /^ {2}site_ratings {7}3 rows$/m);
  assert.match(dry.out, /^ {2}rank_history {7}2 rows$/m);
  assert.match(dry.out, /^ {2}ranking_runs {7}1 row$/m);
  assert.match(dry.out, /^ {2}comparisons {8}4 rows$/m);
  assert.match(dry.out, /^ {2}rating_resets {6}1 row$/m);
  assert.match(dry.out, /^ {2}site_fingerprints {2}2 rows$/m);
  assert.match(dry.out, /^backup: none given\. --apply takes one itself first, or uses --backup FILE/m);
  const dryCwd = fs.mkdtempSync(path.join(dir, "dry-"));
  assert.equal(run(SCRIPT, [], dbFile, { cwd: dryCwd }).code, 0);
  assert.deepEqual(fs.readdirSync(dryCwd), [], "the dry run takes no backup");
  assert.match(dry.out, /^Dry run: nothing was written\.$/m);
  assert.doesNotMatch(dry.out, /^note: /m, "the schema is this checkout's");
  assert.deepEqual(await state(db), before, "the dry run wrote nothing");
  assert.equal(run(SCRIPT, ["--dry-run"], dbFile).code, 0);

  // Bad usage.
  for (const args of [["--bogus"], ["--backup"], ["--apply", "--dry-run", "--backup", "x"], ["--backup", "--apply"]]) {
    const bad = run(SCRIPT, args, dbFile);
    assert.equal(bad.code, 2, `${args.join(" ")}: ${bad.out}`);
    assert.match(bad.out, /^usage: /m);
  }

  // The backup, by the nightly backup's own script. The old tables are in it: it lists the tables that are there.
  const backup = file("before.json.gz");
  const made = run("scripts/backup-db.mjs", ["--out", backup], dbFile);
  assert.equal(made.code, 0, made.out);
  const snap = JSON.parse(gunzipSync(fs.readFileSync(backup)).toString("utf8"));
  for (const t of OLD_TABLES) assert.equal(snap.tables[t].rows.length, before.old[t].length, `${t} is in the backup`);
  assert.equal(snap.tables.votes.rows.length, 18);

  // Backups that are not good enough are refused, each with its reason, and nothing is written.
  const stale = file("stale.json.gz");
  rewriteBackup(backup, stale, (s) => (s.exported_at = new Date(Date.now() - 2 * 3600 * 1000).toISOString()));
  const other = file("other.json.gz");
  rewriteBackup(backup, other, (s) => {
    const at = s.tables.votes.columns.indexOf("rater_type");
    s.tables.votes.rows = s.tables.votes.rows.filter((r) => r[at] !== "ai");
  });
  const partial = file("partial.json.gz");
  rewriteBackup(backup, partial, (s) => delete s.tables.comparisons);
  const short = file("short.json.gz");
  rewriteBackup(backup, short, (s) => s.tables.site_fingerprints.rows.pop());
  const notOne = file("notes.txt");
  fs.writeFileSync(notOne, "not a snapshot");
  for (const [bad, reason] of [
    [stale, /REFUSED: the backup is 120 minutes old; take a new one \(at most 60 minutes\)/],
    [other, /REFUSED: the backup holds 0 AI vote row\(s\) but the database has 9/],
    [partial, /REFUSED: the backup has no comparisons table, which is about to be dropped/],
    [short, /REFUSED: the backup holds 1 row\(s\) of site_fingerprints but the database has 2/],
    [notOne, /REFUSED: cannot read .* as a snapshot/],
    [file("missing.json.gz"), /REFUSED: cannot read .* as a snapshot/],
  ]) {
    const refused = run(SCRIPT, ["--apply", "--backup", bad], dbFile);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, reason);
    assert.match(refused.out, /Not applied/);
  }
  // A dry run with a bad backup says so too, and exits 1 so a script notices.
  assert.equal(run(SCRIPT, ["--backup", stale], dbFile).code, 1);
  assert.deepEqual(await state(db), before, "every refusal left the database alone");

  // The dry run with the good backup: still nothing written.
  const checked = run(SCRIPT, ["--backup", backup], dbFile);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /^backup: .*before\.json\.gz, taken \d+ minute\(s\) ago, holds 9 AI vote row\(s\) and every old table that is there\. Good\.$/m);
  assert.deepEqual(await state(db), before);

  // Apply.
  const applied = run(SCRIPT, ["--apply", "--backup", backup], dbFile);
  assert.equal(applied.code, 0, applied.out);
  assert.match(applied.out, /^retire-ai-ranking: APPLY \(this writes\)$/m);
  assert.match(applied.out, /^applied: votes: deleted 9 AI judge row\(s\)$/m);
  assert.match(applied.out, /^applied: ELO board: 3 site\(s\) left the board, 6 row\(s\) written, 6 stored vote delta\(s\) corrected; 6 site\(s\) on it from 6 people's vote\(s\)$/m);
  assert.match(applied.out, /^applied: tier ranking: library 12, 12 ranked, /m);
  assert.match(applied.out, /^applied: old tables: dropped site_ratings, rank_history, ranking_runs, comparisons, rating_resets, site_fingerprints$/m);
  assert.match(applied.out, /^Done: 9 AI vote row\(s\) deleted, 6 table\(s\) dropped, the ELO board and the tier ranking rebuilt from people's votes\.$/m);

  // The AI judge's rows are gone; every person's vote and every practice vote is still there, untouched but for
  // the delta a person's vote moved the board by, which now matches the replay.
  // (The tier ranking's own notes carry the time of the rebuild, so they are left out of the before and after.)
  const after = await state(db, { meta: false });
  assert.equal(after.votes.filter((v) => v.rater_type === "ai").length, 0);
  const strip = (v) => ({ ...v, delta: null });
  assert.deepEqual(after.votes.map(strip), before.votes.filter((v) => v.rater_type !== "ai").map(strip));
  assert.equal(after.votes.filter((v) => v.rater_type === "human").length, PEOPLE.length);
  assert.equal(after.votes.filter((v) => v.rater_type === "anon").length, PRACTICE.length);
  assert.ok(after.votes.filter((v) => v.rater_type === "anon").every((v) => v.delta == null));

  // The ELO board is people's votes replayed, nothing else: the sites only the AI judge voted on left it.
  assert.deepEqual(after.elo.map((r) => ({ url: r.url, elo: Number(r.elo), votes: Number(r.votes) })), expectedElo());
  for (const i of [6, 7, 8]) assert.ok(!after.elo.some((r) => r.url === site(i)), `site ${i} had only AI votes`);
  // Undo reads a vote's delta back: the stored ones are the replay's.
  const first = after.votes.find((v) => v.rater_type === "human");
  assert.equal(Number(first.delta), eloUpdate(BASE_ELO, BASE_ELO, K).delta);

  // The tier ranking is exactly what a database the AI judge never voted in has.
  const clean = await seed(file("clean.db"), { withAi: false });
  assert.deepEqual(after.tiers, await tiersOf(clean), "tier_ratings equals a rebuild from people's votes alone");
  assert.deepEqual(after.elo, await eloOf(clean));
  const tier = (i) => after.tiers.find((r) => r.url === site(i));
  assert.deepEqual([6, 7, 8].map((i) => [Number(tier(i).votes), Number(tier(i).faceoffs), Number(tier(i).wins)]), [[0, 0, 0], [0, 0, 0], [0, 0, 0]], "the AI judge's marks are gone");
  assert.deepEqual([Number(tier(0).votes), Number(tier(0).faceoffs), Number(tier(0).wins)], [4, 4, 3], "site 0: its four people's votes");
  assert.ok(Number(tier(0).rating) > Number(tier(1).rating), "people put site 0 above site 1; nine AI votes said otherwise and count for nothing");

  // The six old tables are gone; the tables that hold the ranking are all still there.
  for (const t of OLD_TABLES) assert.ok(!after.tables.includes(t), `${t} is dropped`);
  for (const t of ["votes", "ratings", "tier_ratings", "tier_hist", "tier_undo", "tier_meta", "portfolios", "vote_totals"]) assert.ok(after.tables.includes(t), `${t} is kept`);
  assert.deepEqual(after.tables, before.tables.filter((t) => !OLD_TABLES.includes(t)), "no other table came or went");
  assert.equal((await all(db, "SELECT name FROM sqlite_master WHERE name = 'comparisons_created'")).length, 0, "an old table's index went with it");

  // A second apply (the same command again) finds nothing and changes nothing.
  const again = run(SCRIPT, ["--apply", "--backup", backup], dbFile);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /^votes: 9 rows\. Delete: 0 AI judge rows\. Stay: 6 people's votes and 3 practice votes\.$/m);
  assert.match(again.out, /^applied: votes: deleted 0 AI judge row\(s\)$/m);
  assert.match(again.out, /^applied: ELO board: 0 site\(s\) left the board, 0 row\(s\) written, 0 stored vote delta\(s\) corrected/m);
  assert.match(again.out, /^applied: old tables: dropped none \(already gone\)$/m);
  assert.match(again.out, /^Done: 0 AI vote row\(s\) deleted, 0 table\(s\) dropped/m);
  assert.deepEqual(await state(db, { meta: false }), after, "idempotent");
  const done = run(SCRIPT, [], dbFile);
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /^ {2}site_ratings {7}not there$/m);
  assert.match(done.out, /^Nothing left to do: no AI vote, the ELO board matches people's votes, and the old tables are gone\.$/m);

  // The nightly backup still works on a database without the old tables.
  const later = file("after.json.gz");
  const backedUp = run("scripts/backup-db.mjs", ["--out", later], dbFile);
  assert.equal(backedUp.code, 0, backedUp.out);
  const snapAfter = JSON.parse(gunzipSync(fs.readFileSync(later)).toString("utf8"));
  for (const t of OLD_TABLES) assert.equal(snapAfter.tables[t], undefined);
  assert.equal(snapAfter.tables.votes.rows.length, 9);
  assert.equal(snapAfter.tables.tier_ratings.rows.length, 12);
});

test("--apply with no --backup takes a backup itself first, then gives the same result", async () => {
  const dbFile = file("self.db");
  const db = await seed(dbFile);
  const before = await state(db);
  const cwd = fs.mkdtempSync(path.join(dir, "owner-"));
  const applied = run(SCRIPT, ["--apply"], dbFile, { cwd });
  assert.equal(applied.code, 0, applied.out);
  const taken = applied.out.match(/^backup: taken now, written to (.+\.json\.gz)\. Keep it until the change is checked\.$/m);
  assert.ok(taken, applied.out);
  assert.equal(path.dirname(taken[1]), path.join(cwd, "data", "backups"));
  assert.match(applied.out, /^backup: .*before-retire-ai-ranking-\d{8}-\d{6}\.json\.gz, taken 0 minute\(s\) ago, holds 9 AI vote row\(s\) and every old table that is there\. Good\.$/m);
  assert.match(applied.out, /^Done: 9 AI vote row\(s\) deleted, 6 table\(s\) dropped/m);
  // The backup was taken before anything was written: it holds the database as it was.
  const snap = JSON.parse(gunzipSync(fs.readFileSync(taken[1])).toString("utf8"));
  assert.equal(snap.tables.votes.rows.length, before.votes.length);
  for (const t of OLD_TABLES) assert.equal(snap.tables[t].rows.length, before.old[t].length, `${t} is in the backup`);
  // The same end state as a database the AI judge never voted in.
  const clean = await seed(file("self-clean.db"), { withAi: false });
  assert.deepEqual(await tiersOf(db), await tiersOf(clean));
  assert.deepEqual(await eloOf(db), await eloOf(clean));
  for (const t of OLD_TABLES) assert.ok(!(await tablesOf(db)).includes(t));
});

test("the pieces: the plan, the backup check and the ELO rebuild on a database that never had the old tables", async () => {
  const db = await seed(file("fresh.db"), { withAi: false });
  const plan = await planRetire(db);
  assert.deepEqual(plan.votes, { total: 9, ai: 0, people: 6, practice: 3, aiByRater: [] });
  assert.ok(plan.tables.every((t) => !t.exists && t.rows === 0));
  assert.equal(nothingLeft(plan), true);
  assert.deepEqual(await planEloRebuild(db), { counted: 6, board: 6, stored: 6, remove: [], write: [], deltas: [] });
  // A backup's age is read from the snapshot itself, never from the file's date.
  const snapshot = (exported_at) => {
    const f = file(`snap-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(f, JSON.stringify({ format: 2, exported_at, schema: [], tables: { votes: { columns: ["id", "rater_type"], rows: Array.from({ length: 9 }, (_, i) => [i, "human"]) }, ratings: { columns: [], rows: [] }, tier_ratings: { columns: [], rows: [] } } }));
    return f;
  };
  const now = new Date("2026-12-13T12:00:00Z");
  assert.deepEqual(checkBackup(snapshot("2026-12-13T11:30:00.000Z"), plan, { now }), { ok: true, at: "2026-12-13T11:30:00.000Z", ageMinutes: 30, aiVotes: 0 });
  assert.equal(checkBackup(snapshot("2026-12-13T10:59:00.000Z"), plan, { now }).ok, false, "61 minutes is too old");
  assert.match(checkBackup(snapshot("2026-12-13T13:00:00.000Z"), plan, { now }).reason, /in the future/);
  // A database that is not PortfolioRank's is refused before anything is read from it.
  const empty = createClient({ url: `file:${file("empty.db")}` });
  await empty.execute("CREATE TABLE something (x)");
  await assert.rejects(planRetire(empty), /no votes table: is it the right database\?/);
  const wrong = run(SCRIPT, [], file("empty.db"));
  assert.notEqual(wrong.code, 0);
});
