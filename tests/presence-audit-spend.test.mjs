// What a presence audit may cost, and who pays when it fails
// (lib/presence/audit/budget.mjs, job.mjs, ai.mjs): the site's day is a real
// limit however many audits run at once, a request the API turned away costs
// nothing, and a failure on our side is never the person's. The job, its rows
// and the model client are the real code; the SDK under the client and the
// engine's stages are stand-ins, so nothing is sent and nothing is paid.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { AUDIT_MODEL, JUDGE_MAX_MS, PresenceAiError, createAuditAi } from "../lib/presence/audit/ai.mjs";
import { folderStore } from "../lib/presence/audit/artifacts.mjs";
import { AUDIT_MAX_USD, RESERVE_USD, SITE_AUDITS_PER_DAY, SITE_USD_PER_DAY, spendGate, spendToday, spentOn } from "../lib/presence/audit/budget.mjs";
import { CRITERIA } from "../lib/presence/audit/criteria.mjs";
import { sweepAudits } from "../lib/presence/audit/ending.mjs";
import { BUSY_POLL_MS, CAPTURE_POLL_MS, CAPTURE_WAIT_MS, MAX_STEPS, advance, runToEnd } from "../lib/presence/audit/job.mjs";
import { NOT_COUNTED, STALLED_MS, activeAudit, claimAudit, getAudit, getAuditLight, queueAudit, setCapture, startedToday } from "../lib/presence/audit/jobs.mjs";
import { makeCheck } from "../lib/presence/audit/score.mjs";
import { ownerResult } from "../lib/presence/audit/view.mjs";
import { createEmailGate, emailTransport } from "../lib/email/gate.mjs";
import { ensureProfile } from "../lib/presence/profile/store.mjs";

const T0 = Date.parse("2026-12-16T10:00:00Z");
const PLAN = ["github", "resume", "linkedin", "site", "photo", "together", "critic"];
const SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
const quick = { sleep: async () => {} };

async function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-spend-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
  return { db, store: folderStore(path.join(dir, "files")) };
}

async function start(db, raterId = "gh:1", { site = true, now = T0, email = null } = {}) {
  await ensureProfile(db, { raterId, login: raterId.replace(":", "-") });
  const plan = site ? PLAN : PLAN.filter((s) => s !== "site");
  return queueAudit(db, { raterId, plan, capture: site ? { status: "wanted", site: "https://ada.example/", also: [], env: "test", name: "Ada" } : null, notifyEmail: email, now });
}

const message = (usage) => ({ model: AUDIT_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: '{"ok":true}' }], usage: { cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage } });
/** An answer that costs `usd`: all of it output, at $10 a million tokens. */
const answer = (usd) => message({ input_tokens: 0, output_tokens: Math.round(usd * 100_000) });

/** A stand-in for the SDK's client: `reply(n)` gives the nth request's message, or throws. */
function fakeSdk(reply) {
  const sent = [];
  return {
    sent,
    beta: {
      messages: {
        stream: (params) => {
          sent.push(params);
          const n = sent.length;
          return { finalMessage: async () => reply(n) };
        },
      },
    },
  };
}

/** The API's own errors, as the SDK throws them. */
const apiError = (status, type, message, details) => Anthropic.APIError.generate(status, { type: "error", error: { type, message, ...(details ? { details } : {}) } }, undefined, new Headers({ "request-id": "req_1" }));
const REJECTED = {
  key: () => apiError(401, "authentication_error", "invalid x-api-key"),
  ownLimit: () => apiError(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."),
  workspaceLimit: () => apiError(400, "invalid_request_error", "You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."),
  billing: () => apiError(402, "billing_error", "There is an issue with your billing."),
  model: () => apiError(404, "not_found_error", `model: ${AUDIT_MODEL}`),
  tierCap: () => apiError(429, "rate_limit_error", "You have reached your API usage limits: ...", { error_code: "enforced_spend_limit_reached" }),
};
const fail = (make) => () => {
  throw make();
};

/** A stage as the engine runs one: a single question, and a place that could not be read when it fails. `asks` gives a stage's question. */
const askingStage = (asks = () => "Look.") => async (_input, prior, stage, deps) => {
  const state = { ...prior, done: [...prior.done], surfaces: { ...prior.surfaces }, steps: [...prior.steps], calls: [...prior.calls] };
  let error = null;
  try {
    await deps.ai.judge({ stage, system: "Judge.", parts: [{ type: "text", text: asks(stage) }], schema: SCHEMA });
  } catch (e) {
    error = e.message;
  }
  if (stage === "critic") state.critic = { ran: !error, headline: error ? "" : "Fine.", decisions: [], caveats: error ? [error] : [] };
  else {
    const checks = error ? [] : CRITERIA[stage].slice(0, 2).map((c) => makeCheck(stage, c.key, "pass", { note: "ok" }));
    state.surfaces[stage] = { id: stage, status: error ? "failed" : "read", source: stage, summary: "", checks, findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], ...(error ? { error } : {}) };
  }
  state.done.push(stage);
  return state;
};

