// The end-of-day run (pipeline/night.mjs), offline: a throwaway database, a
// simulated clock (sleeping moves it forward, no real waiting) and a mocked
// Gemini. `drive` does what the Cloudflare Workflow does (worker/night.ts):
// start, plan, one batch per step, pauses, finish.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { budgetPlan } from "../pipeline/budget.mjs";
import { createRequestLog, ensureGeminiLog } from "../pipeline/gemini-log.mjs";
import { PRIMARY_MODEL, BACKUP_MODEL } from "../pipeline/gemini.mjs";
import { AI_CRITERIA } from "../pipeline/rubric.mjs";
import { ensureNightSchema, finishNight, nextStageIndex, parkedItems, planNight, recentNights, recordItemFailure, runBatch, startNight } from "../pipeline/night.mjs";
import { migrate } from "../lib/schema.mjs";
import { refreshTiers } from "../lib/tiers-store.mjs";
import { REGRADE_REQUEST_TABLES } from "../lib/games/schema.mjs";
import { madeUpSites } from "./helpers/sites.mjs";

const answer = (over = {}) => ({
  portfolio_reason: "Shows projects the person built",
  is_portfolio: true,
  tier: "B",
  ...Object.fromEntries(AI_CRITERIA.map((c) => [c.id, { score: 3, note: "fine" }])),
  ...over,
});
const ok = (json = answer()) => ({ status: 200, json });
const busy = { status: 503, text: "overloaded" };
const dailyQuota429 = {
  status: 429,
  text: JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } }),
};
const facts = JSON.stringify({ source: "http", measured_at: "2026-11-01T00:00:00Z", github: true });
const urls = madeUpSites(200).map((p) => p.url);
// 20:30 Pacific (standard time) on 2026-11-10.
const T0 = Date.parse("2026-11-11T04:30:00Z");

async function setup({ fresh = 0, changed = 0, old31 = 0, noEvidence = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "night-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await ensureRosterSchema(db);
  await ensureGeminiLog(db);
  await db.execute(`CREATE TABLE votes (id INTEGER PRIMARY KEY AUTOINCREMENT, winner TEXT NOT NULL, loser TEXT NOT NULL,
       pair_key TEXT, rater_type TEXT NOT NULL DEFAULT 'anon', rater_id TEXT NOT NULL,
       created_at TEXT NOT NULL DEFAULT (datetime('now')), delta INTEGER, starred INTEGER NOT NULL DEFAULT 0, model TEXT)`);
  let i = 0;
  const add = async (kind, grade) => {
    const url = urls[i];
    await db.execute({
      sql: `INSERT INTO portfolios (url, name, status, shot_key, captured_at, ai_rubric, page_text, facts, meta)
            VALUES (?, ?, 'live', ?, ?, ?, ?, ?, ?)`,
      args: [url, `Person ${i}`, `k${i}`, `2026-11-0${1 + (i % 9)} 00:00:00`, grade ? JSON.stringify(grade) : null, kind === "noEvidence" ? null : "Hi, I build things.", kind === "noEvidence" ? null : facts, JSON.stringify({ motion: false })],
    });
    i++;
    return url;
  };
  const made = { fresh: [], changed: [], old31: [], noEvidence: [] };
  for (let n = 0; n < fresh; n++) made.fresh.push(await add("fresh", null));
  for (let n = 0; n < changed; n++) {
    const url = await add("changed", { tier: "C", is_portfolio: true, model: PRIMARY_MODEL, rubric_version: 2, judged_at: "2026-11-01T00:00:00.000Z" });
    made.changed.push(url);
  }
  for (let n = 0; n < old31; n++) made.old31.push(await add("old31", { tier: "B", is_portfolio: true, model: BACKUP_MODEL, judged_at: `2026-10-0${1 + n}T00:00:00.000Z` }));
  for (let n = 0; n < noEvidence; n++) made.noEvidence.push(await add("noEvidence", null));
  return { db, made };
}

// A Gemini stand-in: answers from `steps` in order (the last repeats), or
// from a function of the call number. Records every call.
function mockGemini(steps, { onCall } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const n = calls.length;
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    await onCall?.(n);
    const step = typeof steps === "function" ? steps(n) : steps[Math.min(n, steps.length - 1)];
    if (step.status !== 200) return new Response(step.text ?? "", { status: step.status });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(step.json) }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 60 } }), { status: 200 });
  };
  return { fetchImpl, calls };
}

