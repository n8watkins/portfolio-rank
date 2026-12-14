// The measurement events (lib/events): what a row may hold, that a completion
// is counted once, that nothing personal can reach the table, and that bots
// and the site's own traffic stay apart. No server: an in-memory database
// with the full schema (lib/schema.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { EVENT_COLUMNS } from "../lib/events/schema.mjs";
import {
  EVENTS,
  EventError,
  MAX_DURATION_MS,
  assertClean,
  buildEvent,
  deviceOf,
  eventsEnabled,
  insertEvent,
  keyedHash,
  pruneEvents,
  recordEvent,
  trafficOf,
} from "../lib/events/core.mjs";
import { takeClientEvent } from "../lib/events/intake.mjs";
import { sourceOf } from "../lib/events/source.mjs";
import { hasHistory, recordSignup } from "../lib/events/signup.mjs";
import { eventsReport, formatReport } from "../lib/events/report.mjs";
import { rateLimit } from "../lib/polls/store.mjs";
import { openClaim, setClaimStatus } from "../lib/games/claims.mjs";
import { pruneLogs } from "../pipeline/retention.mjs";

const SECRET = "test-secret";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const NOW = new Date("2026-12-13T20:00:00.000Z");
const quiet = { secret: SECRET, log: () => {} };

async function fresh() {
  const db = createClient({ url: ":memory:" });
  await migrate(db);
  return db;
}
const rows = async (db, where = "1 = 1", args = []) => (await db.execute({ sql: `SELECT * FROM events WHERE ${where} ORDER BY at, id`, args })).rows.map((r) => ({ ...r }));

// Made-up token shapes, assembled here so no token-shaped literal sits in the
// source for secret scanners to flag: a GitHub token and a JSON Web Token.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_GH = ["ghp", "_", "0123456789abcdefghijklmnopqrstuvwxyzAB"].join("");
const FAKE_JWT = [b64({ alg: "none" }), b64({ sub: "test" }), "not-a-signature"].join(".");

/** Things that must never be stored as given: addresses, contact details, secrets. */
const POISON = [
  "https://jane.dev/portfolio?ref=abc",
  "jane.dev/secret-page",
  "jane@example.com",
  "mailto:jane@example.com",
  "+1 (555) 010-9999",
  FAKE_GH,
  FAKE_JWT,
  "4f3c2b1a0e9d8c7b6a5f4e3d2c1b0a99",
];

test("the events table has exactly the columns the guard knows, and nothing free-text", async () => {
  const db = await fresh();
  const cols = (await db.execute("SELECT name FROM pragma_table_info('events') ORDER BY cid")).rows.map((r) => String(r.name));
  // A new column must be added to EVENT_COLUMNS, and so to assertClean, or this fails.
  assert.deepEqual(cols, EVENT_COLUMNS);
});

test("buildEvent: a valid server event, every identifier hashed", () => {
  const row = buildEvent(
    { name: "battle_completed", key: ["vote", 41], at: NOW, actor: "gh:12345", session: "abcdefghijklmnop1234", site: "https://www.Jane.dev/", ua: CHROME, source: "search", stage: "official", durationMs: 4200 },
    { secret: SECRET }
  );
  assert.equal(row.name, "battle_completed");
  assert.match(row.id, /^battle_completed:[A-Za-z0-9_-]{22}$/);
  assert.equal(row.at, NOW.toISOString());
  assert.equal(row.actor, keyedHash("actor", "gh:12345", SECRET));
  assert.equal(row.session, keyedHash("session", "abcdefghijklmnop1234", SECRET));
  // The site key, not the address as typed: www and the trailing slash don't make a second site.
  assert.equal(row.site, keyedHash("site", "jane.dev", SECRET));
  assert.equal(buildEvent({ name: "fix_prompt_copied", key: ["x"], site: "http://jane.dev" }, { secret: SECRET }).site, row.site);
  assert.deepEqual(
    { device: row.device, source: row.source, stage: row.stage, reason: row.reason, duration_ms: row.duration_ms, rubric: row.rubric, traffic: row.traffic },
    { device: "desktop", source: "search", stage: "official", reason: null, duration_ms: 4200, rubric: null, traffic: "human" }
  );
  // Another secret, other hashes: the table means nothing without the server's key.
  assert.notEqual(buildEvent({ name: "battle_completed", key: ["vote", 41], actor: "gh:12345", stage: "official" }, { secret: "other" }).actor, row.actor);
});

