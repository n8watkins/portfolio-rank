// The owner's answers on /admin/review in the daily jobs, where the simple
// case does not hold: the site's verified owner removed it, or asked to, while
// it waited; the owner changed an answer the job had read already; or the same
// site is on the list, or asked about, a second time. Discovery's sites go
// through pipeline/discovery/list.mjs, those added through /add through
// pipeline/review-additions.mjs (docs/DISCOVERY.md "Joining the list",
// docs/TOOLS.md "What happens to an added site").
// Throwaway databases with the real schema and data folders of their own; no
// network, no AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { TRIAL, addFound, addPending, seen, seenKey, settle } from "../lib/discovery/sites.mjs";
import { applyDueRemovals, openClaim, ownerAction, setClaimStatus, undoRemoval } from "../lib/games/claims.mjs";
import { ownerMarks } from "../lib/ownership/same-site.mjs";
import { DISCOVERY_BATCH, confirmedRelists, decideReviews, listReviews, reviewOf, undoReviews } from "../lib/reviews/store.mjs";
import { ADDED_BATCH, addedQueue, markAdded, queueAddedReviews } from "../pipeline/added.mjs";
import { listDiscovered } from "../pipeline/discovery/list.mjs";
import { route, syncReviewDecisions } from "../pipeline/discovery/route.mjs";
import { planReviewAdditions } from "../pipeline/review-additions.mjs";

const T0 = new Date("2026-12-14T20:00:00Z"); // 12:00 Pacific
const hours = (h) => new Date(T0.getTime() + h * 3600_000);
const ADMIN = "admin:owner";
/** Who closes the question about a removed site (lib/reviews/owner-removed.mjs). */
const REMOVED_RULE = "rule:owner-removed";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "review-answers-"));
async function freshDb(file = path.join(tmp(), "db.sqlite")) {
  const db = createClient({ url: `file:${file}`, timeout: 5000 });
  await migrate(db);
  return db;
}

function dataDir({ feed = [], additions = [], excluded = [] } = {}) {
  const dir = tmp();
  for (const [f, v] of Object.entries({ feed, additions, excluded })) fs.writeFileSync(path.join(dir, `${f}.json`), JSON.stringify(v));
  return dir;
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, `${f}.json`), "utf8"));
const urls = (dir, f) => read(dir, f).map((e) => e.url);

/** A page with a person, a role and shown work, but no way to contact them: a question for the owner. */
const UNSURE = {
  title: "Jo Example | Software Engineer",
  description: "I build web apps with React and TypeScript.",
  text: "Hi, I'm Jo Example, a software engineer. Projects and experience below. ".repeat(12),
  textChars: 860,
  person: "Jo Example",
  contact: false,
  repoLinks: 3,
  liveLinks: 2,
  headings: ["Projects"],
  linksGithub: true,
  template: null,
  jsShell: false,
};

/** Sites discovery found and routed: on the review page, or cleared by the rule when the page is `clear`. */
async function found(db, sites, { clear = false } = {}) {
  await addFound(db, sites.map((url) => ({ url, source: "github" })), { now: hours(0) });
  const work = { evidence: { ...UNSURE, contact: clear }, field: "video", notes: { language: "de" }, trialRules: ["field:video"] };
  await settle(db, sites.map((url) => ({ key: seenKey(url), status: "pending", work })), { now: hours(0) });
  await route(db, { now: hours(0) });
}

/** What the nightly capture stores of a site someone added through /add, with its row marked as added. */
async function captured(db, url, shot = `shots/${seenKey(url)}`) {
  await db.execute({ sql: "INSERT INTO portfolios (url, name, status, reason, shot_key, facts, captured_at) VALUES (?, 'Al Example', 'live', '', ?, '{}', ?)", args: [url, shot, hours(-10).toISOString()] });
  await markAdded(db, [url], { listed: new Set(), now: hours(-10) });
}
/** Sites added through /add, captured last night and on the review page since. */
async function added(db, sites) {
  for (const url of sites) {
    await addPending(db, { url, source: "tools", now: hours(-12) });
    await captured(db, url);
  }
  await queueAddedReviews(db, { now: hours(-10) });
}

