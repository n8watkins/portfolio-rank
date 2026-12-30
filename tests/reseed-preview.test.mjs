// The preview of "a fixed site climbs" (scripts/reseed-preview.mjs), end to
// end on a database file: a library placed by the real rebuild, real votes on
// top, then new measurements. The script says who would move and why, and the
// file is byte for byte the same afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { rankFromCode, refreshTiers } from "../lib/tiers-store.mjs";
import { applyFaceoff, readSiteRow } from "../lib/tiers-db.mjs";
import { beyond, explain, previewText, quantile, readOnly, rebuildTime, reseedPreview, wobbleOf } from "../lib/ranking/reseed-preview.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const REBUILT = NOW - 40 * DAY;
const YEAR = new Date(NOW).getUTCFullYear();
const SCRIPT = path.join(import.meta.dirname, "..", "scripts", "reseed-preview.mjs");
const iso = (ms) => new Date(ms).toISOString();
const site = (i) => `https://p${String(i).padStart(3, "0")}.example/`;

const grade = { is_portfolio: true, tier: "B", model: "gemini-test", rubric_version: 2, quality_score: 3, checks_score: 50, judged_at: iso(REBUILT - 30 * DAY) };
for (const k of ["visual_design", "five_second_test", "storytelling", "writing", "memorability"]) grade[k] = { score: 3, note: "" };
const facts = (extra = {}) => ({ v: 3, resume: true, github: true, contact: true, own_domain: true, footer_year: YEAR, project_links: { checked: 3, ok: 3, broken: 0, blocked: 0 }, signals: { score: 5 }, ...extra });
const psi = (performance, extra = {}) => ({ ok: true, scores: { performance, accessibility: 90, seo: 90, "best-practices": 90 }, runs: 3, runsAttempted: 3, runScores: [performance - 3, performance, performance + 3], ...extra });
const inspect = (extra = {}) => ({ ok: true, ogTitle: "x", ogDescription: "x", ogImageLoads: true, customDomain: true, https: true, copyrightYear: YEAR, ...extra });

const cacheStmt = (k, v, at) => ({ sql: "INSERT INTO cache (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at", args: [k, JSON.stringify(v), at] });
const cache = (db, k, v, at) => db.execute(cacheStmt(k, v, at));
const insertStmt = (url, { rubric = null, f = facts(), meta = { overflow390: false, consoleErrors: 0 }, at }) => ({
  sql: "INSERT INTO portfolios (url, status, shot_key, captured_at, ai_rubric, facts, facts_at, meta) VALUES (?, 'live', 'k', ?, ?, ?, ?, ?)",
  args: [url, iso(at), rubric ? JSON.stringify(rubric) : null, JSON.stringify(f), iso(at), JSON.stringify(meta)],
});

/** 150 graded sites (phone speed 20 to 95), placed 40 days ago, everything measured before that. */
async function library() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "reseed-preview-")), "db.sqlite");
  const db = createClient({ url: `file:${file}` });
  await migrate(db);
  await ensureRosterSchema(db);
  const old = REBUILT - DAY;
  const rows = [];
  for (let i = 0; i < 150; i++) {
    const url = site(i);
    // Site 7 has no share image and no resume; site 9 nothing but its page.
    const bare = i === 9;
    rows.push(
      insertStmt(url, { rubric: grade, at: old, f: bare ? facts({ resume: false, github: false, contact: false, project_links: { checked: 0, ok: 0, broken: 0, blocked: 0 } }) : facts({ resume: i !== 7 }) }),
      cacheStmt(`psi:${url}`, psi(20 + (i % 76)), old),
      cacheStmt(`psi-desktop:${url}`, psi(60 + (i % 40)), old),
      cacheStmt(`inspect:${url}`, inspect(i === 7 || bare ? { ogImageLoads: false } : {}), old)
    );
  }
  await db.batch(rows, "write");
  await refreshTiers(db, { now: REBUILT });
  return { db, file };
}

let voteId = 0;
async function vote(db, winner, loser) {
  voteId++;
  const at = REBUILT + voteId * HOUR;
  await db.execute({ sql: "INSERT INTO votes (id, winner, loser, rater_type, rater_id, created_at) VALUES (?, ?, ?, 'human', ?, ?)", args: [voteId, winner, loser, `t${voteId}`, iso(at)] });
  await applyFaceoff(db, { winner, loser, voteId, at: iso(at) });
}
const update = (db, url, f, at) => db.execute({ sql: "UPDATE portfolios SET facts = ?, facts_at = ? WHERE url = ?", args: [JSON.stringify(f), iso(at), url] });