test("buildEvent: validation of names, stages, reasons, durations and rubric versions", () => {
  const code = (e, o = {}) => {
    try {
      buildEvent(e, { secret: SECRET, ...o });
      return "ok";
    } catch (err) {
      assert.ok(err instanceof EventError, String(err));
      return err.code;
    }
  };
  assert.equal(code({ name: "page_view", key: ["a"] }), "bad_name");
  assert.equal(code({ name: "reason_submitted", key: ["a"] }), "bad_name", "not built: the face-off has no reason");
  assert.equal(code({ name: "builder_started", key: ["a"] }), "bad_name", "the builder doesn't exist");
  assert.equal(code({ name: "homepage_view", key: [] }), "bad_key");
  assert.equal(code({ name: "homepage_view", key: [{}] }), "bad_key");
  // A stage only where the event has them, and always there.
  assert.equal(code({ name: "homepage_view", key: ["a"], stage: "faceoff" }), "bad_stage");
  assert.equal(code({ name: "battle_completed", key: ["a"] }), "bad_stage");
  assert.equal(code({ name: "entry_selected", key: ["a"], stage: "faceoff" }), "ok");
  // Off the list: the server stores "other" where the list has it, the browser is refused.
  assert.equal(buildEvent({ name: "entry_selected", key: ["a"], stage: "somewhere" }, { secret: SECRET }).stage, "other");
  assert.equal(code({ name: "entry_selected", key: ["a"], stage: "somewhere" }, { strict: true }), "bad_stage");
  assert.equal(code({ name: "battle_completed", key: ["a"], stage: "maybe" }), "bad_stage", "no 'other' for a vote's kind");
  assert.equal(buildEvent({ name: "portfolio_claimed", key: ["a"], stage: "carrier_pigeon" }, { secret: SECRET }).stage, "other");
  // The browser may only share a link; downloads and emails are the server's to count.
  assert.equal(code({ name: "report_shared", key: ["a"], stage: "download" }, { strict: true }), "bad_stage");
  assert.equal(code({ name: "report_shared", key: ["a"], stage: "link" }, { strict: true }), "ok");
  // Reasons.
  assert.equal(code({ name: "battle_completed", key: ["a"], stage: "official", reason: "fast" }), "bad_reason");
  assert.equal(code({ name: "fix_verified", key: ["a"] }), "bad_reason", "a fix names its check");
  assert.equal(buildEvent({ name: "fix_verified", key: ["a"], reason: "resume" }, { secret: SECRET }).reason, "resume");
  assert.equal(buildEvent({ name: "grade_failed", key: ["a"], stage: "add", reason: "teapot" }, { secret: SECRET }).reason, "other");
  // Sources.
  assert.equal(code({ name: "homepage_view", key: ["a"], source: "newsletter-dec" }, { strict: true }), "bad_source");
  // Durations and rubric versions.
  assert.equal(code({ name: "homepage_view", key: ["a"], durationMs: -1 }), "bad_duration");
  assert.equal(code({ name: "homepage_view", key: ["a"], durationMs: Number.NaN }), "bad_duration");
  assert.equal(buildEvent({ name: "homepage_view", key: ["a"], durationMs: 9e12 }, { secret: SECRET }).duration_ms, MAX_DURATION_MS);
  assert.equal(code({ name: "grade_started", key: ["a"], stage: "add", rubric: 2.5 }), "bad_rubric");
  assert.equal(buildEvent({ name: "grade_started", key: ["a"], stage: "add", rubric: 3 }, { secret: SECRET }).rubric, 3);
  assert.equal(code({ name: "fix_prompt_copied", key: ["a"], site: "not a url" }), "bad_site");
});

