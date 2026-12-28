// The free tools' caps (lib/tools/caps.mjs) and the discovery seen-set
// (lib/discovery/sites.mjs), on a throwaway in-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { TOOL_CAPS, reserveTool, toolCaps, toolUsed } from "../lib/tools/caps.mjs";
import { DISCOVERY_TABLES, addFound, addPending, adoptRedirects, drop, seen, seenForAdd, seenId, seenKey, settle } from "../lib/discovery/sites.mjs";
import { GRADER_TABLES } from "../lib/grader/schema.mjs";
import { REVIEW_TABLES } from "../lib/reviews/schema.mjs";
import { DISCOVERY_BATCH } from "../lib/reviews/store.mjs";

const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch([...GRADER_TABLES, ...DISCOVERY_TABLES, ...REVIEW_TABLES], "write");
  return db;
};

test("TOOLS_CAPS can only lower the caps, and junk is ignored", () => {
  assert.deepEqual(toolCaps(""), TOOL_CAPS);
  assert.equal(toolCaps('{"speed":{"site":100}}').speed.site, 100);
  assert.equal(toolCaps('{"speed":{"site":99999}}').speed.site, TOOL_CAPS.speed.site);
  assert.equal(toolCaps('{"page":{"visitor":-5}}').page.visitor, 0);
  assert.deepEqual(toolCaps("not json"), TOOL_CAPS);
  // The speed check never takes more than 500 of PageSpeed's free 25,000 a day.
  assert.ok(TOOL_CAPS.speed.site * 2 <= 500);
});

test("a reservation takes every counter or none", async () => {
  const db = await fresh();
  const caps = { speed: { visitor: 2, network: 3, network48: 9, site: 4 }, page: TOOL_CAPS.page };
  const now = new Date("2026-11-12T20:00:00Z");
  const as = (visitor, network) => reserveTool(db, { tool: "speed", visitor, network, caps, now });
  assert.equal((await as("v1", "n1")).ok, true);
  assert.equal((await as("v1", "n1")).ok, true);
  const v = await as("v1", "n1");
  assert.deepEqual([v.ok, v.scope], [false, "visitor"]);
  assert.equal((await as("v2", "n1")).ok, true);
  const n = await as("v3", "n1");
  assert.deepEqual([n.ok, n.scope], [false, "network"]);
  assert.equal((await as("v4", "n2")).ok, true);
  const s = await as("v5", "n3");
  assert.deepEqual([s.ok, s.scope], [false, "site"]);
  // Refused requests counted nothing.
  assert.equal(await toolUsed(db, { tool: "speed", day: v.day }), 4);
  // Midnight Pacific resets them; the page tools have their own counters.
  assert.ok(Date.parse(v.resetAt) > now.getTime());
  assert.equal((await reserveTool(db, { tool: "page", visitor: "v1", network: "n1", caps, now })).ok, true);
});

test("one seen-set row per site, whatever the spelling", async () => {
  assert.equal(seenId("https://www.Jane.dev/"), seenId("http://jane.dev"));
  assert.equal(seenId("https://jane.dev/work/"), seenId("https://jane.dev/work?x=1#top"));
  assert.notEqual(seenId("https://jane.dev/"), seenId("https://jane.dev/work"));
  assert.equal(typeof seenId("https://jane.dev/"), "bigint");

  const db = await fresh();
  assert.equal(await seen(db, "https://jane.dev/"), null);
  assert.deepEqual(await addPending(db, { url: "https://jane.dev/", source: "tools", now: new Date("2026-11-12T10:00:00Z") }), { status: "pending", added: true });
  assert.deepEqual(await addPending(db, { url: "https://www.jane.dev", source: "tools", now: new Date("2026-11-12T11:00:00Z") }), { status: "pending", added: false });
  const row = await seen(db, "https://JANE.dev");
  assert.deepEqual([row.status, row.source, row.firstSeen, row.checkedAt], ["pending", "tools", "2026-11-12T10:00:00.000Z", "2026-11-12T11:00:00.000Z"]);
  await assert.rejects(addPending(db, { url: "https://x.dev/", source: "somewhere" }));
});

