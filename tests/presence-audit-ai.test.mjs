// The presence audit's model half, without a model (lib/presence/audit,
// docs/PRESENCE-AUDIT.md): the one client module against a stand-in for the
// Anthropic SDK (what it sends, what it logs, when it asks again, and that it
// fails closed without a key), the answer schemas, and a whole audit run
// stage by stage with scripted answers over the recorded GitHub and site
// (tests/fixtures/presence-audit). No network, no key, no model call.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { fixture, replay } from "./fixtures/presence-audit/replay.mjs";
import Anthropic from "@anthropic-ai/sdk";
import { API_KEY_NAME, AUDIT_MODEL, FALLBACK_MODELS, JUDGE_MAX_MS, MODEL_MAX_OUTPUT, PRICES, PresenceAiError, RETRY_MAX_TOKENS, auditAiFromEnv, callCostUsd, contentBlocks, createAuditAi, usageTotals } from "../lib/presence/audit/ai.mjs";
import { AUDIT_MAX_USD, countedUsd } from "../lib/presence/audit/budget.mjs";
import { CRITERIA, SURFACES, aiKeys } from "../lib/presence/audit/criteria.mjs";
import { applyCritic } from "../lib/presence/audit/critic.mjs";
import { PASS_WITH_OPEN_FIX, lowerPassesWithOpenFixes } from "../lib/presence/audit/common.mjs";
import { applyAdvice } from "../lib/presence/audit/photo.mjs";
import { withBothNumbers } from "../lib/presence/audit/together.mjs";
import { createState, finishAudit, givenSurfaces, planAudit, runPresenceAudit, runStage, streamPresenceAudit } from "../lib/presence/audit/run.mjs";
import { SITE_EXTRA, TOGETHER_EXTRA, criticSchema, photoSchema, surfaceSchema, validate } from "../lib/presence/audit/schema.mjs";
import { expectedGain, makeCheck, overallScore, surfaceScore } from "../lib/presence/audit/score.mjs";

const NOW = new Date(fixture.recordedAt);
const picture = (width, height, rgb) => sharp({ create: { width, height, channels: 3, background: rgb } }).jpeg().toBuffer().then((b) => new Uint8Array(b));

/** What the SDK returns for one request, as a message. */
const message = (answer, more = {}) => ({ model: AUDIT_MODEL, stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }], usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...more });

/** A stand-in for the SDK client: answers in turn, and keeps what it was sent. */
function fakeSdk(answers) {
  const sent = [];
  let i = 0;
  return {
    sent,
    beta: {
      messages: {
        stream: (params, options) => {
          sent.push({ params, options });
          const next = answers[Math.min(i++, answers.length - 1)];
          return { finalMessage: async () => (typeof next === "function" ? next() : next) };
        },
      },
    },
  };
}

const SCHEMA = { type: "object", properties: { ok: { type: "boolean" }, note: { type: "string" } }, required: ["ok", "note"], additionalProperties: false };
const REQ = { stage: "site", system: "Judge.", parts: [{ type: "text", text: "Look." }], schema: SCHEMA };

test("fail closed: without the key there is no client and no audit", async () => {
  assert.equal(API_KEY_NAME, "ANTHROPIC_API_KEY");
  for (const env of [{}, { ANTHROPIC_API_KEY: "" }, { ANTHROPIC_API_KEY: "   " }, { ANTHROPIC_API_KEY: 42 }, { OTHER_KEY: "x" }]) {
    assert.throws(() => auditAiFromEnv(env), (e) => e instanceof PresenceAiError && e.code === "missing_key" && /ANTHROPIC_API_KEY is not set\. No audit was started\./.test(e.message));
  }
  assert.throws(() => createAuditAi(), (e) => e.code === "missing_key");
  assert.throws(() => createAuditAi({ apiKey: "" }), (e) => e.code === "missing_key");
  // The environment's key cannot be swapped for a stand-in client through the options.
  assert.throws(() => auditAiFromEnv({}, { client: fakeSdk([]) }), (e) => e.code === "missing_key");
  // A key makes a client, and making one calls nothing.
  const ai = auditAiFromEnv({ ANTHROPIC_API_KEY: "test-key-never-sent" });
  assert.equal(ai.model, "claude-sonnet-5-6");
  assert.deepEqual(ai.calls, []);
});

test("the client: one structured request to the audit model, streamed, with fallbacks, logged with its cost", async () => {
  const sdk = fakeSdk([message({ ok: true, note: "fine" })]);
  const clock = [0, 0, 4200];
  const ai = createAuditAi({ client: sdk, now: () => clock.shift() ?? 9999 });
  const jpg = await picture(40, 30, { r: 1, g: 2, b: 3 });
  const answer = await ai.judge({ ...REQ, parts: [{ type: "text", text: "Look." }, { type: "image", image: { id: "shot-1", label: "first screen", mediaType: "image/jpeg", data: jpg, width: 40, height: 30 } }, { type: "image", image: { id: "by-url", label: "avatar", url: "https://example.org/a.png" } }] });
  assert.deepEqual(answer, { ok: true, note: "fine" });

  const { params, options } = sdk.sent[0];
  assert.equal(params.model, "claude-sonnet-5-6");
  // The model's own default effort is "medium", so it is always said.
  assert.deepEqual(params.output_config, { effort: "high", format: { type: "json_schema", schema: SCHEMA } });
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(params.fallbacks, "default");
  assert.equal(params.system, "Judge.");
  assert.ok(!("thinking" in params) && !("temperature" in params) && !("tool_choice" in params), "nothing the model rejects is sent");
  assert.equal(params.max_tokens, 32000);
  const { signal, ...rest } = options;
  assert.deepEqual(rest, { timeout: 600000, maxRetries: 0 }, "the SDK's own timeout, and none of its hidden retries: each could cost money nobody counts");
  assert.ok(signal instanceof AbortSignal, "and a limit on the whole answer, which the SDK's timeout does not cover");
  const content = params.messages[0].content;
  assert.deepEqual(content.map((b) => b.type), ["text", "text", "image", "text", "image"]);
  assert.equal(content[1].text, 'Image id "shot-1" (first screen, 40x30px):', "every picture is announced by its id, so the answer can point at it");
  assert.deepEqual(content[2].source, { type: "base64", media_type: "image/jpeg", data: Buffer.from(jpg).toString("base64") });
  assert.deepEqual(content[4].source, { type: "url", url: "https://example.org/a.png" });

  // 1000 in at $2 and 500 out at $10 per million = $0.002 + $0.005 = $0.007
  const { atMostUsd, ...logged } = ai.calls[0];
  assert.deepEqual([ai.calls.length, logged], [1, { stage: "site", model: "claude-sonnet-5-6", servedBy: "claude-sonnet-5-6", attempt: 1, ms: 4200, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, images: 2, usd: 0.007, stopReason: "end_turn", ok: true }]);
  // The most it could cost: 32,000 out at $10 per million, and again (a second model's answer) = $0.64, and what it reads:
  // a small picture, one of unknown size (4,784 tokens) and little text.
  assert.ok(atMostUsd > 0.64 + 0.004 * 4.784 && atMostUsd < 0.68, `$${atMostUsd}`);
  assert.deepEqual(contentBlocks([{ type: "text", text: "a" }]), [{ type: "text", text: "a" }]);
});