test("no-PII guard: an address, contact detail or token given in any field is refused or hashed, never stored", async () => {
  const db = await fresh();
  const base = { name: "grade_failed", key: ["add", "x"], stage: "add", reason: "unreachable", ua: CHROME };
  for (const poison of POISON) {
    for (const field of ["key", "actor", "session", "site", "stage", "reason", "source", "ua", "mobileHint"]) {
      const e = { ...base, [field]: field === "key" ? [poison] : poison };
      try {
        const row = buildEvent(e, { secret: SECRET });
        await insertEvent(db, row);
      } catch (err) {
        assert.ok(err instanceof EventError, `${field}: ${err}`);
      }
    }
  }
  for (const row of await rows(db)) {
    const text = JSON.stringify(row);
    for (const poison of POISON) assert.ok(!text.includes(poison), `stored ${poison}: ${text}`);
    assert.doesNotMatch(text, /@|https?:|mailto:|ghp_|eyJ/);
    assertClean(row); // every stored row passes the last guard
  }
  // The last guard itself: a row that carries anything raw is refused, whatever built it.
  const good = buildEvent({ ...base }, { secret: SECRET });
  for (const column of EVENT_COLUMNS) {
    for (const poison of POISON) {
      assert.throws(() => assertClean({ ...good, [column]: poison }), EventError, `${column} = ${poison}`);
    }
  }
  assert.throws(() => assertClean({ ...good, note: "hello" }), EventError, "an extra field");
  assert.throws(() => assertClean({ ...good, id: `grade_failed:${"a".repeat(21)}@` }), EventError);
  // And the database refuses what the guard refuses: insertEvent checks before writing.
  await assert.rejects(insertEvent(db, { ...good, id: `${good.id.slice(0, -1)}X`, site: POISON[0] }), EventError);
});

test("idempotency: a completion recorded twice is counted once; another key is another event", async () => {
  const db = await fresh();
  const e = { name: "portfolio_claimed", key: ["claim", 7], actor: "gh:1", site: "https://jane.dev", stage: "file", ua: CHROME };
  assert.deepEqual(await recordEvent(db, e, quiet), { recorded: true });
  assert.deepEqual(await recordEvent(db, { ...e, at: new Date(NOW.getTime() + 5000) }, quiet), { recorded: false });
  assert.equal((await rows(db)).length, 1);
  assert.deepEqual(await recordEvent(db, { ...e, key: ["claim", 8] }, quiet), { recorded: true });
  assert.equal((await rows(db)).length, 2);
  // The same key under another name is another event (a grade's start and its end).
  await recordEvent(db, { name: "grade_started", key: ["add", "a1"], stage: "add", ua: CHROME }, quiet);
  await recordEvent(db, { name: "grade_completed", key: ["add", "a1"], stage: "add", ua: CHROME }, quiet);
  assert.equal((await rows(db, "name LIKE 'grade_%'")).length, 2);
});

test("recordEvent never throws: a refused event or a missing table is logged and reported", async () => {
  const logged = [];
  const log = (f) => logged.push(f);
  const bare = createClient({ url: ":memory:" });
  assert.equal((await recordEvent(bare, { name: "homepage_view", key: ["a"] }, { secret: SECRET, log })).recorded, false);
  assert.deepEqual(await recordEvent(await fresh(), { name: "nope", key: ["a"] }, { secret: SECRET, log }), { recorded: false, error: "bad_name" });
  assert.equal(logged.length, 2);
  assert.ok(logged.every((f) => f.event === "events.record_failed"));
  // Off: nothing written.
  assert.equal(eventsEnabled({ EVENTS_ENABLED: "false" }), false);
  assert.equal(eventsEnabled({}), true);
  const db = await fresh();
  assert.deepEqual(await recordEvent(db, { name: "homepage_view", key: ["a"] }, { ...quiet, env: { EVENTS_ENABLED: "false" } }), { recorded: false, off: true });
  assert.equal((await rows(db)).length, 0);
});

test("bots and the site's own traffic are told apart, and kept out of the people's rates", async () => {
  assert.equal(trafficOf({ ua: CHROME }), "human");
  assert.equal(trafficOf({ ua: IPHONE }), "human");
  for (const bot of [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0)",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Mobile Safari/537.36 Chrome-Lighthouse",
    "facebookexternalhit/1.1",
    "curl/8.5.0",
    "node",
    "python-requests/2.32",
    "",
  ]) {
    assert.equal(trafficOf({ ua: bot }), "bot", bot);
  }
  assert.equal(trafficOf({ ua: "portfolio-rank-smoke (+https://github.com/n8watkins/portfolio-rank)" }), "internal");
  assert.equal(trafficOf({ ua: "portfolio-rank-worker" }), "internal");
  assert.equal(trafficOf({ ua: CHROME, internal: true }), "internal", "the owner's own account");
  assert.equal(trafficOf({ ua: null }), "human", "no request of the person's: the owner confirming their claim");
  assert.equal(deviceOf(CHROME), "desktop");
  assert.equal(deviceOf(IPHONE), "mobile");
  assert.equal(deviceOf(IPAD), "tablet");
  assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14) Chrome/131", "?1"), "mobile");
  assert.equal(deviceOf("curl/8"), "unknown");

  // The report counts people only, and says how many it left out.
  const db = await fresh();
  const at = new Date(NOW.getTime() - 60000);
  await recordEvent(db, { name: "battle_completed", key: ["vote", 1], at, actor: "anon:a", stage: "practice", ua: CHROME }, quiet);
  await recordEvent(db, { name: "battle_completed", key: ["vote", 2], at, actor: "anon:b", stage: "practice", ua: "curl/8" }, quiet);
  await recordEvent(db, { name: "battle_completed", key: ["vote", 3], at, actor: "gh:9", stage: "official", ua: CHROME, internal: true }, quiet);
  const r = await eventsReport(db, { now: NOW });
  assert.equal(r.votes.battles, 1);
  assert.equal(r.votes.voters, 1);
  assert.deepEqual(r.traffic, { human: 1, bot: 1, internal: 1 });
});