function context(db, { start = T0, budget = {}, quota = 500, rpm = 8, gemini } = {}) {
  const clock = { t: start };
  const lines = [];
  const plan = budgetPlan(JSON.stringify(budget));
  return {
    clock,
    lines,
    ctx: {
      db,
      apiKey: "test-key-not-real",
      plan,
      quota: { [PRIMARY_MODEL]: quota, [BACKUP_MODEL]: 500 },
      rpm,
      now: () => clock.t,
      sleep: async (ms) => {
        clock.t += ms;
      },
      log: (l) => lines.push(l),
      fetchImpl: gemini.fetchImpl,
      image: async () => ({ inline_data: { mime_type: "image/jpeg", data: "AAAA" } }),
      flags: { pollGeneration: "true" },
      runId: "test",
    },
  };
}

// The Workflow's loop, with the free checks done.
async function drive(ctx, clock, { checksMinutes = 0, maxSteps = 500 } = {}) {
  let state = await startNight(ctx);
  if (state.skip) return { skipped: state };
  clock.t += checksMinutes * 60000;
  state = await planNight(ctx, state);
  let steps = 0;
  while (!state.done && steps++ < maxSteps) {
    const r = await runBatch(ctx, state);
    state = r.state;
    if (r.pauseMs) clock.t += r.pauseMs;
  }
  assert.ok(state.done, "the run ends");
  const done = await finishNight(ctx, state);
  return { state, ...done };
}

const jobsInOrder = async (db) => (await db.execute("SELECT job FROM gemini_requests ORDER BY id")).rows.map((r) => String(r.job));
const requestTimes = async (db) => (await db.execute("SELECT at FROM gemini_requests ORDER BY id")).rows.map((r) => Date.parse(String(r.at)));

test("stages run in priority order; graded sites are never graded again; off stages say why", async () => {
  const { db, made } = await setup({ fresh: 3, changed: 2, old31: 2, noEvidence: 1 });
  const gemini = mockGemini([ok()]);
  const { ctx, clock } = context(db, { gemini });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "complete");
  const jobs = await jobsInOrder(db);
  // Content writes the weekly polls (one request: nothing was scheduled ahead).
  assert.deepEqual(jobs, ["grade-new", "grade-new", "grade-new", "content"]);
  // The new sites graded on 3.5; a site whose page changed and a 3.1 grade keep their grades (owner, 2026-11-21).
  const modelOf = async (url) => (await db.execute({ sql: "SELECT json_extract(ai_rubric, '$.model') AS m FROM portfolios WHERE url = ?", args: [url] })).rows[0].m;
  for (const url of made.fresh) assert.equal(await modelOf(url), PRIMARY_MODEL);
  for (const url of made.old31) assert.equal(await modelOf(url), BACKUP_MODEL);
  for (const url of made.changed) assert.equal(await modelOf(url), PRIMARY_MODEL);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM rubric_history")).rows[0].n), 0);
  // A row without page text and facts waits for the Actions evidence step.
  assert.equal((await db.execute({ sql: "SELECT ai_rubric FROM portfolios WHERE url = ?", args: [made.noEvidence[0]] })).rows[0].ai_rubric, null);
  // No AI comparison stage: it was retired on 2026-12-13 (docs/DECISIONS.md).
  assert.deepEqual(r.summary.stages.map((s) => s.key), ["grade_new", "content", "library", "experiment"]);

  const byKey = Object.fromEntries(r.summary.stages.map((s) => [s.key, s]));
  assert.equal(byKey.content.label, "Content");
  assert.equal(byKey.content.requests, 1);
  assert.equal(byKey.grade_new.done, 3);
  assert.doesNotMatch(r.markdown, /AI ranking comparisons/);
  assert.match(r.markdown, /Human votes \(the face-off\) use no Gemini and are never scheduled/);
  // Estimate at the start and the actual at the end.
  assert.equal(r.summary.estimate.requests, 4);
  assert.equal(r.summary.estimate.minutes, 1);
  assert.equal(r.summary.actual.requests, 4);
  assert.match(r.markdown, /Estimated: 4 request\(s\), about 1 min at 8\/min\. Actual: 4 request\(s\)/);
});