const review = async (db, url, batch) => {
  const row = (await db.execute({ sql: "SELECT * FROM status_reviews WHERE batch = ? AND url = ?", args: [batch, url] })).rows[0];
  return row ? reviewOf(row) : null;
};
/** The owner presses a button on the review page: "confirm", "reject" or "undo". */
async function presses(db, action, sites, batch, now) {
  const ids = [];
  for (const url of sites) ids.push((await review(db, url, batch)).id);
  const done = action === "undo" ? await undoReviews(db, { ids, actor: ADMIN, now }) : await decideReviews(db, { ids, action, actor: ADMIN, onFeed: () => false, now });
  assert.deepEqual(done.map((r) => r.ok), sites.map(() => true), JSON.stringify(done));
}
/** What the review page asks about, by address. */
const asked = async (db) => (await listReviews(db)).pending.map((r) => r.url).sort();

let people = 0;
/** The site's verified owner asks for its removal, which applies a day later. */
async function asksRemoval(db, url, now) {
  const owner = `gh:${++people}`;
  const claim = await openClaim(db, { url, owner, login: `person${people}`, token: `tok_person${people}_aaaaaaaa`, now });
  await setClaimStatus(db, { claim, status: "verified", method: "file", actor: owner, now });
  assert.ok((await ownerAction(db, { url, owner, action: "remove", now })).state.removeAfter);
  return owner;
}
/** The same, a day on: the removal has taken effect. */
async function removed(db, url) {
  await asksRemoval(db, url, hours(1));
  assert.deepEqual(await applyDueRemovals(db, { now: hours(26) }), [url]);
}

/** The daily relist step (pipeline/review-additions.mjs) on a data folder of its own. */
const relist = async (db, dir, now, o = {}) => (await import("../pipeline/review-additions.mjs")).relistConfirmed(db, { dataDir: dir, now, ...o });

/** A daily job as the workflow runs it, on this database, writing nothing: what it prints and its public summary. */
function dryRun(script, file) {
  const summary = path.join(tmp(), "summary.md");
  const run = spawnSync(process.execPath, [script, "--dry-run"], {
    cwd: path.join(import.meta.dirname, ".."),
    encoding: "utf8",
    env: { ...process.env, TURSO_DATABASE_URL: "", LOCAL_DB_FILE: file, GITHUB_STEP_SUMMARY: summary },
  });
  assert.equal(run.status, 0, run.stderr);
  return { out: run.stdout, summary: fs.readFileSync(summary, "utf8") };
}

// ---------------------------------------------------------------- removed by its verified owner

test("discovery: a site its verified owner removed is never listed, whatever the owner answered, and the owner is not asked about it again", async () => {
  const db = await freshDb();
  await found(db, ["https://gone.example/", "https://silent.example/", "https://stays.example/"]);
  await removed(db, "https://gone.example/");
  // Asked under another spelling: it is the same site.
  await removed(db, "http://www.silent.example/?ref=mail");
  // The day after, the page still had both; the owner confirmed one of them.
  await presses(db, "confirm", ["https://gone.example/", "https://stays.example/"], DISCOVERY_BATCH, hours(27));
  const dir = dataDir();
  await listDiscovered(db, { dataDir: dir, now: hours(30), dryRun: true });
  assert.deepEqual([urls(dir, "additions"), await asked(db), (await seen(db, "https://silent.example/")).status], [[], ["https://silent.example/"], "review"], "a dry run writes nothing");
  const r = await listDiscovered(db, { dataDir: dir, now: hours(30) });
  assert.deepEqual(urls(dir, "additions"), ["https://stays.example/"]);
  assert.deepEqual(urls(dir, "feed"), ["https://stays.example/"]);
  assert.deepEqual([r.listed, r.ownerRemoved, r.ownerHeld], [1, 2, 0]);
  // Both leave discovery for good, as the route leaves one it had not routed yet.
  for (const url of ["https://gone.example/", "https://silent.example/"]) {
    const s = await seen(db, url);
    assert.deepEqual([s.status, s.reason], ["dropped", "owner_removed"], url);
  }
  // The open question is closed, with the reason, and the answered one stays as it was.
  assert.deepEqual(await asked(db), []);
  const closed = await review(db, "https://silent.example/", DISCOVERY_BATCH);
  assert.deepEqual([closed.status, closed.decidedBy, closed.decidedAt], ["closed", REMOVED_RULE, hours(30).toISOString()]);
  assert.match(closed.applied.closed, /verified owner removed/);
  assert.equal((await review(db, "https://gone.example/", DISCOVERY_BATCH)).status, "confirmed");
  // Counted once: the next run finds nothing to leave out.
  const next = await listDiscovered(db, { dataDir: dir, now: hours(54) });
  assert.deepEqual([next.listed, next.ownerRemoved], [0, 0]);
});

