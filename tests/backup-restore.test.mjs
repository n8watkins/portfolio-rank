// The nightly backup and its restore (scripts/backup-db.mjs,
// scripts/restore-db.mjs, docs/ASSUMPTIONS.md section G), end to end on
// throwaway files: every table the site needs comes back, row for row, with
// its indexes and the vote counters' triggers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { ensureGeminiLog, createRequestLog } from "../pipeline/gemini-log.mjs";
import { ensureNightSchema } from "../pipeline/night.mjs";
import { ensureRubricHistory } from "../pipeline/rubric-history.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { ensureGeminiDaily } from "../pipeline/retention.mjs";
import { SKIP_TABLES, takeSnapshot } from "../scripts/lib/snapshot.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-"));
const file = (name) => path.join(dir, name);

function run(script, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

async function populated() {
  const db = createClient({ url: `file:${file("prod.db")}` });
  await migrate(db);
  await ensureRosterSchema(db);
  await ensureGeminiLog(db);
  await ensureGeminiDaily(db);
  await ensureNightSchema(db);
  await ensureRubricHistory(db);
  await db.batch([
    "INSERT INTO portfolios (url, name, status, shot_key, ai_rubric, page_text, meta) VALUES ('https://a.dev', 'A', 'live', 'ka', '{\"tier\":\"A\"}', 'Hello', '{\"domHash\":\"x\"}')",
    "INSERT INTO portfolios (url, name, status) VALUES ('https://b.dev', 'B', 'live')",
    "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred) VALUES ('https://a.dev', 'https://b.dev', 'a|b', 'human', 'r1', 1)",
    "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES ('https://b.dev', 'https://a.dev', 'a|b', 'human', 'r2')",
    "INSERT INTO ratings (url, elo, votes) VALUES ('https://a.dev', 1216, 2)",
    "INSERT INTO likes (rater_id, url) VALUES ('r1', 'https://a.dev')",
    "INSERT INTO lists (owner, name, slug) VALUES ('gh:1', 'Faves', 'faves-1')",
    "INSERT INTO list_items (list_id, url) VALUES (1, 'https://a.dev')",
    "INSERT INTO cache (k, v, at) VALUES ('psi:x', '{}', 1)",
    "INSERT INTO matchups (rater_id, pair_key, issued_at, window_start, draws) VALUES ('r1', 'a|b', 1, 1, 1)",
    "INSERT INTO night_runs (night, started_at, status) VALUES ('2026-11-09', '2026-11-10T04:30:00Z', 'done')",
    "INSERT INTO gemini_daily (day, model, job, outcome, requests) VALUES ('2026-08-01', 'm', 'grade-new', 'ok', 3)",
  ]);
  // A table the schema no longer creates but an older database still has (production keeps the retired
  // comparison tables until scripts/retire-ai-ranking.mjs drops them): the snapshot reads the tables the
  // database has, so it is backed up and restored like any other, and its absence is no error either.
  await db.execute("CREATE TABLE rating_resets (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, at TEXT NOT NULL, reason TEXT)");
  await db.execute("INSERT INTO rating_resets (url, at, reason) VALUES ('https://a.dev', '2026-11-01T00:00:00Z', 'page changed')");
  // Discovery's ids are 64-bit hashes, past what a JavaScript number holds: the nightly backup
  // failed on them (2026-12-14), and they must come back exact, negative ones too.
  await db.execute({
    sql: "INSERT INTO discovery_sites (id, status, source, first_seen, checked_at, url) VALUES (?, 'found', 'hn', '2026-12-14', '2026-12-14', 'https://big.dev/'), (?, 'dropped', 'hn', '2026-12-14', '2026-12-14', 'https://neg.dev/')",
    args: [9007199254740993n * 1000n + 7n, -9123456789012345678n],
  });
  await createRequestLog({ db, job: "grade-new" }).record({ at: "2026-11-09T05:00:00Z", model: "m", status: 200, finishReason: "STOP" });
  return db;
}

test("backup then restore brings back every table but the transient ones, row for row, with counters and triggers", async () => {
  const prod = await populated();
  const snapshot = file("snap.json.gz");
  const b = run("scripts/backup-db.mjs", ["--out", snapshot], { TURSO_DATABASE_URL: `file:${file("prod.db")}` });
  assert.equal(b.code, 0, b.out);
  for (const t of ["rating_resets", "likes", "lists", "list_items", "gemini_requests", "gemini_daily", "night_runs", "rubric_history", "vote_totals", "star_counts", "ratings", "portfolios"]) {
    assert.match(b.out, new RegExp(`\\b${t}:\\d+`), `${t} is in the snapshot`);
  }
  for (const t of SKIP_TABLES) assert.doesNotMatch(b.out, new RegExp(`\\b${t}:`));

  // Refuses production, and a database that is not empty.
  assert.notEqual(run("scripts/restore-db.mjs", [snapshot], { RESTORE_DATABASE_URL: `file:${file("prod.db")}`, TURSO_DATABASE_URL: `file:${file("prod.db")}` }).code, 0);
  assert.notEqual(run("scripts/restore-db.mjs", [snapshot], { RESTORE_DATABASE_URL: `file:${file("prod.db")}` }).code, 0);

  const r = run("scripts/restore-db.mjs", [snapshot], { RESTORE_DATABASE_URL: `file:${file("restored.db")}` });
  assert.equal(r.code, 0, r.out);
  // Whoever deleted their account since is back in it: the script says so, and points at a step that is there.
  assert.match(r.out, /BEFORE ANYTHING USES THIS DATABASE: accounts and uploads deleted since \S+ are back in it.*docs\/ASSUMPTIONS\.md section G, "If production's database is really lost", step 3\./);
  const lost = fs.readFileSync("docs/ASSUMPTIONS.md", "utf8").split("\n## G. ")[1].split("### If production's database is really lost")[1];
  assert.match(lost, /^3\. \*\*Delete again what people deleted since that backup, before anything uses the new database\.\*\*/m);
  const back = createClient({ url: `file:${file("restored.db")}`, intMode: "bigint" });
  const prodAll = createClient({ url: `file:${file("prod.db")}`, intMode: "bigint" });
  const tables = async (db) => (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((x) => String(x.name));
  const want = (await tables(prod)).filter((t) => !SKIP_TABLES.has(t));
  const got = await tables(back);
  for (const t of want) {
    assert.ok(got.includes(t), `${t} restored`);
    const dump = async (db) => JSON.stringify((await db.execute(`SELECT * FROM "${t}" ORDER BY 1, 2`)).rows, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    assert.equal(await dump(back), await dump(prodAll), `${t} rows match`);
  }
  assert.deepEqual(
    (await back.execute("SELECT CAST(id AS TEXT) AS k FROM discovery_sites ORDER BY url")).rows.map((x) => String(x.k)),
    [String(9007199254740993n * 1000n + 7n), "-9123456789012345678"]
  );
  // The counters came back as saved, and their triggers keep counting.
  assert.equal(Number((await back.execute("SELECT n FROM vote_totals WHERE k = 'all'")).rows[0].n), 2);
  await back.execute("INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, starred) VALUES ('https://a.dev', 'https://b.dev', 'a|b', 'human', 'r3', 1)");
  assert.equal(Number((await back.execute("SELECT n FROM vote_totals WHERE k = 'all'")).rows[0].n), 3);
  assert.equal(Number((await back.execute("SELECT n FROM star_counts WHERE url = 'https://a.dev'")).rows[0].n), 2);
  const indexes = async (db) => (await db.execute("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL AND tbl_name NOT IN ('cache', 'matchups') ORDER BY name")).rows.map((x) => String(x.name));
  assert.deepEqual(await indexes(back), await indexes(prod));
});

test("a dropped connection while reading a table is tried again; one that stays broken fails the backup", async () => {
  const real = createClient({ url: `file:${file("flaky.db")}` });
  await real.batch(["CREATE TABLE portfolios (url TEXT)", "INSERT INTO portfolios VALUES ('https://a.dev')"]);
  const flaky = (failures) => ({
    reads: 0,
    execute(sql) {
      if (sql.includes('FROM "portfolios"') && ++this.reads <= failures) throw new TypeError("fetch failed", { cause: new Error("other side closed") });
      return real.execute(sql);
    },
  });
  const snap = await takeSnapshot(flaky(2), { waitMs: 1 });
  assert.deepEqual(snap.tables.portfolios.rows, [["https://a.dev"]]);
  await assert.rejects(takeSnapshot(flaky(3), { waitMs: 1 }), /fetch failed/);
});

test("an old snapshot (votes, ratings and part of portfolios) still restores", async () => {
  const old = file("old.json.gz");
  fs.writeFileSync(
    old,
    gzipSync(
      JSON.stringify({
        exported_at: "2026-11-01T05:00:00Z",
        votes: [{ id: 1, winner: "https://a.dev", loser: "https://b.dev", pair_key: "a|b", rater_type: "human", rater_id: "r1", created_at: "2026-10-01 00:00:00", starred: 1 }],
        ratings: [{ url: "https://a.dev", elo: 1216, votes: 1, updated_at: "2026-10-01 00:00:00" }],
        portfolios: [{ url: "https://a.dev", name: "A", status: "live", reason: null, shot_key: "ka", ai_rubric: null, checked_at: null, captured_at: null }],
      })
    )
  );
  const r = run("scripts/restore-db.mjs", [old], { RESTORE_DATABASE_URL: `file:${file("old-restored.db")}` });
  assert.equal(r.code, 0, r.out);
  const db = createClient({ url: `file:${file("old-restored.db")}` });
  assert.equal(Number((await db.execute("SELECT n FROM vote_totals WHERE k = 'all'")).rows[0].n), 1);
  assert.equal(Number((await db.execute("SELECT n FROM star_counts WHERE url = 'https://a.dev'")).rows[0].n), 1);
});
