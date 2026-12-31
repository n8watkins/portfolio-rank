// The owner hears about people (pipeline/owner-news.mjs, worker/owner-news.ts):
// one email a day, only when something happened, and one at once when somebody
// claims a site. Everything goes through the real email gate with the test
// outbox as its transport, and what people did is written by the same code the
// site's own routes use. Nothing is sent.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { recordEvent } from "../lib/events/core.mjs";
import { addPending, drop } from "../lib/discovery/sites.mjs";
import { getClaim, openClaim, ownerAction, removalConditions, isRemovalAlert, setClaimStatus } from "../lib/games/claims.mjs";
import { saveReport, markHandled } from "../lib/problem-reports/store.mjs";
import { rateLimit } from "../lib/polls/store.mjs";
import { reconcileAlerts } from "../pipeline/alerts.mjs";
import { ownerNewsTick } from "../worker/owner-news.ts";

const SECRET = "test-secret";
const OWNER = "owner@example.com";
const ADMIN = "gh:990000000";
const SITE = "https://portfoliorank.test";
const env = { SITE_ENV: "test", EMAIL_TRANSPORT: "outbox", EMAIL_FROM: "alerts@example.com", OWNER_EMAIL: OWNER, AUTH_SECRET: SECRET, ADMIN_GITHUB_ID: "990000000", SITE_URL: SITE };
/** The provider is down: every send throws. */
const broken = { ...env, EMAIL_TRANSPORT: undefined, SEND_EMAIL: { send: async () => Promise.reject(new Error("provider down")) } };
const HOUR = 3600000;
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";
const BOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const OURS = "portfolio-rank smoke";

// The routes read these from the Worker's environment.
const saved = {};
before(() => {
  for (const [k, v] of Object.entries({ AUTH_SECRET: SECRET, ADMIN_GITHUB_ID: "990000000" })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function freshDb() {
  const db = createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "owner-news-")), "db.sqlite")}` });
  await migrate(db);
  return db;
}
const outbox = async (db) => (await db.execute("SELECT kind, to_addr, subject, text FROM email_outbox ORDER BY id")).rows;
const tick = (db, at, e = env) => ownerNewsTick(e, Date.parse(at), { db });
/** Every hourly run from `from`, `hours` of them, as the cron starts them (:15). */
async function hours(db, from, n, e = env) {
  for (let h = 0; h < n; h++) await tick(db, new Date(Date.parse(from) + h * HOUR).toISOString(), e);
}

// Pacific time is UTC-8 here: Dec 29 runs from 08:00Z that day to 08:00Z on the 30th.
/** 09:15 on the 29th: the task has run before, and is done with the days until then. */
const START = "2026-12-29T17:15:00Z";
const NOON_29 = "2026-12-29T20:00:00Z";
const MORNING_30 = "2026-12-30T16:15:00Z"; // 08:15 on the 30th

const sqlTime = (at) => new Date(at).toISOString().replace("T", " ").slice(0, 19);
let pair = 0;
/** A face-off vote, as app/api/rank/route.ts writes one: the row, then the event keyed by it. */
async function vote(db, { who, at = NOON_29, ua = CHROME }) {
  const human = !who.startsWith("anon:");
  const n = ++pair;
  const r = await db.execute({
    sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, delta, starred, served, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?)",
    args: [`https://w${n}.dev`, `https://l${n}.dev`, `pair-${n}`, human ? "human" : "anon", who, sqlTime(at)],
  });
  const id = Number(r.lastInsertRowid);
  await recordEvent(db, { name: "battle_completed", key: ["vote", id], at: new Date(at), actor: who, stage: human ? "official" : "practice", ua, internal: who === ADMIN }, { secret: SECRET });
  return id;
}
/** A site added through /add, as app/api/add/route.ts records it. */
async function add(db, { url, who = "anon:visitor", at = NOON_29, ua = CHROME }) {
  await addPending(db, { url, source: "tools", now: new Date(at) });
  await recordEvent(db, { name: "grade_completed", key: ["add", `${url} ${at}`], at: new Date(at), actor: who, site: url, stage: "add", ua, internal: who === ADMIN }, { secret: SECRET });
}
/** Presses "Claim it" and, with `status`, proves it (or asks for a review), as app/api/owner/claims and /verify do. */
async function claim(db, { url, login, owner, at = NOON_29, status = "verified", method = "meta" }) {
  const c = await openClaim(db, { url, owner, login, token: "t", now: new Date(at) });
  if (!status) return c;
  return setClaimStatus(db, { claim: c, status, method, actor: owner, now: new Date(at), event: { ua: CHROME } });
}
const reporter = (voter) => createHmac("sha256", SECRET).update(`grader-report-visitor\n${voter}`).digest("base64url").slice(0, 22);
const address = (email) => createHmac("sha256", SECRET).update(`newsletter-addr\n${email}`).digest("base64url").slice(0, 22);
/** Somebody types their address in the newsletter box: the only trace this site keeps of it. */
const signUp = (db, email, at = NOON_29) => rateLimit(db, `nl:ad:${address(email)}`, { limit: 3, windowMs: 24 * HOUR, now: Date.parse(at) });