/** The new measurements the preview is asked about. */
async function measuredAgain(db) {
  const at = NOW - 2 * DAY;
  // 7 fixed two things (share image +5, resume +5).
  await cache(db, `inspect:${site(7)}`, inspect(), at);
  await update(db, site(7), facts(), at);
  // 9 fixed everything it lacked (+35): above the limit.
  await cache(db, `inspect:${site(9)}`, inspect(), at);
  await update(db, site(9), facts(), at);
  // 20 has console errors now (-3.5).
  await db.execute({ sql: "UPDATE portfolios SET meta = ?, captured_at = ? WHERE url = ?", args: [JSON.stringify({ overflow390: false, consoleErrors: 4 }), iso(at), site(20)] });
  // 30 is 4 points of speed faster (+0.6): Lighthouse's wobble.
  await cache(db, `psi:${site(30)}`, psi(20 + 30 + 4), at);
  // 31 was measured with the same result.
  await cache(db, `psi:${site(31)}`, psi(20 + 31), at);
  // 40 has six votes and its phone speed went from 60 to 95 (+5.3).
  await cache(db, `psi:${site(40)}`, psi(95), at);
  // 50 scores differently with no newer measurement: it stays.
  await db.execute({ sql: "UPDATE portfolios SET meta = ? WHERE url = ?", args: [JSON.stringify({ overflow390: true, consoleErrors: 4 }), site(50)] });
}

const NEW = "https://newcomer.example/";
/** A site that joined after the rebuild, before Lighthouse had measured it; it is slow. */
async function newcomer(db) {
  await db.execute(insertStmt(NEW, { at: REBUILT + 5 * DAY }));
  await cache(db, `inspect:${NEW}`, inspect(), REBUILT + 5 * DAY);
  assert.equal(await rankFromCode(db, NEW, { now: REBUILT + 5 * DAY }), true);
  await cache(db, `psi:${NEW}`, psi(20), REBUILT + 6 * DAY);
  await cache(db, `psi-desktop:${NEW}`, psi(30), REBUILT + 6 * DAY);
}

const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

test("the script says who would move and why, and changes nothing", async () => {
  const { db, file } = await library();
  for (let k = 0; k < 6; k++) await vote(db, k % 2 ? site(40) : site(100 + k), k % 2 ? site(100 + k) : site(40));
  await newcomer(db);
  await measuredAgain(db);
  const votedRow = await readSiteRow(db, site(40));
  db.close();

  const before = hash(file);
  const dir = fs.readdirSync(path.dirname(file));
  const out = run(["--json"], { LOCAL_DB_FILE: file });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(hash(file), before, "the database file changed");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), dir, "a file was left beside it");
  const r = JSON.parse(out.stdout);

  assert.equal(r.library.members, 151);
  assert.equal(r.library.faceoffs, 6);
  assert.equal(r.placesSetAt.at, iso(REBUILT));
  assert.equal(r.placesSetAt.joinedLater, 1);
  // 7, 9, 20, 30, 31, 40 and the newcomer.
  assert.equal(r.newer.sites, 7);
  assert.deepEqual(r.newer.by, { lighthouse: 4, polish: 2, capture: 1, facts: 2 });
  assert.equal(r.newer.same, 1);
  assert.equal(r.newer.noise, 1);
  assert.equal(r.notNewer.otherScore, 1);
  assert.equal(r.scores.up, 3);
  assert.equal(r.scores.down, 2);
  assert.deepEqual(r.scores.why.all, { first: 1, changed: 4, unknown: 0 });
  assert.equal(r.held.now, 1);
  // Above 5 points: 7 (+10), 9 (+35) and 40 (+5.3) up, the slow newcomer down. Above 15: only 9.
  assert.deepEqual(r.held.byPoints.find((h) => h.limit === 5), { limit: 5, up: 3, down: 1 });
  assert.deepEqual(r.held.byPoints.find((h) => h.limit === 15), { limit: 15, up: 1, down: 0 });

  const by = new Map(r.biggest.map((b) => [b.url, b]));
  assert.equal(by.size, 5);
  const fixed = by.get(site(7));
  assert.equal(fixed.change, 10);
  assert.ok(fixed.to < fixed.from, "a fixed site climbs");
  assert.equal(fixed.held, false);
  assert.match(fixed.reason, /share image works \(\+5\)/);
  assert.match(fixed.reason, /resume linked \(\+5\)/);
  assert.equal(by.get(site(9)).held, true);
  assert.match(by.get(site(20)).reason, /console errors \(-3\.5\)/);
  assert.ok(by.get(site(20)).to > by.get(site(20)).from);
  assert.equal(by.get(NEW).kind, "first");
  assert.match(by.get(NEW).reason, /Lighthouse was not measured yet when it joined/);
  assert.equal(by.get(site(40)).votes, 6);
  assert.ok(r.votes.startKeptMedian > 0.4 && r.votes.startKeptMedian < 0.8, String(r.votes.startKeptMedian));
  assert.equal(r.votes.placedByVotes, 1);

  // The votes and the rating of the site with votes are as they were.
  const again = createClient({ url: `file:${file}` });
  assert.deepEqual(await readSiteRow(again, site(40)), votedRow);
  again.close();
});

