// The parts of lib/grader the rest of the site still uses, now that the old
// visitor grader is retired (owner, 2026-12-13: /add is the one way to get a
// report): address checks (lib/grader/url.mjs), networks (lib/grader/caps.mjs),
// the shared email gate (lib/email/gate.mjs), the report helpers
// (lib/grader/report.mjs) and Turnstile, on a throwaway database. No request
// leaves the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { normalizeGradeUrl, siteKeyOf } from "../lib/grader/url.mjs";
import { isPublicIp } from "../lib/net-guard.mjs";
import { networkOf } from "../lib/grader/caps.mjs";
import { DEFAULT_EMAIL_CAPS, addressHash, capReason, createEmailGate, emailCapConditions, emailCaps, emailTransport, isEmailCapAlert, validEmail } from "../lib/email/gate.mjs";
import { buildReport, compareWithPool, gradedPool, strengthsAndFixes } from "../lib/grader/report.mjs";
import { PRIMARY_MODEL } from "../pipeline/gemini.mjs";
// The report helpers still read the frozen v2 record (pipeline/rubric-v2.mjs).
import { V2_AI_CRITERIA as AI_CRITERIA, gradeRecordV2 as gradeRecord, parseRubricResponseV2 as parseRubricResponse } from "../pipeline/rubric-v2.mjs";

const SECRET = "test-secret-not-real";
const T0 = Date.parse("2026-11-10T20:00:00Z"); // noon Pacific

async function tempDb({ busyTimeoutMs = 5000 } = {}) {
  // A busy timeout like lib/db.ts: concurrent writers wait for the lock instead of failing.
  const db = createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "grader-")), "db.sqlite")}`, timeout: busyTimeoutMs });
  await migrate(db);
  return db;
}

const answer = (over = {}) => ({ is_portfolio: true, tier: "B", ...Object.fromEntries(AI_CRITERIA.map((c) => [c.id, { score: 3, note: `${c.id} note` }])), roles: ["frontend developer"], ...over });
const grade = (over = {}, facts = { resume: false, github: true, contact: true, own_domain: true, template: null, footer_year: 2026, project_links: { checked: 3, ok: 3, broken: 0, blocked: 0 } }) =>
  gradeRecord({ parsed: parseRubricResponse(answer(over)), model: PRIMARY_MODEL, facts, source: "r2", now: new Date(T0) });

function outbox() {
  const sent = [];
  return { sent, transport: { name: "test", send: async (m) => void sent.push(m) } };
}


// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

test("addresses: http(s) on the standard ports only, public names only, query and fragment dropped", () => {
  const ok = normalizeGradeUrl("Jane.Dev/Work/?utm=x#top");
  assert.equal(ok.ok, true);
  assert.equal(ok.url, "https://jane.dev/Work");
  assert.equal(ok.siteKey, "jane.dev/work");
  assert.equal(normalizeGradeUrl("http://www.jane.dev:80/").url, "http://www.jane.dev/");
  assert.equal(normalizeGradeUrl("https://jane.dev:443").ok, true);
  assert.equal(siteKeyOf("http://www.jane.dev/"), siteKeyOf("https://jane.dev"));
  for (const [input, error] of [
    ["", "url_required"],
    ["ftp://jane.dev", "bad_scheme"],
    ["javascript:alert(1)", "bad_scheme"],
    ["file:///etc/passwd", "bad_scheme"],
    ["https://jane.dev:8080/", "bad_port"],
    ["https://user:pw@jane.dev/", "bad_url"],
    ["https://127.0.0.1/", "ip_address"],
    ["https://2130706433/", "ip_address"],
    ["https://[::1]/", "ip_address"],
    ["https://169.254.169.254/latest/meta-data/", "ip_address"],
    ["https://localhost/", "bad_host"],
    ["https://printer.local/", "private_address"],
    ["https://metadata.google.internal/", "private_address"],
    ["https://jane dev/", "bad_url"],
    [`https://jane.dev/${"a".repeat(600)}`, "url_too_long"],
  ]) {
    const r = normalizeGradeUrl(input);
    assert.equal(r.ok, false, input);
    assert.equal(r.error, error, input);
    assert.ok(r.message, input);
  }
});