test("the client: an answer that is cut off or does not fit is asked for once more, then given up on", async () => {
  // Not JSON, then right.
  let sdk = fakeSdk([message("{\"ok\": tr", { stop_reason: "max_tokens" }), message({ ok: true, note: "second time" })]);
  let ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  assert.deepEqual(await ai.judge(REQ), { ok: true, note: "second time" });
  assert.deepEqual(ai.calls.map((c) => [c.attempt, c.ok, c.stopReason]), [[1, false, "max_tokens"], [2, true, "end_turn"]]);
  assert.match(ai.calls[0].error, /^invalid_answer: The model's answer was cut off before it finished\./);
  assert.equal(usageTotals(ai.calls).usd, 0.014, "both attempts were billed, and both are counted");

  // Wrong shape twice: thrown, with the reason, and nothing invented in its place.
  sdk = fakeSdk([message({ ok: "yes", note: "x", extra: 1 })]);
  ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e instanceof PresenceAiError && e.code === "invalid_answer" && /did not fit its schema: \$\.ok: expected boolean, got string; \$\.extra: not an allowed field/.test(e.message));
  assert.equal(sdk.sent.length, 2);
  assert.equal(ai.calls.length, 2);

  // No retries asked for: one attempt.
  sdk = fakeSdk([message("nope")]);
  ai = createAuditAi({ client: sdk, answerRetries: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e.code === "invalid_answer" && /was not JSON/.test(e.message));
  assert.equal(sdk.sent.length, 1);
});

test("the client: an answer the API gave up on is a failed call, asked for once more and never read", async () => {
  // The text parses and fits, and still is not the answer: the API says so.
  const gaveUp = (more = {}) => message({ ok: true, note: "looks fine" }, { stop_reason: "schema_enforcement_failed", ...more });
  let sdk = fakeSdk([gaveUp(), message({ ok: true, note: "the real one" })]);
  let ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  assert.deepEqual(await ai.judge(REQ), { ok: true, note: "the real one" });
  assert.deepEqual(ai.calls.map((c) => [c.attempt, c.ok, c.stopReason]), [[1, false, "schema_enforcement_failed"], [2, true, "end_turn"]]);
  assert.match(ai.calls[0].error, /^invalid_answer: The model could not fit its answer to the schema\./);
  assert.equal(usageTotals(ai.calls).usd, 0.014, "it was billed all the same");
  assert.deepEqual(sdk.sent.map((s) => [s.params.max_tokens, s.params.output_config.effort]), [[32_000, "high"], [32_000, "high"]], "it did not run out of room, so it gets the same room again");

  // Twice, also with nothing in it: given up on.
  sdk = fakeSdk([gaveUp(), gaveUp({ content: [] })]);
  ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e instanceof PresenceAiError && e.code === "invalid_answer" && /could not fit its answer to the schema/.test(e.message));
  assert.equal(sdk.sent.length, 2);

  // Any other way to stop is not an answer either.
  ai = createAuditAi({ client: fakeSdk([message({ ok: true, note: "" }, { stop_reason: "some_new_reason" })]), answerRetries: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e.code === "invalid_answer" && /stopped before its answer was finished \(some_new_reason\)/.test(e.message));
});

test("the client: the answer is the last text, not what a model that declined part way left before it", async () => {
  const content = [{ type: "text", text: '{"ok": fal' }, { type: "fallback" }, { type: "text", text: '{"ok":true,"note":"whole"}' }];
  const ai = createAuditAi({ client: fakeSdk([message("", { model: FALLBACK_MODELS[0], content })]), answerRetries: 0 });
  assert.deepEqual(await ai.judge(REQ), { ok: true, note: "whole" });
});

test("the client: a cut-off answer is asked for again with more room and less thinking, never the same way", async () => {
  const cut = (more = {}) => message('{"ok": tr', { stop_reason: "max_tokens", usage: { input_tokens: 30_000, output_tokens: 32_000 }, ...more });
  let sdk = fakeSdk([cut(), message({ ok: true, note: "whole" })]);
  let ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  assert.deepEqual(await ai.judge(REQ), { ok: true, note: "whole" });
  assert.deepEqual(sdk.sent.map((s) => [s.params.max_tokens, s.params.output_config.effort]), [[32_000, "high"], [48_000, "medium"]]);
  assert.deepEqual(sdk.sent[0].params.messages, sdk.sent[1].params.messages, "the question is the same");
  assert.ok(RETRY_MAX_TOKENS <= MODEL_MAX_OUTPUT, "within what the model can write");

  // An answer that was whole but wrong needs no more room.
  sdk = fakeSdk([message("nope"), message({ ok: true, note: "" })]);
  await createAuditAi({ client: sdk, retryWaitMs: 0 }).judge(REQ);
  assert.deepEqual(sdk.sent.map((s) => [s.params.max_tokens, s.params.output_config.effort]), [[32_000, "high"], [32_000, "high"]]);
});

test("the client: the bigger retry keeps to the audit's ceiling and to the time a step has", async () => {
  // Cut off at 32,000 tokens after 30,000 in: $0.06 + $0.32 = $0.38. The retry could cost $0.06 + 48,000 x $10 per million = $0.54.
  const cut = () => message('{"ok": tr', { stop_reason: "max_tokens", usage: { input_tokens: 30_000, output_tokens: 32_000 } });
  const asks = async (roomUsd) => {
    const sdk = fakeSdk([cut(), message({ ok: true, note: "" })]);
    await createAuditAi({ client: sdk, retryWaitMs: 0 }).judge({ ...REQ, roomUsd }).catch((e) => assert.equal(e.code, "invalid_answer"));
    return sdk.sent.length;
  };
  assert.deepEqual([await asks(0.93), await asks(0.91)], [2, 1], "asked again only when its worst case still fits");

  // In an audit: the stages before have cost $1.25, so $0.75 is left of the $2 and a second try at $0.38 + $0.54 does not fit.
  assert.equal(AUDIT_MAX_USD, 2);
  const sdk = fakeSdk([cut()]);
  const state = createState(NOW);
  state.calls = [{ stage: "github", model: AUDIT_MODEL, servedBy: AUDIT_MODEL, attempt: 1, ms: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, images: 0, usd: 1.25, stopReason: "end_turn", ok: true }];
  await runStage({ subject: {}, resume: { text: "Ada Lovelace, engineer." } }, state, "resume", { ai: createAuditAi({ client: sdk, retryWaitMs: 0 }), fetcher: async () => null, now: () => NOW, log: () => {} });
  assert.equal(sdk.sent.length, 1);

  // Time: an attempt that used up the step's time is not followed by another, and a stuck one is stopped.
  let clock = 0;
  const slow = fakeSdk([() => ((clock += JUDGE_MAX_MS - 60_000), cut())]);
  await assert.rejects(createAuditAi({ client: slow, retryWaitMs: 0, now: () => clock }).judge(REQ), (e) => e.code === "invalid_answer");
  assert.equal(slow.sent.length, 1);
  const stuck = { beta: { messages: { stream: (_params, { signal }) => ({ currentMessage: { model: AUDIT_MODEL, usage: { input_tokens: 30_000, output_tokens: 1 } }, finalMessage: () => new Promise((_, no) => signal.addEventListener("abort", () => no(new Anthropic.APIUserAbortError()))) }) } } };
  const ai = createAuditAi({ client: stuck, maxMs: 20 });
  // Keeps the process awake: AbortSignal.timeout does not.
  const awake = setTimeout(() => {}, 5000);
  await assert.rejects(ai.judge(REQ), (e) => e.code === "unreachable");
  clearTimeout(awake);
  // It may be billed for all it was allowed to write, so that is what it is counted as: $0.06 + $0.32.
  assert.equal(ai.calls[0].usd, 0.38);
  assert.equal(countedUsd(ai.calls), 0.38);
});

test("a stage that still fails says plainly what happened, and the log says why without a word of the person's text", async () => {
  const input = { subject: { name: "Ada Lovelace" }, resume: { text: "Ada Lovelace. Secret Project Nightingale, engineer." } };
  const run = async (answers) => {
    const logged = [];
    const ai = createAuditAi({ client: fakeSdk(answers), retryWaitMs: 0 });
    const state = await runStage(input, createState(NOW), "resume", { ai, fetcher: async () => null, now: () => NOW, log: (event, data) => logged.push({ event, ...data }) });
    assert.ok(!/Nightingale|Lovelace/.test(JSON.stringify([logged, state.calls])), "nothing the person wrote is logged, nor kept in the log of calls");
    return { error: state.surfaces.resume.error, logged };
  };
  const cut = await run([message('{"summary": "Nightingale', { stop_reason: "max_tokens" })]);
  assert.equal(cut.error, "The AI's answer for this part came back unfinished or unusable, so there was nothing we could show you. This part is left out of your score, not marked down. Your next audit will try it again.");
  assert.deepEqual(cut.logged.map((l) => [l.event, l.stage, l.code, l.stops]), [["presence_audit.stage_failed", "resume", "invalid_answer", "max_tokens,max_tokens"]]);
  assert.match(cut.logged[0].detail, /cut off/);

  const wrong = await run([message({ summary: "s", verdicts: [{ criterion: "Nightingale", status: "pass", note: "", evidence: [] }], findings: [], caveats: [] })]);
  assert.match(wrong.logged[0].detail, /\$\.verdicts\[0\]\.criterion: not one of the allowed values/);
  assert.ok(!/schema|\$\./.test(wrong.error), "no inner workings in what the person reads");

  const api = await run([() => { throw new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "bad text: Nightingale" } }, "bad text: Nightingale", new Headers({ "request-id": "req_1" })); }]);
  assert.deepEqual([api.logged[0].code, api.logged[0].detail], ["api", "HTTP 400 invalid_request_error req_1"]);
  assert.match(api.error, /^The AI service did not accept our request\. That is a problem on our side, not with what you gave us\./);

  const auth = await run([() => { throw new Anthropic.AuthenticationError(401, {}, "no", new Headers()); }]);
  assert.ok(!auth.error.includes("ANTHROPIC_API_KEY"), "a person is not told the name of our key");

  // A fault in our own code: its message can quote what it choked on, so only its kind and place are logged.
  const logged = [];
  const ai = { model: "x", calls: [], judge: async () => JSON.parse("Nightingale") };
  const state = await runStage(input, createState(NOW), "resume", { ai, fetcher: async () => null, now: () => NOW, log: (event, data) => logged.push(data) });
  assert.match(state.surfaces.resume.error, /^Something went wrong on our side/);
  assert.match(logged[0].detail, /^SyntaxError at /);
  assert.ok(!JSON.stringify(logged).includes("Nightingale"));
});