test("discovery: a removed site the rule had cleared is left out too, and a lost entry of one is not put back", async () => {
  const db = await freshDb();
  await found(db, ["https://listed.example/"], { clear: true });
  const first = await listDiscovered(db, { dataDir: dataDir(), now: hours(0), perDay: 10 });
  assert.equal(first.listed, 1);
  await found(db, ["https://cleared.example/"], { clear: true });
  assert.equal((await seen(db, "https://cleared.example/")).status, "approved");
  await removed(db, "https://cleared.example/");
  await removed(db, "https://listed.example/");
  // The data pull request with the first site never merged, so the files know neither.
  const dir = dataDir();
  const r = await listDiscovered(db, { dataDir: dir, now: hours(30), perDay: 10 });
  assert.deepEqual([urls(dir, "additions"), urls(dir, "feed")], [[], []]);
  assert.deepEqual([r.listed, r.restored, r.ownerRemoved], [0, 0, 1]);
  assert.equal((await seen(db, "https://cleared.example/")).reason, "owner_removed");
});

test("discovery: while a removal waits out its day the site waits as well: not listed, not dropped, and still asked about", async () => {
  const db = await freshDb();
  const [cancels, goes, open, cleared] = ["https://cancels.example/", "https://goes.example/", "https://open.example/", "https://cleared.example/"];
  await found(db, [cancels, goes, open]);
  await found(db, [cleared], { clear: true });
  const by = new Map();
  for (const url of [cancels, goes, open, cleared]) by.set(url, await asksRemoval(db, url, hours(1)));
  await presses(db, "confirm", [cancels, goes], DISCOVERY_BATCH, hours(2));
  const dir = dataDir();
  const held = await listDiscovered(db, { dataDir: dir, now: hours(5), perDay: 10 });
  assert.deepEqual([urls(dir, "additions"), urls(dir, "feed")], [[], []], "a removal asked for and not applied yet: not listed");
  assert.deepEqual([held.listed, held.ownerRemoved, held.ownerHeld], [0, 0, 4]);
  assert.deepEqual([(await seen(db, cancels)).status, (await seen(db, cleared)).status, (await seen(db, open)).status], ["approved", "approved", "review"]);
  assert.deepEqual(await asked(db), [open]);

  // Two of the people cancel; the other two removals apply.
  for (const url of [cancels, open]) assert.ok((await ownerAction(db, { url, owner: by.get(url), action: "cancel_remove", now: hours(6) })).ok);
  assert.equal((await applyDueRemovals(db, { now: hours(26) })).length, 2);
  await presses(db, "reject", [open], DISCOVERY_BATCH, hours(27));
  const after = await listDiscovered(db, { dataDir: dir, now: hours(29), perDay: 10 });
  assert.deepEqual(urls(dir, "additions"), [cancels], "cancelled: the confirm of the day before counts now");
  assert.deepEqual([after.listed, after.ownerRemoved, after.ownerHeld], [1, 2, 0]);
  assert.deepEqual([(await seen(db, goes)).reason, (await seen(db, cleared)).reason, (await seen(db, open)).reason], ["owner_removed", "owner_removed", "not_portfolio"]);
});

test("added sites: a confirm does not list a site its verified owner removed, nor lift an exclusion for it; one still held waits", async () => {
  const db = await freshDb();
  const [gone, down, held, stays] = ["https://gone.example", "https://down.example", "https://held.example", "https://stays.example"];
  await added(db, [gone, down, held, stays]);
  await removed(db, `${gone}/`);
  await removed(db, down);
  const owner = await asksRemoval(db, held, hours(20));
  await presses(db, "confirm", [gone, down, held, stays], ADDED_BATCH, hours(27));
  const excluded = [{ url: down, name: "Al Example", removed: "2026-12-01", kind: "down", reason: "Did not load for 90 days" }];
  const plan = planReviewAdditions({ relists: await confirmedRelists(db), additions: [], excluded, feed: [], marks: await ownerMarks(db, { fresh: true }) });
  assert.deepEqual(plan.added.map((a) => a.url), [stays]);
  assert.deepEqual(plan.feed.map((p) => p.url), [stays]);
  assert.deepEqual([plan.unexcluded, plan.excluded], [[], excluded]);

  // The step itself, from the database and the data files.
  const dir = dataDir({ excluded });
  assert.equal((await relist(db, dir, hours(28), { dryRun: true })).added.length, 1);
  assert.deepEqual([urls(dir, "additions"), urls(dir, "feed")], [[], []], "a dry run writes no file");
  const r = await relist(db, dir, hours(28));
  assert.deepEqual([urls(dir, "additions"), urls(dir, "feed"), read(dir, "excluded")], [[stays], [stays], excluded]);
  assert.deepEqual([r.added.length, r.ownerRemoved.length, r.ownerHeld.length], [1, 2, 1]);
  // The person cancels: the confirm is read with the next run. A run writes nothing about the other two.
  assert.ok((await ownerAction(db, { url: held, owner, action: "cancel_remove", now: hours(30) })).ok);
  const next = await relist(db, dir, hours(52));
  assert.deepEqual(urls(dir, "additions"), [stays, held]);
  assert.deepEqual([next.added.length, next.ownerRemoved.length, next.ownerHeld.length], [1, 2, 0]);
});

