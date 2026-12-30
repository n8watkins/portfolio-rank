// The log of what discovery decided on its own (owner, 2026-12-14): every site a rule cleared,
// dropped or sent to review, with its address, for the owner to check later; his own review
// decisions are read from status_reviews. And the trial week's end: no writes after it, and
// one email with every site.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { DISCOVERY_TABLES, addFound, addPending, drop, seenKey, settle } from "../lib/discovery/sites.mjs";
import { DISCOVERY_BATCH, ensureReviewSchema } from "../lib/reviews/store.mjs";
import { DISCOVERY_WEEK, weekOpen, weekReportAt } from "../lib/discovery/trial-week.mjs";
import { RULE_ACTOR } from "../pipeline/discovery/route.mjs";
import { checkWeekEnd, weekEmail, weekLists } from "../pipeline/discovery/trial-end.mjs";
import { decisionsIn } from "../scripts/discovery-decisions.mjs";

const NOW = new Date("2026-12-15T22:00:00Z");
const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch(DISCOVERY_TABLES, "write");
  await ensureReviewSchema(db);
  return db;
};

test("a rule's listing and drops keep their address in the log; the owner's decisions are not logged", async () => {
  const db = await fresh();
  const urls = ["https://jane.dev/", "https://acme.example.org/", "https://gone.dev/", "https://owner-said-no.dev/"];
  await addFound(db, urls.map((url) => ({ url, source: "hn" })), { now: NOW });
  await settle(
    db,
    [
      { key: seenKey(urls[0]), status: "approved", decidedBy: RULE_ACTOR },
      { key: seenKey(urls[1]), status: "dropped", reason: "not_portfolio" },
      { key: seenKey(urls[2]), status: "dropped", reason: "dead" },
      { key: seenKey(urls[3]), status: "dropped", reason: "not_portfolio", decidedBy: "owner" },
    ],
    { now: NOW }
  );
  // The seen-set keeps a dropped site's address too, so a site seen again is not checked again.
  const kept = (await db.execute({ sql: "SELECT url, status FROM discovery_sites WHERE id = ?", args: [BigInt(seenKey(urls[1]))] })).rows[0];
  assert.deepEqual([kept.url, kept.status], [urls[1], "dropped"]);
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.deepEqual(out.listed.map((r) => r.url), [urls[0]]);
  assert.deepEqual(out.dropped.map((r) => [r.url, r.reason]).sort(), [[urls[1], "not_portfolio"], [urls[2], "dead"]]);
  assert.deepEqual(out.byReason, { not_portfolio: 1, dead: 1 });
  assert.ok(!JSON.stringify(out).includes("owner-said-no"));
});

test("a site decided twice shows once, at its latest decision, and the window bounds the list", async () => {
  const db = await fresh();
  const url = "https://twice.dev/";
  await addFound(db, [{ url, source: "hn" }], { now: NOW });
  await settle(db, [{ key: seenKey(url), status: "dropped", reason: "dead" }], { now: NOW });
  await settle(db, [{ key: seenKey(url), status: "approved", decidedBy: RULE_ACTOR }], { now: new Date("2026-12-16T22:00:00Z") });
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.equal(out.listed.length, 1);
  assert.equal(out.dropped.length, 0);
  assert.equal((await decisionsIn(db, { since: "2026-12-14", until: "2026-12-16" })).dropped.length, 1);
});

test("drop() logs too; a site sent to review is logged with the rule's reasons; a move that decides nothing (pending) is not", async () => {
  const db = await fresh();
  const urls = ["https://dropped-direct.dev/", "https://unsure.dev/", "https://waiting.dev/"];
  await addFound(db, urls.map((url) => ({ url, source: "github" })), { now: NOW });
  await drop(db, { url: urls[0], reason: "not_portfolio", now: NOW });
  await settle(db, [{ key: seenKey(urls[1]), status: "review", reason: "work,contact" }, { key: seenKey(urls[2]), status: "pending" }], { now: NOW });
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.deepEqual(out.dropped.map((r) => r.url), [urls[0]]);
  assert.deepEqual(out.review.map((r) => [r.url, r.reason, r.owner]), [[urls[1], "work,contact", "waiting"]]);
  assert.equal(out.listed.length, 0);
  // The review row keeps no reason of its own: the log has it.
  assert.equal((await db.execute({ sql: "SELECT reason FROM discovery_sites WHERE id = ?", args: [BigInt(seenKey(urls[1]))] })).rows[0].reason, null);
});