test("networks: an IPv4 address is its own network, IPv6 is grouped by /64; private IPs are not public", () => {
  assert.equal(networkOf("203.0.113.9"), "203.0.113.9");
  assert.equal(networkOf("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(networkOf("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(networkOf("2001:db8:1:2:bbbb:cccc:dddd:eeee"), "2001:db8:1:2::/64");
  assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(networkOf(""), "");
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "100.64.0.1"]) assert.equal(isPublicIp(ip), false, ip);
  for (const ip of ["93.184.216.34", "2606:4700::6810:84e5", "::ffff:8.8.8.8"]) assert.equal(isPublicIp(ip), true, ip);
});

// ---------------------------------------------------------------------------
// The email gate
// ---------------------------------------------------------------------------

test("email gate: hard daily, per-kind and per-recipient caps; refused and failed sends count; no address stored", async () => {
  const db = await tempDb();
  const box = outbox();
  const gate = createEmailGate({ db, transport: box.transport, caps: { day: 5, perRecipient: 2, kinds: { "report-link": 4 } }, secret: SECRET, now: () => new Date(T0) });
  const send = (to, kind = "report-link") => gate.send({ kind, to, subject: "s", text: "t" });
  assert.deepEqual(await send("a@example.com"), { sent: true });
  assert.deepEqual(await send("A@Example.com "), { sent: true });
  assert.deepEqual(await send("a@example.com"), { sent: false, reason: "cap:recipient" });
  assert.deepEqual(await send("b@example.com"), { sent: true });
  assert.deepEqual(await send("c@example.com"), { sent: true });
  assert.deepEqual(await send("d@example.com"), { sent: false, reason: "cap:kind" });
  assert.deepEqual(await send("owner@example.com", "owner-alert"), { sent: true });
  assert.deepEqual(await send("owner2@example.com", "owner-alert"), { sent: false, reason: "cap:day" });
  assert.deepEqual(await send("not an address"), { sent: false, reason: "bad_address" });
  assert.equal(box.sent.length, 5);
  const rows = (await db.execute("SELECT * FROM email_sends")).rows;
  assert.ok(!JSON.stringify(rows).includes("example.com"), "the log holds hashes, never addresses");
  assert.equal(rows[0].to_hash, addressHash("a@example.com", SECRET));

  // A failing provider counts too, so it can't become a retry storm.
  const db2 = await tempDb();
  const broken = createEmailGate({ db: db2, transport: { name: "x", send: async () => { throw new Error("provider down for a@example.com"); } }, caps: { day: 2, perRecipient: 5, kinds: {} }, secret: SECRET });
  const r = await broken.send({ kind: "report-link", to: "a@example.com", subject: "s", text: "t" });
  assert.equal(r.sent, false);
  assert.match(r.reason, /^error: provider down for \[email\]/);
  await broken.send({ kind: "report-link", to: "b@example.com", subject: "s", text: "t" });
  assert.deepEqual(await broken.send({ kind: "report-link", to: "c@example.com", subject: "s", text: "t" }), { sent: false, reason: "cap:day" });
  assert.deepEqual(await createEmailGate({ db: db2, transport: null }).send({ kind: "report-link", to: "a@example.com", subject: "s", text: "t" }), { sent: false, reason: "no_transport" });
});

test("email gate: report links can't spend the part of the day held back for sign-in links and owner alerts", async () => {
  const db = await tempDb();
  const box = outbox();
  const caps = { day: 10, perRecipient: 3, kinds: { signin: 10, "report-link": 10, "owner-alert": 5 }, reserve: { signin: 4, "owner-alert": 1 } };
  const gate = createEmailGate({ db, transport: box.transport, caps, secret: SECRET, now: () => new Date(T0) });
  const send = (kind, i) => gate.send({ kind, to: `${kind}${i}@example.com`, subject: "s", text: "t" });
  const links = [];
  for (let i = 0; i < 8; i++) links.push((await send("report-link", i)).sent);
  assert.deepEqual(links, [true, true, true, true, true, false, false, false], "10 - 4 - 1 held back");
  // The held-back part still goes out.
  for (let i = 0; i < 4; i++) assert.deepEqual(await send("signin", i), { sent: true });
  assert.deepEqual(await send("owner-alert", 0), { sent: true });
  assert.deepEqual(await send("signin", 9), { sent: false, reason: "cap:day" });
  assert.equal(capReason(caps, "signin", { "report-link": 2 }), null);
  assert.equal(capReason(caps, "report-link", { "report-link": 5 }), "cap:day");
  assert.equal(capReason(caps, "report-link", { "report-link": 3, signin: 6 }), "cap:day", "a reserve used up holds nothing back");
  assert.deepEqual(emailCaps('{"reserve":{"signin":50}}').reserve, { "owner-alert": 10, signin: 50 });
  assert.deepEqual(DEFAULT_EMAIL_CAPS.reserve, { "owner-alert": 10, signin: 40 });
  assert.equal(DEFAULT_EMAIL_CAPS.kinds["grade-report"], undefined, "the retired grader's kind is gone");
});