test("a vote, an added site and a claim each reach the owner exactly once", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await add(db, { url: "https://ada-example.dev/" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await hours(db, "2026-12-29T20:15:00Z", 72);

  const mail = await outbox(db);
  assert.equal(mail.length, 2, mail.map((m) => m.subject).join(" | "));
  for (const m of mail) assert.deepEqual([m.kind, m.to_addr], ["owner-alert", OWNER]);

  const [claimed, daily] = mail;
  assert.equal(claimed.subject, "@grace-example claimed grace-example.dev on PortfolioRank");
  assert.match(claimed.text, /https:\/\/github\.com\/grace-example\b/);
  assert.ok(claimed.text.includes(`${SITE}/p/${encodeURIComponent("https://grace-example.dev/")}`));

  assert.equal(daily.subject, "PortfolioRank on Tue, Dec 29: 1 portfolio added, 1 vote, 1 claim");
  assert.ok(daily.text.includes("https://ada-example.dev/"));
  assert.ok(daily.text.includes(`${SITE}/p/${encodeURIComponent("https://ada-example.dev/")}`));
  assert.ok(daily.text.includes(`${SITE}/admin/review`));
  assert.match(daily.text, /^1 vote by 1 person/m);
  // The claim is counted, and its details are not told again.
  assert.match(daily.text, /^1 claim \(you already had an email about it\)/m);
  assert.ok(!/grace-example/.test(daily.text));
});

test("the claim email goes out at the next hourly run, the daily one the next morning", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await tick(db, "2026-12-29T20:15:00Z");
  assert.equal((await outbox(db)).length, 1);
  await hours(db, "2026-12-29T21:15:00Z", 19); // to 07:15 on the 30th
  assert.equal((await outbox(db)).length, 1);
  await tick(db, MORNING_30);
  assert.equal((await outbox(db)).length, 2);
});

test("quiet days send nothing", async () => {
  const db = await freshDb();
  await hours(db, START, 24 * 5);
  assert.equal((await outbox(db)).length, 0);
});

test("the owner's own actions send nothing", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: ADMIN });
  await add(db, { url: "https://mine.dev/", who: ADMIN });
  await claim(db, { url: "https://mine.dev/", login: "owner", owner: ADMIN });
  await claim(db, { url: "https://mine-too.dev/", login: "owner", owner: ADMIN, status: null });
  await claim(db, { url: "https://mine-three.dev/", login: "owner", owner: ADMIN, status: "review", method: "manual" });
  assert.equal((await ownerAction(db, { url: "https://mine.dev/", owner: ADMIN, action: "remove", now: new Date(NOON_29) })).ok, true);
  await saveReport(db, { url: "https://some.dev/", reason: "gone", reporter: reporter(ADMIN), now: new Date(NOON_29) });
  await signUp(db, OWNER);
  await hours(db, "2026-12-29T20:15:00Z", 48);
  assert.deepEqual((await outbox(db)).map((m) => m.subject), []);
});