test("added sites: one listed before its owner removed it keeps its entry, which the exclusion answers for and an undone removal needs", async () => {
  const db = await freshDb();
  await added(db, ["https://was-listed.example"]);
  await presses(db, "confirm", ["https://was-listed.example"], ADDED_BATCH, hours(0));
  const dir = dataDir();
  await relist(db, dir, hours(0));
  await removed(db, "https://was-listed.example");
  const r = await relist(db, dir, hours(28));
  assert.deepEqual([r.withdrawn, r.added, r.ownerRemoved], [[], [], []]);
  assert.deepEqual(urls(dir, "additions"), ["https://was-listed.example"]);
});

test("added sites: the owner is not asked about a removed site, and is asked again when the admin takes the removal back", async () => {
  const db = await freshDb();
  const [gone, back, other, held] = ["https://gone.example", "https://back.example", "https://other.example", "https://held.example"];
  await added(db, [gone, back, other, held]);
  await removed(db, gone);
  await removed(db, `${back}/`);
  await asksRemoval(db, held, hours(20));
  // The owner had turned this one down and taken that back, which the page tells.
  await presses(db, "reject", [back], ADDED_BATCH, hours(2));
  await presses(db, "undo", [back], ADDED_BATCH, hours(3));
  const dir = dataDir();
  assert.equal((await relist(db, dir, hours(28), { dryRun: true })).closed, 0);
  assert.deepEqual(await asked(db), [back, gone, held, other], "a dry run closes nothing");
  assert.equal((await relist(db, dir, hours(28))).closed, 2);
  assert.deepEqual(await asked(db), [held, other], "a held removal may still be cancelled, so its question stays");
  const closed = (await listReviews(db)).decided.find((r) => r.url === gone);
  assert.deepEqual([closed.status, closed.decidedBy], ["closed", REMOVED_RULE]);
  assert.match(closed.applied.closed, /verified owner removed/);
  // The next night's queue does not ask again either.
  assert.equal(await queueAddedReviews(db, { now: hours(33) }), 0);
  assert.deepEqual(await asked(db), [held, other]);

  // The admin takes one removal back. Its pictures were taken again since.
  assert.ok((await undoRemoval(db, { url: back, actor: ADMIN, now: hours(40) })).ok);
  await db.execute({ sql: "UPDATE portfolios SET shot_key = 'shots/newer' WHERE url = ?", args: [back] });
  const r = await relist(db, dir, hours(52));
  assert.deepEqual([r.closed, r.reopened], [0, 1]);
  assert.deepEqual(await asked(db), [back, held, other]);
  const open = await review(db, back, ADDED_BATCH);
  assert.deepEqual([open.status, open.decidedAt, open.decidedBy, open.shotKey], ["pending", null, null, "shots/newer"]);
  assert.equal(open.undoneBy, ADMIN, "what the row said before is kept");
  assert.equal(open.applied.closed, undefined);
  await presses(db, "confirm", [back], ADDED_BATCH, hours(53));
  await relist(db, dir, hours(76));
  assert.deepEqual(urls(dir, "additions"), [back]);
});

