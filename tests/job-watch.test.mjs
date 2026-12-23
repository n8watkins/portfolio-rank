// The owner hears about a scheduled GitHub job that failed or never ran, and
// about what the nightly health check found (pipeline/job-watch.mjs,
// worker/job-watch.ts): one email each, through the real email gate with the
// test outbox as its transport. GitHub is a stand-in; nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { isHealthAlert, reconcileAlerts, tooSoon } from "../pipeline/alerts.mjs";
import { SPIKE_ALERT_KEY, UNKNOWN_ALERT_KEY, UNKNOWN_LADDER_ALERT_KEY, WEAK_LEAK_ALERT_KEY } from "../pipeline/health.mjs";
import { UNREADABLE_KEY, WATCHED_JOBS, jobAlertKey, judgeJob } from "../pipeline/job-watch.mjs";
import { jobWatchTick } from "../worker/job-watch.ts";

const OWNER = "owner@example.com";
const env = { SITE_ENV: "test", EMAIL_TRANSPORT: "outbox", EMAIL_FROM: "alerts@example.com", OWNER_EMAIL: OWNER, AUTH_SECRET: "test-secret", GITHUB_DISPATCH_TOKEN: "test-token" };
const HOUR = 3600000;

async function freshDb() {
  const db = createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "job-watch-")), "db.sqlite")}` });
  await migrate(db);
  return db;
}
const outbox = async (db) => (await db.execute("SELECT kind, to_addr, subject, text FROM email_outbox ORDER BY id")).rows;

/** One run as GitHub gives it: finished `minutes` after it started, or still going without a conclusion. */
const run = (started, conclusion, { event = "schedule", minutes = 20, id = 1 } = {}) => ({
  event,
  status: conclusion ? "completed" : "in_progress",
  conclusion: conclusion ?? null,
  created_at: started,
  updated_at: conclusion ? new Date(Date.parse(started) + minutes * 60000).toISOString() : started,
  html_url: `https://github.com/n8watkins/portfolio-rank/actions/runs/${id}`,
});

/** GitHub: `runs` for the workflows named, a run that passed an hour ago for every other. A number is an HTTP status. */
const github = (now, runs = {}) => async (url) => {
  const workflow = String(url).match(/workflows\/([^/]+)\/runs/)[1];
  const answer = runs[workflow] ?? [run(new Date(now - HOUR).toISOString(), "success")];
  return typeof answer === "number" ? new Response("no", { status: answer }) : Response.json({ workflow_runs: answer });
};
const tick = (db, at, runs, over = {}) => jobWatchTick({ ...env, ...over }, Date.parse(at), { db, fetchImpl: github(Date.parse(at), runs) });

test("every workflow with a schedule is watched, and nothing else is", () => {
  const dir = path.join(import.meta.dirname, "../.github/workflows");
  const scheduled = fs.readdirSync(dir).filter((f) => /^ {2}schedule:/m.test(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.deepEqual(WATCHED_JOBS.map((j) => j.workflow).sort(), scheduled.sort());
});

test("a night where everything passed sends nothing", async () => {
  const db = await freshDb();
  const r = await tick(db, "2026-12-22T14:15:00Z");
  assert.deepEqual(r.jobs.active, []);
  assert.equal((await outbox(db)).length, 0);
});

test("a failed job sends exactly one email, however many hours it stays failed", async () => {
  const db = await freshDb();
  // Failed at 22:10 Pacific on the 21st: late enough that midnight comes two ticks later.
  const runs = { "health.yml": [run("2026-12-22T05:50:00Z", "failure", { event: "workflow_dispatch", id: 77 })] };
  for (let h = 0; h < 13; h++) await tick(db, new Date(Date.parse("2026-12-22T06:15:00Z") + h * HOUR).toISOString(), runs); // 22:15 to 10:15 Pacific
  const mail = await outbox(db);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].kind, "owner-alert");
  assert.equal(mail[0].to_addr, OWNER);
  assert.equal(mail[0].subject, "[PortfolioRank] The nightly health check failed on Dec 21");
  assert.match(mail[0].text, /actions\/runs\/77/);
  // Still failed at noon the next day: the daily reminder, once.
  await tick(db, "2026-12-22T20:15:00Z", runs);
  await tick(db, "2026-12-22T21:15:00Z", runs);
  assert.equal((await outbox(db)).length, 2);
  // It works again: the alert clears without another email.
  const r = await tick(db, "2026-12-22T22:15:00Z", { "health.yml": [run("2026-12-22T21:30:00Z", "success"), ...runs["health.yml"]] });
  assert.deepEqual(r.jobs.cleared, [jobAlertKey("health.yml")]);
  assert.equal((await outbox(db)).length, 2);
});

