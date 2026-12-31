// @ts-check
// The one place the presence audit talks to a model. Every judgment call goes
// through judge(): one question, text and images in, an answer in a JSON
// Schema out (structured outputs), checked again by our own validate().
//
//   model      claude-sonnet-5-6 (owner's call, 2026-12-29: a quarter of what
//              Claude Fable 5.2 cost). Thinking is always on for it; depth is
//              set with effort ("high"; its own default is "medium").
//   key        read by name from the environment: ANTHROPIC_API_KEY. Without
//              it auditAiFromEnv throws PresenceAiError("missing_key") and no
//              audit starts: there is no code-only audit pretending to be a
//              full one, and no other provider to fall back to.
//   money      before every request the most it can cost is worked out and
//              asked for (JudgeRequest spend, or roomUsd without a database):
//              no room, no request. Afterwards it is told what it did cost. A
//              request the API turned away costs nothing; one whose outcome
//              nobody knows (a timeout, a lost connection, a 5xx) counts as
//              the most it can have cost.
//   retries    each one is a request of its own here, with its own place in
//              the log and the budget, so the SDK's hidden retries are off. Too
//              busy (409, 429, 529) is free and is asked again up to
//              busyRetries times; an unknown outcome once. An answer that is
//              cut off or does not fit its schema is asked for again
//              (answerRetries, default 1), also when the API itself gave up on
//              the schema (stop_reason "schema_enforcement_failed": HTTP 200,
//              billed, and nothing in it to be read). An answer cut off at
//              max_tokens would be cut off again, so that retry has more room
//              (RETRY_MAX_TOKENS) and spends less of it on thinking (one effort
//              level lower). None is made without time left for it.
//   account    a refusal that is about our account and not the question (the
//              key, billing, a spending limit, the model) throws "auth" or
//              "account" at once: every further question would end the same
//              way, so ./job.mjs asks none.
//   timeout    timeoutMs (10 minutes) for the API to begin answering, and
//              JUDGE_MAX_MS for one question with its retries: the SDK's own
//              timeout stops counting once a streamed answer has begun.
//   contacts   every text goes through redactContacts (redact.mjs) on its way
//              out, so no stage can send an email address or phone number.
//   refusals   the model's safety classifiers can decline a request (HTTP 200,
//              stop_reason "refusal"). Server-side fallbacks ("default") let
//              the API re-run a declined request on the model Anthropic
//              recommends for that category (FALLBACK_MODELS); the log's
//              servedBy names the model that answered. A request declined for
//              some categories, or once its answer has begun, comes back
//              declined all the same. Both attempts can be billed, so this is
//              only switched on when the budget has room for both. A request
//              that is still declined throws PresenceAiError("refused") and is
//              never retried as it is.
//   streaming  requests are streamed and collected (finalMessage), so a long
//              answer never trips an idle HTTP timeout.
//   log        every attempt is recorded with its tokens, time and cost
//              (calls, usageTotals): the audit result carries it.
//
// Fetch-based and free of Node-only APIs: it runs on the Worker as it does
// in scripts/presence-audit.mjs.
import Anthropic from "@anthropic-ai/sdk";
import { toBase64 } from "./image.mjs";
import { redactContacts } from "./redact.mjs";
import { validate } from "./schema.mjs";

/** @typedef {import("./types").AiCallLog} AiCallLog */
/** @typedef {import("./types").JudgeRequest} JudgeRequest */
/** @typedef {"missing_key" | "refused" | "invalid_answer" | "auth" | "account" | "rate_limited" | "unreachable" | "over_budget" | "stopped" | "api"} AiErrorCode */

export const AUDIT_MODEL = "claude-sonnet-5-6";
/** The models the API may hand a declined question to: the only two it accepts for the audit's model. */
export const FALLBACK_MODELS = ["claude-sonnet-5-5", "claude-sonnet-5"];
export const API_KEY_NAME = "ANTHROPIC_API_KEY";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** The most the audit's model, and each model it can fall back to, can write in one answer, thinking included (Anthropic's model table as of 2026-12-10). */
export const MODEL_MAX_OUTPUT = 128_000;
/** The room of an ordinary question. The longest answer of the recorded real audit took 17,187 tokens, on Claude Fable 5.2: not measured on the audit's model. */
export const FIRST_MAX_TOKENS = 32_000;
/** The room of the second try after an answer that did not fit the first. */
export const RETRY_MAX_TOKENS = 48_000;
/** One question with its retries ends within this: a Workflow step has 20 minutes (./jobs.mjs STEP_MAX_MS), and one that runs out is run, and billed, again. */
export const JUDGE_MAX_MS = 13 * 60_000;
/** With less time than this left, another try would only be cut off by the clock. */
const MIN_RETRY_MS = 3 * 60_000;
const EFFORT_LEVELS = /** @type {const} */ (["low", "medium", "high", "xhigh", "max"]);