test("a question about a removed site comes back only where an answer still does something, and never next to another one", async () => {
  const { closeRemovedReviews } = await import("../lib/reviews/owner-removed.mjs");
  const db = await freshDb();
  // Discovery's: dropped for good with the day's run, but not before it.
  await found(db, ["https://dropped.example/", "https://early.example/"]);
  await removed(db, "https://dropped.example/");
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(26) }), { closed: 1, reopened: 0 });
  await listDiscovered(db, { dataDir: dataDir(), now: hours(29) });
  await removed(db, "https://early.example/");
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(30) }), { closed: 1, reopened: 0 });
  for (const url of ["https://dropped.example/", "https://early.example/"]) await undoRemoval(db, { url, actor: ADMIN, now: hours(31) });
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(32) }), { closed: 0, reopened: 1 });
  assert.deepEqual(await asked(db), ["https://early.example/"]);

  // An added one: not while its row is gone (the purge took it), nor while another question about it is open.
  await added(db, ["https://purged.example", "https://two.example"]);
  await removed(db, "https://purged.example");
  await removed(db, "https://two.example");
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(33) }), { closed: 2, reopened: 0 });
  await db.execute("DELETE FROM portfolios WHERE url = 'https://purged.example'");
  await db.execute(`INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES ('door', 'https://two.example', 'bot_wall', 'listed', 'review', 0, '{}', '')`);
  for (const url of ["https://purged.example", "https://two.example"]) await undoRemoval(db, { url, actor: ADMIN, now: hours(34) });
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(35) }), { closed: 0, reopened: 0 });
  await captured(db, "https://purged.example", "shots/again");
  await db.execute("UPDATE status_reviews SET status = 'rejected' WHERE batch = 'door'");
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(59) }), { closed: 0, reopened: 2 });
  assert.equal((await review(db, "https://purged.example", ADDED_BATCH)).shotKey, "shots/again");
  // Nor while the person has asked for the removal once more: it may take effect within the day.
  const again = "https://again.example";
  await added(db, [again]);
  const owner = await asksRemoval(db, again, hours(60));
  await applyDueRemovals(db, { now: hours(85) });
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(85) }), { closed: 1, reopened: 0 });
  await undoRemoval(db, { url: again, actor: ADMIN, now: hours(86) });
  assert.ok((await ownerAction(db, { url: again, owner, action: "remove", now: hours(87) })).state.removeAfter);
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(88) }), { closed: 0, reopened: 0 });
  assert.ok((await ownerAction(db, { url: again, owner, action: "cancel_remove", now: hours(89) })).ok);
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(90) }), { closed: 0, reopened: 1 });
  // A database without the tables yet has nothing to close.
  assert.deepEqual(await closeRemovedReviews(createClient({ url: `file:${path.join(tmp(), "empty.sqlite")}` })), { closed: 0, reopened: 0 });
});

