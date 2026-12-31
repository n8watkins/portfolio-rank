// "Add to the list" on a site discovery found, taken back with Undo on
// /admin/review: before the daily sync read it, once the site is listed, and
// once it is captured (docs/DISCOVERY.md "Joining the list"). Throwaway
// databases with the real schema and data folders of their own; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { addFound, seen, seenKey, settle } from "../lib/discovery/sites.mjs";
import { decideReviews, listReviews, undoReviews } from "../lib/reviews/store.mjs";
import { listDiscovered } from "../pipeline/discovery/list.mjs";
import { RULE_ACTOR, route } from "../pipeline/discovery/route.mjs";

// Loaded this way so that each case fails by itself where the step does not exist yet.
const { takeBackUndone } = await import("../pipeline/discovery/taken-back.mjs").catch(() => ({ takeBackUndone: async () => ({}) }));

const hours = (h) => new Date(Date.parse("2026-12-14T20:00:00Z") + h * 3600_000);
const ADMIN = "admin:owner";
const SITE = "https://jo.example/";
const OTHER = "https://al.example/";
const ENTRY = { name: "Jo Example", url: SITE, source: "discovery" };

const UNSURE = {
  title: "Jo Example | Software Engineer",
  description: "I build web apps.",
  text: "Hi, I'm Jo Example, a software engineer. Projects and experience below. ".repeat(12),
  textChars: 860,
  person: "Jo Example",
  contact: false,
  repoLinks: 3,
  liveLinks: 2,
  headings: ["Projects"],
  linksGithub: true,
};