/**
 * US dollars per million tokens (Anthropic's model table as of 2026-12-10;
 * check platform.claude.com/docs/en/about-claude/pricing before relying on
 * it). Cache writes cost 1.25x input; the audit does not cache today. Every
 * model of FALLBACK_MODELS is here, so a rescued call is priced by the model
 * that answered.
 * @type {Record<string, { input: number, output: number, cacheRead: number }>}
 */
export const PRICES = {
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
};
/** What a second model's answer is held at, before it is known which one it is: the dearest of them. */
const SECOND = {
  input: Math.max(...FALLBACK_MODELS.map((m) => PRICES[m].input)),
  output: Math.max(...FALLBACK_MODELS.map((m) => PRICES[m].output)),
};
/** What a model without a line above is held at: the dearest price in Anthropic's table. */
const UNPRICED = { input: 10, output: 50 };

/** The most visual tokens one image takes, also when its size is not known. */
const IMAGE_MAX_TOKENS = 4784;
/** Bytes of text to a token, on the low side: plain English is about four. */
const BYTES_PER_TOKEN = 2;
/** What the API adds of its own (the schema's instructions, the message frame), on the high side. */
const FRAME_TOKENS = 2000;

export class PresenceAiError extends Error {
  /**
   * @param {AiErrorCode} code
   * @param {string} message
   * @param {string} [detail] what to log in place of the message, when the message may quote the person's text
   */
  constructor(code, message, detail = message) {
    super(message);
    this.name = "PresenceAiError";
    this.code = code;
    this.detail = detail;
  }
}

const micros = (/** @type {number} */ usd) => Math.round(usd * 1e6) / 1e6;

/** What a call cost, or null when the answering model has no price here. */
export function callCostUsd(/** @type {string} */ model, /** @type {{ inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number }} */ u) {
  const p = PRICES[model];
  if (!p) return null;
  return micros((u.inputTokens * p.input + u.outputTokens * p.output + (u.cacheReadTokens ?? 0) * p.cacheRead + (u.cacheWriteTokens ?? 0) * p.input * 1.25) / 1e6);
}

/** What a finished message was billed: every attempt it took, a declined one that a second model answered included. Null when one of them has no price here. */
function billedUsd(/** @type {any} */ usage, /** @type {string} */ servedBy) {
  let usd = 0;
  for (const u of usage.iterations?.length ? usage.iterations : [usage]) {
    const one = callCostUsd(u.model ?? servedBy, {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    });
    if (one == null) return null;
    usd += one;
  }
  return micros(usd);
}

/**
 * Totals over a call log.
 * @param {AiCallLog[]} calls
 * @returns {import("./types").UsageLog}
 */
export function usageTotals(calls) {
  const sum = (/** @type {(c: AiCallLog) => number} */ f) => calls.reduce((n, c) => n + f(c), 0);
  return {
    calls,
    inputTokens: sum((c) => c.inputTokens + c.cacheReadTokens + c.cacheWriteTokens),
    outputTokens: sum((c) => c.outputTokens),
    usd: calls.some((c) => c.usd == null && (c.inputTokens || c.outputTokens)) ? null : Math.round(sum((c) => c.usd ?? 0) * 1e4) / 1e4,
    ms: sum((c) => c.ms),
  };
}

/**
 * The request's content: every image is announced by a line naming its id, so
 * the answer can point at it. Contact details are taken out of every text here,
 * whatever the stage did (redact.mjs). There is no way to send a document: a
 * file's text would go past that.
 * @param {JudgeRequest["parts"]} parts
 */
export function contentBlocks(parts) {
  /** @type {import("@anthropic-ai/sdk").default.Beta.BetaContentBlockParam[]} */
  const out = [];
  for (const p of parts) {
    if (p.type === "text") out.push({ type: "text", text: redactContacts(p.text) });
    else {
      const im = p.image;
      out.push({ type: "text", text: `Image id "${im.id}" (${redactContacts(im.label)}${im.width && im.height ? `, ${im.width}x${im.height}px` : ""}):` });
      if (im.data) out.push({ type: "image", source: { type: "base64", media_type: im.mediaType ?? "image/jpeg", data: toBase64(im.data) } });
      else out.push({ type: "image", source: { type: "url", url: String(im.url) } });
    }
  }
  return out;
}

