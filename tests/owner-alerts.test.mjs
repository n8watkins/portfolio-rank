// The owner alerts that repeat until resolved (pipeline/alerts.mjs),
// offline: a throwaway database. (People's grade requests, pipeline/people.mjs,
// are retired with the old visitor grader.)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { budgetPlan } from "../pipeline/budget.mjs";
import { activeAlerts, nightConditions, reconcileAlerts, tractionConditions } from "../pipeline/alerts.mjs";

function tempDb() {
  return createClient({ url: `file:${path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alerts-")), "db.sqlite")}` });
}

const summary = (over = {}) => ({
  night: "2026-11-10",
  estimate: { quotaLeft: 300 },
  stages: [{ key: "grade_new", label: "Grade new sites", result: "done: nothing left" }],
  parked: [],
  ...over,
});

test("alerts: each condition emails once a day, repeats every day while it holds, and clears", async () => {
  const db = tempDb();
  const sent = [];
  const email = { send: async (m) => sent.push(m) };
  const plan = budgetPlan();
  const bad = summary({
    estimate: { quotaLeft: 10 },
    stages: [{ key: "content", label: "Content", result: "circuit breaker: 5 failures in a row (last: x)" }],
    parked: [{ job: "grade-new", item: "https://x.dev", reason: "bad answer" }],
  });
  const conditions = nightConditions(bad, plan);
  assert.deepEqual(conditions.map((c) => c.key), ["quota-before-night", "circuit-breaker:content", "parked"]);
  const day1 = new Date("2026-11-11T05:00:00Z");
  const r1 = await reconcileAlerts(db, { conditions, now: day1, email, to: "owner@example.com" });
  assert.equal(r1.sent.length, 3);
  // Same day again: nothing more.
  const again = await reconcileAlerts(db, { conditions, now: new Date("2026-11-11T07:00:00Z"), email, to: "owner@example.com" });
  assert.equal(again.sent.length, 0, "never more than one email per condition per day");
  // Next day, the breaker cleared, the rest still holds: those repeat.
  const day2 = nightConditions(summary({ estimate: { quotaLeft: 10 }, parked: bad.parked }), plan);
  const r2 = await reconcileAlerts(db, { conditions: day2, now: new Date("2026-11-12T05:00:00Z"), email, to: "owner@example.com" });
  assert.deepEqual(r2.sent.sort(), ["parked", "quota-before-night"]);
  assert.deepEqual(r2.cleared, ["circuit-breaker:content"]);
  assert.equal(sent.length, 5);
  assert.match(sent[3].text, /repeats once a day until it clears/);
  assert.deepEqual((await activeAlerts(db)).map((a) => [a.key, a.sends]).sort(), [["parked", 2], ["quota-before-night", 2]]);
  // All clear.
  const r3 = await reconcileAlerts(db, { conditions: [], now: new Date("2026-11-13T05:00:00Z"), email, to: "owner@example.com" });
  assert.equal(r3.cleared.length, 2);
  assert.deepEqual(await activeAlerts(db), []);
});

test("alerts: with no email provider they are recorded and retried each day, never marked sent", async () => {
  const db = tempDb();
  const conditions = nightConditions(summary({ estimate: { quotaLeft: 0 } }), budgetPlan());
  const r = await reconcileAlerts(db, { conditions, now: new Date("2026-11-11T05:00:00Z"), email: null, to: null });
  assert.deepEqual(r.unsent, ["quota-before-night"]);
  const [a] = await activeAlerts(db);
  assert.equal(a.sends, 0);
  assert.equal(a.last_sent_day, null);
});

test("alerts: a traction level for human votes", async () => {
  const db = tempDb();
  await db.execute(`CREATE TABLE votes (id INTEGER PRIMARY KEY, rater_type TEXT, created_at TEXT)`);
  for (let i = 0; i < 4; i++) await db.execute({ sql: "INSERT INTO votes (rater_type, created_at) VALUES ('human', ?)", args: ["2026-11-10 20:00:00"] });
  await db.execute({ sql: "INSERT INTO votes (rater_type, created_at) VALUES ('ai', ?)", args: ["2026-11-10 20:00:00"] });
  const now = new Date("2026-11-11T05:00:00Z"); // 21:00 on Nov 10 Pacific
  const c = await tractionConditions(db, { now, levels: { humanVotes: 4 } });
  assert.deepEqual(c.map((x) => x.key), ["traction:human-votes"]);
  assert.match(c[0].title, /PortfolioRank is doing well/);
  assert.deepEqual(await tractionConditions(db, { now, levels: { humanVotes: 5 } }), []);
});
