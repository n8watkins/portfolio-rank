// The database's use against its plan's limits: reading it from Turso's
// Platform API (lib/admin/turso-usage.mjs) and warning the owner well before a
// limit (lib/admin/limit-alerts.mjs, worker/limit-alerts.ts). Turso is a
// stand-in; nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { limitConditions } from "../lib/admin/limit-alerts.mjs";
import { limitRows, saveSnapshots } from "../lib/admin/limits.mjs";
import { measureTurso, tursoValues } from "../lib/admin/turso-usage.mjs";
import { limitAlertsTick } from "../worker/limit-alerts.ts";

// The shapes of docs.turso.tech/api-reference/organizations/{usage,subscription,plans}.
const db = (read, written, storage) => ({ uuid: "u", instances: [], total: { rows_read: read, rows_written: written, storage_bytes: storage, bytes_synced: 0 } });
const USAGE = { organization: { uuid: "o", usage: { rows_read: 12e6, rows_written: 3e5, storage_bytes: 4e7 }, databases: [db(9e6, 2e5, 3e7), db(2e6, 1e5, 1e7)] } };
const PLANS = { plans: [{ name: "starter", quotas: { rowsRead: 500e6, rowsWritten: 10e6, storage: 5e9 } }, { name: "scaler", quotas: { rowsRead: 1e11, rowsWritten: 1e8, storage: 24e9 } }] };
const turso = (answers) => async (url, init) => {
  assert.equal(init.headers.Authorization, "Bearer platform-token");
  const a = answers[String(url).split("/").at(-1)];
  return typeof a === "number" ? new Response("no", { status: a }) : Response.json(a);
};
const measure = (answers) => measureTurso({ token: "platform-token", org: "org", fetchImpl: turso(answers) });

test("use and the plan's own limits are read from the Platform API", async () => {
  const r = await measure({ usage: USAGE, subscription: { subscription: { plan: "scaler", overages: false } }, plans: PLANS });
  assert.equal(r.note, null);
  // The account's total, a little above its databases' (a deleted one counts too).
  assert.equal(r.values["turso.read"].used, 12e6);
  assert.equal(r.values["turso.read"].cap, 1e11);
  assert.equal(r.values["turso.storage"].cap, 24e9);
});

test("a plan that can't be read leaves the free plan's limits, and says so", async () => {
  const r = await measure({ usage: USAGE, subscription: 403, plans: PLANS });
  assert.match(r.note, /answered 403 for subscription/);
  assert.equal(r.values["turso.read"].cap, undefined);
  const row = limitRows({ snapshots: { "turso.read": { ...r.values["turso.read"], cap: null, at: "2026-12-22T14:00:00Z" } }, now: new Date("2026-12-22T15:00:00Z") }).find((x) => x.key === "turso.read");
  assert.equal(row.cap, 500e6);
});

test("an answer without the numbers is not measured, never zero", async () => {
  await assert.rejects(measure({ usage: 401 }), /answered 401 for usage/);
  assert.throws(() => tursoValues({}), /no rows_read/);
  assert.throws(() => tursoValues({ organization: { usage: { rows_read: 0, rows_written: 0, storage_bytes: 0 } } }), /nothing is stored/);
});

test("an organization figure that is only the plan's quota is not taken for use", () => {
  const quotas = PLANS.plans[0].quotas;
  const v = tursoValues({ organization: { usage: { rows_read: 500e6, rows_written: 10e6, storage_bytes: 5e9 }, databases: USAGE.organization.databases } }, { name: "starter", quotas });
  assert.equal(v["turso.read"].used, 11e6);
  assert.equal(v["turso.storage"].used, 4e7);
});

const at = "2026-12-22T14:00:00Z";
const now = new Date("2026-12-22T15:15:00Z");
const snap = (key, used, when = at) => ({ [key]: { used, cap: null, detail: null, at: when } });

test("the owner is warned from half of a limit, and again from 80%", () => {
  assert.deepEqual(limitConditions({}, { now }), [], "never measured is on the page, not an email");
  assert.deepEqual(limitConditions(snap("turso.read", 100e6), { now }), []);
  const [half] = limitConditions(snap("turso.storage", 2.6e9), { now });
  assert.equal(half.key, "limit:turso.storage");
  assert.match(half.title, /storage: past 50% of the limit/);
  assert.match(half.detail, /2\.60 GB of 5\.00 GB used \(52%\)/);
  assert.equal(half.everyDays, 7);
  const [near] = limitConditions(snap("turso.read", 450e6), { now });
  assert.match(near.title, /rows read: past 80% of the limit/);
  assert.equal(near.everyDays, 1);
});

test("a month on pace to pass the limit is warned about before half of it is used", () => {
  const early = "2026-12-10T00:00:00Z"; // 9 of 31 days
  const [c] = limitConditions(snap("turso.write", 4e6, early), { now: new Date("2026-12-10T01:15:00Z") });
  assert.match(c.title, /rows written: on pace to pass the month's limit/);
  assert.match(c.detail, /on pace for 138% by the month's end/);
});

test("last month's count is not this month's, and a measurement that stopped is an alert; other limits are not", () => {
  const january = new Date("2027-01-01T03:15:00Z");
  assert.deepEqual(limitConditions(snap("turso.read", 499e6, "2026-12-31T14:00:00Z"), { now: january }), []);
  const [stale] = limitConditions(snap("turso.read", 1e6, "2026-12-15T14:00:00Z"), { now });
  assert.equal(stale.key, "limit:turso-stale");
  assert.deepEqual(limitConditions(snap("r2.storage", 17e9), { now }), []);
});

test("one email for a limit, a week before the next, and one more when it gets worse", async () => {
  const client = createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "turso-limits-")), "db.sqlite")}` });
  await migrate(client);
  const env = { SITE_ENV: "test", EMAIL_TRANSPORT: "outbox", EMAIL_FROM: "alerts@example.com", OWNER_EMAIL: "owner@example.com", AUTH_SECRET: "test-secret" };
  const subjects = async () => (await client.execute("SELECT subject FROM email_outbox ORDER BY id")).rows.map((r) => String(r.subject));
  const day = async (d, used) => {
    await saveSnapshots(client, { "turso.storage": { used } }, `2026-12-${d}T14:00:00Z`);
    for (const h of ["15", "21"]) await limitAlertsTick(env, Date.parse(`2026-12-${d}T${h}:15:00Z`), { db: client });
  };
  for (const d of ["10", "11", "12"]) await day(d, 2.6e9 + Number(d) * 1e6);
  assert.deepEqual(await subjects(), ["[PortfolioRank] Database storage: past 50% of the limit"]);
  await day("13", 4.1e9);
  assert.equal((await subjects()).length, 2);
  assert.match((await subjects())[1], /past 80%/);
});