test("requests are paced evenly across batches", async () => {
  const { db } = await setup({ fresh: 5 });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]), budget: { batch: 2 }, rpm: 6 });
  await drive(ctx, clock);
  const times = await requestTimes(db);
  assert.equal(times.length, 6); // 5 grades and the weekly polls
  for (let k = 1; k < times.length; k++) assert.ok(times[k] - times[k - 1] >= 10000, `request ${k} waits the 10 s gap`);
});

test("caps: a stage stops at its request cap and the next one starts", async () => {
  const { db } = await setup({ fresh: 5, old31: 2 });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]), budget: { stages: { grade_new: { cap: 2 } } } });
  const r = await drive(ctx, clock);
  assert.deepEqual(await jobsInOrder(db), ["grade-new", "grade-new", "content"]);
  assert.match(r.summary.stages.find((s) => s.key === "grade_new").result, /cap reached \(2 requests today\)/);
});

test("a GEMINI_BUDGET that still turns on the removed re-grade stages changes nothing", async () => {
  const { db } = await setup({ fresh: 2, changed: 2, old31: 2 });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]), budget: { stages: { regrade: { cap: 300 }, grade_changed: { cap: 100 } } } });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "complete");
  assert.deepEqual(await jobsInOrder(db), ["grade-new", "grade-new", "content"]);
  assert.deepEqual(Object.keys(r.summary.estimate.perStage), ["grade_new", "content", "library", "experiment"], "the estimate plans no removed stage");
});

test("the reserve is never spent, and it grows with people's demand", async () => {
  const { db } = await setup({ fresh: 10 });
  // People asked for 6 grades 30 minutes ago: the reserve is max(2, 2 x 6) = 12.
  const people = createRequestLog({ db, job: "people-grade" });
  for (let k = 0; k < 6; k++) await people.record({ at: new Date(T0 - 30 * 60000).toISOString(), model: PRIMARY_MODEL, status: 200 });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]), quota: 22, budget: { reserve: 2 } });
  const r = await drive(ctx, clock);
  // 22 - 6 used - 12 reserve = 4.
  assert.equal((await jobsInOrder(db)).filter((j) => j === "grade-new").length, 4);
  assert.equal(r.status, "stopped");
  assert.match(r.summary.stopped, /only the reserve for people is left/);
});

test("people preempt: a batch that sees people grading pauses, and resumes once they are done", async () => {
  const { db } = await setup({ fresh: 6 });
  let people = null;
  const gemini = mockGemini([ok()], {
    // While the background's 2nd request is answered, a person asks for a grade.
    onCall: async (n) => {
      if (n === 1) await people.record({ at: new Date(clockRef.t).toISOString(), model: PRIMARY_MODEL, status: 200 });
    },
  });
  const { ctx, clock } = context(db, { gemini, budget: { batch: 2 } });
  const clockRef = clock;
  people = createRequestLog({ db, job: "people-grade" });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "complete");
  assert.ok(r.state.pauses >= 1, "the background paused");
  // Nothing was sent in the 10 minutes after the person's request.
  const personAt = Date.parse(String((await db.execute("SELECT at FROM gemini_requests WHERE job = 'people-grade'")).rows[0].at));
  const after = (await db.execute("SELECT at FROM gemini_requests WHERE job = 'grade-new'")).rows.map((x) => Date.parse(String(x.at))).filter((t) => t > personAt);
  assert.ok(after.length >= 1);
  assert.ok(after.every((t) => t - personAt >= 10 * 60000), "background waits until people are done");
  assert.equal(r.summary.actual.pauses, r.state.pauses);
});