test("the photo is judged as a picture: nothing asks what the person feels", async () => {
  assert.equal(CRITERIA.photo.find((c) => c.key === "expression_fit").text, "Your face is easy to see and the look fits your field.");
  assert.equal(CRITERIA.photo.find((c) => c.key === "expression_fit").weight, 1);
  const { ai, asked } = scriptedAi();
  await runStage(await ownerInput(), createState(NOW), "photo", { ai, fetcher: replay().fetcher, now: () => NOW });
  const said = `${asked[0].system}\n${asked[0].parts.map((p) => p.text ?? "").join("\n")}`.replaceAll("expression_fit", "");
  assert.ok(!/expression|mood|emotion|approachable|friendly/i.test(said));
  assert.match(said, /Do not infer or mention how anyone feels/);
});

test("the client: a refusal is reported, never retried; a fallback's answer is priced by the model that gave it", async () => {
  let sdk = fakeSdk([message("", { stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] })]);
  let ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e instanceof PresenceAiError && e.code === "refused" && /declined this request \(cyber\)/.test(e.message));
  assert.equal(sdk.sent.length, 1, "the same request is not sent again");
  assert.deepEqual([ai.calls[0].ok, ai.calls[0].stopReason], [false, "refusal"]);

  // Each model the question can be handed to: 1000 in, 500 out and 100k cache reads, which only the older one charges $0.20 a million for.
  const rescued = async (model) => {
    const out = createAuditAi({ client: fakeSdk([message({ ok: true, note: "rescued" }, { model, usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 100_000 } })]) });
    await out.judge(REQ);
    return [out.calls[0].model, out.calls[0].servedBy, out.calls[0].usd];
  };
  assert.deepEqual(FALLBACK_MODELS, ["claude-sonnet-5-5", "claude-sonnet-5"]);
  assert.deepEqual(await rescued("claude-sonnet-5-5"), ["claude-sonnet-5-6", "claude-sonnet-5-5", 0.017]);
  assert.deepEqual(await rescued("claude-sonnet-5"), ["claude-sonnet-5-6", "claude-sonnet-5", 0.027]);

  // Fallbacks can be turned off; then no beta is asked for.
  sdk = fakeSdk([message({ ok: true, note: "" })]);
  await createAuditAi({ client: sdk, fallbacks: false, effort: "xhigh", maxTokens: 9000 }).judge(REQ);
  assert.ok(!("betas" in sdk.sent[0].params) && !("fallbacks" in sdk.sent[0].params));
  assert.deepEqual([sdk.sent[0].params.output_config.effort, sdk.sent[0].params.max_tokens], ["xhigh", 9000]);

  // A model without a price is held at the dearest there is, never at nothing.
  sdk = fakeSdk([message({ ok: true, note: "" }, { model: "some-future-model" })]);
  ai = createAuditAi({ client: sdk, model: "some-future-model", fallbacks: false });
  await ai.judge(REQ);
  assert.equal(ai.calls[0].usd, null);
  assert.ok(ai.calls[0].atMostUsd > 1.6, "32,000 tokens at $50 a million");

  // No money for two answers: the question is asked of the audit's own model alone.
  sdk = fakeSdk([message({ ok: true, note: "" })]);
  await createAuditAi({ client: sdk }).judge({ ...REQ, roomUsd: 0.5 });
  assert.ok(!("fallbacks" in sdk.sent[0].params));

  // An error that is not the API's becomes ours, and is not asked for again.
  sdk = fakeSdk([() => { throw new Error("socket hang up"); }]);
  ai = createAuditAi({ client: sdk, retryWaitMs: 0 });
  await assert.rejects(ai.judge(REQ), (e) => e instanceof PresenceAiError && e.code === "api" && /socket hang up/.test(e.message));
  assert.equal(sdk.sent.length, 1);
  assert.match(ai.calls[0].error, /^api: /);
});