/** The most tokens a request takes to read. */
function inputAtMost(/** @type {JudgeRequest} */ req, /** @type {string} */ system, /** @type {ReturnType<typeof contentBlocks>} */ content) {
  const text = [system, JSON.stringify(req.schema), ...content.map((c) => (c.type === "text" ? c.text : ""))].join("\n");
  let pictures = 0;
  for (const p of req.parts) {
    if (p.type !== "image") continue;
    const { width, height } = p.image;
    pictures += width && height ? Math.min(IMAGE_MAX_TOKENS, Math.ceil(width / 28) * Math.ceil(height / 28)) : IMAGE_MAX_TOKENS;
  }
  return Math.ceil(new TextEncoder().encode(text).length / BYTES_PER_TOKEN) + pictures + FRAME_TOKENS;
}

/**
 * The budget of a question asked without a database (scripts/presence-audit.mjs): the room it was given.
 * @param {number} room
 * @returns {import("./types").SpendGate}
 */
function roomGate(room) {
  let used = 0;
  return {
    hold: async (usd) => {
      if (used + usd > room) return "audit_limit";
      used += usd;
      return "held";
    },
    settle: async (held, usd) => {
      used += usd - held;
    },
  };
}

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

// What the API's errors mean (platform.claude.com/docs/en/api/errors and
// /rate-limits, read 2026-12-23).
/** Turned away before anything ran, so not billed. */
const REJECTED = [400, 401, 402, 403, 404, 409, 413, 422, 429, 529];
/** Too busy for us just now: free, and worth asking again. */
const BUSY = [409, 429, 529];

/**
 * Whether the API refused our account, and not just this question. A spending
 * limit the owner set arrives as a plain 400, and only its message says so;
 * the account tier's own limit arrives as a 429 with a code.
 */
function accountRefused(/** @type {any} */ e) {
  if (e.status === 402 || e.status === 404) return true;
  if (e.status === 429) return e.errorCode === "enforced_spend_limit_reached";
  return e.status === 400 && /^You have reached your specified .*usage limits|credit balance is too low/i.test(String(e.apiMessage ?? ""));
}