test("each stage has a wall-clock cap, and everything stops 30 minutes before the quota resets", async () => {
  // 1 request a minute; the run starts at 23:15 Pacific.
  const start = Date.parse("2026-11-11T07:15:00Z");
  // New grades get 5 minutes: the stage closes on its own time cap, and the run goes on.
  const capped = await setup({ fresh: 30 });
  const c = context(capped.db, { start, rpm: 1, gemini: mockGemini([ok()]), budget: { stages: { grade_new: { cap: 300, minutes: 5 } } } });
  const first = await drive(c.ctx, c.clock);
  const byKey = Object.fromEntries(first.summary.stages.map((s) => [s.key, s]));
  assert.match(byKey.grade_new.result, /time cap reached/);
  assert.ok(byKey.grade_new.requests <= 6);
  // With its usual 60 minutes, the same work runs into the hard stop at 23:30.
  const { db } = await setup({ fresh: 30 });
  const { ctx, clock } = context(db, { start, rpm: 1, gemini: mockGemini([ok()]) });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "stopped");
  assert.match(r.summary.stopped, /hard stop 30 minutes before the quota resets \(23:30 Pacific\)/);
  const hardStop = Date.parse("2026-11-11T07:30:00Z");
  assert.ok((await requestTimes(db)).every((t) => t < hardStop), "no request after 23:30 Pacific");
});

test("the hard stop follows daylight time: 23:30 PDT in summer", async () => {
  const { db } = await setup({ fresh: 40 });
  const start = Date.parse("2026-07-16T06:20:00Z"); // 23:20 PDT
  const { ctx, clock } = context(db, { start, rpm: 1, gemini: mockGemini([ok()]) });
  const r = await drive(ctx, clock);
  assert.match(r.summary.stopped, /23:30 Pacific/);
  assert.ok((await requestTimes(db)).every((t) => t < Date.parse("2026-07-16T06:30:00Z")));
});

test("a busy 3.5: bounded retries per request and per night, then the run stops as waiting, not failed", async () => {
  const { db } = await setup({ fresh: 10 });
  const gemini = mockGemini([busy]);
  const { ctx, clock } = context(db, { gemini, budget: { retryBudget: 5 } });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "stopped");
  assert.match(r.summary.stopped, /retry budget \(5 retries\) is used up/);
  assert.equal(r.summary.actual.retries, 5);
  // First call: 1 + 3 retries, then GeminiUnavailableError; second call: 1 + 2 retries hits the budget.
  assert.equal(gemini.calls.length, 7);
  // A busy model is not the site's fault: nothing is counted towards parking.
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM night_item_failures")).rows[0].n), 0);
});

test("a failed or stopped run never restarts itself the same night", async () => {
  const { db } = await setup({ fresh: 3 });
  const { ctx, clock } = context(db, { gemini: mockGemini([busy]), budget: { retryBudget: 1 } });
  await drive(ctx, clock);
  clock.t += 30 * 60000;
  const second = await drive(ctx, clock);
  assert.match(second.skipped.reason, /already started .* never restarts the same night/);
  const nights = await recentNights(db);
  assert.equal(nights.length, 1);
  assert.equal(nights[0].status, "stopped");
  assert.equal(nights[0].summary.stopped.includes("retry budget"), true);
});