test("the browser's endpoint: only its own events, exactly its fields, limited per tab and network", async () => {
  const db = await fresh();
  const limiter = (key, o) => rateLimit(db, key, o);
  const send = (body, extra = {}) => takeClientEvent({ db, body, ua: CHROME, network: "net-hash", rateLimit: limiter, now: NOW.getTime(), secret: SECRET, log: () => {}, ...extra });
  const session = "tabsession0123456789";
  const ok = await send({ name: "homepage_view", id: "click0123456789abc", session, source: "social" });
  assert.deepEqual(ok, { status: 200, body: { ok: true, recorded: true } });
  // The same id again (a retried send): counted once.
  assert.deepEqual((await send({ name: "homepage_view", id: "click0123456789abc", session, source: "social" })).body, { ok: true, recorded: false });
  assert.equal((await send({ name: "battle_completed", id: "x0123456789abcdef", session, stage: "official" })).body.error, "bad_name", "the server counts votes itself");
  assert.equal((await send({ name: "portfolio_claimed", id: "x0123456789abcdef", session, stage: "file" })).body.error, "bad_name");
  assert.equal((await send({ name: "homepage_view", id: "x0123456789abcdef", session, url: "https://jane.dev" })).body.error, "bad_field", "no field it doesn't know");
  assert.equal((await send({ name: "homepage_view", id: "x0123456789abcdef", session, page: "/p/jane" })).body.error, "bad_field");
  assert.equal((await send({ name: "homepage_view", id: "jane@example.com", session })).body.error, "bad_id");
  assert.equal((await send({ name: "homepage_view", id: "x0123456789abcdef", session: "short" })).body.error, "bad_session");
  assert.equal((await send({ name: "homepage_view", id: "x0123456789abcdef", session: "https://jane.dev/x" })).body.error, "bad_session");
  assert.equal((await send({ name: "entry_selected", id: "x0123456789abcdef", session, stage: "https://jane.dev" })).body.error, "bad_stage");
  assert.equal((await send({ name: "entry_selected", id: "x0123456789abcdef", session, stage: "jane@example.com" })).body.error, "bad_stage");
  assert.equal((await send({ name: "fix_prompt_copied", id: "x0123456789abcdef", session })).body.error, "bad_site", "a prompt is for one portfolio");
  assert.equal((await send({ name: "homepage_view", id: "x0123456789abcdef", session, site: "https://jane.dev" })).body.error, "bad_site");
  assert.equal((await send([1, 2])).body.error, "bad_request");
  assert.equal((await send(null)).body.error, "bad_request");
  const copied = await send({ name: "fix_prompt_copied", id: "copy0123456789abcd", session, site: "https://jane.dev/" });
  assert.equal(copied.status, 200);
  const stored = await rows(db, "name = 'fix_prompt_copied'");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].site, keyedHash("site", "jane.dev", SECRET));
  assert.equal(JSON.stringify(await rows(db)).includes("jane"), false);
  // A bot's beacon is kept, flagged.
  await send({ name: "homepage_view", id: "bot0123456789abcdef", session: "botsession0123456789" }, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1)" });
  assert.equal((await rows(db, "traffic = 'bot'")).length, 1);
  // Past the tab's limit: refused before anything is written.
  const busy = "busysession012345678";
  let last;
  for (let i = 0; i < 121; i++) last = await send({ name: "homepage_view", id: `busy${String(i).padStart(14, "0")}`, session: busy });
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers["retry-after"]) > 0);
  assert.equal((await rows(db, "session = ?", [keyedHash("session", busy, SECRET)])).length, 120);
});