function context({ db, store, sdk, clock = { t: T0 }, ...more }) {
  return {
    db,
    store,
    now: () => clock.t,
    runner: "test",
    runStage: askingStage(),
    deps: () => ({ ai: createAuditAi({ client: sdk, retryWaitMs: 0 }), fetcher: async () => null }),
    loadInput: async () => ({ subject: {}, github: { login: "ada" }, site: { url: "https://ada.example/" } }),
    startCapture: async () => ({ status: "none", reason: "this run has no browser" }),
    ...more,
  };
}

/** Everything a day's audits were billed, whatever the database says of it. */
const billed = (sdk, usd) => sdk.sent.length * usd;

// ---------------------------------------------------------------------------
// 1. The site's day
// ---------------------------------------------------------------------------

test("ten expensive audits at once cannot pass the site's day", async () => {
  const { db, store } = await fresh();
  assert.equal(SITE_USD_PER_DAY, 10);
  const sdk = fakeSdk(() => answer(0.3));
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push((await start(db, `gh:${i + 1}`)).id);
  await Promise.all(ids.map((id) => runToEnd(context({ db, store, sdk }), id, quick)));
  const spent = (await spendToday(db, { now: T0 })).usd;
  assert.ok(Math.abs(spent - billed(sdk, 0.3)) < 1e-6, "every call is written down");
  assert.ok(spent <= SITE_USD_PER_DAY, `spent $${spent}`);
  assert.ok(spent > SITE_USD_PER_DAY - 1, `and the day is not stopped far short of it: $${spent}`);
  for (const id of ids) assert.ok((await spentOn(db, id)) <= AUDIT_MAX_USD);
  const rows = await Promise.all(ids.map((id) => getAudit(db, id)));
  const left = rows.flatMap((r) => Object.values(r.result?.surfaces ?? {}).map((s) => s.error)).filter(Boolean);
  assert.ok(left.length && left.every((e) => /audits are used up/.test(e)), "a part left out for it says so");
});

test("a normal day fits: ten audits the size of the recorded one, at the same moment, all finish whole", async () => {
  const { db, store } = await fresh();
  // The recorded audit's five questions, with the tokens each really read and wrote, and a guess at the two it did not have.
  const recorded = JSON.parse(fs.readFileSync("tests/fixtures/presence-audit-run/state.json", "utf8")).calls;
  assert.equal(recorded.length, 5);
  const guess = { inputTokens: 2500, outputTokens: 2000 };
  const tokens = { resume: guess, linkedin: guess, ...Object.fromEntries(recorded.map((c) => [c.stage, c])) };
  // Four bytes of text to a token.
  const runStage = askingStage((stage) => "word".repeat(tokens[stage].inputTokens));
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push((await start(db, `gh:${i + 1}`)).id);
  const out = await Promise.all(
    ids.map((id) => {
      let n = 0;
      const sdk = fakeSdk(() => {
        const c = tokens[PLAN[n++]];
        return message({ input_tokens: c.inputTokens, output_tokens: c.outputTokens });
      });
      return runToEnd(context({ db, store, sdk, runStage }), id, quick);
    })
  );
  assert.deepEqual(out.map((o) => o.status), Array(10).fill("done"));
  for (const id of ids) {
    const { result } = await getAudit(db, id);
    assert.equal(result.critic.ran, true);
    assert.equal(result.overall.surfacesRead, 6);
    // 75,932 in at $2 and 58,723 out at $10 per million = $0.739094, and twice $0.025.
    assert.equal(await spentOn(db, id), 0.789094);
    assert.ok((await spentOn(db, id)) < RESERVE_USD, "what a start sets aside is enough for a normal audit");
  }
  assert.ok(Math.abs((await spendToday(db, { now: T0 })).usd - 7.89094) < 1e-6);
  assert.ok(SITE_AUDITS_PER_DAY * RESERVE_USD <= SITE_USD_PER_DAY, "the money is there for every audit the count lets start");
});

