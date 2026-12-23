// The scrubbed copy of a snapshot (scripts/scrub-snapshot.mjs): personal
// tables gone, sites their owners removed or hid gone, a table nobody listed
// left out, the output restorable, and the check failing on what is personal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { takeSnapshot } from "../scripts/lib/snapshot.mjs";
import { KEEP, checkSnapshot, scrubSnapshot } from "../scripts/scrub-snapshot.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrub-"));
const file = (name) => path.join(dir, name);
const run = (script, args, env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

let n = 0;
async function snapshot() {
  const db = createClient({ url: `file:${file(`prod${n++}.db`)}` });
  await migrate(db);
  await db.batch([
    "INSERT INTO portfolios (url, name, status, page_text) VALUES ('https://a.dev', 'A', 'live', 'Write to ada@example.com about work')",
    "INSERT INTO portfolios (url, name, status) VALUES ('https://b.dev', 'B', 'live')",
    "INSERT INTO portfolios (url, name, status) VALUES ('https://removed.dev', 'R', 'live')",
    "INSERT INTO portfolios (url, name, status) VALUES ('https://hid.dev', 'H', 'live')",
    "INSERT INTO portfolios (url, name, status, health) VALUES ('https://dead.dev', 'D', 'dead', 'down')",
    "INSERT INTO portfolio_owner (url, hide_grade, removed_at, removed_by, updated_at) VALUES ('https://removed.dev/', 0, '2026-12-01', 'gh:99', '2026-12-01')",
    "INSERT INTO portfolio_owner (url, hide_grade, updated_at) VALUES ('https://hid.dev', 1, '2026-12-01')",
    "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES ('https://a.dev', 'https://b.dev', 'a|b', 'human', 'gh:123')",
    "INSERT INTO ratings (url, elo, votes) VALUES ('https://a.dev', 1216, 2)",
    "INSERT INTO ratings (url, elo, votes) VALUES ('https://removed.dev', 1100, 1)",
    "INSERT INTO email_accounts (email, email_hash, created_at) VALUES ('person@example.com', 'h', '2026-12-01')",
    "INSERT INTO claims (url, owner, login, status, token, created_at, updated_at) VALUES ('https://a.dev', 'gh:123', 'ada', 'verified', 'tok', '2026-12-01', '2026-12-01')",
    "INSERT INTO health_marks (url, unknown_weeks) VALUES ('https://dead.dev', 2)",
    "INSERT INTO health_marks (url, unknown_weeks) VALUES ('https://hid.dev', 1)",
    "CREATE TABLE brand_new_table (id INTEGER PRIMARY KEY, who TEXT)",
    "INSERT INTO brand_new_table (who) VALUES ('someone')",
  ]);
  return takeSnapshot(db);
}

test("only the allow-listed tables leave, and every kept column is listed", async () => {
  const snap = await snapshot();
  const { snap: out, report } = scrubSnapshot(snap);
  assert.deepEqual(Object.keys(out.tables).sort(), Object.keys(out.tables).filter((t) => t in KEEP).sort());
  for (const t of ["votes", "likes", "lists", "claims", "claim_log", "portfolio_owner", "email_accounts", "email_sends", "grade_jobs", "grade_emails", "people_requests", "poll_votes", "quiz_plays", "badges", "problem_reports", "session_revocations", "owner_alerts", "gemini_requests", "site_ratings", "rank_history", "ranking_runs", "comparisons", "rating_resets", "site_fingerprints"]) {
    if (t in snap.tables) assert.ok(!(t in out.tables), `${t} is left out`);
  }
  assert.ok(report.leftOut.some((x) => x.table === "votes"));
  // A column the database has and the allow-list does not name is blanked, so a new column never slips through.
  for (const [t, rule] of Object.entries(KEEP)) {
    if (!(t in snap.tables)) continue;
    const unlisted = snap.tables[t].columns.filter((c) => !rule.columns.includes(c));
    assert.deepEqual(unlisted, [], `${t} has columns the allow-list does not name`);
  }
  assert.deepEqual(checkSnapshot(out), []);
});

test("sites their owners removed or hid are gone from every kept table, dead sites stay", async () => {
  const { snap: out, report } = scrubSnapshot(await snapshot());
  const urls = (t) => out.tables[t].rows.map((r) => r[out.tables[t].columns.indexOf("url")]).sort();
  assert.deepEqual(urls("portfolios"), ["https://a.dev", "https://b.dev", "https://dead.dev"]);
  assert.deepEqual(urls("ratings"), ["https://a.dev"]);
  assert.deepEqual(urls("health_marks"), ["https://dead.dev"]);
  assert.equal(report.droppedRows.portfolios, 2);
});

test("an email address inside a kept text is replaced", async () => {
  const { snap: out, report } = scrubSnapshot(await snapshot());
  const t = out.tables.portfolios;
  const text = t.rows.find((r) => r[0] === "https://a.dev")[t.columns.indexOf("page_text")];
  assert.equal(text, "Write to [email removed] about work");
  assert.equal(report.redacted["portfolios.page_text"], 1);
});

test("a table nobody listed is left out and printed, and the script restores into an empty database", async () => {
  const snap = await snapshot();
  fs.writeFileSync(file("snap.json.gz"), gzipSync(JSON.stringify(snap)));
  const r = run("scripts/scrub-snapshot.mjs", [file("snap.json.gz"), "--out", file("out.json.gz"), "--sqlite", file("copy.sqlite")]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /brand_new_table\s+not on the allow-list/);
  assert.match(r.out, /votes\s+rater ids/);
  assert.match(r.out, /portfolios\s+3/);
  assert.match(r.out, /checked clean/);

  const restored = run("scripts/restore-db.mjs", [file("out.json.gz")], { RESTORE_DATABASE_URL: `file:${file("restored.db")}` });
  assert.equal(restored.code, 0, restored.out);
  for (const f of ["restored.db", "copy.sqlite"]) {
    const db = createClient({ url: `file:${file(f)}` });
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM portfolios")).rows[0].n), 3);
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM votes")).rows[0].n), 0);
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM email_accounts")).rows[0].n), 0);
    const names = (await db.execute("SELECT name FROM sqlite_master WHERE name = 'brand_new_table'")).rows;
    assert.equal(names.length, 0);
    db.close();
  }
  // It will not overwrite a file.
  assert.notEqual(run("scripts/scrub-snapshot.mjs", [file("snap.json.gz"), "--out", file("out.json.gz")]).code, 0);
});

test("--check fails on an email address, a GitHub id, a session token and a personal column", async () => {
  const { snap: out } = scrubSnapshot(await snapshot());
  assert.equal(run("scripts/scrub-snapshot.mjs", ["--check", (fs.writeFileSync(file("ok.json"), JSON.stringify(out)), file("ok.json"))]).code, 0);
  const bad = (cell, column = "reason") => {
    const copy = structuredClone(out);
    const t = copy.tables.portfolios;
    t.columns[t.columns.indexOf("reason")] = column;
    t.rows[0][t.columns.indexOf(column)] = cell;
    fs.writeFileSync(file("bad.json"), JSON.stringify(copy));
    return run("scripts/scrub-snapshot.mjs", ["--check", file("bad.json")]);
  };
  for (const cell of ["mail me: who@example.org", "gh:1234", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abcdefghijklmnop"].join("."), "pr_session=abc", "__Secure-next-auth.session-token=abc123"]) {
    const r = bad(cell);
    assert.equal(r.code, 1, cell);
    assert.match(r.out, /FOUND/);
  }
  assert.equal(bad("fine", "oauth_id").code, 1);
  // A cookie's name, as the cookie check stores it for a site on Auth.js, is not a token.
  assert.equal(bad(JSON.stringify([{ name: "__Secure-next-auth.session-token", party: "first", tracking: null }])).code, 0);
});

test("the address waiting on an audit is in no backup, and no audit is in the shared copy", async () => {
  const db = createClient({ url: `file:${file(`prod${n++}.db`)}` });
  await migrate(db);
  await db.execute("INSERT INTO presence_audits (id, rater_id, status, plan, created_at, notify_email) VALUES ('a1', 'gh:1', 'running', '[]', '2026-12-22', 'ada@example.com')");
  const snap = await takeSnapshot(db);
  assert.equal(snap.tables.presence_audits.rows.length, 1, "the audit itself is backed up");
  assert.ok(!JSON.stringify(snap).includes("ada@example.com"));
  const { snap: out } = scrubSnapshot(snap);
  assert.ok(!("presence_audits" in out.tables));
});