test("sourceOf: how a tab arrived, as a code", () => {
  const host = "portfoliorank.dev";
  assert.equal(sourceOf("", { host }), "direct");
  assert.equal(sourceOf("https://www.google.com/", { host }), "search");
  assert.equal(sourceOf("https://duckduckgo.com/", { host }), "search");
  assert.equal(sourceOf("https://t.co/abc", { host }), "social");
  assert.equal(sourceOf("https://www.linkedin.com/feed/", { host }), "social");
  assert.equal(sourceOf("https://news.ycombinator.com/item?id=1", { host }), "social");
  assert.equal(sourceOf("https://portfoliorank.dev/top", { host }), "internal");
  assert.equal(sourceOf("https://jane.dev/", { host }), "referral");
  assert.equal(sourceOf("https://mail.google.com/", { host }), "email");
  assert.equal(sourceOf("https://jane.dev/", { host, medium: "email" }), "email");
  assert.equal(sourceOf("not a url", { host }), "unknown");
});

test("signup_completed: an account's first sign-in only, once", async () => {
  const db = await fresh();
  assert.equal(await hasHistory(db, "gh:1"), false);
  assert.deepEqual(await recordSignup(db, { raterId: "gh:1", provider: "github", ctx: { ua: CHROME }, secret: SECRET }), { recorded: true });
  // Signing in again: the same account's event, already counted.
  assert.deepEqual(await recordSignup(db, { raterId: "gh:1", provider: "github", ctx: { ua: CHROME }, secret: SECRET }), { recorded: false });
  // An account that voted before the events existed signed up before: nothing.
  await db.execute({ sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES ('a', 'b', 'a|b', 'human', 'gh:2')", args: [] });
  assert.equal(await hasHistory(db, "gh:2"), true);
  assert.deepEqual(await recordSignup(db, { raterId: "gh:2", provider: "github", secret: SECRET }), { recorded: false });
  await recordSignup(db, { raterId: "em:abc", provider: "email", secret: SECRET });
  const got = await rows(db, "name = 'signup_completed'");
  assert.deepEqual(got.map((r) => r.stage).sort(), ["email", "github"]);
});

test("portfolio_claimed: recorded when a claim becomes verified, once, as the claimant's", async () => {
  const db = await fresh();
  process.env.AUTH_SECRET = SECRET;
  try {
    const claim = await openClaim(db, { url: "https://jane.dev", owner: "gh:5", login: "jane", token: "tok123", now: NOW });
    await setClaimStatus(db, { claim, status: "review", method: "file", note: "held", actor: "gh:5", now: NOW });
    assert.equal((await rows(db, "name = 'portfolio_claimed'")).length, 0, "a held claim isn't claimed yet");
    const ctx = { ua: IPHONE, mobileHint: "?1", session: "tabsession0123456789", source: "search" };
    await setClaimStatus(db, { claim, status: "verified", method: "file", note: null, actor: "admin:owner", now: NOW });
    await setClaimStatus(db, { claim, status: "verified", method: "meta", note: null, actor: "gh:5", now: NOW, event: ctx });
    const got = await rows(db, "name = 'portfolio_claimed'");
    assert.equal(got.length, 1, "proving it again counts nothing");
    assert.equal(got[0].actor, keyedHash("actor", "gh:5", SECRET));
    assert.equal(got[0].site, keyedHash("site", "jane.dev", SECRET));
    assert.equal(got[0].stage, "file");
    assert.equal(got[0].traffic, "human");
    assert.equal(got[0].device, "unknown", "confirmed by the owner: no request of the claimant's");
  } finally {
    delete process.env.AUTH_SECRET;
  }
});

test("retention: events older than a year are deleted by the nightly pass", async () => {
  const db = await fresh();
  const old = new Date(NOW.getTime() - 366 * 86400000);
  const recent = new Date(NOW.getTime() - 364 * 86400000);
  await recordEvent(db, { name: "homepage_view", key: ["old"], at: old, ua: CHROME }, quiet);
  await recordEvent(db, { name: "homepage_view", key: ["recent"], at: recent, ua: CHROME }, quiet);
  assert.equal(await pruneEvents(db, { now: NOW }), 1);
  assert.equal((await rows(db)).length, 1);
  await recordEvent(db, { name: "homepage_view", key: ["old2"], at: old, ua: CHROME }, quiet);
  assert.equal((await pruneLogs(db, { now: NOW })).events, 1);
});

test("the owner's report: every rate with numerator, denominator and sample size, mature cohorts only", async () => {
  const db = await fresh();
  const day = (n) => new Date(NOW.getTime() - n * 86400000);
  const ev = (e) => recordEvent(db, { ua: CHROME, ...e }, quiet);
  // Three tabs see the home page; two follow a way in; one of them votes.
  for (const [s, src] of [["tabaaaaaaaaaaaaaaaa1", "search"], ["tabaaaaaaaaaaaaaaaa2", "social"], ["tabaaaaaaaaaaaaaaaa3", "search"]]) {
    await ev({ name: "homepage_view", key: [s], at: day(3), session: s, source: src });
  }
  await ev({ name: "entry_selected", key: ["e1"], at: day(3), session: "tabaaaaaaaaaaaaaaaa1", stage: "faceoff" });
  await ev({ name: "entry_selected", key: ["e2"], at: day(3), session: "tabaaaaaaaaaaaaaaaa2", stage: "leaderboard" });
  await ev({ name: "battle_completed", key: ["vote", 1], at: day(3), session: "tabaaaaaaaaaaaaaaaa1", actor: "anon:1", stage: "practice", durationMs: 3000 });
  // /add: two started, one finished, one failed.
  await ev({ name: "grade_started", key: ["a"], at: day(2), stage: "add" });
  await ev({ name: "grade_completed", key: ["a"], at: day(2), stage: "add" });
  await ev({ name: "grade_started", key: ["b"], at: day(2), stage: "add" });
  await ev({ name: "grade_failed", key: ["b"], at: day(2), stage: "add", reason: "parked" });
  // Two claims old enough, one too new; one old claim's owner copies the prompt, re-checks and fixes a check.
  await ev({ name: "portfolio_claimed", key: ["c1"], at: day(20), site: "https://one.dev", stage: "file" });
  await ev({ name: "portfolio_claimed", key: ["c2"], at: day(10), site: "https://two.dev", stage: "meta" });
  await ev({ name: "portfolio_claimed", key: ["c3"], at: day(2), site: "https://three.dev", stage: "meta" });
  await ev({ name: "fix_prompt_copied", key: ["p1"], at: day(19), site: "https://one.dev" });
  await ev({ name: "portfolio_rechecked", key: ["r1"], at: day(18), site: "https://one.dev" });
  await ev({ name: "fix_verified", key: ["f1"], at: day(18), site: "https://one.dev", reason: "resume" });
  await ev({ name: "portfolio_rechecked", key: ["r3"], at: day(1), site: "https://three.dev" });

  const r = await eventsReport(db, { now: NOW, days: 30 });
  assert.deepEqual(r.arrival.entryRate, { num: 2, den: 3, n: 3, value: 2 / 3, few: true });
  assert.deepEqual(r.arrival.outcomeRate, { num: 1, den: 3, n: 3, value: 1 / 3, few: true });
  assert.deepEqual(
    r.arrival.bySource.map((s) => [s.source, s.num, s.den]),
    [
      ["search", 1, 2],
      ["social", 0, 1],
    ]
  );
  assert.deepEqual([r.site.gradeCompleted.num, r.site.gradeCompleted.den], [1, 2]);
  assert.deepEqual(r.site.failReasons, [{ reason: "parked", n: 1 }]);
  assert.equal(r.site.claimedCohort.sites, 2, "the claim two days old is too new to judge");
  assert.deepEqual([r.site.promptCopied.num, r.site.promptCopied.den], [1, 2]);
  assert.deepEqual([r.site.rechecked.num, r.site.rechecked.den], [1, 2]);
  assert.deepEqual([r.site.fixVerified.num, r.site.fixVerified.den], [1, 2], "of the two sites re-checked in the window");
  assert.deepEqual(r.site.fixes, [{ check: "resume", n: 1 }]);
  assert.equal(r.votes.medianDecisionMs, 3000);
  const text = formatReport(r);
  assert.match(text, /followed a way in \(entry_selected\)\s+66\.7%\s+2 \/ 3\s+n=3 {2}\(too few to read\)/);
  assert.match(text, /People only/);
  assert.match(text, /reason_submitted: not built/);
});

test("every event the PRD lists for the journeys that exist is in the catalogue", () => {
  const prd = ["homepage_view", "entry_selected", "signup_completed", "grade_started", "grade_completed", "grade_failed", "portfolio_claimed", "fix_prompt_copied", "portfolio_rechecked", "fix_verified", "report_shared", "battle_completed"];
  assert.deepEqual(Object.keys(EVENTS).sort(), prd.sort());
});