test("an audit only starts while the money for a normal one is still free", async () => {
  const { db } = await fresh();
  assert.equal(RESERVE_USD, 1);
  const { id } = await start(db);
  await claimAudit(db, id, { lease: "x", now: T0 });
  // Past its own ceiling, which only this test's own hand can do: $9.01 of the $10 is gone, then exactly $9.
  await spendGate(db, id).settle(0, 9.01);
  assert.deepEqual(await start(db, "gh:2"), { error: "site_limit" });
  await spendGate(db, id).settle(0, -0.01);
  assert.ok("id" in (await start(db, "gh:2")));
  assert.deepEqual(await start(db, "gh:3"), { error: "site_limit" }, "the one that runs keeps its dollar");
});

test("one audit's own ceiling holds before a question is asked, not after", async () => {
  const { db, store } = await fresh();
  assert.equal(AUDIT_MAX_USD, 2);
  const sdk = fakeSdk(() => answer(0.32));
  const { id } = await start(db);
  await runToEnd(context({ db, store, sdk }), id, quick);
  assert.ok((await spentOn(db, id)) <= AUDIT_MAX_USD);
  assert.equal(sdk.sent.length, 6, "a seventh question at up to $0.32 would not fit in $2");
  assert.match((await getAudit(db, id)).result.caveats.join(" "), /^This audit reached its size limit, so this part was left out\.$/, "and the part left out says why");
});

test("a runner that dies in the middle of a question leaves it counted at the most it can cost", async () => {
  const { db, store } = await fresh();
  const { id } = await start(db, "gh:1", { site: false });
  let asked;
  const inside = new Promise((ok) => (asked = ok));
  const never = { beta: { messages: { stream: () => ({ finalMessage: () => (asked(), new Promise(() => {})) }) } } };
  void advance(context({ db, store, sdk: never }), id);
  await inside;
  const held = await spentOn(db, id);
  assert.ok(held >= 0.64, `both models' answers, 32,000 tokens each: held $${held}`);
  // The audit is taken for lost: what it held stays in the day, and the lost runner may ask nothing more.
  assert.equal(await activeAudit(db, "gh:1", { now: T0 + STALLED_MS + 60_000 }), null);
  assert.equal(await spentOn(db, id), held);
  assert.equal((await spendToday(db, { now: T0 })).usd, held);
  assert.equal(await spendGate(db, id).hold(0.01), "ended");
});

test("the hold is the database's decision: at the same moment only what fits is let through", async () => {
  const { db } = await fresh();
  const ids = [];
  for (let i = 0; i < 10; i++) {
    const { id } = await start(db, `gh:${i + 1}`);
    await claimAudit(db, id, { lease: "x", now: T0 });
    ids.push(id);
  }
  const said = await Promise.all(ids.flatMap((id) => [spendGate(db, id).hold(0.75), spendGate(db, id).hold(0.75)]));
  assert.equal(said.filter((s) => s === "held").length, 13);
  const held = await Promise.all(ids.map((id) => spentOn(db, id)));
  assert.equal(held.reduce((a, b) => a + b, 0), 9.75, "thirteen holds of $0.75");
  assert.ok(said.filter((s) => s !== "held").every((s) => s === "day_limit"));
});

test("help from a second model is paid only from what no running audit still needs", async () => {
  const { db } = await fresh();
  const ids = [];
  for (let i = 0; i < 10; i++) {
    const { id } = await start(db, `gh:${i + 1}`);
    await claimAudit(db, id, { lease: "x", now: T0 });
    ids.push(id);
  }
  // The nine others keep $1 each, so $1 is this one's.
  assert.equal(await spendGate(db, ids[0]).hold(1.1, { spare: true }), "day_limit", "the others' share is not touched");
  assert.equal(await spendGate(db, ids[0]).hold(0.75, { spare: true }), "held");
  assert.equal(await spendGate(db, ids[0]).hold(0.4, { spare: true }), "day_limit");
  assert.equal(await spendGate(db, ids[0]).hold(0.4), "held", "the question itself still is asked");
});

