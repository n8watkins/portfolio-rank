// Discovery's trial week day by day (lib/discovery/week-days.mjs, /admin/discovery): each
// run's sites land on the run's day (a run past midnight UTC stays on its day), each site
// once a day at its latest decision, with the owner's review answers and whether a listed
// site is on the site; days without a run say so once they are over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { DISCOVERY_TABLES, addFound, addPending, seenKey, settle } from "../lib/discovery/sites.mjs";
import { DISCOVERY_BATCH, ensureReviewSchema } from "../lib/reviews/store.mjs";
import { RULE_ACTOR } from "../pipeline/discovery/route.mjs";
import { runDay, weekByDay, weekDates } from "../lib/discovery/week-days.mjs";

const WEEK = { id: "w", start: "2026-12-14", until: "2026-12-20" };

const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch(DISCOVERY_TABLES, "write");
  await ensureReviewSchema(db);
  await db.execute("CREATE TABLE IF NOT EXISTS portfolios (url TEXT PRIMARY KEY, delisted_at TEXT)");
  return db;
};

test("a run's day: past midnight UTC still counts for the day it started", () => {
  assert.equal(runDay("2026-12-15T22:05:00Z"), "2026-12-15");
  assert.equal(runDay("2026-12-16T01:20:00Z"), "2026-12-15");
  assert.equal(runDay("2026-12-14T08:20:00Z"), "2026-12-14");
  assert.deepEqual(weekDates(WEEK), ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
});

test("the week day by day: counts, lists, the owner's answers, what is on the site, and days without a run", async () => {
  const db = await fresh();
  const urls = ["https://a-listed.dev/", "https://b-later.dev/", "https://c-review.dev/", "https://d-drop.dev/", "https://e-listed-not-yet.dev/"];
  await addFound(db, urls.map((url) => ({ url, source: "hn" })), { now: new Date("2026-12-14T00:00:00Z") });
  const day1 = new Date("2026-12-14T22:10:00Z");
  await settle(
    db,
    [
      { key: seenKey(urls[0]), status: "approved", decidedBy: RULE_ACTOR },
      { key: seenKey(urls[1]), status: "dropped", reason: "unsure" },
      { key: seenKey(urls[2]), status: "review", reason: "work,contact" },
      { key: seenKey(urls[3]), status: "dropped", reason: "not_portfolio" },
    ],
    { now: day1 }
  );
  // Day 2's run, past midnight: b is checked again and listed; e is listed but not on the site yet.
  const day2 = new Date("2026-12-16T00:30:00Z");
  await settle(db, [{ key: seenKey(urls[1]), status: "approved", decidedBy: RULE_ACTOR }, { key: seenKey(urls[4]), status: "approved", decidedBy: RULE_ACTOR }], { now: day2 });
  await db.execute({ sql: "INSERT INTO portfolios (url) VALUES (?), (?)", args: [urls[0], urls[1]] });
  await db.execute({
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, verdicts, signals, created_at, status)
          VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, 'x', 1, '{}', '{}', ?, 'rejected')`,
    args: [DISCOVERY_BATCH, urls[2], day1.toISOString()],
  });

  const w = await weekByDay(db, { week: WEEK, now: new Date("2026-12-17T12:00:00Z") });
  const [d1, d2, d3, d4] = w.days;
  assert.deepEqual([d1.state, d2.state, d3.state, d4.state], ["done", "done", "no_run", "today"]);
  assert.equal(w.days[6].state, "upcoming");
  assert.deepEqual(d1.listed.map((s) => [s.url, s.live]), [[urls[0], true]]);
  assert.deepEqual(d1.dropped.map((s) => s.url), [urls[1], urls[3]]);
  assert.deepEqual(d1.byReason, { unsure: 1, not_portfolio: 1 });
  assert.deepEqual(d1.review.map((s) => [s.url, s.reason, s.owner]), [[urls[2], "work,contact", "rejected"]]);
  assert.deepEqual(d2.listed.map((s) => [s.url, s.live]), [[urls[1], true], [urls[4], false]]);
  assert.deepEqual(w.totals, { listed: 3, dropped: 2, review: 1, liveNow: 2, approved: 0, rejected: 1, waiting: 0, closed: 0 });
  assert.equal(w.ended, false);

  const after = await weekByDay(db, { week: WEEK, now: new Date("2026-12-21T12:00:00Z") });
  assert.equal(after.ended, true);
  assert.equal(after.days[6].state, "no_run");
});

test("a site somebody added while it waited for the owner's answer is closed there, not waiting", async () => {
  const db = await fresh();
  const urls = ["https://alexkim.dev/", "https://danareyes.dev/"];
  const now = new Date("2026-12-14T22:10:00Z");
  await addFound(db, urls.map((url) => ({ url, source: "hn" })), { now });
  await settle(db, urls.map((url) => ({ key: seenKey(url), status: "review", reason: "work" })), { now });
  for (const url of urls) {
    await db.execute({
      sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', ?)",
      args: [DISCOVERY_BATCH, url, now.toISOString()],
    });
  }
  await addPending(db, { url: urls[0], source: "tools", now: new Date("2026-12-15T09:00:00Z") });
  const w = await weekByDay(db, { week: WEEK, now: new Date("2026-12-17T12:00:00Z") });
  assert.deepEqual(w.days[0].review.map((s) => [s.url, s.owner]), [[urls[0], "closed"], [urls[1], "waiting"]]);
  assert.deepEqual([w.totals.review, w.totals.waiting, w.totals.closed], [2, 1, 1]);
});