test("a job that did not run at all is noticed, once", async () => {
  const db = await freshDb();
  const runs = { "backup.yml": [run("2026-12-20T10:28:00Z", "success")] };
  await tick(db, "2026-12-21T21:15:00Z", runs); // 34.5 hours: GitHub is often this late
  assert.equal((await outbox(db)).length, 0);
  for (const at of ["2026-12-21T23:15:00Z", "2026-12-22T00:15:00Z", "2026-12-22T01:15:00Z"]) await tick(db, at, runs);
  const mail = await outbox(db);
  assert.deepEqual(mail.map((m) => m.subject), ["[PortfolioRank] The database backup has not run since Dec 20"]);
  assert.match(mail[0].text, /no fresh copy of the database/);
});

const HEALTH = WATCHED_JOBS.find((j) => j.workflow === "health.yml");
const NOW = new Date("2026-12-22T14:15:00Z");

test("a job with no runs, or one that started and never finished, has not run", () => {
  assert.match(judgeJob(HEALTH, [], NOW).title, /has not run at all/);
  const hung = judgeJob(HEALTH, [run("2026-12-21T04:30:00Z", null), run("2026-12-20T04:30:00Z", "success")], NOW);
  assert.match(hung.title, /has not run since Dec 19/);
  assert.match(hung.detail, /One started on Dec 20 and has not finished/);
});

test("the run that finished last counts: a fallback that skipped itself doesn't hide a later failure", () => {
  const real = run("2026-12-22T09:16:00Z", "failure", { event: "workflow_dispatch", minutes: 90 });
  const fallback = run("2026-12-22T09:40:00Z", "success", { minutes: 1 });
  assert.match(judgeJob(HEALTH, [fallback, real], NOW).title, /failed on Dec 22/);
});

test("a run that ran out of time or was cancelled is a failure, unless a newer one is still going", () => {
  const cancelled = run("2026-12-22T04:30:00Z", "cancelled", { minutes: 330 });
  assert.match(judgeJob(HEALTH, [cancelled], NOW).detail, /cancelled or ran out of time/);
  assert.equal(judgeJob(HEALTH, [run("2026-12-22T13:00:00Z", null), cancelled], NOW), "wait");
  assert.ok(judgeJob(HEALTH, [run("2026-12-22T04:30:00Z", "timed_out")], NOW));
  // Switched off by its own setting, and runs for pull requests, say nothing.
  assert.equal(judgeJob(HEALTH, [run("2026-12-22T04:30:00Z", "skipped")], NOW), null);
  assert.equal(judgeJob(HEALTH, [run("2026-12-22T09:30:00Z", "failure", { event: "pull_request" }), run("2026-12-22T04:30:00Z", "success")], NOW), null);
});