test("circuit breaker: 5 failures in a row stop that stage for the night; the next stage still runs", async () => {
  const { db } = await setup({ fresh: 8 });
  // New grades get malformed answers; the content stage after them gets a good one.
  const gemini = mockGemini((n) => (n < 5 ? ok({ nonsense: true }) : ok()));
  const { ctx, clock } = context(db, { gemini });
  const r = await drive(ctx, clock);
  const byKey = Object.fromEntries(r.summary.stages.map((s) => [s.key, s]));
  assert.match(byKey.grade_new.result, /circuit breaker: 5 failures in a row/);
  assert.equal(byKey.grade_new.failed, 5);
  assert.equal(byKey.content.requests, 1);
  assert.equal(r.status, "complete");
});

test("an item failing 3 nights in a row is parked, listed, and not tried again", async () => {
  const { db, made } = await setup({ fresh: 2 });
  const bad = made.fresh[0];
  // Every request about the bad site gets a malformed answer.
  const night = async (start) => {
    const g = mockGemini([ok()]);
    const { ctx, clock } = context(db, { start, gemini: g });
    const malformed = JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"tier":"Z"}' }] } }] });
    ctx.fetchImpl = async (url, init) => (String(init.body).includes(bad) ? new Response(malformed, { status: 200 }) : g.fetchImpl(url, init));
    // Re-open the good site each night so there is always something to grade.
    await db.execute({ sql: "UPDATE portfolios SET ai_rubric = NULL WHERE url = ?", args: [made.fresh[1]] });
    return drive(ctx, clock);
  };
  const day = 86400000;
  const n1 = await night(T0);
  assert.deepEqual(n1.summary.parked, []);
  await night(T0 + day);
  const n3 = await night(T0 + 2 * day);
  assert.deepEqual(n3.summary.parked.map((p) => [p.job, p.item, p.nights]), [["grade-new", bad, 3]]);
  assert.match(n3.markdown, new RegExp(`Parked \\(failed on 3 nights in a row`));
  // Night 4: the parked site is not asked about.
  const before = Number((await db.execute("SELECT COUNT(*) AS n FROM gemini_requests")).rows[0].n);
  const n4 = await night(T0 + 3 * day);
  const after = Number((await db.execute("SELECT COUNT(*) AS n FROM gemini_requests")).rows[0].n);
  assert.equal(after - before, 1, "only the good site");
  assert.equal(n4.summary.stages.find((s) => s.key === "grade_new").failed, 0);
});

test("a gap night starts the count over", async () => {
  const { db, made } = await setup({ fresh: 1 });
  await ensureNightSchema(db);
  const f = (night) => recordItemFailure(db, { job: "grade-new", item: made.fresh[0], night, reason: "x", parkAfter: 3, now: T0 });
  assert.deepEqual(await f("2026-11-01"), { nights: 1, parked: false });
  assert.deepEqual(await f("2026-11-02"), { nights: 2, parked: false });
  assert.deepEqual(await f("2026-11-02"), { nights: 2, parked: false }, "the same night counts once");
  assert.deepEqual(await f("2026-11-04"), { nights: 1, parked: false }, "a night without a failure in between");
});

test("a spent daily quota is waiting for tomorrow, not a failure", async () => {
  const { db } = await setup({ fresh: 4, old31: 2 });
  const gemini = mockGemini([ok(), dailyQuota429]);
  const { ctx, clock } = context(db, { gemini });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "stopped");
  assert.match(r.summary.stopped, /daily quota is spent; the rest waits for tomorrow/);
  assert.equal(gemini.calls.length, 2, "it stops at the first 429 for the day");
  assert.ok(gemini.calls.every((c) => c.url.includes(PRIMARY_MODEL)), "never 3.1");
  assert.equal(r.summary.stages.find((s) => s.key === "content").result, "not reached");
});

test("a rejected key fails the run", async () => {
  const { db } = await setup({ fresh: 2 });
  const { ctx, clock } = context(db, { gemini: mockGemini([{ status: 403, text: "API key not valid" }]) });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "failed");
  assert.match(r.summary.stopped, /key was rejected/);
});