test("bots and the site's own checks send nothing", async () => {
  const db = await freshDb();
  await tick(db, START);
  for (const [i, ua] of [BOT, OURS, "curl/8.5.0"].entries()) {
    await vote(db, { who: `anon:b${i}`, ua });
    await add(db, { url: `https://bot${i}.dev/`, ua });
  }
  await hours(db, "2026-12-29T20:15:00Z", 48);
  assert.equal((await outbox(db)).length, 0);
});

test("votes: practice votes the owner folded into his account, and undone ones, do not count; a person who signs in counts once", async () => {
  const db = await freshDb();
  await tick(db, START);
  // The owner voted signed out, then signed in (app/api/claim/route.ts gives the row to the account).
  const his = await vote(db, { who: "anon:owner" });
  await db.execute({ sql: "UPDATE votes SET rater_type = 'human', rater_id = ?, claimed = 1, created_at = ? WHERE id = ?", args: [ADMIN, sqlTime("2026-12-29T21:00:00Z"), his] });
  // An undone vote is deleted (app/api/rank/undo).
  const undone = await vote(db, { who: "gh:13" });
  await db.execute({ sql: "DELETE FROM votes WHERE id = ?", args: [undone] });
  await tick(db, MORNING_30);
  assert.equal((await outbox(db)).length, 0);

  const at = "2026-12-30T20:00:00Z";
  const before = await vote(db, { who: "anon:guest", at });
  await vote(db, { who: "gh:14", at });
  await vote(db, { who: "anon:other", at });
  await db.execute({ sql: "UPDATE votes SET rater_type = 'human', rater_id = 'gh:14', claimed = 1, created_at = ? WHERE id = ?", args: [sqlTime("2026-12-30T21:00:00Z"), before] });
  await tick(db, "2026-12-31T16:15:00Z");
  const [m] = await outbox(db);
  assert.match(m.text, /^3 votes by 2 people\b/m);
  assert.match(m.text, /2 signed in/);
  assert.match(m.text, /1 signed out/);
});

test("a failed send is tried again and nothing is lost, for as long as it lasts", async () => {
  const db = await freshDb();
  // The gate counts its day's caps by the real clock, so these two days are one to it.
  const caps = { EMAIL_CAPS: JSON.stringify({ kinds: { "owner-alert": 200 }, perRecipientByKind: { "owner-alert": 200 } }) };
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  // Down from the 29th at noon to the morning of the 31st.
  await hours(db, "2026-12-29T20:15:00Z", 44, { ...broken, ...caps });
  assert.equal((await outbox(db)).length, 0);
  await vote(db, { who: "gh:15", at: "2026-12-30T20:00:00Z" });
  await hours(db, "2026-12-31T16:15:00Z", 30, { ...env, ...caps });
  // Both days in one email, and the claim's own.
  assert.deepEqual((await outbox(db)).map((m) => m.subject).sort(), [
    "@grace-example claimed grace-example.dev on PortfolioRank",
    "PortfolioRank from Tue, Dec 29 to Wed, Dec 30: 2 votes, 1 claim",
  ]);
});

test("a provider that is down all day leaves room under the day's cap for the night's alerts", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await hours(db, "2026-12-30T08:15:00Z", 24, broken); // the whole of the 30th
  const tries = Number((await db.execute("SELECT COUNT(*) AS n FROM email_sends WHERE status = 'failed'")).rows[0].n);
  assert.ok(tries >= 8, `it keeps trying (${tries})`);
  assert.ok(tries <= 15, `${tries} of the day's 20 owner alerts used`);
});

test("while email is not set up nothing is marked as told", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await hours(db, "2026-12-29T20:15:00Z", 24, { ...env, OWNER_EMAIL: undefined });
  assert.equal((await outbox(db)).length, 0);
  await tick(db, "2026-12-30T20:15:00Z");
  assert.equal((await outbox(db)).length, 2);
});