// ---------------------------------------------------------------------------
// 2. Failures that cost nothing
// ---------------------------------------------------------------------------

for (const [name, make] of Object.entries(REJECTED)) {
  test(`the account is refused (${name}): one request, nothing counted, and an honest word`, async () => {
    const { db, store } = await fresh();
    const sdk = fakeSdk(fail(make));
    const { id } = await start(db);
    const out = await runToEnd(context({ db, store, sdk }), id, quick);
    assert.equal(out.status, "failed");
    assert.equal(sdk.sent.length, 1, "nothing more is asked");
    const row = await getAuditLight(db, id);
    assert.match(row.error, /not taking our requests right now\. That is a problem on our side/);
    assert.ok(row.error.endsWith(NOT_COUNTED));
    assert.equal(await startedToday(db, "gh:1", { now: T0 }), 0);
    assert.deepEqual([(await spendToday(db, { now: T0 })).audits, (await spendToday(db, { now: T0 })).usd], [0, 0]);
  });
}

test("the account is refused part way: the person's try comes back, and the money spent stays in the site's day", async () => {
  const { db, store } = await fresh();
  const sdk = fakeSdk((n) => (n < 3 ? answer(0.5) : fail(REJECTED.ownLimit)()));
  const { id } = await start(db);
  assert.equal((await runToEnd(context({ db, store, sdk }), id, quick)).status, "failed");
  assert.equal(sdk.sent.length, 3);
  assert.equal(await startedToday(db, "gh:1", { now: T0 }), 0);
  const day = await spendToday(db, { now: T0 });
  assert.deepEqual([day.audits, day.usd], [1, 1], "at what it cost, no longer at its reservation");
  assert.ok((await getAuditLight(db, id)).error.endsWith(NOT_COUNTED));
});

test("the account is refused at the very last question: the person keeps the audit that was already done", async () => {
  const { db, store } = await fresh();
  const sdk = fakeSdk((n) => (n < 7 ? answer(0.2) : fail(REJECTED.ownLimit)()));
  const { id } = await start(db);
  assert.equal((await runToEnd(context({ db, store, sdk }), id, quick)).status, "done");
  assert.equal((await getAudit(db, id)).result.critic.ran, false);
});

test("a request the API could not use costs nothing, and only its own part is lost", async () => {
  const { db, store } = await fresh();
  const bad = () => apiError(400, "invalid_request_error", "messages.0.content.1.image: could not process image");
  const sdk = fakeSdk((n) => (n === 1 ? fail(bad)() : answer(0.2)));
  const { id } = await start(db);
  assert.equal((await runToEnd(context({ db, store, sdk }), id, quick)).status, "done");
  assert.ok(Math.abs((await spentOn(db, id)) - 1.2) < 1e-6);
  // Every one refused: nothing read, nothing counted.
  const second = await start(db, "gh:2");
  assert.equal((await runToEnd(context({ db, store, sdk: fakeSdk(fail(bad)) }), second.id, quick)).status, "failed");
  assert.equal(await startedToday(db, "gh:2", { now: T0 }), 0);
});

test("an outcome nobody knows is counted at the most it can cost, each time it is asked", async () => {
  const lost = () => new Anthropic.APIConnectionError({ message: "gone" });
  for (const make of [lost, () => apiError(500, "api_error", "unexpected"), () => apiError(504, "timeout_error", "late")]) {
    const { db, store } = await fresh();
    const sdk = fakeSdk((n) => (n < 3 ? fail(make)() : answer(0.1)));
    const { id } = await start(db, "gh:1", { site: false });
    await advance(context({ db, store, sdk }), id);
    assert.equal(sdk.sent.length, 2, "asked once more, and no more often");
    assert.ok((await spentOn(db, id)) >= 3 * 0.32, "two models' answers for the first, one for the second");
  }
  // Too busy is a refusal: free, and worth waiting for.
  const { db, store } = await fresh();
  const sdk = fakeSdk((n) => (n < 4 ? fail(() => apiError(n === 1 ? 429 : 529, "overloaded_error", "busy"))() : answer(0.1)));
  const { id } = await start(db, "gh:1", { site: false });
  await advance(context({ db, store, sdk }), id);
  assert.equal(sdk.sent.length, 4);
  assert.equal(await spentOn(db, id), 0.1);
});