// The AI comparison job is retired (owner, 2026-12-13): the night has no stage that compares sites, and the
// only thing that moves a tier rating is a person's vote. The retired AI judge's old rows in the vote log
// (rater_type 'ai', production has 75) move nothing, deleted or not.
test("no AI stage: a night leaves tier_ratings as people's votes made it, and AI rows in votes move nothing", async () => {
  const { db } = await setup();
  await migrate(db);
  // Eight graded portfolios, members of the library.
  const sites = urls.slice(100, 108);
  for (const [k, url] of sites.entries()) {
    await db.execute({
      sql: `INSERT INTO portfolios (url, name, status, shot_key, captured_at, ai_rubric, page_text, facts) VALUES (?, ?, 'live', ?, '2026-11-01 00:00:00', ?, 'Hello', ?)`,
      args: [url, `P${k}`, `c${k}`, JSON.stringify({ tier: "B", is_portfolio: true, quality_score: 3.5, rubric_version: 2, model: PRIMARY_MODEL, judged_at: "2026-11-01T00:00:00.000Z" }), facts],
    });
  }
  let n = 0;
  const vote = (winner, loser, type, rater) =>
    db.execute({
      sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, created_at) VALUES (?, ?, ?, ?, ?, datetime('2026-11-01', ?))",
      args: [winner, loser, `${winner}\n${loser}\n${n}`, type, rater, `+${n++} seconds`],
    });
  // The AI judge's old votes: some against what people said, some for sites no person voted on.
  for (let k = 0; k < 6; k++) await vote(sites[1], sites[0], "ai", "ai:flash-lite");
  await vote(sites[0], sites[1], "human", "gh:1");
  await vote(sites[2], sites[3], "human", "gh:2");
  for (let k = 0; k < 6; k++) await vote(sites[4], sites[5], "ai", "ai:flash-lite");
  await vote(sites[6], sites[7], "anon", "anon:x");

  const ratings = async () =>
    (await db.execute("SELECT url, mu, sigma, rating, faceoffs, votes, wins, member, seeded FROM tier_ratings ORDER BY url")).rows.map((r) => ({ ...r }));
  const built = await refreshTiers(db, { now: T0 });
  assert.equal(built.library, 8);
  const before = await ratings();
  const row = (url) => before.find((r) => r.url === url);
  // People's votes moved four sites, each by one face-off; a person's win beats six AI votes the other way.
  assert.deepEqual(sites.map((u) => [Number(row(u).votes), Number(row(u).faceoffs)]), [[1, 1], [1, 1], [1, 1], [1, 1], [0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.deepEqual([Number(row(sites[0]).wins), Number(row(sites[1]).wins)], [1, 0]);
  // The vote is counted at once (mu), but one vote is short of PROVISIONAL_VOTES, so both places still come from their equal starting ratings.
  assert.ok(Number(row(sites[0]).mu) > Number(row(sites[1]).mu), "the person's winner is ahead, whatever the AI judge voted");
  assert.equal(Number(row(sites[0]).rating), Number(row(sites[1]).rating), "one vote does not move a place yet");

  // The night: no comparison is asked for, planned or stored, and no rating moves.
  const gemini = mockGemini([ok()]);
  const { ctx, clock } = context(db, { gemini });
  const r = await drive(ctx, clock);
  assert.equal(r.status, "complete");
  assert.deepEqual(r.summary.stages.map((s) => s.key), ["grade_new", "content", "library", "experiment"]);
  assert.ok(!(await jobsInOrder(db)).includes("compare"), "no comparison request");
  const tables = new Set((await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((x) => String(x.name)));
  for (const t of ["site_ratings", "rank_history", "ranking_runs", "comparisons", "rating_resets", "site_fingerprints"]) assert.ok(!tables.has(t), `${t} is not created by a night`);
  assert.deepEqual(await ratings(), before, "the night touched no tier rating");

  // With the AI rows deleted, the full rebuild gives the very same ratings: they counted for nothing.
  assert.equal((await db.execute("DELETE FROM votes WHERE rater_type = 'ai'")).rowsAffected, 12);
  await refreshTiers(db, { now: T0 });
  assert.deepEqual(await ratings(), before);
});

// A person's re-grade request (the owner's "Re-grade", lib/games/claims.mjs) asks for a new capture; the
// night grades the site once from a capture made after the request, then closes the request.
test("a re-grade request: graded once from a newer capture, first in the queue, then closed; an older capture waits", async () => {
  const { db, made } = await setup({ fresh: 1, old31: 2 });
  await db.batch(REGRADE_REQUEST_TABLES, "write");
  const [asked, waiting] = made.old31; // captured 2026-11-02 and 2026-11-03
  await db.execute({ sql: "INSERT INTO regrade_requests (url, requested_by, requested_at) VALUES (?, 'gh:1', '2026-10-15T00:00:00.000Z')", args: [asked] });
  await db.execute({ sql: "INSERT INTO regrade_requests (url, requested_by, requested_at) VALUES (?, 'gh:2', '2026-11-05T00:00:00.000Z')", args: [waiting] });
  const modelOf = async (url) => (await db.execute({ sql: "SELECT json_extract(ai_rubric, '$.model') AS m FROM portfolios WHERE url = ?", args: [url] })).rows[0].m;
  const statusOf = async (url) => (await db.execute({ sql: "SELECT status, done_at FROM regrade_requests WHERE url = ?", args: [url] })).rows[0];

  const first = context(db, { gemini: mockGemini([ok()]) });
  const r = await drive(first.ctx, first.clock);
  assert.equal(r.status, "complete");
  const graded = (await db.execute("SELECT item FROM gemini_requests WHERE job = 'grade-new' ORDER BY id")).rows.map((x) => String(x.item));
  assert.deepEqual(graded, [asked, made.fresh[0]], "the requested re-grade goes first, inside the grade_new cap");
  assert.equal(await modelOf(asked), PRIMARY_MODEL, "graded again on 3.5");
  const hist = (await db.execute("SELECT url, model FROM rubric_history")).rows.map((x) => [String(x.url), String(x.model)]);
  assert.deepEqual(hist, [[asked, BACKUP_MODEL]], "the old grade is kept in rubric_history");
  assert.equal(String((await statusOf(asked)).status), "done");
  assert.ok((await statusOf(asked)).done_at);
  // A request whose site has not been captured again since waits, its grade untouched.
  assert.equal(await modelOf(waiting), BACKUP_MODEL);
  assert.equal(String((await statusOf(waiting)).status), "pending");

  // The next night grades nothing again.
  const second = context(db, { start: T0 + 86400000, gemini: mockGemini([ok()]) });
  await drive(second.ctx, second.clock);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM gemini_requests WHERE job = 'grade-new'")).rows[0].n), 2);
  // Once the site is captured after its request, it is graded once too.
  await db.execute({ sql: "UPDATE portfolios SET captured_at = '2026-11-06 00:00:00' WHERE url = ?", args: [waiting] });
  const third = context(db, { start: T0 + 2 * 86400000, gemini: mockGemini([ok()]) });
  await drive(third.ctx, third.clock);
  assert.equal(await modelOf(waiting), PRIMARY_MODEL);
  assert.equal(String((await statusOf(waiting)).status), "done");
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM gemini_requests WHERE job = 'grade-new'")).rows[0].n), 3);
});

test("a re-grade request whose new screenshot is gone keeps the grade and closes the request as failed", async () => {
  const { db, made } = await setup({ old31: 1 });
  await db.batch(REGRADE_REQUEST_TABLES, "write");
  const [asked] = made.old31;
  await db.execute({ sql: "INSERT INTO regrade_requests (url, requested_by, requested_at) VALUES (?, 'gh:1', '2026-10-15T00:00:00.000Z')", args: [asked] });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]) });
  ctx.image = async () => "missing";
  await drive(ctx, clock);
  const g = JSON.parse(String((await db.execute({ sql: "SELECT ai_rubric FROM portfolios WHERE url = ?", args: [asked] })).rows[0].ai_rubric));
  assert.equal(g.model, BACKUP_MODEL, "the grade stays");
  assert.equal(String((await db.execute("SELECT status FROM regrade_requests")).rows[0].status), "failed");
});

