// The shared email gate's owner rules and transports (lib/email/gate.mjs). The
// older gate tests (caps, outbox, alerts) live in tests/grader.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { DEFAULT_EMAIL_CAPS, createEmailGate, emailTransport } from "../lib/email/gate.mjs";

const SECRET = "test-secret-not-real";
const T0 = Date.parse("2026-11-10T20:00:00Z");

async function tempDb() {
  const db = createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "email-gate-")), "db.sqlite")}` });
  await migrate(db);
  return db;
}

const box = () => {
  const sent = [];
  return { sent, transport: { name: "test", send: async (m) => void sent.push(m) } };
}

test("owner mail is not held to the visitors' per-recipient cap, but has its own daily ceiling", async () => {
  const db = await tempDb();
  const b = box();
  const gate = createEmailGate({ db, transport: b.transport, secret: SECRET, now: () => new Date(T0) });
  const results = [];
  for (let i = 0; i < 6; i++) results.push((await gate.send({ kind: "owner-alert", to: "owner@example.com", subject: `a${i}`, text: "t" })).sent);
  assert.deepEqual(results, [true, true, true, true, true, true], "the 4th owner email of a day goes out");
  // A visitor address keeps the plain cap of 3.
  const visitor = [];
  for (let i = 0; i < 4; i++) visitor.push((await gate.send({ kind: "report-link", to: "v@example.com", subject: "s", text: "t" })).reason ?? "sent");
  assert.deepEqual(visitor, ["sent", "sent", "sent", "cap:recipient"]);
  // The owner's own ceiling still stops a flood.
  const own = DEFAULT_EMAIL_CAPS.perRecipientByKind["owner-alert"];
  assert.ok(own >= 20, "generous");
  const db2 = await tempDb();
  const g2 = createEmailGate({ db: db2, transport: box().transport, secret: SECRET, now: () => new Date(T0), caps: { ...DEFAULT_EMAIL_CAPS, day: 1000, kinds: {}, reserve: {} } });
  let refused = null;
  for (let i = 0; i < own + 1; i++) refused = (await g2.send({ kind: "owner-alert", to: "owner@example.com", subject: "s", text: "t" })).reason ?? null;
  assert.equal(refused, "cap:recipient");
});

test("production emails anyone the gate lets through, by the mailroom and by send_email", async () => {
  const mailed = [];
  const MAILROOM = { send: async (m) => (mailed.push(m.to), { ok: true }) };
  await emailTransport({ SITE_ENV: "production", MAILROOM }, { via: "mailroom" }).send({ to: "anyone@example.com", subject: "s", text: "t", kind: "signin" });
  const SEND_EMAIL = { send: async (m) => mailed.push(m.to) };
  await emailTransport({ SITE_ENV: "production", EMAIL_FROM: "x@n8builds.dev", SEND_EMAIL }).send({ to: "someone@example.com", subject: "s", text: "t" });
  assert.deepEqual(mailed, ["anyone@example.com", "someone@example.com"]);
});

test("an audit's email: few to one address in a month, a daily cap of its own, and never the reserves of sign-in links or owner alerts", async () => {
  const db = await tempDb();
  let t = T0;
  const b = box();
  const gate = createEmailGate({ db, transport: b.transport, secret: SECRET, now: () => new Date(t), log: () => {} });
  const mail = (to = "stranger@example.com", kind = "audit-ready") => gate.send({ kind, to, subject: "s", text: "t" });
  const day = 86_400_000;
  // The same address shares the visitors' three a day with report links.
  assert.equal((await mail("stranger@example.com", "report-link")).sent, true);
  assert.deepEqual([(await mail()).sent, (await mail()).sent, (await mail()).reason], [true, true, "cap:recipient"]);
  // And gets six of these in 30 days at most, however they are spread.
  t += day;
  assert.deepEqual([(await mail()).sent, (await mail()).sent, (await mail()).sent], [true, true, true]);
  t += day;
  assert.deepEqual([(await mail("Stranger@Example.com")).sent, (await mail()).reason], [true, "cap:recipient"]);
  assert.equal(await gate.check({ kind: "audit-ready", to: "stranger@example.com" }), "cap:recipient");
  assert.equal(await gate.check({ kind: "audit-ready", to: "not an address" }), "bad_address");
  t += 26 * day;
  assert.equal((await mail()).reason, "cap:recipient", "28 days on");
  t += 3 * day;
  assert.equal((await mail()).sent, true, "31 days after the first two");
  // Its own daily cap, and check() reserves nothing.
  t += 40 * day;
  const cap = DEFAULT_EMAIL_CAPS.kinds["audit-ready"];
  for (let i = 0; i < cap; i++) {
    assert.equal(await gate.check({ kind: "audit-ready", to: `p${i}@example.com` }), null);
    assert.equal((await mail(`p${i}@example.com`)).sent, true);
  }
  assert.equal((await mail("late@example.com")).reason, "cap:kind");
  assert.equal((await mail("late@example.com", "signin")).sent, true, "sign-in links still go out");
  // On a day when everything else is used up, it cannot take what is held back for the others.
  assert.ok(!("audit-ready" in DEFAULT_EMAIL_CAPS.reserve));
  const held = createEmailGate({ db: await tempDb(), transport: box().transport, secret: SECRET, now: () => new Date(T0), log: () => {}, caps: { ...DEFAULT_EMAIL_CAPS, day: 51 } });
  assert.equal((await held.send({ kind: "audit-ready", to: "a@example.com", subject: "s", text: "t" })).sent, true);
  assert.equal((await held.send({ kind: "audit-ready", to: "b@example.com", subject: "s", text: "t" })).reason, "cap:day");
  assert.equal((await held.send({ kind: "signin", to: "b@example.com", subject: "s", text: "t" })).sent, true);
  assert.equal((await held.send({ kind: "owner-alert", to: "o@example.com", subject: "s", text: "t" })).sent, true);
});