test("email caps: the owner is alerted at 80% of a kind's cap or of the day's", async () => {
  const db = await tempDb();
  const box = outbox();
  const caps = { day: 100, perRecipient: 3, kinds: { "owner-alert": 80, "report-link": 10 }, reserve: {} };
  const gate = createEmailGate({ db, transport: box.transport, caps, secret: SECRET, now: () => new Date(T0) });
  for (let i = 0; i < 7; i++) await gate.send({ kind: "report-link", to: `l${i}@example.com`, subject: "s", text: "t" });
  assert.deepEqual(await emailCapConditions(db, { now: new Date(T0), caps }), []);
  await gate.send({ kind: "report-link", to: "l8@example.com", subject: "s", text: "t" });
  const [c] = await emailCapConditions(db, { now: new Date(T0), caps });
  assert.equal(c.key, "email-cap:report-link");
  assert.ok(isEmailCapAlert(c.key));
  assert.match(c.title, /8 of 10 "report-link" emails/);
  // A new Pacific day starts at zero, so the alert clears.
  assert.deepEqual(await emailCapConditions(db, { now: new Date("2026-11-11T20:00:00Z"), caps }), []);
  const day = await emailCapConditions(db, { now: new Date(T0), caps: { ...caps, day: 10 } });
  assert.deepEqual(day.map((x) => x.key), ["email-cap:day", "email-cap:report-link"]);
});

test("email transport: the send_email binding from EMAIL_FROM; the test outbox is refused on deployed Workers", async () => {
  const sent = [];
  const t = emailTransport({ SEND_EMAIL: { send: async (m) => sent.push(m) }, EMAIL_FROM: "portfoliorank@n8builds.dev" });
  await t.send({ to: "a@example.com", subject: "s", text: "t" });
  assert.deepEqual(sent[0].from, { email: "portfoliorank@n8builds.dev", name: "PortfolioRank" });
  assert.equal(emailTransport({ SEND_EMAIL: { send() {} } }), null, "no sender address, no transport");
  assert.equal(emailTransport({}), null);
  for (const SITE_ENV of ["production", "staging", undefined, "Production", "prod"]) {
    assert.throws(() => emailTransport({ EMAIL_TRANSPORT: "outbox", SITE_ENV }, { db: {} }), /test runs only/, String(SITE_ENV));
  }
  assert.equal(emailTransport({ EMAIL_TRANSPORT: "outbox", SITE_ENV: "test" }, { db: {} }).name, "outbox");
  for (const bad of ["a@b", "a b@example.com", "a@example.com\nBcc: x@example.com", "<a@example.com>", "a@example.com, b@example.com"]) assert.equal(validEmail(bad), null, bad);
  assert.equal(validEmail(" jane.doe+pr@example.co.uk "), "jane.doe+pr@example.co.uk");
});

// ---------------------------------------------------------------------------
// The report (lib/grader/report.mjs)
// ---------------------------------------------------------------------------

const poolSite = (i, tier, axes = {}) => ({
  url: `https://site${i}.dev/`,
  name: `Site ${i}`,
  mu: { S: 33, A: 29, B: 25, C: 21, D: 17 }[tier] + (i % 3) * 0.1,
  tier,
  quality: 3,
  axes: { visual_design: 3, five_second_test: 3, storytelling: 3, writing: 3, memorability: 3, ...axes },
  roles: [],
});