test("a job GitHub would not answer about keeps its alert, and the failure is reported", async () => {
  const db = await freshDb();
  await tick(db, "2026-12-22T14:15:00Z", { "health.yml": [run("2026-12-22T04:30:00Z", "failure")] });
  await assert.rejects(tick(db, "2026-12-22T15:15:00Z", { "health.yml": 502 }), /1 job\(s\) could not be read \(health\.yml: .*HTTP 502/);
  const row = (await db.execute({ sql: "SELECT cleared_at FROM owner_alerts WHERE key = ?", args: [jobAlertKey("health.yml")] })).rows[0];
  assert.equal(row.cleared_at, null);
  assert.equal((await outbox(db)).length, 1);
});

test("a token GitHub refuses is one alert, not silence", async () => {
  const db = await freshDb();
  const all = Object.fromEntries(WATCHED_JOBS.map((j) => [j.workflow, 401]));
  for (const at of ["2026-12-22T14:15:00Z", "2026-12-22T15:15:00Z"]) await assert.rejects(tick(db, at, all), /could not be read/);
  const mail = await outbox(db);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /not being watched/);
  // A new token: it clears.
  const r = await tick(db, "2026-12-22T16:15:00Z");
  assert.deepEqual(r.jobs.cleared, [UNREADABLE_KEY]);
});

test("what the health check recorded on GitHub, without email, reaches the owner once", async () => {
  for (const key of [SPIKE_ALERT_KEY, UNKNOWN_ALERT_KEY, UNKNOWN_LADDER_ALERT_KEY, WEAK_LEAK_ALERT_KEY]) assert.equal(isHealthAlert(key), true, key);
  const db = await freshDb();
  // As pipeline/health.mjs records it: no email there.
  await reconcileAlerts(db, {
    conditions: [{ key: UNKNOWN_ALERT_KEY, kind: "problem", title: "The health check could not tell about 2 listed site(s) for 28+ days", detail: "https://a.example: 5 weeks" }],
    scope: (key) => key === UNKNOWN_ALERT_KEY,
    now: new Date("2026-12-22T04:52:00Z"),
  });
  assert.equal((await outbox(db)).length, 0);
  // Without the GitHub token it still goes out.
  for (const at of ["2026-12-22T05:15:00Z", "2026-12-22T06:15:00Z", "2026-12-22T08:15:00Z"]) await tick(db, at, {}, { GITHUB_DISPATCH_TOKEN: undefined });
  const mail = await outbox(db);
  assert.equal(mail.length, 1);
  assert.match(mail[0].text, /https:\/\/a\.example: 5 weeks/);
  const row = (await db.execute({ sql: "SELECT cleared_at FROM owner_alerts WHERE key = ?", args: [UNKNOWN_ALERT_KEY] })).rows[0];
  assert.equal(row.cleared_at, null, "only the health check clears it");
});

test("the owner's address is in no log line", async () => {
  const db = await freshDb();
  const lines = [];
  const real = console.log;
  console.log = (...a) => void lines.push(a.join(" "));
  try {
    await tick(db, "2026-12-22T14:15:00Z", { "health.yml": [run("2026-12-22T04:30:00Z", "failure")] });
  } finally {
    console.log = real;
  }
  assert.ok(lines.length > 0);
  assert.ok(!lines.join("\n").includes(OWNER));
});

test("tooSoon: the same title waits its days and then for noon; a new title does not", () => {
  const row = { last_sent_day: "2026-12-21", sent_title: "A" };
  assert.equal(tooSoon(row, "A", 1, new Date("2026-12-22T08:15:00Z")), true); // 00:15 Pacific
  assert.equal(tooSoon(row, "A", 1, new Date("2026-12-22T20:15:00Z")), false); // 12:15
  assert.equal(tooSoon(row, "B", 1, new Date("2026-12-22T08:15:00Z")), false);
  assert.equal(tooSoon(row, "A", 7, new Date("2026-12-27T20:15:00Z")), true);
  assert.equal(tooSoon(row, "A", 7, new Date("2026-12-28T20:15:00Z")), false);
  // An alert without everyDays repeats each day, as before.
  assert.equal(tooSoon(row, "A", undefined, new Date("2026-12-22T08:15:00Z")), false);
});