/** An SDK error as ours, most specific first. */
function asAiError(/** @type {unknown} */ e) {
  if (e instanceof PresenceAiError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new PresenceAiError("auth", `The model API refused the key in ${API_KEY_NAME} (${e.status}).`);
  if (e instanceof Anthropic.APIError && accountRefused(e))
    return new PresenceAiError("account", `The model API refused our account (${e.status}): ${String(e.apiMessage ?? e.type).slice(0, 200)}`);
  if (e instanceof Anthropic.RateLimitError) return new PresenceAiError("rate_limited", "The model API is rate limiting us, also after retries.");
  if (e instanceof Anthropic.APIConnectionError) return new PresenceAiError("unreachable", "The model API did not answer in time, also after a retry.");
  if (e instanceof Anthropic.APIUserAbortError) return new PresenceAiError("unreachable", "The model did not finish its answer in the time one question has.");
  if (e instanceof Anthropic.APIError)
    return new PresenceAiError("api", `The model API answered with an error (${e.status ?? "no status"}): ${String(e.message).slice(0, 300)}`, `HTTP ${e.status ?? "no status"} ${e.type ?? "no type"} ${e.requestID ?? "no request id"}`);
  return new PresenceAiError("api", `The model call failed: ${String(/** @type {any} */ (e)?.message ?? e).slice(0, 300)}`, `The model call failed: ${/** @type {any} */ (e)?.name ?? "unknown error"}`);
}

/**
 * Whether a request that failed before any answer is worth sending again, and as what.
 * @param {any} e
 * @returns {"busy" | "unknown" | null}
 */
function retryKind(e) {
  if (e?.headers?.get?.("x-should-retry") === "false") return null;
  if (BUSY.includes(e?.status)) return accountRefused(e) ? null : "busy";
  return e instanceof Anthropic.APIConnectionError || e?.status === 408 || e?.status >= 500 ? "unknown" : null;
}

/** Why a question was not asked. */
const NOT_ASKED = {
  audit_limit: () => new PresenceAiError("over_budget", "This audit reached its size limit, so this part was left out."),
  day_limit: () => new PresenceAiError("over_budget", "Today's audits are used up, so this part was left out."),
  ended: () => new PresenceAiError("stopped", "This audit is over, so nothing more is asked."),
  switched_off: () => new PresenceAiError("stopped", "Audits are switched off, so nothing more is asked."),
};

/** Why a message that is not a refusal still holds no answer, by its stop_reason. */
const UNFINISHED = /** @type {Record<string, string>} */ ({
  max_tokens: "The model's answer was cut off before it finished.",
  schema_enforcement_failed: "The model could not fit its answer to the schema.",
});

/** validate()'s problems without the values the model wrote, which can be the person's own words. */
const withoutValues = (/** @type {string[]} */ problems) => problems.slice(0, 3).map((p) => p.replace(/"(?:[^"\\]|\\.)*" is not one/g, "not one")).join("; ");

/**
 * The audit's model client.
 * @param {{
 *   apiKey?: string,
 *   client?: any,
 *   model?: string,
 *   effort?: "low" | "medium" | "high" | "xhigh" | "max",
 *   maxTokens?: number,
 *   retryMaxTokens?: number,
 *   timeoutMs?: number,
 *   maxMs?: number,
 *   busyRetries?: number,
 *   answerRetries?: number,
 *   retryWaitMs?: number,
 *   fallbacks?: boolean,
 *   now?: () => number,
 * }} options `client` stands in for the SDK in tests; otherwise `apiKey` is required
 * @returns {import("./types").AuditAi}
 */
export function createAuditAi({
  apiKey,
  client,
  model = AUDIT_MODEL,
  effort = "high",
  maxTokens = FIRST_MAX_TOKENS,
  retryMaxTokens = Math.max(maxTokens, RETRY_MAX_TOKENS),
  timeoutMs = 10 * 60 * 1000,
  maxMs = JUDGE_MAX_MS,
  busyRetries = 3,
  answerRetries = 1,
  retryWaitMs = 1500,
  fallbacks = true,
  now = Date.now,
} = {}) {
  if (!client && !(typeof apiKey === "string" && apiKey.trim())) {
    throw new PresenceAiError("missing_key", `The presence audit needs a model key: ${API_KEY_NAME} is not set. No audit was started.`);
  }
  // An explicit key always: the SDK would otherwise look for other credentials on its own.
  const sdk = client ?? new Anthropic({ apiKey, maxRetries: 0, timeout: timeoutMs });
  const price = PRICES[model] ?? UNPRICED;
  /** @type {AiCallLog[]} */
  const calls = [];

  /** @param {JudgeRequest} req */
  async function judge(req) {
    const content = contentBlocks(req.parts);
    const images = req.parts.filter((p) => p.type === "image").length;
    const system = redactContacts(req.system);
    let reads = inputAtMost(req, system, content);
    const gate = req.spend ?? roomGate(req.roomUsd ?? Infinity);
    const deadline = now() + maxMs;
    const left = { busy: busyRetries, unknown: 1, answer: answerRetries };
    /** @type {PresenceAiError | null} */
    let last = null;
    let room = maxTokens;
    let depth = effort;
    let help = fallbacks;
    for (let attempt = 1; ; attempt++) {
      // With a second model's help when there is money for both answers, and without it otherwise.
      const alone = micros((reads * price.input + room * price.output) / 1e6);
      const both = micros(alone + (reads * SECOND.input + room * SECOND.output) / 1e6);
      const helped = help && (await gate.hold(both, { spare: true })) === "held";
      const said = helped ? "held" : await gate.hold(alone);
      if (said !== "held") {
        const why = NOT_ASKED[said]();
        // No money for another try: what went wrong with the one before is the thing to say.
        throw why.code === "stopped" ? why : (last ?? why);
      }
      const atMost = helped ? both : alone;
      const started = now();
      /** @type {AiCallLog} */
      const log = { stage: req.stage, model, servedBy: model, attempt, ms: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, images, usd: 0, atMostUsd: atMost, stopReason: null, ok: false };
      calls.push(log);
      /** @type {any} */
      let stream = null;
      let ended = false;
      /** @type {"busy" | "unknown" | "answer" | null} */
      let again = null;
      let pause = retryWaitMs * 2 ** (attempt - 1);
      try {
        stream = sdk.beta.messages.stream(
          {
            model,
            max_tokens: room,
            system,
            messages: [{ role: "user", content }],
            output_config: { effort: depth, format: { type: "json_schema", schema: req.schema } },
            ...(helped ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
          },
          { timeout: timeoutMs, maxRetries: 0, signal: AbortSignal.timeout(Math.max(1, deadline - started)) }
        );
        const message = await stream.finalMessage();
        ended = true;
        log.ms = now() - started;
        log.servedBy = message.model ?? model;
        log.stopReason = message.stop_reason ?? null;
        log.inputTokens = message.usage?.input_tokens ?? 0;
        log.outputTokens = message.usage?.output_tokens ?? 0;
        log.cacheReadTokens = message.usage?.cache_read_input_tokens ?? 0;
        log.cacheWriteTokens = message.usage?.cache_creation_input_tokens ?? 0;
        log.usd = message.usage ? billedUsd(message.usage, log.servedBy) : null;
        if (message.stop_reason === "refusal") {
          throw new PresenceAiError("refused", `The model declined this request (${message.stop_details?.category ?? "no category given"}).`);
        }
        // Only a finished answer is read: anything else can hold JSON that parses and is not the answer.
        if (message.stop_reason !== "end_turn") {
          throw new PresenceAiError("invalid_answer", UNFINISHED[message.stop_reason] ?? `The model stopped before its answer was finished (${message.stop_reason ?? "no reason given"}).`);
        }
        let answer;
        try {
          // The last text block: a model that declined part way can have left text of its own before the answer.
          answer = JSON.parse((message.content ?? []).findLast((/** @type {any} */ b) => b.type === "text")?.text ?? "");
        } catch {
          throw new PresenceAiError("invalid_answer", "The model's answer was not JSON.");
        }
        const problems = validate(req.schema, answer);
        if (problems.length) throw new PresenceAiError("invalid_answer", `The model's answer did not fit its schema: ${withoutValues(problems)}`);
        log.ok = true;
        return answer;
      } catch (e) {
        const err = asAiError(e);
        log.ms ||= now() - started;
        const begun = ended ? null : stream?.currentMessage;
        if (begun?.usage) {
          // Stopped in the middle of an answer: it is billed, and the API never said for how much. Counted as the most it can be.
          log.servedBy = begun.model ?? model;
          log.inputTokens = begun.usage.input_tokens ?? 0;
          log.cacheReadTokens = begun.usage.cache_read_input_tokens ?? 0;
          log.cacheWriteTokens = begun.usage.cache_creation_input_tokens ?? 0;
          const second = log.servedBy !== model || (begun.content ?? []).some((/** @type {any} */ b) => b.type === "fallback");
          log.usd = second ? atMost : callCostUsd(log.servedBy, { ...log, outputTokens: room });
        } else if (!ended) {
          if (REJECTED.includes(/** @type {any} */ (e)?.status)) log.rejected = true;
          else log.usd = atMost;
          again = retryKind(e);
          pause = Math.max(pause, Number(/** @type {any} */ (e)?.headers?.get?.("retry-after")) * 1000 || 0);
        } else if (err.code === "invalid_answer") again = "answer";
        log.error = `${err.code}: ${err.detail}`;
        last = err;
        if (!again || left[again]-- <= 0) throw err;
      } finally {
        // When this write fails the money stays held, so it counts as the most it can be. The answer is good all the same.
        await gate.settle(atMost, log.rejected ? 0 : (log.usd ?? atMost)).catch(() => {});
      }
      if (deadline - now() - pause < MIN_RETRY_MS) throw last;
      if (again === "answer" && log.stopReason === "max_tokens") {
        room = retryMaxTokens;
        depth = EFFORT_LEVELS[Math.max(0, EFFORT_LEVELS.indexOf(depth) - 1)];
      }
      // The same question takes as much to read as it did: no estimate is needed any more.
      reads = log.inputTokens + log.cacheReadTokens + log.cacheWriteTokens || reads;
      // Counted at its most already: the second try keeps to the one model.
      if (again === "unknown") help = false;
      await wait(pause);
    }
  }

  return { model, judge, calls };
}

/**
 * The client from the environment's key, by name. Fails closed: no key, no
 * client, and the error says which name was looked for.
 * @param {Record<string, unknown>} env process.env, or the Worker's bindings
 * @param {Parameters<typeof createAuditAi>[0]} [options]
 */
export function auditAiFromEnv(env, options = {}) {
  const key = env?.[API_KEY_NAME];
  return createAuditAi({ ...options, apiKey: typeof key === "string" ? key : undefined, client: undefined });
}