test("a second run, at the same moment or later the same day, sends nothing more", async () => {
  const db = await freshDb();
  await tick(db, START);
  await vote(db, { who: "gh:11" });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await tick(db, MORNING_30);
  assert.equal((await outbox(db)).length, 2);
  await tick(db, MORNING_30);
  await hours(db, MORNING_30, 15);
  assert.equal((await outbox(db)).length, 2);
});

test("two runs that overlap send one email each, not two", async () => {
  for (const happened of [
    (db) => vote(db, { who: "gh:11" }),
    (db) => claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" }),
  ]) {
    const db = await freshDb();
    await tick(db, START);
    await happened(db);
    // A provider that takes its time: a second run starts and ends while the first is still sending.
    const sent = [];
    const slow = {
      ...env,
      EMAIL_TRANSPORT: undefined,
      SEND_EMAIL: {
        send: async (m) => {
          sent.push(m.subject);
          if (sent.length === 1) await tick(db, MORNING_30, slow);
        },
      },
    };
    await tick(db, MORNING_30, slow);
    assert.equal(sent.length, 1, sent.join(" | "));
  }
});

test("a claim is told once, however often it is proven again or reviewed", async () => {
  const db = await freshDb();
  await tick(db, START);
  const url = "https://grace-example.dev/";
  await claim(db, { url, login: "grace-example", owner: "gh:12", status: "review", method: "manual" });
  await tick(db, "2026-12-29T20:15:00Z");
  const [asked] = await outbox(db);
  assert.equal(asked.subject, "@grace-example claimed grace-example.dev on PortfolioRank: it waits for you");
  const held = await getClaim(db, { url, owner: "gh:12" });
  assert.ok(asked.text.includes(`${SITE}/api/admin/claims`));
  assert.ok(asked.text.includes(`"id": ${held.id}`));

  // The owner says yes; later the person also proves it with the meta tag.
  const yes = await setClaimStatus(db, { claim: held, status: "verified", method: "manual", actor: "admin:owner", now: new Date("2026-12-29T22:00:00Z") });
  await tick(db, "2026-12-29T22:15:00Z");
  await setClaimStatus(db, { claim: yes, status: "verified", method: "meta", actor: "gh:12", now: new Date("2026-12-29T23:00:00Z") });
  await hours(db, "2026-12-29T23:15:00Z", 48);
  assert.equal((await outbox(db)).length, 1);
});

test("a day with nothing but claims sends no daily email", async () => {
  const db = await freshDb();
  await tick(db, START);
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
  await claim(db, { url: "https://alan-example.dev/", login: "alan-example", owner: "gh:16", method: "file" });
  await hours(db, "2026-12-29T20:15:00Z", 48);
  const mail = await outbox(db);
  assert.deepEqual(mail.map((m) => m.subject), ["2 people claimed their sites on PortfolioRank"]);
  assert.match(mail[0].text, /@grace-example/);
  assert.match(mail[0].text, /@alan-example/);
});

test("a claim that was started and not proven is in the daily email, not one of its own", async () => {
  const db = await freshDb();
  await tick(db, START);
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12", status: null });
  await tick(db, "2026-12-29T20:15:00Z");
  assert.equal((await outbox(db)).length, 0);
  await tick(db, MORNING_30);
  const [m] = await outbox(db);
  assert.equal(m.subject, "PortfolioRank on Tue, Dec 29: 1 claim started");
  assert.match(m.text, /@grace-example/);
  // Proven the day after: that is the news, at once.
  const c = await getClaim(db, { url: "https://grace-example.dev/", owner: "gh:12" });
  await setClaimStatus(db, { claim: c, status: "verified", method: "file", actor: "gh:12", now: new Date("2026-12-30T20:00:00Z") });
  await hours(db, "2026-12-30T20:15:00Z", 30);
  assert.deepEqual((await outbox(db)).slice(1).map((x) => x.subject), ["@grace-example claimed grace-example.dev on PortfolioRank"]);
});