test("the summary is plain text, the limits can be set, and wrong input says so", async () => {
  const { db, file } = await library();
  await measuredAgain(db);
  db.close();
  const text = run(["--text", "--hold-above", "5", "--min-change", "0.5"], { LOCAL_DB_FILE: file });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^PREVIEW ONLY\. Nothing was changed/);
  assert.match(text.stdout, /more than 5 points: .*<- the limit used here/);
  assert.match(text.stdout, /would wait for a look/);
  assert.doesNotMatch(text.stdout, /undefined|NaN|null/);
  const both = run([], { LOCAL_DB_FILE: file });
  assert.ok(JSON.parse(both.stdout.slice(both.stdout.indexOf("\nJSON:\n") + 7)).library.members === 150);

  assert.match(run(["--hold-above", "much"], { LOCAL_DB_FILE: file }).stderr, /needs a number of points/);
  assert.match(run(["--seeded-at", "someday"], { LOCAL_DB_FILE: file }).stderr, /needs a date/);
  // A missing file is not created.
  const gone = path.join(path.dirname(file), "gone.sqlite");
  const missing = run([], { LOCAL_DB_FILE: gone });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no database/);
  assert.equal(fs.existsSync(gone), false);
});

test("a database without tier data says what to do", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "reseed-preview-")), "db.sqlite");
  const db = createClient({ url: `file:${file}` });
  await migrate(db);
  await assert.rejects(reseedPreview(db), /run the full rebuild first/);
  db.close();
});

test("nothing but a read reaches the database", async () => {
  const sent = [];
  const db = readOnly({ execute: async (s) => (sent.push(typeof s === "string" ? s : s.sql), { rows: [] }) });
  await db.execute("SELECT 1");
  await db.execute({ sql: "\n  select v FROM tier_meta WHERE k = ?", args: ["x"] });
  await db.execute("PRAGMA table_info(votes)");
  assert.equal(sent.length, 3);
  for (const sql of ["UPDATE votes SET winner = 1", "CREATE TABLE x (a)", "DROP TRIGGER t", "PRAGMA user_version = 3", "WITH a AS (SELECT 1) DELETE FROM votes", "SELECT 1; DELETE FROM votes", "", null])
    await assert.rejects(db.execute(sql), /refused/, String(sql));
  await assert.rejects(db.batch(["SELECT 1"]), /refused/);
  await assert.rejects(db.transaction("write"), /refused/);
  assert.equal(sent.length, 3);
});

test("a refused key shows its own error, not a missing rebuild", async () => {
  await assert.rejects(reseedPreview({ execute: async () => Promise.reject(new Error("SERVER_ERROR: 401")) }), /401/);
});

test("the wobble comes from the stored runs, and the small numbers are right", () => {
  // Runs of 50, 60 and 70 on a phone: a spread of 10, 15 points of the score, three runs, two measurements.
  assert.ok(Math.abs(wobbleOf({ psi: psi(60, { runScores: [50, 60, 70] }) }) - Math.sqrt((2 * 100 * 0.15 ** 2) / 3)) < 1e-12);
  assert.equal(wobbleOf({ psi: psi(60, { runScores: [60, null, null] }) }), null);
  assert.equal(wobbleOf({ psi: { ok: false, runScores: [1, 2, 3] } }), null);
  assert.equal(wobbleOf(), null);
  assert.ok(Math.abs(beyond(1.96, 1) - 0.05) < 1e-4);
  assert.equal(beyond(1, 0), 0);
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([5, 1, 3], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  // The oldest time enough rows share; an odd older row does not count.
  assert.equal(rebuildTime([1, ...Array(10).fill(5), ...Array(30).fill(9), null]), 5);
  assert.equal(rebuildTime([7, 3]), 3);
  assert.equal(rebuildTime([]), null);
});

test("an unknown breakdown is said to be unknown", () => {
  const now = { total: 80, items: [] };
  assert.equal(explain(now, null, 70, () => 75).kind, "unknown");
  assert.equal(explain(now, null, 70, (missing) => (missing.length === 4 ? 70 : 1)).kind, "first");
});

test("the text of an empty library has no holes", async () => {
  const { db } = await library();
  const r = await reseedPreview(db, { now: new Date(NOW) });
  assert.equal(r.newer.sites, 0);
  assert.equal(r.places.moved, 0);
  assert.doesNotMatch(previewText(r), /undefined|NaN|null/);
  db.close();
});