test("report: strengths, fixes, percentile, similar portfolios and who does it better, without the site itself", () => {
  const g = grade({ tier: "B", visual_design: { score: 5, note: "clean grid" }, writing: { score: 2, note: "typos" }, storytelling: { score: 2, note: "bare tech lists" } });
  const { strengths, fixes } = strengthsAndFixes(g);
  assert.equal(strengths[0].criterion, "visual_design");
  assert.equal(strengths[0].why, "clean grid");
  // Weighted by how much each costs: two weak AI axes outrank a missing resume link.
  assert.deepEqual(fixes.map((f) => f.criterion), ["storytelling", "writing", "resume"]);
  assert.equal(fixes[2].title, "Link your resume");
  const pool = [
    ...Array.from({ length: 10 }, (_, i) => poolSite(i, "A", i < 2 ? { storytelling: 5 } : {})),
    ...Array.from({ length: 10 }, (_, i) => poolSite(10 + i, "B")),
    ...Array.from({ length: 19 }, (_, i) => poolSite(20 + i, "C")),
    { ...poolSite(99, "S", { writing: 5 }), url: "https://www.jane.dev" },
  ];
  const r = compareWithPool(g, pool, { isSelf: (u) => siteKeyOf(u) === "jane.dev" });
  assert.equal(r.percentile.total, 40, "39 others plus this one");
  assert.ok(r.percentile.rank > 10 && r.percentile.rank <= 21, String(r.percentile.rank));
  assert.ok(r.percentile.topPct >= 1 && r.percentile.topPct <= 100);
  assert.equal(r.similar.length, 4);
  assert.ok(r.similar.every((s) => s.tier === "B"));
  assert.ok(!JSON.stringify(r).includes("jane.dev"), "the site is never its own neighbour");
  const story = r.better.find((b) => b.criterion === "storytelling");
  assert.deepEqual(story.sites.map((s) => s.url).sort(), ["https://site0.dev/", "https://site1.dev/"]);
  assert.ok(r.better.every((b) => b.sites.length > 0));
  const full = buildReport(g, pool);
  assert.equal(full.facts.find((f) => f.id === "resume").pass, false);
  assert.equal(full.judgments.length, AI_CRITERIA.length);
  assert.deepEqual(compareWithPool(g, []).percentile, null);
});

test("report pool: listed, graded portfolios only, cached for an hour", async () => {
  const db = await tempDb();
  const rubric = (tier, extra = {}) => JSON.stringify({ tier, is_portfolio: true, quality_score: 3.5, ...extra });
  await db.batch(
    [
      { sql: "INSERT INTO portfolios (url, name, status, ai_rubric) VALUES (?, ?, 'live', ?)", args: ["https://a.dev/", "A", rubric("A")] },
      { sql: "INSERT INTO portfolios (url, name, status, ai_rubric, delisted_at) VALUES (?, ?, 'live', ?, '2026-01-01')", args: ["https://gone.dev/", "Gone", rubric("S")] },
      { sql: "INSERT INTO portfolios (url, name, status, ai_rubric) VALUES (?, ?, 'live', ?)", args: ["https://np.dev/", "NP", rubric("C", { is_portfolio: false })] },
      { sql: "INSERT INTO portfolios (url, name, status, ai_rubric) VALUES (?, ?, 'live', ?)", args: ["https://err.dev/", "Err", JSON.stringify({ error: "no_usable_captures" })] },
      { sql: "INSERT INTO portfolios (url, name, status) VALUES (?, ?, 'live')", args: ["https://ungraded.dev/", "U"] },
    ],
    "write"
  );
  const pool = await gradedPool(db, { now: T0 });
  assert.deepEqual(pool.map((p) => p.url), ["https://a.dev/"]);
  await db.execute({ sql: "INSERT INTO portfolios (url, name, status, ai_rubric) VALUES (?, ?, 'live', ?)", args: ["https://b.dev/", "B", rubric("B")] });
  assert.equal((await gradedPool(db, { now: T0 + 60000 })).length, 1, "cached");
  assert.equal((await gradedPool(db, { now: T0 + 61 * 60000 })).length, 2, "refreshed after an hour");
});

// ---------------------------------------------------------------------------
// Turnstile (lib/turnstile.ts)
// ---------------------------------------------------------------------------