test("the first run starts from yesterday: older votes and claims are not told", async () => {
  const db = await freshDb();
  const old = "2026-12-20T20:00:00Z";
  await vote(db, { who: "gh:11", at: old });
  await add(db, { url: "https://old.dev/", at: old });
  await claim(db, { url: "https://old.dev/", login: "old-example", owner: "gh:12", at: old });
  await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:13" });
  await hours(db, MORNING_30, 24);
  const mail = await outbox(db);
  assert.deepEqual(mail.map((m) => m.subject), ["@grace-example claimed grace-example.dev on PortfolioRank"]);
});

test("newsletter sign-ups and problem reports are in the daily email, without anyone's address or note", async () => {
  const db = await freshDb();
  await tick(db, START);
  await signUp(db, "reader@example.org");
  await signUp(db, "reader@example.org", "2026-12-29T20:05:00Z"); // pressed twice
  await saveReport(db, { url: "https://some.dev/", reason: "gone", note: "please visit http://spam.example", reporter: reporter("anon:x"), now: new Date(NOON_29) });
  await saveReport(db, { url: "https://some.dev/", reason: "screenshot", reporter: reporter("anon:y"), now: new Date(NOON_29) });
  // One the owner has dealt with already is no news.
  const seen = await saveReport(db, { url: "https://other.dev/", reason: "gone", reporter: reporter("anon:z"), now: new Date(NOON_29) });
  assert.equal((await markHandled(db, { items: [{ id: seen.id, updatedAt: new Date(NOON_29).toISOString() }], actor: "admin:owner" })).changed, 1);
  await tick(db, MORNING_30);
  const [m] = await outbox(db);
  assert.equal(m.subject, "PortfolioRank on Tue, Dec 29: 1 newsletter sign-up, 2 problem reports");
  assert.ok(m.text.includes("The site is gone or has changed"));
  assert.ok(m.text.includes("https://some.dev/"));
  assert.ok(!m.text.includes("spam.example"));
  assert.ok(!m.text.includes("other.dev"));
  assert.ok(m.text.includes(`${SITE}/admin/review`));
});

test("a removal request the owner already had an alert about is counted, and is no news by itself", async () => {
  const db = await freshDb();
  await tick(db, "2026-12-28T17:15:00Z");
  const url = "https://grace-example.dev/";
  await claim(db, { url, login: "grace-example", owner: "gh:12", at: "2026-12-28T20:00:00Z" });
  await tick(db, "2026-12-28T20:15:00Z");
  assert.equal((await ownerAction(db, { url, owner: "gh:12", action: "remove", now: new Date(NOON_29) })).ok, true);
  // The hourly removal alert (worker/owner-removals.ts), a task of its own.
  await reconcileAlerts(db, { conditions: await removalConditions(db, { now: new Date("2026-12-29T20:15:00Z") }), scope: isRemovalAlert, now: new Date("2026-12-29T20:15:00Z"), email: { send: async () => {} }, to: OWNER });
  await hours(db, "2026-12-29T20:15:00Z", 24);
  assert.equal((await outbox(db)).length, 1); // the claim of the 28th

  // One asked for and cancelled between two hourly runs had no alert: it is news.
  const at = "2026-12-30T21:20:00Z";
  await ownerAction(db, { url, owner: "gh:12", action: "cancel_remove", now: new Date("2026-12-30T21:16:00Z") });
  const other = "https://alan-example.dev/";
  await claim(db, { url: other, login: "alan-example", owner: "gh:16", at: "2026-12-28T20:00:00Z" });
  await ownerAction(db, { url: other, owner: "gh:16", action: "remove", now: new Date(at) });
  await ownerAction(db, { url: other, owner: "gh:16", action: "cancel_remove", now: new Date("2026-12-30T21:30:00Z") });
  await tick(db, "2026-12-31T16:15:00Z");
  const last = (await outbox(db)).at(-1);
  assert.equal(last.subject, "PortfolioRank on Wed, Dec 30: 1 removal request");
  assert.ok(last.text.includes(other));
});

