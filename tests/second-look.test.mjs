// A site GitHub's machine cannot connect to is failing only when Cloudflare's
// network cannot reach it either (pipeline/second-look.mjs; on 2026-12-21 the
// nightly check could not connect to 32 sites, and nearly all of them opened
// from anywhere else). Offline: a throwaway database, a simulated clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as health from "../pipeline/health.mjs";
import { REACHED, UNREACHABLE, answerSecondLooks, look } from "../pipeline/second-look.mjs";
import { runRecheck } from "../pipeline/recheck.mjs";
import { secondLookTick } from "../worker/second-look.ts";
import { PORTFOLIO_HTML, answer, freshDb, site } from "./helpers/door-night.mjs";

const quiet = () => {};
const H = 3600000;
const SLOW = "https://slow.example";
const NIGHT = Date.parse("2026-12-20T04:30:00Z");
const page = (url) => ({ status: 200, ok: true, url, text: async () => PORTFOLIO_HTML });
const timedOut = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("Connect Timeout Error"), { name: "ConnectTimeoutError", code: "UND_ERR_CONNECT_TIMEOUT" }) });

/** GitHub's side: SLOW never connects (while `state.blocked`), every other site works. */
async function setup() {
  const { db } = await freshDb();
  const others = Array.from({ length: 30 }, (_, i) => `https://filler-${i}.dev`);
  for (const u of [SLOW, ...others]) await site(db, u, { rubric: answer(true) });
  const state = { blocked: true };
  const fetchImpl = async (u) => {
    if (state.blocked && String(u).startsWith(SLOW)) throw timedOut();
    return page(u);
  };
  const render = async (u) => {
    if (state.blocked && u.startsWith(SLOW)) throw new Error(`page.goto: net::ERR_CONNECTION_TIMED_OUT at ${u}`);
    return { status: 200, finalUrl: `${u}/`, title: "Ann Lee | Engineer", text: "Ann Lee builds web apps. Projects, about and contact.", media: false, html: PORTFOLIO_HTML };
  };
  const feed = [SLOW, ...others].map((url) => ({ url, name: "Ann Lee" }));
  const nightly = (ms, extra = {}) => health.runHealthCheck({ db, feed, fetchImpl, render, now: new Date(ms), log: quiet, ...extra });
  const recheck = (ms) => runRecheck({ db, fetchImpl, render, now: new Date(ms), clock: () => ms, log: quiet });
  const cloudflare = (ms, status) =>
    secondLookTick(ms, { db, fetchImpl: async (u) => new Response("", { status: String(u).startsWith("https://example.com") ? 200 : status }) });
  const healthOf = async () => (await db.execute({ sql: "SELECT health FROM portfolios WHERE url = ?", args: [SLOW] })).rows[0].health;
  return { db, state, nightly, recheck, cloudflare, healthOf };
}

test("a site only GitHub cannot connect to is never failing, however many nights it goes on", async () => {
  const t = await setup();
  for (let night = 0; night < 5; night++) {
    const at = NIGHT + night * 24 * H;
    const s = await t.nightly(at);
    assert.equal(s.aborted ?? false, false, s.message);
    assert.notEqual(await t.healthOf(), "suspect");
    assert.notEqual(await t.healthOf(), "down");
    // Even an error page is the site answering.
    assert.deepEqual(await t.cloudflare(at + H, night % 2 ? 200 : 403), { asked: 1, reached: 1, unreachable: 0 });
  }
});

test("a site neither network can connect to still ends up hidden, and comes back when it works", async () => {
  const t = await setup();
  await t.nightly(NIGHT);
  assert.notEqual(await t.healthOf(), "suspect", "the first night only asks");
  await t.cloudflare(NIGHT + H, 522);
  const second = NIGHT + 24 * H;
  await t.nightly(second);
  assert.equal(await t.healthOf(), "suspect");
  // The hourly re-checks and Cloudflare's hourly tries, for two days.
  for (let h = 1; h <= 48; h++) {
    await t.recheck(second + h * H);
    await t.cloudflare(second + h * H + 60000, 522);
  }
  assert.equal(await t.healthOf(), "down");
  t.state.blocked = false;
  for (let h = 49; h <= 80; h++) await t.recheck(second + h * H);
  assert.equal(await t.healthOf(), "live");
});

test("an answer from days ago does not count, and a dry run asks nothing", async () => {
  const t = await setup();
  await health.ensureHealthTables(t.db);
  await t.nightly(NIGHT, { dryRun: true });
  assert.equal(Number((await t.db.execute("SELECT COUNT(*) AS n FROM second_looks")).rows[0].n), 0);
  await t.nightly(NIGHT);
  await t.cloudflare(NIGHT + H, 522);
  await t.nightly(NIGHT + 72 * H);
  assert.notEqual(await t.healthOf(), "suspect");
});

test("a refused connection is still a failure at once, with no question asked", async () => {
  const site_ = { url: SLOW, name: "Ann Lee" };
  const refused = await health.checkSite(site_, {
    fetchImpl: async () => {
      throw timedOut();
    },
    render: async () => {
      throw new Error(`page.goto: net::ERR_CONNECTION_REFUSED at ${SLOW}`);
    },
  });
  assert.deepEqual([refused.ok, Boolean(refused.noConnection)], [false, false]);
});

test("Cloudflare's own could-not-connect answers are unreachable, anything the site says is reached", async () => {
  const said = (status) => look(SLOW, { fetchImpl: async () => new Response(null, { status }) });
  for (const s of [521, 522, 523, 530]) assert.equal(await said(s), UNREACHABLE, String(s));
  for (const s of [200, 301, 403, 404, 500, 503, 525]) assert.equal(await said(s), REACHED, String(s));
  const threw = await look(SLOW, {
    fetchImpl: async () => {
      throw new Error("Network connection lost.");
    },
  });
  assert.equal(threw, UNREACHABLE);
});

test("when nothing at all answers from Cloudflare, nothing is recorded and the task reports it", async () => {
  const t = await setup();
  await t.nightly(NIGHT);
  const offline = async () => {
    throw new Error("Network connection lost.");
  };
  assert.equal((await answerSecondLooks(t.db, { fetchImpl: offline })).offline, true);
  await assert.rejects(secondLookTick(NIGHT + H, { db: t.db, fetchImpl: offline }), /nothing recorded/);
  assert.equal((await t.db.execute("SELECT answer FROM second_looks")).rows[0].answer, null);
});