test("an answer that took a second model is counted for both", async () => {
  const sdk = fakeSdk(() => ({
    ...answer(0),
    model: "claude-sonnet-5",
    usage: {
      input_tokens: 1000,
      output_tokens: 1000,
      iterations: [
        { type: "message", model: AUDIT_MODEL, input_tokens: 1000, output_tokens: 10_000, cache_read_input_tokens: 100_000 },
        { type: "fallback_message", model: "claude-sonnet-5", input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 100_000 },
      ],
    },
  }));
  const ai = createAuditAi({ client: sdk });
  await ai.judge({ stage: "site", system: "Judge.", parts: [{ type: "text", text: "Look." }], schema: SCHEMA });
  // $0.002 + $0.10 + $0.01 of cache reads, and $0.002 + $0.01 + $0.02 of them: the older model reads its cache at twice the price.
  assert.equal(ai.calls[0].usd, 0.144);
});

// ---------------------------------------------------------------------------
// 3 and 4. Our own setup
// ---------------------------------------------------------------------------

test("a browser we could not start ends the audit before anything is asked, and costs the person nothing", async () => {
  for (const startCapture of [async () => ({ status: "broken", reason: "GITHUB_DISPATCH_TOKEN is not set" }), async () => { throw new Error("starting presence-capture.yml on GitHub failed: HTTP 401"); }]) {
    const { db, store } = await fresh();
    const sdk = fakeSdk(() => answer(0.2));
    const { id } = await start(db);
    assert.equal((await runToEnd(context({ db, store, sdk, startCapture }), id, quick)).status, "failed");
    assert.equal(sdk.sent.length, 0);
    const { error } = await getAuditLight(db, id);
    assert.match(error, /problem on our side, not with your site/);
    assert.ok(error.endsWith(NOT_COUNTED) && !/GITHUB|HTTP|token/i.test(error));
    assert.equal(await startedToday(db, "gh:1", { now: T0 }), 0);
    assert.equal((await spendToday(db, { now: T0 })).audits, 0);
  }
});

test("a capture we broke after money was spent is said on the result; a site that would not open is not our fault", async () => {
  const run = async (arrive, reply = () => answer(0.2)) => {
    const { db, store } = await fresh();
    const clock = { t: T0 };
    const sdk = fakeSdk(reply);
    const { id } = await start(db);
    const ctx = context({ db, store, sdk, clock, startCapture: async () => ({ status: "waiting", via: "test" }) });
    for (let i = 0; i < 4; i++) await advance(ctx, id);
    await arrive({ db, id, clock });
    const out = await runToEnd(ctx, id, quick);
    return { out, sdk, row: await getAudit(db, id), used: await startedToday(db, "gh:1", { now: T0 }) };
  };
  const failed = (error) => ({ db, id }) => setCapture(db, id, { status: "failed", error }, { now: T0 });
  const never = async ({ clock }) => void (clock.t += CAPTURE_WAIT_MS + 1000);
  for (const arrive of [never, failed("while storing the capture: Access Denied"), failed("while starting: nowhere to store the capture")]) {
    const { out, row } = await run(arrive);
    assert.equal(out.status, "done");
    assert.match(row.result.notice, /problem on our side, not with your site/);
    assert.equal(ownerResult(row.result).notice, row.result.notice, "and its owner is shown it");
  }
  for (const error of ["while opening the site: net::ERR_NAME_NOT_RESOLVED", "while starting: the address is not a public web address"]) {
    const { out, row } = await run(failed(error));
    assert.equal(out.status, "done");
    assert.equal(row.result.notice, undefined);
  }
  // Nothing was spent by the time we know: it ends there, uncharged.
  const free = await run(never, fail(() => apiError(400, "invalid_request_error", "no")));
  assert.equal(free.out.status, "failed");
  assert.equal(free.sdk.sent.length, 3);
  assert.equal(free.used, 0);
});

test("without the model key the browser is never started", async () => {
  const { db, store } = await fresh();
  let started = 0;
  const { id } = await start(db);
  const ctx = context({
    db,
    store,
    startCapture: async () => (started++, { status: "waiting", via: "test" }),
    deps: () => {
      throw new PresenceAiError("missing_key", "ANTHROPIC_API_KEY is not set.");
    },
  });
  assert.equal((await runToEnd(ctx, id, quick)).status, "failed");
  assert.equal(started, 0);
  assert.equal(await startedToday(db, "gh:1", { now: T0 }), 0);
});

