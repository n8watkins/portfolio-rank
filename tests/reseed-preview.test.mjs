// The preview of "a fixed site climbs" (scripts/reseed-preview.mjs), end to
// end on a database file: a library placed by the real rebuild, real votes on
// top, then new measurements. The script tells a corrected guess, a real
// change and a wait for a look apart, says what the step then does, and the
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
import { readSiteRow } from "../lib/tiers-db.mjs";
import { beyond, explain, previewText, quantile, readOnly, reseedPreview, wobbleOf } from "../lib/ranking/reseed-preview.mjs";
import { reseedRun } from "../lib/ranking/reseed-run.mjs";
import { DAY, NEW, NOW, cache, facts, inspect, iso, library, newcomer, psi, site, update, vote } from "./helpers/ranked-library.mjs";

const SCRIPT = path.join(import.meta.dirname, "..", "scripts", "reseed-preview.mjs");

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
}

const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

test("the script says who would move and why, in three groups, and changes nothing", async () => {
  const { db, file } = await library();
  for (let k = 0; k < 6; k++) await vote(db, k % 2 ? site(40) : site(100 + k), k % 2 ? site(100 + k) : site(40));
  await newcomer(db);
  await measuredAgain(db);
  // 50 scores differently without a newer measurement: nobody asks about it.
  await db.execute({ sql: "UPDATE portfolios SET meta = ? WHERE url = ?", args: [JSON.stringify({ overflow390: true, consoleErrors: 4 }), site(50)] });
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
  assert.deepEqual(r.basis, { kept: 151, stored: 0, now: 0, guess: 0, unknown: 0 });
  assert.equal(r.stillGuess, 0);
  // Measured again: 7, 9, 20, 30, 31, 40 and the newcomer.
  assert.deepEqual(r.stay, { nothingNew: 144, same: 1, noise: 1 });

  // 1. The newcomer: placed before Lighthouse had run, and it is slow.
  assert.deepEqual([r.guess.sites, r.guess.up, r.guess.down, r.guess.waits], [1, 0, 1, 0]);
  const [late] = r.guess.examples;
  assert.equal(late.url, NEW);
  assert.ok(late.to > late.from);
  assert.match(late.reason, /Speed on phones \(Lighthouse\) was not measured yet \(-/);

  // 2. 7 and 40 up at once, 20 down once a second measurement agrees.
  assert.deepEqual([r.changed.sites, r.changed.up, r.changed.down, r.changed.waits], [3, 2, 1, 1]);
  const by = new Map(r.changed.examples.map((b) => [b.url, b]));
  const fixed = by.get(site(7));
  assert.equal(fixed.change, 10);
  assert.ok(fixed.to < fixed.from, "a fixed site climbs");
  assert.match(fixed.reason, /share image works \(\+5\)/);
  assert.match(fixed.reason, /resume linked \(\+5\)/);
  assert.equal(by.get(site(20)).waits, true);
  assert.match(by.get(site(20)).reason, /console errors \(-3\.5\)/);
  assert.ok(by.get(site(20)).to > by.get(site(20)).from);
  assert.equal(by.get(site(40)).votes, 6);
  assert.equal(r.votes.placedByVotes, 1);

  // 3. 9 is above the limit. Above 5 points: 7 (+10), 9 (+35) and 40 (+5.3); above 15 only 9. A corrected guess is no change.
  assert.deepEqual([r.look.sites, r.look.up], [1, 1]);
  assert.equal(r.look.examples[0].change, 35);
  assert.deepEqual(r.look.byPoints.find((h) => h.limit === 5), { limit: 5, up: 3, down: 0 });
  assert.deepEqual(r.look.byPoints.find((h) => h.limit === 15), { limit: 15, up: 1, down: 0 });

  // The top 100: the newcomer stood in it on a guess and leaves, so one other comes in. What waits does not count yet.
  assert.deepEqual([r.top.leave, r.top.leaveByOwnScore, r.top.enters.length], [1, 1, 1]);
  assert.equal(r.top.leaves[0].url, NEW);
  assert.match(r.top.leaves[0].reason, /was not measured yet/);
  assert.ok(r.top.leaves.every((x) => x.from <= 100 && x.to > 100) && r.top.enters.every((x) => x.from > 100 && x.to <= 100));
  assert.ok(![...r.top.leaves, ...r.top.enters].some((x) => x.url === site(9)));

  // The votes and the rating of the site with votes are as they were.
  const again = createClient({ url: `file:${file}` });
  assert.deepEqual(await readSiteRow(again, site(40)), votedRow);
  again.close();
});

test("the step does what the preview said, also on a database from before the column", async () => {
  const { db } = await library();
  await newcomer(db);
  await measuredAgain(db);
  const kept = await reseedPreview(db, { now: new Date(NOW) });
  await db.execute("ALTER TABLE tier_ratings DROP COLUMN basis");
  const r = await reseedPreview(db, { now: new Date(NOW) });
  assert.deepEqual(r.basis, { kept: 0, stored: 150, now: 0, guess: 1, unknown: 0 });
  assert.deepEqual([r.guess, r.changed, r.look, r.top], [kept.guess, kept.changed, kept.look, kept.top]);

  await db.execute("ALTER TABLE tier_ratings ADD COLUMN basis TEXT");
  const did = await reseedRun(db, { now: NOW, enabled: true });
  assert.deepEqual([did.corrected, did.up, did.down, did.confirm, did.look], [r.guess.sites, r.changed.up, 0, r.changed.waits, r.look.sites]);
  const moved = [...r.guess.examples, ...r.changed.examples.filter((x) => !x.waits)];
  assert.deepEqual(new Set(did.urls), new Set(moved.map((x) => x.url)));
  for (const x of moved) assert.equal((await readSiteRow(db, x.url)).points, x.scoreTo, x.url);
  db.close();
});

test("a check that can not be made any more is counted, and moves nobody", async () => {
  const { db } = await library();
  // The slowest phone page: its measurement fails now, and the library's median would be a present.
  await cache(db, `psi:${site(0)}`, { ok: false, error: "timeout" }, NOW - DAY);
  const r = await reseedPreview(db, { now: new Date(NOW) });
  assert.deepEqual(r.keptResult, { sites: 1, seemUp: 1, seemDown: 0 });
  assert.deepEqual([r.stay.same, r.changed.sites, r.guess.sites], [1, 0, 0]);
  assert.match(previewText(r), /1 have a check that worked before and can not be made now/);
  db.close();
});

test("the summary is plain text, the limits can be set, and wrong input says so", async () => {
  const { db, file } = await library();
  await measuredAgain(db);
  db.close();
  const text = run(["--text", "--hold-above", "5", "--min-change", "0.5"], { LOCAL_DB_FILE: file });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^PREVIEW ONLY\. Nothing was changed/);
  assert.match(text.stdout, /1\. PLACED ON A GUESS AND MEASURED SINCE: 0\./);
  assert.match(text.stdout, /2\. REALLY CHANGED: 2\. .* 1 lower one waits for a second measurement/);
  assert.match(text.stdout, /3\. WAITING FOR A LOOK, changed by more than 5 points: 3 /);
  assert.match(text.stdout, /THE TOP 100 after the first runs/);
  assert.doesNotMatch(text.stdout, /undefined|NaN|null/);
  const both = run([], { LOCAL_DB_FILE: file });
  assert.equal(JSON.parse(both.stdout.slice(both.stdout.indexOf("\nJSON:\n") + 7)).library.members, 150);

  assert.match(run(["--hold-above", "much"], { LOCAL_DB_FILE: file }).stderr, /needs a number of points/);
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
});

test("a reason names the checks, first results apart, and says when it is not known", () => {
  const was = [["perfMobile", 10, 0], ["resume", 0, 1], ["github", 5, 1], ["domain", 5, 1]];
  assert.equal(explain(was, [["perfMobile", 4, 1], ["resume", 5, 1], ["github", 5, 1], ["domain", 2, 0]]), "Speed on phones (Lighthouse) was not measured yet (-6), resume linked (+5)");
  assert.equal(explain(was, was), "");
  assert.match(explain(null, was), /not known/);
});

test("the text of a library with nothing new has no holes", async () => {
  const { db } = await library();
  const r = await reseedPreview(db, { now: new Date(NOW) });
  assert.equal(r.stay.nothingNew, 150);
  assert.equal(r.guess.sites + r.changed.sites + r.look.sites + r.top.leave, 0);
  assert.doesNotMatch(previewText(r), /undefined|NaN|null/);
  db.close();
});