test("cost: priced per model, unknown models are unknown, totals add up", () => {
  assert.deepEqual(PRICES, {
    "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
    "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  });
  for (const model of [AUDIT_MODEL, ...FALLBACK_MODELS]) assert.ok(PRICES[model], `${model} has a price: without one every audit looks far too expensive`);
  const M = 1_000_000;
  assert.equal(callCostUsd(AUDIT_MODEL, { inputTokens: M, outputTokens: 0 }), 2);
  assert.equal(callCostUsd(AUDIT_MODEL, { inputTokens: 0, outputTokens: M }), 10);
  assert.equal(callCostUsd(AUDIT_MODEL, { inputTokens: 0, outputTokens: 0, cacheReadTokens: M }), 0.1);
  assert.equal(callCostUsd(AUDIT_MODEL, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: M }), 2.5, "a cache write costs 1.25 times the input");
  // The recorded real audit's tokens.
  assert.equal(callCostUsd(AUDIT_MODEL, { inputTokens: 75_932, outputTokens: 58_723 }), 0.739094);
  assert.equal(callCostUsd("some-future-model", { inputTokens: 5, outputTokens: 5 }), null);
  const call = (more) => ({ stage: "s", model: "m", servedBy: "m", attempt: 1, ms: 1000, inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 0, images: 0, usd: 0.5, stopReason: null, ok: true, ...more });
  assert.deepEqual(usageTotals([call({}), call({ usd: 0.25, ms: 500 })]), { calls: [call({}), call({ usd: 0.25, ms: 500 })], inputTokens: 210, outputTokens: 20, usd: 0.75, ms: 1500 });
  assert.equal(usageTotals([call({}), call({ usd: null })]).usd, null, "one call we cannot price makes the total unknown, not too low");
  assert.deepEqual(usageTotals([]), { calls: [], inputTokens: 0, outputTokens: 0, usd: 0, ms: 0 });
});

test("answer schemas: only what structured outputs accept, and every AI criterion is asked for", () => {
  const walk = (schema, path, visit) => {
    visit(schema, path);
    for (const [k, v] of Object.entries(schema.properties ?? {})) walk(v, `${path}.${k}`, visit);
    if (schema.items) walk(schema.items, `${path}[]`, visit);
    for (const [i, v] of (schema.anyOf ?? []).entries()) walk(v, `${path}|${i}`, visit);
  };
  const schemas = { ...Object.fromEntries(SURFACES.filter((s) => s !== "photo").map((s) => [s, surfaceSchema(s, { resolveIds: [`${s}.x`], extra: s === "site" ? SITE_EXTRA : s === "together" ? TOGETHER_EXTRA : {} })])), photo: photoSchema(["a", "b"], ["photo.size"]), critic: criticSchema(["site-1"]) };
  for (const [name, schema] of Object.entries(schemas)) {
    walk(schema, name, (s, path) => {
      if (s.type === "object") {
        assert.equal(s.additionalProperties, false, `${path}: closed`);
        assert.deepEqual(s.required, Object.keys(s.properties), `${path}: every field required`);
      }
      for (const banned of ["minimum", "maximum", "minLength", "maxLength", "pattern", "minItems", "maxItems", "$ref", "format"]) assert.ok(!(banned in s), `${path}: no ${banned}`);
    });
  }
  for (const s of SURFACES.filter((x) => x !== "photo")) assert.deepEqual(schemas[s].properties.verdicts.items.properties.criterion.enum, aiKeys(s));
  assert.deepEqual(schemas.photo.properties.photos.items.properties.verdicts.items.properties.criterion.enum, CRITERIA.photo.filter((c) => c.by === "ai").map((c) => c.key));
  assert.deepEqual(schemas.photo.properties.photos.items.properties.id.enum, ["a", "b"], "a verdict can only be about a picture that was sent");
  assert.deepEqual(schemas.critic.properties.decisions.items.properties.id.enum, ["site-1"]);
  // With no findings to review, the critic's id list is empty: the schema must still be one the API accepts.
  assert.deepEqual(criticSchema([]).properties.decisions.items.properties.id, { type: "string" });
});

test("validating an answer: the right shape passes, every wrong one says where", () => {
  const schema = surfaceSchema("together", { resolveIds: ["together.one_story"], extra: TOGETHER_EXTRA });
  const good = {
    summary: "One story, two employers.",
    verdicts: [{ criterion: "one_story", status: "partial", note: "n", evidence: [{ kind: "quote", source: "github", text: "Lobi", region: null }] }],
    findings: [{ title: "t", evidence: [{ kind: "screenshot", source: "s", text: "x", region: { x: 1, y: 2, w: 3, h: 4.5 } }], why_it_matters: "w", peer: { measured: false, text: "Not measured." }, fix: "f", copy_text: null, effort: "5min", then_effort: "1hour", resolves: ["together.one_story"] }],
    caveats: [],
    mismatches: [{ what: "employer", values: [{ where: "github", value: "Lobi" }] }],
  };
  assert.deepEqual(validate(schema, good), []);
  const broken = (change) => {
    const copy = structuredClone(good);
    change(copy);
    return validate(schema, copy);
  };
  assert.deepEqual(broken((a) => delete a.summary), ["$.summary: missing"]);
  assert.deepEqual(broken((a) => (a.score = 91)), ["$.score: not an allowed field"], "the model cannot hand us a score");
  assert.deepEqual(broken((a) => (a.verdicts[0].status = "excellent")), ['$.verdicts[0].status: "excellent" is not one of the allowed values']);
  assert.deepEqual(broken((a) => (a.verdicts[0].criterion = "cross_links")), ['$.verdicts[0].criterion: "cross_links" is not one of the allowed values'], "a criterion code decides is not the model's to answer");
  assert.deepEqual(broken((a) => (a.findings[0].effort = "2 days")), ['$.findings[0].effort: "2 days" is not one of the allowed values']);
  assert.deepEqual(broken((a) => (a.findings[0].resolves = ["site.links"])), ['$.findings[0].resolves[0]: "site.links" is not one of the allowed values']);
  assert.deepEqual(broken((a) => (a.findings[0].peer.measured = "no")), ["$.findings[0].peer.measured: expected boolean, got string"]);
  assert.deepEqual(broken((a) => (a.findings[0].evidence[0].region.w = "wide")), ["$.findings[0].evidence[0].region: matches none of the allowed shapes ($.findings[0].evidence[0].region.w: expected number, got string)"]);
  assert.deepEqual(broken((a) => (a.findings = "none")), ["$.findings: expected array, got string"]);
  assert.deepEqual(validate(schema, null), ["$: expected object, got null"]);
  assert.deepEqual(validate(schema, []), ["$: expected object, got array"]);
  assert.deepEqual(validate({ type: "number" }, NaN), ["$: not a finite number"]);
  assert.deepEqual(validate({ type: "integer" }, 1.5), ["$: expected integer, got number"]);
  assert.deepEqual(validate({ type: "number" }, 3), []);
});

// ---------------------------------------------------------------- a whole audit, scripted

const FINDING = (more) => ({ why_it_matters: "It is the first thing a visitor meets.", peer: { measured: false, text: "Not measured." }, copy_text: null, then_effort: null, resolves: [], ...more });
const verdicts = (surface, statuses) => aiKeys(surface).map((criterion, i) => ({ criterion, status: statuses[i], note: `${criterion} looked at.`, evidence: [] }));

/** Scripted answers, one per stage, each checked against the schema it was asked for. */
function scriptedAi() {
  const asked = [];
  const ANSWERS = {
    site: () => ({
      summary: "The work is real; the first screen undersells it.",
      five_second: { who: { answer: "partly", saw: "First name only." }, what: { answer: "yes", saw: "Full-stack developer who builds AI products." }, next: { answer: "no", saw: "Six equal links." } },
      verdicts: verdicts("site", ["partial", "pass", "pass", "pass", "partial"]),
      findings: [
        FINDING({ title: "Fix the dead donovangolf.com link", evidence: [{ kind: "measurement", source: "site.links", text: "https://donovangolf.com/ answered 503", region: null }], fix: "Remove the link or point it at a screenshot.", effort: "5min", resolves: ["site.links"] }),
        FINDING({ title: "You call yourself an award-winning engineer", evidence: [{ kind: "quote", source: "page text", text: "award-winning engineer of the decade", region: null }], fix: "Drop the claim.", effort: "5min" }),
        FINDING({ title: "Add testimonials", evidence: [{ kind: "measurement", source: "site.meta", text: "title is set", region: null }], fix: "Add three testimonials.", effort: "weekend" }),
        FINDING({ title: "Say your full name on the first screen", evidence: [{ kind: "quote", source: "page text", text: "Nathan Watkins", region: null }], fix: "Put your full name in the heading.", effort: "1hour", resolves: ["site.five_second"] }),
      ],
      caveats: ["No screenshots were given, so the first screen was judged from text."],
    }),
    github: () => ({
      summary: "Active, with six real pins; the profile itself is blank.",
      verdicts: verdicts("github", ["pass", "partial", "partial"]),
      findings: [FINDING({ title: "Your GitHub bio is empty", evidence: [{ kind: "quote", source: "github profile", text: "bio: null", region: null }], fix: "Write a one-line bio.", copy_text: "Full-stack developer in Los Angeles. AI apps and client sites.", effort: "5min", then_effort: "1hour", resolves: ["github.profile_basics", "github.same_story"] })],
      caveats: [],
    }),
    photo: () => ({
      summary: "A real headshot exists, but an illustration is what people see.",
      photos: [
        { id: "art", kind: "illustration", people: 1, description: "A watercolor portrait.", verdicts: verdicts("photo", ["fail", "pass", "partial", "pass", "partial"]) },
        { id: "headshot", kind: "photograph", people: 1, description: "A studio headshot.", verdicts: verdicts("photo", ["pass", "partial", "pass", "pass", "pass"]) },
      ],
      same_picture_groups: [],
      advice: [{ picture: "headshot", criterion: "none", text: "Use the studio headshot everywhere." }, { picture: "headshot", criterion: "framing", text: "Crop it tighter." }],
      verdict: "Use the headshot.",
      findings: [FINDING({ title: "Swap the watercolor for your headshot", evidence: [{ kind: "screenshot", source: "art", text: "a painted portrait, not a photo", region: null }, { kind: "screenshot", source: "not-a-picture-we-sent", text: "x", region: null }], fix: "Upload the headshot as your avatar.", effort: "5min", resolves: ["photo.real_photo", "photo.same_image"] })],
      caveats: [],
    }),
    together: () => ({
      summary: "Two employers, one person.",
      verdicts: verdicts("together", ["partial", "fail"]),
      mismatches: [{ what: "current employer", values: [{ where: "github", value: "Lobi Technologies Inc." }, { where: "site", value: "techforpros.com" }] }],
      findings: [
        FINDING({ title: "GitHub never says what your site says first", evidence: [{ kind: "quote", source: "github", text: "\"bio\": null", region: null }], fix: "Open both with the same sentence.", effort: "5min", resolves: ["together.one_story"] }),
        // False: the recorded site names that company as today's job, further down the page.
        FINDING({ title: "GitHub and your site name different employers", evidence: [{ kind: "quote", source: "github", text: "Lobi Technologies Inc.", region: null }], fix: "Change the company on GitHub to techforpros.com.", copy_text: "Company: techforpros.com", effort: "5min", resolves: ["together.one_story"] }),
      ],
      caveats: [],
    }),
    critic: () => ({
      headline: "Your work is strong and real. Fix the blank GitHub profile first.",
      decisions: [
        { id: "site-1", decision: "keep", reason: "none", note: "Measured.", rewrite: null },
        { id: "site-3", decision: "remove", reason: "generic", note: "Would apply to anyone.", rewrite: null },
        { id: "github-1", decision: "rewrite", reason: "none", note: "Tightened.", rewrite: { title: "GitHub says nothing about you", why_it_matters: "A recruiter lands here from your site.", fix: "Add a one-line bio.", copy_text: null } },
        { id: "photo-1", decision: "keep", reason: "none", note: "", rewrite: null },
      ],
      caveats: ["LinkedIn and your resume were not read."],
    }),
  };
  const calls = [];
  return {
    asked,
    ai: {
      model: "scripted",
      calls,
      judge: async (req) => {
        asked.push(req);
        const answer = ANSWERS[req.stage]();
        assert.deepEqual(validate(req.schema, answer), [], `the scripted ${req.stage} answer fits the schema asked for`);
        calls.push({ stage: req.stage, model: "scripted", servedBy: "scripted", attempt: 1, ms: 10, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, images: req.parts.filter((p) => p.type === "image").length, usd: 0.01, stopReason: "end_turn", ok: true });
        return answer;
      },
    },
  };
}

async function ownerInput() {
  return {
    subject: { name: "Nathan Watkins", goal: "job", field: "full-stack development" },
    site: { url: fixture.site },
    github: { login: fixture.login },
    photos: [
      { image: { id: "art", label: "watercolor portrait", data: await picture(460, 460, { r: 200, g: 180, b: 160 }) }, shownOn: ["GitHub avatar", "site hero"] },
      { image: { id: "headshot", label: "studio headshot", data: await picture(828, 828, { r: 90, g: 90, b: 100 }) }, shownOn: ["share card"], uploaded: true },
    ],
  };
}

test("planning: only the surfaces given, in the order they depend on each other", () => {
  assert.deepEqual(planAudit({ subject: {} }), []);
  assert.deepEqual(planAudit({ subject: {}, site: { url: "https://a.example" } }), ["site", "critic"], "one place alone has nothing to be compared with");
  assert.deepEqual(planAudit({ subject: {}, github: { login: "x" } }), ["github", "photo", "together", "critic"], "a GitHub account brings its avatar");
  assert.deepEqual(planAudit({ subject: {}, site: { url: "https://a.example" }, github: { login: "x" }, resume: { text: "r" }, linkedin: { export: { profile: "Headline\nx" } } }), ["site", "github", "photo", "resume", "linkedin", "together", "critic"]);
  assert.deepEqual(givenSurfaces({ subject: {}, resume: { text: "  " }, linkedin: { export: { profile: "" }, screenshots: [] } }), [], "an empty upload is not a surface");
});

test("a whole audit, stage by stage, with the state stored as JSON in between", async () => {
  const input = await ownerInput();
  const { ai, asked } = scriptedAi();
  const net = replay();
  const steps = [];
  const deps = { ai, fetcher: net.fetcher, fetchImpl: net.fetchImpl, now: () => NOW, onProgress: (s) => steps.push(s) };
  let state = createState(NOW);
  for (const stage of planAudit(input)) {
    // As a Workflow step or a database row would hold it: nothing but JSON survives.
    state = JSON.parse(JSON.stringify(await runStage(input, state, stage, deps)));
  }
  assert.deepEqual(state.done, ["site", "github", "photo", "together", "critic"]);
  const result = finishAudit(input, state, NOW);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, "the result is plain JSON");

  // Coverage: four of six read; the two not given say what to hand over, and count for nothing.
  assert.deepEqual([result.overall.surfacesRead, result.overall.surfacesTotal], [4, 6]);
  assert.deepEqual(SURFACES.map((s) => result.surfaces[s].status), ["read", "read", "read", "missing", "missing", "read"]);
  assert.match(result.surfaces.linkedin.needs, /LinkedIn can't be read from outside\. Upload your export/);
  assert.equal(result.surfaces.resume.score, null);
  assert.ok(result.surfaces.resume.checks.every((c) => c.status === "not_checked"));

  // Scores come from the checklists, by the documented formula, and from nowhere else.
  for (const s of ["site", "github", "photo", "together"]) assert.equal(result.surfaces[s].score, surfaceScore(result.surfaces[s].checks), s);
  // site: five_second 3*0.5 + best_work 3 + voice 2 + craft 2 + not_stale 1*0.5 + https 1 + links 0 (of 2) + meta 1 + alt 1 + domain_contact 1 = 13 of 17 = 76
  assert.equal(result.surfaces.site.score, 76);
  // github: pins 2 + readmes 3*0.5 + same_story 2*0.5 + basics 2*(1/3) + pin_metadata 2*(14/18) + activity 1 = 7.72 of 12 = 64
  assert.equal(result.surfaces.github.score, 64);
  // photo, as used (the watercolor): real 0 (of 3) + framing 2 + light 2*0.5 + background 1 + expression 0.5 + size 1 + same_image 2*(2/3) = 6.83 of 12 = 57
  assert.equal(result.surfaces.photo.score, 57);
  // the headshot, if it were everywhere: real 3 + framing 2*0.5 + light 2 + background 1 + expression 1 + size 1 + same_image 2 = 11 of 12 = 92
  assert.equal(result.surfaces.photo.potentialScore, 92);
  assert.deepEqual(result.surfaces.photo.advice, ["Use the studio headshot everywhere.", "Crop it tighter."]);
  // together: one_story 3*0.5 + same_identity 0 (of 3) + cross_links 2*(3/4) = 3 of 8 = 38
  // (the site links to GitHub and LinkedIn, and GitHub links back to the site, but not to LinkedIn)
  assert.equal(result.surfaces.together.score, 38);
  assert.match(result.surfaces.together.checks.find((c) => c.id === "together.cross_links").note, /^3 of 4 links between your places exist\. Missing: GitHub to LinkedIn\./);
  // overall: (30*76 + 20*64 + 15*57 + 10*38) / 75 = 4795 / 75 = 63.9 -> 64
  assert.equal(result.overall.score, 64);
  assert.equal(result.overall.score, overallScore(Object.fromEntries(SURFACES.map((s) => [s, result.surfaces[s].score]))).score);

  // Code's evidence check: an invented quote never reaches the person; a made-up image is dropped from a finding that has real evidence too.
  const removed = Object.fromEntries(result.critic.removed.map((r) => [r.title, r.reason]));
  assert.deepEqual(removed, { "Add testimonials": "generic", "You call yourself an award-winning engineer": "unsupported", "GitHub and your site name different employers": "wrong" });
  assert.match(result.critic.removed.find((r) => r.reason === "wrong").note, /^It said two places disagree, but the site has it too: ".*Lobi Technologies.*"\.$/, "the critic kept it, and code still takes a false difference out");
  const all = [...result.fixes, ...result.alsoWorthDoing];
  assert.deepEqual(all.find((f) => f.surface === "photo").evidence.map((e) => e.source), ["art"]);
  assert.ok(all.every((f) => f.evidence.length && f.evidence.every((e) => e.verified)));
  // The critic: one removed, one rewritten (its words, not its evidence or what it resolves), the rest as written.
  assert.deepEqual([result.critic.ran, result.critic.kept, result.critic.rewritten], [true, 5, 1]);
  const bio = all.find((f) => f.id === "github-1");
  assert.deepEqual([bio.title, bio.fix, bio.copyText, bio.effort, bio.thenEffort], ["GitHub says nothing about you", "Add a one-line bio.", "Full-stack developer in Los Angeles. AI apps and client sites.", "5min", "1hour"]);
  assert.deepEqual(bio.resolves, ["github.profile_basics", "github.same_story"]);
  assert.equal(result.headline, "Your work is strong and real. Fix the blank GitHub profile first.");

  // Order: what changes a hiring decision most. Every gain is the formula's, recomputed here (no two of these fixes claim one check).
  const checks = Object.fromEntries(["site", "github", "photo", "together"].map((s) => [s, result.surfaces[s].checks]));
  for (const f of all) assert.deepEqual([f.expectedGain, f.overallGain], [expectedGain(f.resolves, checks).bySurface, expectedGain(f.resolves, checks).overall], f.title);
  // Points overall, then times the pull (criteria.mjs HIRING_PULL), over the time (score.mjs EFFORT_COST):
  //   photo swap  real_photo 3 of 12 on 20% = 5, times 2; same_image 0.67 of 12 on 20% = 1.1, times 1: 11.1
  //   dead link   links 2 of 17 on 40% = 4.7, times 2 = 9.4
  //   full name   five_second 1.5 of 17 on 40% = 3.5, times 3, an hour (over 1.25) = 8.5
  //   bio         profile_basics 1.33 of 12 on 26.7% = 3, times 2; same_story 1 of 12 = 2.2, times 1: 8.1
  //   employer    one_story 1.5 of 8 on 13.3% = 2.5, times 1
  assert.deepEqual(all.map((f) => [f.id, f.overallGain]), [["photo-1", 6.1], ["site-1", 4.7], ["site-4", 3.5], ["github-1", 5.2], ["together-1", 2.5]]);
  // The photo swap: (3 + 0.67) of the photo's 12 = 31 points there, 6.1 overall.
  assert.deepEqual([result.fixes[0].expectedGain, result.fixes[0].overallGain], [{ photo: 31 }, 6.1]);
  assert.equal(result.fixes.length, 5);
  assert.deepEqual(result.alsoWorthDoing, []);

  // What the model was and was not given.
  assert.deepEqual(asked.map((r) => r.stage), ["site", "github", "photo", "together", "critic"]);
  const text = (req) => req.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  assert.match(text(asked[0]), /- site\.links \[fail\] No broken links\. 1 of 35 links broken: https:\/\/donovangolf\.com\/ \(503\)/, "the measured facts are handed over as settled");
  assert.match(text(asked[1]), /bio: null/);
  assert.match(text(asked[1]), /Text block "site text" \(/, "GitHub is compared with the site the earlier stage read");
  assert.deepEqual(asked[2].parts.filter((p) => p.type === "image").map((p) => p.image.id), ["art", "headshot"]);
  assert.ok(!net.requests.some((r) => r.includes("avatars")), "a GitHub avatar was given, so none is fetched");
  assert.match(text(asked[3]), /"company": "Lobi Technologies Inc\."/);
  assert.match(text(asked[4]), /### site-3 \(site\)\nTitle: Add testimonials/);
  assert.ok(!text(asked[4]).includes("award-winning"), "the critic never sees what code already threw out");
  // The critic is told code's order, so its headline names the fix the list puts first.
  assert.match(text(asked[4]), /Code's order, by what changes a hiring decision most \(best first\): photo-1, site-1, site-4, github-1, together-2, together-1, site-3\./);
  // What code looked up stands under the finding it is about: the false employer, with the words it was found in.
  assert.match(text(asked[4]), /### together-2 \(together\)[\s\S]*Code's check:\n- GitHub's company "Lobi Technologies Inc\." is also in your site: "[^\n]*Lobi Technologies[^\n]*Present[^\n]*The two agree/);
  assert.match(text(asked[1]), /Looked up by code in the whole text of the other places:\n- GitHub's company "Lobi Technologies Inc\." is also on the site: /, "and the first pass is told before it writes");
  assert.match(text(asked[4]), /- https:\/\/donovangolf\.com does not load \(503\)\./);
  assert.ok(asked.every((r) => /Never invent facts about the person|second reader/.test(r.system)));

  // The narration: every stage starts, logs, and ends; the last step is "done".
  assert.deepEqual(result.steps, steps);
  assert.deepEqual(steps.map((s) => s.seq), steps.map((_, i) => i));
  assert.deepEqual(steps.filter((s) => s.kind === "surface_done").map((s) => [s.stage, s.score]), [["site", 76], ["github", 64], ["photo", 57], ["together", 38]]);
  assert.equal(steps.at(-1).kind, "done");
  assert.ok(steps.some((s) => s.by === "ai" && s.question === "Can a stranger say who you are, what you do and what to do next?"));
  assert.ok(steps.some((s) => s.by === "code" && /35 links checked\. 1 broken: 503/.test(s.log)));
  // The bill: five calls, each logged once.
  assert.deepEqual([result.usage.calls.length, result.usage.inputTokens, result.usage.outputTokens, result.usage.usd], [5, 5000, 500, 0.05]);
  // The whole audit's caveats are the second pass's; each place keeps its own.
  assert.deepEqual(result.caveats, ["LinkedIn and your resume were not read."]);
  assert.deepEqual(result.surfaces.site.caveats, ["No screenshots were given, so the first screen was judged from text."]);
  assert.equal(result.surfaces.github.caveats, undefined);
});

test("when a stage fails the audit goes on, says so, and scores only what was read", async () => {
  const input = await ownerInput();
  const { ai } = scriptedAi();
  const judge = ai.judge;
  ai.judge = async (req) => {
    if (req.stage === "github") throw new PresenceAiError("refused", "The model declined this request (no category given).");
    if (req.stage === "critic") throw new PresenceAiError("rate_limited", "The model API is rate limiting us, also after retries.");
    return judge(req);
  };
  const net = replay();
  const logged = [];
  const result = await runPresenceAudit(input, { ai, fetcher: net.fetcher, fetchImpl: net.fetchImpl, now: () => NOW, log: (_event, data) => logged.push([data.stage, data.detail]) });
  assert.equal(result.surfaces.github.status, "failed");
  assert.equal(result.surfaces.github.error, "The AI declined to look at this part. This part is left out of your score, not marked down. Your next audit will try it again.");
  assert.deepEqual(logged, [["github", "The model declined this request (no category given)."], ["critic", "The model API is rate limiting us, also after retries."]]);
  assert.equal(result.surfaces.github.score, null);
  assert.deepEqual([result.overall.surfacesRead, Object.keys(result.overall.weights).sort()], [3, ["photo", "site", "together"]]);
  // (30*76 + 15*57 + 10*score(together)) / 55, with together now comparing site and photo only.
  assert.equal(result.overall.score, overallScore({ site: 76, photo: 57, together: result.surfaces.together.score }).score);
  // The critic did not run: the findings are kept, unreviewed, and the result says so plainly.
  assert.equal(result.critic.ran, false);
  assert.ok([...result.fixes, ...result.alsoWorthDoing].some((f) => f.title === "Add testimonials"));
  assert.match(result.caveats[0], /^The second-pass review could not run, so these findings have not been through it\. The AI service is taking no more requests from us right now\. That is a problem on our side, not with what you gave us\.$/);
  assert.match(result.headline, /^3 of 6 places read\./);
  assert.equal(result.steps.at(-1).kind, "done");
});

test("the audit as a stream: every step as it happens, then the result", async () => {
  const input = { subject: {}, site: { url: fixture.site } };
  const { ai } = scriptedAi();
  const events = [];
  for await (const e of streamPresenceAudit(input, { ai, fetcher: replay().fetcher, now: () => NOW })) events.push(e);
  assert.equal(events.at(-1).type, "result");
  const steps = events.filter((e) => e.type === "step").map((e) => e.step);
  assert.deepEqual(steps, events.at(-1).result.steps);
  assert.deepEqual([...new Set(steps.map((s) => s.stage))], ["site", "critic"]);
  assert.deepEqual([events.at(-1).result.overall.surfacesRead, events.at(-1).result.surfaces.together.status], [1, "missing"]);
});

test("the critic can only take away and reword", () => {
  const f = (id) => ({ id, surface: "site", title: `T ${id}`, evidence: [{ kind: "measurement", source: "site.links", text: "x", verified: true }], whyItMatters: "why", peerComparison: { measured: false, text: "" }, fix: "fix", copyText: "paste", effort: "5min", thenEffort: null, resolves: ["site.links"] });
  const critic = { ran: true, headline: "h", caveats: [], decisions: [
    { id: "a", decision: "remove", reason: "unkind", note: "About the person.", rewrite: null },
    { id: "b", decision: "rewrite", reason: "generic", note: "", rewrite: { title: "New", whyItMatters: "", fix: "New fix", copyText: null } },
    { id: "ghost", decision: "remove", reason: "wrong", note: "", rewrite: null },
  ] };
  const out = applyCritic([f("a"), f("b"), f("c")], critic);
  assert.deepEqual(out.removed, [{ title: "T a", surface: "site", reason: "unkind", note: "About the person." }]);
  assert.deepEqual(out.kept.map((k) => [k.id, k.title, k.whyItMatters, k.fix, k.copyText, k.effort, k.resolves, k.evidence.length]), [["b", "New", "why", "New fix", "paste", "5min", ["site.links"], 1], ["c", "T c", "why", "fix", "paste", "5min", ["site.links"], 1]]);
  assert.equal(out.rewritten, 1);
  assert.deepEqual(applyCritic([f("a")], null), { kept: [f("a")], removed: [], rewritten: 0 }, "no critic, nothing changed");
});

// ---------------------------------------------------------------- verdicts, findings and advice must agree

test("a pass with a fix open against it is not a full pass, so the fix keeps its worth", async () => {
  const checks = [
    makeCheck("site", "five_second", "pass", { note: "Clear." }),
    makeCheck("site", "voice", "pass", { note: "Sounds like a person." }),
    makeCheck("site", "links", "pass", { note: "35 links checked, none broken." }),
    makeCheck("site", "craft", "partial", { note: "Header overlaps." }),
  ];
  const lowered = lowerPassesWithOpenFixes(checks, ["site.five_second", "site.links", "site.craft"]);
  assert.equal(PASS_WITH_OPEN_FIX, 0.75);
  assert.deepEqual(lowered.map((c) => [c.id, c.status, c.value]), [["site.five_second", "partial", 0.75], ["site.voice", "pass", 1], ["site.links", "pass", 1], ["site.craft", "partial", 0.5]], "only the model's own passes move; a measured pass stays");
  assert.match(lowered[0].note, /^Clear\. A fix below is still open against this, so it does not count as a full pass\.$/);
  // five_second weighs 3 of the 9 here: 0.75 -> 1 is worth 100 * 0.75 / 9 = 8 points, where it was worth nothing.
  assert.deepEqual(expectedGain(["site.five_second"], { site: checks }).bySurface, {});
  assert.deepEqual(expectedGain(["site.five_second"], { site: lowered }).bySurface, { site: 8 });

  // In a run: the model passes "voice" and writes a fix against it. The stage lowers it, and the fix is ranked with a gain.
  const { ai } = scriptedAi();
  const judge = ai.judge;
  ai.judge = async (req) => {
    const answer = await judge(req);
    if (req.stage === "site") answer.findings.push(FINDING({ title: "Swap the slogan for a line of your own", evidence: [{ kind: "quote", source: "page text", text: "Nathan Watkins", region: null }], fix: "Replace the slogan.", effort: "5min", resolves: ["site.voice"] }));
    return answer;
  };
  const result = await runPresenceAudit({ subject: {}, site: { url: fixture.site } }, { ai, fetcher: replay().fetcher, now: () => NOW });
  const voice = result.surfaces.site.checks.find((c) => c.id === "site.voice");
  assert.deepEqual([voice.status, voice.value], ["partial", 0.75]);
  const fix = [...result.fixes, ...result.alsoWorthDoing].find((f) => f.title === "Swap the slogan for a line of your own");
  // voice weighs 2 of the site's 17 scored points: 12.5 of 17 = 73.5 with the fix open, 13 of 17 = 76.5 once it is done.
  assert.deepEqual([result.surfaces.site.score, fix.expectedGain], [74, { site: 3 }]);
  assert.ok(fix.overallGain > 0);
});

test("photo: a criterion cannot pass for a picture while the advice asks to change it", () => {
  const checks = [makeCheck("photo", "real_photo", "pass", { note: "A photograph." }), makeCheck("photo", "framing", "pass", { note: "Head and shoulders." }), makeCheck("photo", "light", "pass", { note: "Soft." }), makeCheck("photo", "size", "pass", { note: "828x828px." })];
  const advice = [
    { picture: "headshot", criterion: "framing", text: "Leave about 5% of the frame above the hair." },
    { picture: "headshot", criterion: "none", text: "Use it on GitHub." },
    { picture: "art", criterion: "light", text: "Brighten the painting." },
    { picture: "headshot", criterion: "size", text: "Export it larger." },
  ];
  const out = applyAdvice(checks, advice, "headshot");
  assert.deepEqual(out.map((c) => [c.id, c.status, c.value]), [["photo.real_photo", "pass", 1], ["photo.framing", "partial", 0.75], ["photo.light", "pass", 1], ["photo.size", "pass", 1]], "advice about another picture, about no criterion, or against a measured check changes nothing");
  assert.match(out[1].note, /^Head and shoulders\. Not a full pass: the advice asks for a change here \("Leave about 5% of the frame above the hair\."\)\.$/);
  // real 3 + framing 2*0.75 + light 2 + size 1 = 7.5 of 8 = 94, where four passes were 100.
  assert.deepEqual([surfaceScore(checks), surfaceScore(out)], [100, 94]);
  assert.deepEqual(applyAdvice(checks, [], "headshot"), checks);
});

// ---------------------------------------------------------------- a second site, and numbers that disagree

test("another site of the same person is read alongside: its links, its text and its first screen", async () => {
  const pages = {
    "https://main.example/": `<html><head><title>Ada Lovelace</title></head><body><h1>Ada Lovelace</h1><p>I have shipped 2,000+ engine programs.</p><a href="https://other.example/">My other site</a><a href="https://main.example/gone">Old page</a></body></html>`,
    "https://other.example/": `<html><head><title>Ada builds</title></head><body><h1>Ada builds</h1><p>Hiring? See my 1,700+ engine programs.</p><a href="https://other.example/dead">A dead link</a></body></html>`,
  };
  const fetcher = async (url) => ({ res: new Response(pages[url] ?? "", { status: url in pages ? 200 : /gone|dead/.test(url) ? 404 : 200 }), finalUrl: url });
  const { ai, asked } = scriptedAi();
  const judge = ai.judge;
  ai.judge = async (req) => {
    const answer = await judge(req);
    answer.findings = [FINDING({ title: "Two sites, two numbers", evidence: [{ kind: "quote", source: "other site other.example", text: "See my 1,700+ engine programs", region: null }], fix: "Use one number.", effort: "5min" })];
    return answer;
  };
  const input = { subject: { name: "Ada Lovelace" }, site: { url: "https://main.example/", also: [{ url: "https://other.example/", capture: { desktopTop: { id: "also-other", label: "other.example first screen", data: await picture(64, 48, { r: 9, g: 9, b: 9 }) } } }, { url: "https://unreachable.example/" }] } };
  const state = await runStage(input, createState(NOW), "site", { ai, fetcher: async (url, o) => (url.includes("unreachable") ? null : fetcher(url, o)), now: () => NOW });
  const site = state.surfaces.site;
  assert.equal(site.status, "read");
  const links = site.checks.find((c) => c.id === "site.links");
  assert.match(links.note, /^2 of 3 links broken: https:\/\/main\.example\/gone \(404\), https:\/\/other\.example\/dead \(404\)\./, "the links of both sites are checked");
  assert.deepEqual(site.facts.otherSites.map((o) => [o.url, o.title]), [["https://other.example/", "Ada builds"]]);
  assert.deepEqual(site.facts.numericClaims.map((c) => [c.source, c.value, c.thing]), [["site main.example", 2000, "programs"], ["site other.example", 1700, "programs"]]);
  assert.deepEqual(site.caveats.filter((c) => c.includes("unreachable")), ["unreachable.example could not be read: We couldn't reach that address (it didn't answer, or it points somewhere we don't visit)."]);
  const text = asked[0].parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  assert.match(text, /Text block "other site other\.example" \(another site of the same person, title "Ada builds"\. It is not scored/);
  assert.match(text, /- site\.links covers the links of 2 sites: main\.example, other\.example\./);
  assert.ok(asked[0].parts.some((p) => p.type === "image" && p.image.id === "also-other"));
  assert.equal(site.findings.length, 1, "a quote from the other site's text is evidence code can find");
});

test("together: numbers that differ between places are handed over as candidates the model must confirm", async () => {
  const claim = (source, value, quote) => ({ source, value, plus: true, thing: "portfolios", quote });
  const read = (id, facts) => ({ id, status: "read", source: id, summary: "s", checks: [], findings: [], facts, corpus: [], imageIds: [], caveats: [] });
  const state = createState(NOW);
  state.surfaces.site = read("site", { url: "https://a.example/", profiles: {}, numericClaims: [claim("site a.example", 2000, "2,000+ developer portfolios")] });
  state.surfaces.github = read("github", { login: "ada", blog: "", social: [], description: "ELO scoring for 1,700+ community-curated portfolios.", numericClaims: [claim("README of rank", 1700, "1,700+ community-curated portfolios"), { source: "README of rank", value: 60, plus: false, thing: "checks", quote: "60 checks" }] });
  const { ai, asked } = scriptedAi();
  const judge = ai.judge;
  ai.judge = async (req) => {
    const answer = await judge(req);
    answer.mismatches = [{ what: "how many portfolios", values: [{ where: "README of rank", value: "1,700+" }, { where: "site", value: "2,000+" }] }];
    answer.findings = [FINDING({ title: "Your README says 1,700+ portfolios, your site says 2,000+", evidence: [{ kind: "quote", source: "github", text: "ELO scoring for 1,700+ community-curated portfolios.", region: null }], fix: "Say 2,000+ in both.", effort: "5min", resolves: ["site.not_stale"] })];
    return answer;
  };
  const steps = [];
  const after = await runStage({ subject: {}, site: { url: "https://a.example/" }, github: { login: "ada" } }, state, "together", { ai, fetcher: async () => null, now: () => NOW, onProgress: (s) => steps.push(s) });
  const text = asked[0].parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  assert.match(text, /Number candidates \(code found these; confirm each before using it\):\n- "portfolios": README of rank says "1,700\+ community-curated portfolios"; site a\.example says "2,000\+ developer portfolios"/);
  assert.ok(!text.includes('"numericClaims"') && !text.includes("60 checks"), "only the numbers that disagree are handed over, not every claim");
  assert.ok(steps.some((s) => s.by === "code" && s.log === "1 numbers differ between places: portfolios"));
  const together = after.surfaces.together;
  assert.deepEqual(together.facts.numberCandidates.map((c) => [c.thing, c.values.map((v) => v.value)]), [["portfolios", [1700, 2000]]]);
  assert.deepEqual(together.findings.map((f) => [f.evidence.map((e) => [e.source, e.text]), f.resolves]), [[[["github", "ELO scoring for 1,700+ community-curated portfolios."], ["site a.example", "2,000+ developer portfolios"]], ["site.not_stale"]]], "the model quoted one side; code adds the number the other place gives, so the finding shows both");
  assert.deepEqual(withBothNumbers(together.findings[0], together.facts.numberCandidates), together.findings[0], "nothing is added twice");
  const other = { ...together.findings[0], evidence: [{ kind: "quote", source: "github", text: "bio: null" }] };
  assert.deepEqual(withBothNumbers(other, together.facts.numberCandidates), other, "a finding about something else is left alone");

  // The second pass removes that fix: the site's "nothing stale" pass, lowered while the fix was open, is a pass again.
  after.surfaces.site.checks = [makeCheck("site", "not_stale", "pass", { note: "Current." })];
  const open = finishAudit({ subject: {} }, { ...after, critic: null }, NOW);
  assert.deepEqual([open.surfaces.site.checks[0].status, open.surfaces.site.checks[0].value, [...open.fixes, ...open.alsoWorthDoing].map((f) => f.expectedGain)], ["partial", 0.75, [{ site: 25 }]]);
  const removed = finishAudit({ subject: {} }, { ...after, critic: { ran: true, headline: "h", caveats: [], decisions: [{ id: after.surfaces.together.findings[0].id, decision: "remove", reason: "wrong", note: "n", rewrite: null }] } }, NOW);
  assert.deepEqual([removed.surfaces.site.checks[0].status, removed.surfaces.site.score, removed.fixes.length], ["pass", 100, 0]);
  assert.equal(after.surfaces.site.checks[0].status, "pass", "the stored checklist is never changed");
});