test("parked items of removed stages are never reported, so they raise no 'parked' alert", async () => {
  const { db } = await setup();
  await ensureNightSchema(db);
  for (const [job, item] of [["grade-new", "https://a.dev"], ["grade-changed", "https://b.dev"], ["regrade", "https://c.dev"]]) {
    await db.execute({
      sql: "INSERT INTO night_item_failures (job, item, nights, last_night, reason, parked_at) VALUES (?, ?, 3, '2026-11-10', 'bad answer', '2026-11-11T05:00:00.000Z')",
      args: [job, item],
    });
  }
  assert.deepEqual((await parkedItems(db)).map((p) => [p.job, p.item]), [["grade-new", "https://a.dev"]]);
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]) });
  const r = await drive(ctx, clock);
  assert.doesNotMatch(r.markdown, /b\.dev|c\.dev/);
  assert.match(r.markdown, /grade-new: https:\/\/a\.dev/);
});

// A release deployed while a night is running: the Workflow resumes from its last step on the new code,
// with a state written by the old seven-stage list.
const closedStage = (key, job, result = "nothing waiting") => ({ key, job, label: key, requests: 0, ok: 0, failed: 0, skipped: 0, parked: [], result });
const jobsLogged = async (db) => (await db.execute("SELECT job FROM gemini_requests ORDER BY id")).rows.map((r) => String(r.job));

