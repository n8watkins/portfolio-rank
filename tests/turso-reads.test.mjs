// The reads that would hit Turso Free's monthly limit first (docs/COSTS.md
// section C): /top's vote counts come from counters kept by triggers, not a
// scan of votes, and the board is read one indexed page at a time, with the
// visible ranks stored by the recompute.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { HIDDEN_WHERE } from "../lib/hidden.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reads-"));
  return createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
}

const counters = async (db) => ({
  total: Number((await db.execute("SELECT n FROM vote_totals WHERE k = 'all'")).rows[0]?.n ?? -1),
  stars: Object.fromEntries((await db.execute("SELECT url, n FROM star_counts WHERE n > 0 ORDER BY url")).rows.map((r) => [r.url, Number(r.n)])),
});
const truth = async (db) => ({
  total: Number((await db.execute("SELECT COUNT(*) AS n FROM votes")).rows[0].n),
  stars: Object.fromEntries((await db.execute("SELECT winner AS url, COUNT(*) AS n FROM votes WHERE starred = 1 GROUP BY winner ORDER BY winner")).rows.map((r) => [r.url, Number(r.n)])),
});
const vote = (db, winner, loser, rater, starred = 0) =>
  db.execute({ sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred) VALUES (?, ?, ?, 'human', ?, ?)", args: [winner, loser, `${winner}|${loser}`, rater, starred] });

test("vote counters: the first migration fills them from the votes already there, once", async () => {
  const db = tempDb();
  // A database from before the counters (schema version 1): votes exist.
  await db.batch([
    `CREATE TABLE votes (id INTEGER PRIMARY KEY AUTOINCREMENT, winner TEXT NOT NULL, loser TEXT NOT NULL, pair_key TEXT,
       rater_type TEXT NOT NULL DEFAULT 'anon', rater_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
       starred INTEGER NOT NULL DEFAULT 0)`,
  ]);
  await vote(db, "a", "b", "r1", 1);
  await vote(db, "a", "c", "r2", 1);
  await vote(db, "b", "c", "r3", 0);
  await migrate(db);
  assert.deepEqual(await counters(db), { total: 3, stars: { a: 2 } });
  // Running the migration again (every deploy) never fills them twice.
  await migrate(db);
  assert.deepEqual(await counters(db), { total: 3, stars: { a: 2 } });
});

test("vote counters follow every insert, delete, star change and winner change", async () => {
  const db = tempDb();
  await migrate(db);
  assert.deepEqual(await counters(db), { total: 0, stars: {} });
  await vote(db, "a", "b", "r1", 1);
  await vote(db, "c", "b", "r2", 1);
  await vote(db, "b", "c", "r3");
  assert.deepEqual(await counters(db), await truth(db));
  // Undo deletes a vote.
  await db.execute("DELETE FROM votes WHERE rater_id = 'r2'");
  assert.deepEqual(await counters(db), await truth(db));
  // A star added and taken away, and a winner changed.
  await db.execute("UPDATE votes SET starred = 1 WHERE rater_id = 'r3'");
  assert.deepEqual(await counters(db), await truth(db));
  await db.execute("UPDATE votes SET winner = 'z' WHERE rater_id = 'r1'");
  assert.deepEqual(await counters(db), await truth(db));
  await db.execute("UPDATE votes SET starred = 0 WHERE rater_id = 'r1'");
  // A claim (rater_type anon -> human) changes nothing counted.
  await db.execute("UPDATE votes SET rater_type = 'anon' WHERE rater_id = 'r3'");
  assert.deepEqual(await counters(db), await truth(db));
  assert.deepEqual(await counters(db), { total: 2, stars: { b: 1 } });
});

test("reading the counters scans a few rows, not the vote log", async () => {
  const db = tempDb();
  await migrate(db);
  for (let i = 0; i < 300; i++) await vote(db, `s${i % 7}`, `t${i}`, `r${i}`, i % 3 === 0 ? 1 : 0);
  const plan = async (sql) => (await db.execute(`EXPLAIN QUERY PLAN ${sql}`)).rows.map((r) => String(r.detail)).join(" | ");
  assert.match(await plan("SELECT n FROM vote_totals WHERE k = 'all'"), /USING INDEX|PRIMARY KEY/);
  assert.match(await plan("SELECT url, n FROM star_counts WHERE n > 0 ORDER BY n DESC, url LIMIT 10"), /star_counts/);
  assert.doesNotMatch(await plan("SELECT url, n FROM star_counts WHERE n > 0 ORDER BY n DESC, url LIMIT 10"), /votes/);
  assert.deepEqual(await counters(db), await truth(db));
});

test("hidden set: reads the partial index of hidden sites, never a scan of every portfolio", async () => {
  // A new database (the app's migration) and an existing one (the pipeline's roster schema) both get the index.
  for (const make of [migrate, ensureRosterSchema]) {
    const db = tempDb();
    await make(db);
    const plan = (await db.execute(`EXPLAIN QUERY PLAN SELECT url FROM portfolios WHERE ${HIDDEN_WHERE}`)).rows.map((r) => String(r.detail)).join(" | ");
    assert.match(plan, /portfolios_hidden_idx/, `${make.name}: ${plan}`);
  }
});