test("an added site our checks set aside says so, and an /add that left no site is still told", async () => {
  const db = await freshDb();
  await tick(db, START);
  await add(db, { url: "https://twice.dev/" });
  await drop(db, { url: "https://twice.dev/", reason: "duplicate", now: new Date("2026-12-30T05:00:00Z") });
  // The checks ran, and the address was not taken (it was on its way already, say).
  await recordEvent(db, { name: "grade_completed", key: ["add", "x"], at: new Date(NOON_29), actor: "anon:q", site: "https://gone.dev/", stage: "add", ua: CHROME }, { secret: SECRET });
  await tick(db, MORNING_30);
  const [m] = await outbox(db);
  assert.equal(m.subject, "PortfolioRank on Tue, Dec 29: 1 portfolio added");
  assert.match(m.text, /https:\/\/twice\.dev\/ \(already set aside by our checks: duplicate\)/);
  assert.match(m.text, /1 more site went through the \/add page/);
});

test("long lists are cut, and the counts stay whole", async () => {
  const db = await freshDb();
  await tick(db, START);
  for (let i = 0; i < 30; i++) await add(db, { url: `https://many${i}.dev/`, at: new Date(Date.parse(NOON_29) + i * 1000).toISOString() });
  await tick(db, MORNING_30);
  const [m] = await outbox(db);
  assert.match(m.subject, /30 portfolios added/);
  assert.equal([...m.text.matchAll(/^- https:\/\/many/gm)].length, 20);
  assert.match(m.text, /and 10 more/);
});

test("the change to summer time neither skips nor repeats an hour", async () => {
  const db = await freshDb();
  await tick(db, "2027-03-12T17:15:00Z");
  // 23:30 on Saturday the 13th (UTC-8), and 23:30 on Sunday the 14th, a day of 23 hours (UTC-7).
  await vote(db, { who: "gh:11", at: "2027-03-14T07:30:00Z" });
  await vote(db, { who: "gh:12", at: "2027-03-15T06:30:00Z" });
  await hours(db, "2027-03-14T07:15:00Z", 60);
  assert.deepEqual((await outbox(db)).map((m) => m.subject), ["PortfolioRank on Sat, Mar 13: 1 vote", "PortfolioRank on Sun, Mar 14: 1 vote"]);
});

test("no log line says who or where", async () => {
  const db = await freshDb();
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await tick(db, START);
    await add(db, { url: "https://ada-example.dev/" });
    await claim(db, { url: "https://grace-example.dev/", login: "grace-example", owner: "gh:12" });
    await tick(db, "2026-12-29T20:15:00Z", broken);
    await tick(db, MORNING_30);
  } finally {
    console.log = log;
  }
  const said = lines.filter((l) => l.includes("owner-news"));
  assert.ok(said.length >= 2, "the failure and the sends are logged");
  for (const l of lines) for (const secret of [OWNER, "grace-example", "ada-example", "gh:12"]) assert.ok(!l.includes(secret), l);
});

test("the two keyed hashes the site keeps of a visitor are the ones looked for here", () => {
  // The routes' own helpers need Next's request; their formulas are repeated in
  // pipeline/owner-news.mjs, so this fails when one of them changes.
  const src = (f) => fs.readFileSync(path.join(import.meta.dirname, "..", f), "utf8");
  assert.ok(src("lib/grader/server.ts").includes('createHmac("sha256", secret()).update(`grader-${scope}\\n${value}`).digest("base64url").slice(0, 22)'));
  assert.ok(src("app/api/problem-reports/route.ts").includes('visitor: keyed("report-visitor", voter.voter)'));
  assert.ok(src("lib/newsletter/server.ts").includes('createHmac("sha256", nlSecret()).update(`${kind}\\n${value}`).digest("base64url").slice(0, 22)'));
  assert.ok(src("app/api/newsletter/subscribe/route.ts").includes('const who = keyed("newsletter-addr", email);'));
  assert.ok(src("app/api/newsletter/subscribe/route.ts").includes("`nl:ad:${who}`"));
});