test("a run resumed on a new release with a removed stage open closes it as off and goes on with the stages that exist", async () => {
  const { db } = await setup({ fresh: 2 });
  const { ctx, clock } = context(db, { gemini: mockGemini([ok()]) });
  let state = await planNight(ctx, await startNight(ctx));
  // Old code had closed grade_new and opened grade_changed (old index 1).
  const t = new Date(clock.t).toISOString();
  state = {
    ...state,
    stages: [closedStage("grade_new", "grade-new", "done: nothing left")],
    stageIndex: 1,
    stage: { key: "grade_changed", job: "grade-changed", label: "Grade changed sites", night: state.night, startedAt: t, deadlineAt: new Date(clock.t + 30 * 60000).toISOString(), requests: 0, ok: 0, failed: 0, skipped: 0, consecutive: 0, parked: [], tried: [], result: null },
  };
  for (let n = 0; !state.done && n < 50; n++) state = (await runBatch(ctx, state)).state;
  assert.ok(state.done);
  assert.equal(state.status, "running", "not failed");
  assert.deepEqual(state.stages.map((s) => s.key), ["grade_new", "grade_changed", "content", "library", "experiment"], "each remaining stage once, in order");
  assert.match(state.stages[1].result, /off: this stage was removed by a release during the run/);
  assert.deepEqual(await jobsLogged(db), ["content"], "grade_new is not opened again");
});

test("a run resumed with an index from the old stage list never opens the wrong stage", async () => {
  const { db } = await setup({ fresh: 2 });
  const { ctx } = context(db, { gemini: mockGemini([ok()]) });
  let state = await planNight(ctx, await startNight(ctx));
  // Old code closed grade_new, grade_changed and compare and was about to open content (old index 3);
  // in the new list index 3 is the image library.
  state = { ...state, stages: [closedStage("grade_new", "grade-new"), closedStage("grade_changed", "grade-changed"), closedStage("compare", "compare")], stageIndex: 3, stage: null };
  for (let n = 0; !state.done && n < 50; n++) state = (await runBatch(ctx, state)).state;
  assert.ok(state.done);
  assert.deepEqual(state.stages.slice(3).map((s) => s.key), ["content", "library", "experiment"], "content runs, nothing is skipped or run twice");
  assert.deepEqual(await jobsLogged(db), ["content"]);
  assert.equal(nextStageIndex(state), -1);
});