test("a drop keeps the address (owner, 2026-12-14); a rechecked one also gets a date", async () => {
  const db = await fresh();
  const url = (s) => `https://${s}.dev/`;
  for (const s of ["tmpl", "dead"]) await addPending(db, { url: url(s), source: "tools" });
  await drop(db, { url: url("tmpl"), reason: "template" });
  await drop(db, { url: url("dead"), reason: "dead", recheckAt: new Date("2027-02-12T00:00:00Z") });
  const rows = (await db.execute("SELECT status, reason, url, recheck_at, tries FROM discovery_sites ORDER BY reason")).rows;
  assert.deepEqual(rows.map((r) => [r.status, r.reason, r.url, r.recheck_at, Number(r.tries)]), [
    ["dropped", "dead", url("dead"), "2027-02-12T00:00:00.000Z", 1],
    ["dropped", "template", url("tmpl"), null, 1],
  ]);
  // Discovery finding a dropped site again changes nothing; someone adding it makes it an added site.
  assert.deepEqual(await addPending(db, { url: url("tmpl"), source: "github" }), { status: "dropped", added: false });
  assert.deepEqual(await addPending(db, { url: url("tmpl"), source: "tools" }), { status: "pending", added: true });
});

const FOUND_AT = new Date("2026-12-01T10:00:00Z");
const ADDED_AT = new Date("2026-12-13T10:00:00Z");
const LATER = new Date("2026-12-13T10:05:00Z");
const rowOf = async (db, url) => (await db.execute({ sql: "SELECT status, source, url, first_seen, checked_at FROM discovery_sites WHERE id = ?", args: [seenId(url)] })).rows[0];
const reviewOf = async (db) => (await db.execute("SELECT url, status, decided_at, decided_by, applied FROM status_reviews")).rows[0];
/** A site discovery was unsure about, waiting on the owner's review page (pipeline/discovery/route.mjs). */
async function unsure(db, url) {
  await addFound(db, [{ url, source: "github" }], { now: FOUND_AT });
  await settle(db, [{ key: seenKey(url), status: "review" }], { now: FOUND_AT });
  await db.execute({
    sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES (?, ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', ?)",
    args: [DISCOVERY_BATCH, url, FOUND_AT.toISOString()],
  });
}

test("a site discovery had is added at the address as typed, on the day it was added; the next person's spelling changes nothing", async () => {
  const db = await fresh();
  await addFound(db, [{ url: "https://alexkim.dev/", source: "github" }], { now: FOUND_AT });
  const typed = "http://www.alexkim.dev/";
  assert.equal(await seenForAdd(db, typed), "not_added");
  assert.deepEqual(await addPending(db, { url: typed, source: "tools", now: ADDED_AT }), { status: "pending", added: true });
  const mine = { status: "pending", source: "tools", url: typed, first_seen: ADDED_AT.toISOString(), checked_at: ADDED_AT.toISOString() };
  assert.deepEqual({ ...(await rowOf(db, typed)) }, mine);
  // Added by someone already: only the check date moves.
  for (const again of ["https://alexkim.dev/", typed]) {
    assert.equal(await seenForAdd(db, again), "added");
    assert.deepEqual(await addPending(db, { url: again, source: "tools", now: LATER }), { status: "pending", added: false });
    assert.deepEqual({ ...(await rowOf(db, again)) }, { ...mine, checked_at: LATER.toISOString() });
  }
  assert.equal(await seenForAdd(db, "https://nobody.dev/"), null, "an address never seen");
});

test("adding a site that waits on the owner's review page closes that row: it comes back to them as an added site", async () => {
  const db = await fresh();
  await unsure(db, "https://alexkim.dev/");
  await addPending(db, { url: "https://www.alexkim.dev/", source: "tools", now: ADDED_AT });
  const r = await reviewOf(db);
  assert.deepEqual([r.url, r.status, r.decided_at, r.decided_by], ["https://alexkim.dev/", "closed", ADDED_AT.toISOString(), "rule:added-site"]);
  assert.match(JSON.parse(r.applied).closed, /added/);
  // The other batches' rows are not discovery's to close.
  const db2 = await fresh();
  await unsure(db2, "https://danareyes.dev/");
  await db2.execute("UPDATE status_reviews SET batch = 'recheck'");
  await addPending(db2, { url: "https://danareyes.dev/", source: "tools", now: ADDED_AT });
  assert.equal((await reviewOf(db2)).status, "pending");
});

test("a site that moved on while its checks ran is not pulled back", async () => {
  const url = "https://alexkim.dev/";
  const decide = (status) => (db) => db.execute({ sql: "UPDATE status_reviews SET status = ?, decided_by = 'admin:owner'", args: [status] });
  const settled = (o) => (db) => settle(db, [{ key: seenKey(url), ...o }], { now: ADDED_AT });
  for (const [what, moveOn, stands] of [
    ["listed", settled({ status: "listed", decidedBy: "rule:discovery-clear", listedAt: ADDED_AT.toISOString() }), "joining"],
    ["confirmed by the owner, not read by the daily listing yet", decide("confirmed"), "joining"],
    ["approved by the owner", settled({ status: "approved", decidedBy: "admin:owner" }), "joining"],
    ["ruled out by the owner", decide("rejected"), "left_off"],
    ["added by someone else", (db) => addPending(db, { url: "https://www.alexkim.dev/", source: "tools", now: ADDED_AT }), "added"],
  ]) {
    const db = await fresh();
    await unsure(db, url);
    assert.equal(await seenForAdd(db, url), "not_added", `${what}: the checks start`);
    await moveOn(db);
    const [row, review] = [await rowOf(db, url), await reviewOf(db)];
    assert.equal((await addPending(db, { url, source: "tools", now: LATER })).added, false, what);
    assert.equal(await seenForAdd(db, url), stands, what);
    assert.deepEqual({ ...(await rowOf(db, url)) }, { ...row, checked_at: stands === "added" ? LATER.toISOString() : row.checked_at }, what);
    assert.deepEqual({ ...(await reviewOf(db)) }, { ...review }, `${what}: the owner's page`);
  }
});

test("a discovery run that still had the site in hand when it was added leaves it to the person who added it", async () => {
  const url = "https://alexkim.dev/";
  const work = { evidence: { person: "Alex Kim" } };
  for (const [what, finish] of [
    ["dropped", (db) => settle(db, [{ key: seenKey(url), status: "dropped", reason: "dead" }], { now: LATER })],
    ["kept", (db) => settle(db, [{ key: seenKey(url), status: "pending", work }], { now: LATER })],
    ["cleared by the rule", (db) => settle(db, [{ key: seenKey(url), status: "approved", decidedBy: "rule:discovery-clear" }], { now: LATER })],
    ["redirected", (db) => adoptRedirects(db, [{ from: seenKey(url), url: "https://alexkim.example/" }], { now: LATER })],
  ]) {
    const db = await fresh();
    await addFound(db, [{ url, source: "github" }], { now: FOUND_AT });
    await addPending(db, { url, source: "tools", now: ADDED_AT });
    const row = await rowOf(db, url);
    await finish(db);
    assert.deepEqual({ ...(await rowOf(db, url)) }, { ...row }, what);
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM discovery_sites")).rows[0].n), 1, `${what}: no second row`);
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM discovery_decisions")).rows[0].n), 0, `${what}: nothing decided`);
    assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM discovery_work")).rows[0].n), 0, `${what}: no working data comes back`);
  }
});

test("a redirected site moves in one write, so an add meanwhile never leaves it in under both addresses", async () => {
  const [url, own] = ["https://alexkim.dev/", "https://alexkim.example/"];
  const live = async (db) => (await db.execute("SELECT url FROM discovery_sites WHERE status != 'dropped'")).rows.map((r) => String(r.url));
  const db = await fresh();
  await addFound(db, [{ url, source: "github" }], { now: FOUND_AT });
  // The person's write lands right after the move's first one.
  let writes = 0;
  const run = {
    batch: async (...args) => {
      const res = await db.batch(...args);
      if (++writes === 1) assert.deepEqual(await addPending(db, { url, source: "tools", now: ADDED_AT }), { status: "dropped", added: false }, "the site is at its own address already");
      return res;
    },
  };
  assert.deepEqual([...(await adoptRedirects(run, [{ from: seenKey(url), url: own }], { now: LATER }))], [[seenKey(url), seenKey(own)]]);
  assert.deepEqual(await live(db), [own]);
  // A site whose own address has a row already does not move, and its working data stays.
  const both = await fresh();
  await addFound(both, [{ url, source: "github" }, { url: own, source: "github" }], { now: FOUND_AT });
  await both.execute({ sql: "INSERT INTO discovery_work (id, data) VALUES (?, '{}')", args: [seenId(url)] });
  const row = await rowOf(both, url);
  assert.equal((await adoptRedirects(both, [{ from: seenKey(url), url: own }], { now: LATER })).size, 0);
  assert.deepEqual({ ...(await rowOf(both, url)) }, { ...row });
  assert.equal(Number((await both.execute("SELECT COUNT(*) AS n FROM discovery_work")).rows[0].n), 1);
});