test("a question that would not list the site is not this rule's to close", async () => {
  const { closeRemovedReviews } = await import("../lib/reviews/owner-removed.mjs");
  const db = await freshDb();
  for (const [grp, proposed] of [["door_held", "remove"], ["bot_wall", "review"]]) {
    await db.execute({ sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES (?, 'https://gone.example', ?, 'listed', ?, 0, '{}', '')", args: [grp, grp, proposed] });
  }
  await removed(db, "https://gone.example");
  assert.deepEqual(await closeRemovedReviews(db, { now: hours(27) }), { closed: 0, reopened: 0 });
});

// Lets this file import worker/*.ts, whose relative imports leave out ".ts" (the Worker's bundler adds it).
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND" || !/^\\.\\.?\\//.test(specifier) || !context.parentURL?.endsWith(".ts")) throw e;
    return next(specifier + ".ts", context);
  }
}`)
);

test("the hour a removal takes effect, the question about the site leaves the review page", async (t) => {
  if (process.env.TURSO_DATABASE_URL) return t.skip("a real database is configured");
  const file = path.join(tmp(), "db.sqlite");
  const db = await freshDb(file);
  await added(db, ["https://gone.example", "https://stays.example"]);
  await found(db, ["https://found.example/"]);
  for (const url of ["https://gone.example", "https://found.example/"]) await asksRemoval(db, url, hours(1));
  process.env.LOCAL_DB_FILE = file;
  const { applyRemovalsTick } = await import("../worker/owner-removals.ts");
  const lines = [];
  t.mock.method(console, "log", (s) => lines.push(JSON.parse(s)));
  assert.deepEqual(await applyRemovalsTick(hours(2).getTime()), [], "still in its day");
  assert.equal((await asked(db)).length, 3);
  assert.equal((await applyRemovalsTick(hours(26).getTime())).length, 2);
  t.mock.restoreAll();
  assert.deepEqual(await asked(db), ["https://stays.example"]);
  assert.deepEqual(lines, [{ event: "removals.applied", applied: 2 }, { event: "removals.reviews", closed: 2, reopened: 0 }]);
});

test("both jobs say in the run's public summary how many sites they left out, and never which", async () => {
  const file = path.join(tmp(), "db.sqlite");
  const db = await freshDb(file);
  await added(db, ["https://gone-added.example", "https://held-added.example"]);
  await found(db, ["https://gone-found.example/", "https://held-found.example/"]);
  await presses(db, "confirm", ["https://gone-added.example", "https://held-added.example"], ADDED_BATCH, hours(1));
  await presses(db, "confirm", ["https://gone-found.example/", "https://held-found.example/"], DISCOVERY_BATCH, hours(1));
  await syncReviewDecisions(db, { now: hours(1) });
  for (const url of ["https://gone-added.example", "https://gone-found.example/"]) await removed(db, url);
  for (const url of ["https://held-added.example", "https://held-found.example/"]) await asksRemoval(db, url, hours(27));
  db.close();
  for (const script of ["pipeline/review-additions.mjs", "pipeline/discovery/list.mjs"]) {
    const { out, summary } = dryRun(script, file);
    assert.match(summary, script.includes("discovery") ? /Discovery: 0 listed \(0 new list entries/ : /relists: 0 added/, script);
    assert.match(summary, /1 left out \(removed by the site's verified owner\)/, script);
    assert.match(summary, /1 waiting while a removal is on hold/, script);
    assert.doesNotMatch(out + summary, /\.example/, script);
  }
});

// ---------------------------------------------------------------- the second answer counts

test("discovery: a site left off, taken back and then confirmed is listed, with its name, notes and trial tag", async () => {
  const db = await freshDb();
  const url = "https://twice.example/";
  await found(db, [url, "https://off.example/", "https://open.example/"]);
  await presses(db, "reject", [url, "https://off.example/", "https://open.example/"], DISCOVERY_BATCH, hours(1));
  const dir = dataDir();
  assert.deepEqual((await listDiscovered(db, { dataDir: dir, now: hours(9) })).decisions, { approved: 0, rejected: 3 });
  assert.deepEqual([(await seen(db, url)).status, (await seen(db, url)).reason], ["dropped", "not_portfolio"]);
  // The next day: one is confirmed after all, one is taken back and not answered yet.
  await presses(db, "undo", [url, "https://open.example/"], DISCOVERY_BATCH, hours(25));
  await presses(db, "confirm", [url], DISCOVERY_BATCH, hours(26));
  const r = await listDiscovered(db, { dataDir: dir, now: hours(33) });
  assert.deepEqual(read(dir, "additions"), [{ name: "Jo Example", url, source: "discovery" }]);
  assert.deepEqual([r.listed, r.decisions], [1, { approved: 1, rejected: 0 }]);
  // The drop had cleared these; they come back from the review row, so a listed trial site can always be found.
  const row = (await db.execute({ sql: "SELECT status, name, notes, trial, trial_rules, decided_by FROM discovery_sites WHERE id = ?", args: [BigInt(seenKey(url))] })).rows[0];
  assert.deepEqual({ ...row }, { status: "listed", name: "Jo Example", notes: '{"language":"de"}', trial: TRIAL, trial_rules: '["field:video"]', decided_by: ADMIN });
  for (const other of ["https://off.example/", "https://open.example/"]) assert.equal((await seen(db, other)).status, "dropped", other);
  // Read once: the next run leaves it alone.
  assert.deepEqual((await listDiscovered(db, { dataDir: dir, now: hours(57) })).decisions, { approved: 0, rejected: 0 });
});

test("discovery: the second answer waits for a held removal, and a removal that applied still wins over it", async () => {
  const db = await freshDb();
  const [held, gone] = ["https://held.example/", "https://gone.example/"];
  await found(db, [held, gone]);
  await presses(db, "reject", [held, gone], DISCOVERY_BATCH, hours(1));
  const dir = dataDir();
  await listDiscovered(db, { dataDir: dir, now: hours(9) });
  await presses(db, "undo", [held, gone], DISCOVERY_BATCH, hours(25));
  await presses(db, "confirm", [held, gone], DISCOVERY_BATCH, hours(26));
  await removed(db, gone);
  const owner = await asksRemoval(db, held, hours(27));
  const r = await listDiscovered(db, { dataDir: dir, now: hours(33) });
  assert.deepEqual([urls(dir, "additions"), r.listed, r.ownerRemoved, r.ownerHeld], [[], 0, 1, 1]);
  assert.deepEqual([(await seen(db, gone)).reason, (await seen(db, held)).status], ["owner_removed", "approved"]);
  assert.ok((await ownerAction(db, { url: held, owner, action: "cancel_remove", now: hours(34) })).ok);
  const next = await listDiscovered(db, { dataDir: dir, now: hours(57) });
  assert.deepEqual(urls(dir, "additions"), [held]);
  assert.deepEqual([next.decisions.approved, next.ownerRemoved], [0, 0], "the removed one is not read again every day");
});

test("discovery: reading the answers never goes through the whole seen-set", async () => {
  const db = await freshDb();
  await found(db, ["https://twice.example/", "https://waits.example/"]);
  await presses(db, "reject", ["https://twice.example/"], DISCOVERY_BATCH, hours(1));
  await syncReviewDecisions(db, { now: hours(2) });
  await presses(db, "undo", ["https://twice.example/"], DISCOVERY_BATCH, hours(3));
  await presses(db, "confirm", ["https://twice.example/"], DISCOVERY_BATCH, hours(4));
  const reads = [];
  const watched = new Proxy(db, {
    get: (o, k) =>
      k === "execute" || k === "batch"
        ? (q, ...rest) => {
            reads.push(...[q].flat().filter((s) => /^\s*SELECT/i.test(s.sql ?? s)));
            return o[k](q, ...rest);
          }
        : o[k],
  });
  assert.deepEqual(await syncReviewDecisions(watched, { now: hours(5) }), { approved: 1, rejected: 0 });
  const sites = reads.filter((q) => /discovery_sites/.test(q.sql ?? q));
  assert.ok(sites.length >= 2, "it reads the sites in review and the ones answered again");
  for (const q of sites) {
    const plan = (await db.execute({ sql: `EXPLAIN QUERY PLAN ${q.sql ?? q}`, args: q.args ?? [] })).rows.map((r) => String(r.detail)).join(" | ");
    assert.doesNotMatch(plan, /SCAN (s|discovery_sites)(?! USING INDEX)/, plan);
  }
});

// ---------------------------------------------------------------- one site, one question

test("added sites: one the list has with or without the final slash is not visited again", async () => {
  const db = await freshDb();
  for (const url of ["https://slash.example", "https://bare.example/work/", "https://www.host.example", "https://new.example"]) await addPending(db, { url, source: "tools", now: hours(-1) });
  const listed = new Set(["https://slash.example/", "https://bare.example/work", "http://host.example"]);
  const queue = await addedQueue(db, { listed, excluded: [], now: hours(0) });
  assert.deepEqual(queue.map((e) => e.url), ["https://new.example"]);
});

test("added sites: no second question about a site while one from another batch is open, and none about a site its owner removed or asked to remove", async () => {
  const db = await freshDb();
  const older = (url) => db.execute({ sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES ('recheck-made-up', ?, 'delisted_graded', 'delisted', 'relist', 0, '{}', '')", args: [url] });
  await older("https://two.example");
  await older("https://slash.example/");
  for (const url of ["https://two.example", "https://slash.example", "https://gone.example", "https://held.example", "https://new.example"]) {
    await addPending(db, { url, source: "tools", now: hours(-12) });
    await captured(db, url);
  }
  await removed(db, "https://gone.example");
  await asksRemoval(db, "https://held.example", hours(20));
  assert.equal(await queueAddedReviews(db, { now: hours(28) }), 1, "only the one nobody asks about yet");
  assert.deepEqual(await asked(db), ["https://new.example", "https://slash.example/", "https://two.example"]);
  assert.equal(await queueAddedReviews(db, { now: hours(52) }), 0);
  // Its question comes once the other one is answered; one that is open already stays open whatever comes after it.
  await presses(db, "reject", ["https://two.example"], "recheck-made-up", hours(53));
  await older("https://new.example");
  assert.equal(await queueAddedReviews(db, { now: hours(76) }), 1);
  assert.equal((await review(db, "https://two.example", ADDED_BATCH)).status, "pending");
  assert.equal((await review(db, "https://new.example", ADDED_BATCH)).status, "pending");
});