// ---------------------------------------------------------------------------
// 5. The switch
// ---------------------------------------------------------------------------

test("switched off while an audit runs: no further question, no email, the try back, the money still counted", async () => {
  const { db, store } = await fresh();
  let on = true;
  // Off in the middle of the second question: that one is paid for, and nothing after it.
  const sdk = fakeSdk((n) => {
    if (n === 2) on = false;
    return answer(0.5);
  });
  const { id } = await start(db, "gh:1", { email: "ada@example.com" });
  const gate = createEmailGate({ db, transport: emailTransport({ SITE_ENV: "test", EMAIL_TRANSPORT: "outbox" }, { db }), secret: "test-secret-not-real", now: () => new Date(T0), log: () => {} });
  const ctx = context({ db, store, sdk, gate, siteUrl: "https://site.example", enabled: () => on });
  assert.equal((await runToEnd(ctx, id, quick)).status, "failed");
  assert.equal(sdk.sent.length, 2);
  const row = await getAuditLight(db, id);
  assert.match(row.error, /switched off/);
  assert.ok(row.error.endsWith(NOT_COUNTED));
  assert.equal(await startedToday(db, "gh:1", { now: T0 }), 0);
  assert.deepEqual([(await spendToday(db, { now: T0 })).audits, (await spendToday(db, { now: T0 })).usd], [1, 1]);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM email_outbox")).rows[0].n, 0);
  assert.equal(row.notify, false, "the address is erased all the same");
});

test("a second try of the same question is not asked once the switch is off", async () => {
  const { db, store } = await fresh();
  let on = true;
  const sdk = fakeSdk(() => {
    on = false;
    return { ...answer(0.5), content: [{ type: "text", text: "not json" }] };
  });
  const { id } = await start(db, "gh:1", { site: false });
  await runToEnd(context({ db, store, sdk, enabled: () => on }), id, quick);
  assert.equal(sdk.sent.length, 1);
  assert.match((await getAuditLight(db, id)).error, /switched off/);
});

test("a runner that still has the old setting is stopped through the database", async () => {
  const { db, store } = await fresh();
  const { id } = await start(db, "gh:1", { site: false, email: "ada@example.com" });
  let swept = false;
  const sdk = fakeSdk(() => answer(0.5));
  const mail = [];
  const gate = { send: async (m) => (mail.push(m), { sent: true }) };
  // The sweep of the new version runs while the old runner is between two stages.
  const ctx = context({ db, store, sdk, enabled: () => true });
  await advance(ctx, id);
  swept = (await sweepAudits({ db, store, gate, siteUrl: "x", enabled: () => false }, { now: T0 })) > 0;
  assert.ok(swept);
  assert.equal((await runToEnd(ctx, id, quick)).status, "failed");
  assert.equal(sdk.sent.length, 1);
  assert.match((await getAuditLight(db, id)).error, /switched off/);
  assert.deepEqual(mail, []);
});

// ---------------------------------------------------------------------------
// 6. The Workflow's steps
// ---------------------------------------------------------------------------

test("the Workflow has steps enough to outwait another runner's whole question and the capture", async () => {
  const { db, store } = await fresh();
  const clock = { t: T0 };
  const { id } = await start(db);
  const ctx = context({ db, store, clock, sdk: fakeSdk(() => answer(0.2)), startCapture: async () => ({ status: "waiting", via: "test" }) });
  // An earlier try of the first step is still at work, and keeps its hold for as long as one question may take.
  const until = T0 + JUDGE_MAX_MS;
  let n = 0;
  let out = { status: "continue" };
  for (; n < MAX_STEPS && (out.status === "continue" || out.status === "wait"); n++) {
    if (clock.t < until) await claimAudit(db, id, { lease: "earlier-try", now: clock.t });
    out = await advance(ctx, id);
    if (out.status === "wait") clock.t += out.ms;
  }
  assert.equal(out.status, "done", `after ${n} of ${MAX_STEPS} steps`);
  assert.ok(MAX_STEPS <= 1024, "within what Workflows allow one instance on any plan");
  assert.ok(BUSY_POLL_MS > 0 && CAPTURE_POLL_MS > 0);
});