test("Turnstile: a deployed Worker without a usable secret refuses; local runs and test keys pass; hostname and action are checked", async () => {
  const { verifyTurnstile, turnstileRequired, isDeployed } = await import("../lib/turnstile.ts");
  const PROD = { NODE_ENV: "production", SITE_ENV: "production", SITE_URL: "https://portfoliorank.dev" };
  const STAGING = { NODE_ENV: "production", SITE_ENV: "staging", SITE_URL: "https://staging.portfoliorank.dev" };
  const LOCAL = { NODE_ENV: "production", SITE_ENV: "test" };
  const TEST_SECRET = "1x0000000000000000000000000000000AA";
  const answer = (body, secret = "turnstile-test-secret") => async (url, init) => {
    assert.equal(String(url), "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    assert.equal(init.body.get("secret"), secret);
    return new Response(JSON.stringify(body));
  };
  const never = async () => assert.fail("Siteverify must not be called");
  const log = console.error;
  console.error = () => {};
  try {
    // Production and staging refuse with no secret, and never call Siteverify.
    assert.equal(await verifyTurnstile("tok", "", { action: "grade", env: PROD, fetchImpl: never }), "failed", "production, no secret");
    assert.equal(await verifyTurnstile("tok", "", { action: "grade", env: STAGING, fetchImpl: never }), "failed", "staging, no secret");
    assert.equal(await verifyTurnstile("tok", "", { action: "grade", env: { NODE_ENV: "production" }, fetchImpl: never }), "failed", "no SITE_ENV counts as deployed");
    assert.equal(await verifyTurnstile("tok", "", { action: "grade", env: { ...PROD, TURNSTILE_SECRET_KEY: TEST_SECRET }, fetchImpl: never }), "failed", "a test secret in production");
    assert.equal(turnstileRequired(PROD), true);
    // Local runs may skip it.
    assert.equal(await verifyTurnstile(undefined, "", { action: "grade", env: LOCAL, fetchImpl: never }), "skipped");
    assert.equal(await verifyTurnstile(undefined, "", { action: "grade", env: { NODE_ENV: "development", SITE_ENV: "production" }, fetchImpl: never }), "skipped", "next dev");
    assert.equal(turnstileRequired(LOCAL), false);
    assert.equal(isDeployed(LOCAL), false);
    // Cloudflare's test keys pass locally (hostname example.com).
    const local = { ...LOCAL, TURNSTILE_SECRET_KEY: TEST_SECRET };
    assert.equal(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "", { action: "grade", env: local, fetchImpl: answer({ success: true, hostname: "example.com" }, TEST_SECRET) }), "ok");
    assert.equal(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "", { action: "grade", env: local, fetchImpl: answer({ success: false }, TEST_SECRET) }), "failed");
    // A real secret: token, action and hostname must all fit, in production and in staging.
    for (const [env, host] of [[PROD, "portfoliorank.dev"], [STAGING, "staging.portfoliorank.dev"]]) {
      const e = { ...env, TURNSTILE_SECRET_KEY: "turnstile-test-secret" };
      const run = (token, body, fetchImpl = answer(body)) => verifyTurnstile(token, "203.0.113.1", { action: "grade", env: e, fetchImpl });
      assert.equal(await run(undefined, { success: true }), "failed", "a missing token");
      assert.equal(await run("tok", { success: true, action: "grade", hostname: host }), "ok", host);
      assert.equal(await run("tok", { success: true, action: "poll-vote", hostname: host }), "failed", "another action");
      assert.equal(await run("tok", { success: true, action: "grade", hostname: "localhost" }), "failed", "a localhost token");
      assert.equal(await run("tok", { success: true, action: "grade", hostname: "evil.example" }), "failed", "another host");
      assert.equal(await run("tok", { success: true, action: "grade" }), "failed", "no hostname");
      assert.equal(await run("tok", { success: false }), "failed");
      assert.equal(await run("tok", null, async () => { throw new Error("down"); }), "failed", "fails closed");
    }
    // The staging Worker's token does not pass on production.
    assert.equal(
      await verifyTurnstile("tok", "", { action: "grade", env: { ...PROD, TURNSTILE_SECRET_KEY: "turnstile-test-secret" }, fetchImpl: answer({ success: true, action: "grade", hostname: "staging.portfoliorank.dev" }) }),
      "failed"
    );
  } finally {
    console.error = log;
  }
});