/** A database with SITE waiting on the review page, and an empty data folder. */
async function setup({ feed = [], additions = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discovery-undo-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}`, timeout: 5000 });
  await migrate(db);
  for (const [f, v] of Object.entries({ feed, additions, excluded: [] })) fs.writeFileSync(path.join(dir, `${f}.json`), JSON.stringify(v));
  await addFound(db, [{ url: SITE, source: "github" }], { now: hours(0) });
  await settle(db, [{ key: seenKey(SITE), status: "pending", work: { evidence: UNSURE, field: "software", notes: { language: "de" }, trialRules: ["field:video"] } }], { now: hours(0) });
  await route(db, { now: hours(0) });
  const id = Number((await db.execute("SELECT id FROM status_reviews")).rows[0].id);
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, `${f}.json`), "utf8"));
  return {
    db,
    dir,
    read,
    onList: () => ["additions", "feed"].map((f) => read(f).some((e) => e.url === SITE)),
    status: async () => (await seen(db, SITE)).status,
    answer: async (action, h) => assert.equal((await decideReviews(db, { ids: [id], action, actor: ADMIN, onFeed: () => false, now: hours(h) }))[0].ok, true),
    undo: async (h) => (await undoReviews(db, { ids: [id], actor: ADMIN, now: hours(h) }))[0],
    waiting: async () => (await listReviews(db)).pending.map((r) => r.url),
    /** What the daily sync does (pipeline/discovery/list.mjs). */
    daily: async (h) => {
      const back = await takeBackUndone(db, { dataDir: dir, now: hours(h) });
      return { back, ...(await listDiscovered(db, { dataDir: dir, now: hours(h) })) };
    },
    capture: (h) => db.execute({ sql: "INSERT INTO portfolios (url, name, status, shot_key, captured_at) VALUES (?, 'Jo Example', 'live', 'shots/x', ?)", args: [SITE, hours(h).toISOString()] }),
  };
}

test("a confirm is taken back before the daily sync reads it: the site waits again and is not listed", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  const r = await s.undo(2);
  assert.deepEqual([r.ok, r.error], [true, undefined]);
  assert.match(r.note, /daily sync/, "the page says when it leaves the list, had it been listed");
  assert.deepEqual(await s.waiting(), [SITE]);
  await s.daily(5);
  assert.deepEqual([s.onList(), await s.status()], [[false, false], "review"]);
});

test("a confirm is taken back after a run cleared the site and before it is listed", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  await route(s.db, { now: hours(2) });
  assert.equal(await s.status(), "approved");
  assert.equal((await s.undo(3)).ok, true);
  assert.deepEqual((await s.daily(5)).back, { waiting: 1, dropped: 0, unlisted: 0 });
  assert.deepEqual([s.onList(), await s.status()], [[false, false], "review"]);
});

for (const captured of [false, true]) {
  test(`a confirm is taken back once the site is listed${captured ? " and captured" : ""}: off the list, then each answer counts`, async () => {
    const s = await setup({ feed: [{ name: "Al Example", url: OTHER }], additions: [{ name: "Al Example", url: OTHER, source: "discovery" }] });
    await s.answer("confirm", 1);
    await s.daily(5);
    assert.deepEqual([s.onList(), await s.status()], [[true, true], "listed"]);
    if (captured) await s.capture(8);
    assert.equal((await s.undo(10)).ok, true);
    assert.deepEqual((await s.daily(29)).back, { waiting: 1, dropped: 0, unlisted: 1 });
    assert.deepEqual([s.onList(), await s.status()], [[false, false], "review"]);
    assert.deepEqual(s.read("additions").map((e) => e.url), [OTHER], "nobody else's entry is touched");
    assert.deepEqual(s.read("feed").map((e) => e.url), [OTHER]);
    assert.deepEqual((await s.daily(30)).back, { waiting: 0, dropped: 0, unlisted: 0 }, "once is enough");

    await s.answer("confirm", 31);
    await s.daily(53);
    assert.deepEqual([s.onList(), await s.status()], [[true, true], "listed"], "confirmed again, it is listed again");
    const row = (await s.db.execute("SELECT name, notes, trial FROM discovery_sites")).rows[0];
    assert.deepEqual([row.name, JSON.parse(String(row.notes)).language, row.trial != null], ["Jo Example", "de", true], "with its name, notes and tag");

    assert.equal((await s.undo(54)).ok, true);
    await s.answer("reject", 55);
    assert.deepEqual((await s.daily(77)).back, { waiting: 0, dropped: 1, unlisted: 1 });
    const site = await seen(s.db, SITE);
    assert.deepEqual([s.onList(), site.status, site.reason], [[false, false], "dropped", "not_portfolio"]);
  });
}

test("a confirm taken back and given again before the next sync changes nothing on the list", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  await s.daily(5);
  assert.equal((await s.undo(6)).ok, true);
  await s.answer("confirm", 7);
  assert.deepEqual((await s.daily(29)).back, { waiting: 0, dropped: 0, unlisted: 0 });
  assert.deepEqual([s.onList(), await s.status()], [[true, true], "listed"]);
});

test("an entry that comes back, as when a data pull request never merged, is taken out again", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  await s.daily(5);
  assert.equal((await s.undo(6)).ok, true);
  await s.daily(29);
  for (const f of ["additions", "feed"]) fs.writeFileSync(path.join(s.dir, `${f}.json`), JSON.stringify([ENTRY]));
  assert.deepEqual((await s.daily(53)).back, { waiting: 0, dropped: 0, unlisted: 1 });
  assert.deepEqual(s.onList(), [false, false]);
});

test("an entry another way of joining wrote stays, and so does a site the rule cleared", async () => {
  const s = await setup({ feed: [{ name: "Jo Example", url: SITE }], additions: [{ ...ENTRY, source: "review" }] });
  await s.answer("confirm", 1);
  await s.daily(5);
  assert.equal((await s.undo(6)).ok, true);
  assert.equal((await s.daily(29)).back.unlisted, 0);
  assert.deepEqual(s.onList(), [true, true]);

  // Two entries for the site: ours goes, and the site stays on the feed for the other one.
  fs.writeFileSync(path.join(s.dir, "additions.json"), JSON.stringify([ENTRY, { ...ENTRY, source: "review" }]));
  assert.equal((await s.daily(30)).back.unlisted, 1);
  assert.deepEqual([s.read("additions").map((e) => e.source), s.onList()], [["review"], [true, true]]);

  const t = await setup();
  await t.answer("confirm", 1);
  await t.daily(5);
  assert.equal((await t.undo(6)).ok, true);
  await t.db.execute({ sql: "UPDATE discovery_sites SET decided_by = ?", args: [RULE_ACTOR] });
  assert.deepEqual((await t.daily(29)).back, { waiting: 0, dropped: 0, unlisted: 0 });
  assert.deepEqual([t.onList(), await t.status()], [[true, true], "listed"]);
});

test("a dry run counts and writes nothing, and the put back question is not logged as a rule's", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  await s.daily(5);
  assert.equal((await s.undo(6)).ok, true);
  const logged = async () => Number((await s.db.execute("SELECT COUNT(*) AS n FROM discovery_decisions")).rows[0].n);
  const before = await logged();
  assert.deepEqual(await takeBackUndone(s.db, { dataDir: s.dir, now: hours(29), dryRun: true }), { waiting: 1, dropped: 0, unlisted: 1 });
  assert.deepEqual([s.onList(), await s.status()], [[true, true], "listed"]);
  await s.daily(29);
  assert.equal(await logged(), before);
});

test("the daily job says how many confirmations were taken back, before it lists", async () => {
  const s = await setup();
  await s.answer("confirm", 1);
  await s.daily(5);
  assert.equal((await s.undo(6)).ok, true);
  s.db.close();
  const summary = path.join(s.dir, "summary.md");
  const env = { ...process.env, LOCAL_DB_FILE: path.join(s.dir, "db.sqlite"), TURSO_DATABASE_URL: "", TURSO_AUTH_TOKEN: "", GITHUB_STEP_SUMMARY: summary };
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "pipeline", "discovery", "list.mjs"), "--dry-run"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Discovery, confirmations taken back: 1 back in review, 0 left off, 0 list entries taken out\nDiscovery: /m);
  assert.match(fs.readFileSync(summary, "utf8"), /1 back in review/);
});