test("the week's email: nothing before its time, then once, with every site in the owner's four lists and a CSV", async () => {
  const db = await fresh();
  const week = { id: "week-test", start: "2026-12-14", until: "2026-12-20" };
  const urls = ["https://rule-listed.dev/", "https://you-approved.dev/", "https://you-rejected.dev/", "https://still-waiting.dev/", "https://shop.example.org/"];
  await addFound(db, urls.map((url) => ({ url, source: "hn" })), { now: NOW });
  await settle(
    db,
    [
      { key: seenKey(urls[0]), status: "approved", decidedBy: RULE_ACTOR },
      { key: seenKey(urls[1]), status: "review", reason: "work" },
      { key: seenKey(urls[2]), status: "review", reason: "person" },
      { key: seenKey(urls[3]), status: "review", reason: "contact" },
      { key: seenKey(urls[4]), status: "dropped", reason: "not_portfolio" },
    ],
    { now: NOW }
  );
  for (const [url, status] of [[urls[1], "confirmed"], [urls[2], "rejected"], [urls[3], "pending"]]) {
    await db.execute({
      sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, verdicts, signals, created_at, status)
            VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, 'x', 1, '{}', '{}', ?, ?)`,
      args: [DISCOVERY_BATCH, url, NOW.toISOString(), status],
    });
  }
  const sent = [];
  const ctx = { db, email: { send: async (m) => void sent.push(m) }, to: "owner@example.com", siteUrl: "https://portfoliorank.dev/" };

  assert.deepEqual(await checkWeekEnd(ctx, { now: new Date("2026-12-21T23:00:00Z"), week }), { due: false });
  assert.equal(sent.length, 0);

  const r = await checkWeekEnd(ctx, { now: new Date("2026-12-22T00:15:00Z"), week });
  assert.deepEqual(r, { due: true, sent: true, counts: { added: 2, removed: 1, dropped: 1, waiting: 1 } });
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.equal(m.to, "owner@example.com");
  assert.match(m.subject, /switched off \(2 added, 1 dropped\)/);
  assert.match(m.text, /discovery is switched off/);
  assert.match(m.text, /Added \(2\)\n- https:\/\/rule-listed\.dev\/ \(listed on its own\)\n- https:\/\/you-approved\.dev\/ \(you approved it\)/);
  assert.match(m.text, /Removed \(1\)\n- https:\/\/you-rejected\.dev\//);
  assert.match(m.text, /Dropped \(1\)\n- https:\/\/shop\.example\.org\/ \(not a portfolio\)/);
  assert.match(m.text, /Still waiting for your review \(1\)\n- https:\/\/still-waiting\.dev\/ \(unsure: contact\)/);
  assert.match(m.text, /portfoliorank\.dev\/admin\/review/);
  const csv = m.attachments[0];
  assert.equal(csv.filename, "discovery-week-test.csv");
  assert.equal(csv.content.trim().split("\n").length, 6);
  assert.match(csv.content, /^list,site,why,decided_at\n/);

  // Never again.
  assert.deepEqual(await checkWeekEnd(ctx, { now: new Date("2026-12-22T01:15:00Z"), week }), { due: true, sent: false, already: true });
  assert.equal(sent.length, 1);
});

test("the week's email: a site somebody added while it waited for the owner is not still waiting, and is listed all the same", async () => {
  const db = await fresh();
  const url = "https://alexkim.dev/";
  await addFound(db, [{ url, source: "hn" }], { now: NOW });
  await settle(db, [{ key: seenKey(url), status: "review", reason: "work" }], { now: NOW });
  await db.execute({
    sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', ?)",
    args: [DISCOVERY_BATCH, url, NOW.toISOString()],
  });
  const mail = async () => weekEmail(weekLists(await decisionsIn(db, { since: "2026-12-14" })), { week: { id: "w", start: "2026-12-14", until: "2026-12-20" } });
  const before = await mail();
  assert.match(before.text, /Still waiting for your review \(1\)\n- https:\/\/alexkim\.dev\//);
  assert.doesNotMatch(before.text, /[Cc]losed/, "said only when there is one");
  await addPending(db, { url, source: "tools", now: NOW });
  const after = await mail();
  assert.match(after.text, /It put 1 sites through/);
  assert.match(after.text, /- closed without your answer: 1 /);
  assert.match(after.text, /Still waiting for your review: none\n\nClosed without your answer \(1\)\n- https:\/\/alexkim\.dev\//);
  assert.match(after.attachments[0].content, /\nclosed,https:\/\/alexkim\.dev\/,/);
});

test("the week ends a production run's writes after its last day, and a send without a sender waits", async () => {
  const week = { id: "w", start: "2026-12-14", until: "2026-12-20" };
  assert.equal(weekOpen(new Date("2026-12-20T23:59:00Z"), week), true);
  assert.equal(weekOpen(new Date("2026-12-21T00:00:00Z"), week), false);
  assert.equal(weekReportAt(week).toISOString(), "2026-12-22T00:00:00.000Z");
  assert.equal(DISCOVERY_WEEK.until, "2026-12-20");
  const db = await fresh();
  const r = await checkWeekEnd({ db, email: null, to: null }, { now: new Date("2026-12-23T00:00:00Z"), week });
  assert.equal(r.sent, false);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM discovery_week_reports")).rows[0].n, 0);
});
