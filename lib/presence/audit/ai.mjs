// @ts-check
// The one place the presence audit talks to a model. Every judgment call goes
// through judge(): one question, text and images in, an answer in a JSON
// Schema out (structured outputs), checked again by our own validate().
//
//   model      claude-fable-5-2, Anthropic's most capable model (owner's
//              call, 2026-12-16: quality over cost for judgment). Thinking is
//              always on for it; depth is set with effort ("high").
//   key        read by name from the environment: ANTHROPIC_API_KEY. Without
//              it auditAiFromEnv throws PresenceAiError("missing_key") and no
//              audit starts: there is no code-only audit pretending to be a
//              full one, and no other provider to fall back to.
//   retries    the SDK retries connection errors, 408, 409, 429 and 5xx with
//              exponential backoff (maxRetries, default 3). On top of that an
//              answer that is cut off or does not fit its schema is asked for
//              again (answerRetries, default 1) after a short wait. An answer
//              cut off at max_tokens would be cut off again, so that retry has
//              more room (RETRY_MAX_TOKENS) and spends less of it on thinking
//              (one effort level lower). It is only made when its worst case
//              still fits what the audit may cost (JudgeRequest roomUsd) and
//              there is time left for it.
//   timeout    timeoutMs (10 minutes) for the API to begin answering, and
//              JUDGE_MAX_MS for one question with its retries: the SDK's own
//              timeout stops counting once a streamed answer has begun.
//   contacts   every text goes through redactContacts (redact.mjs) on its way
//              out, so no stage can send an email address or phone number.
//   refusals   Fable's safety classifiers can decline a request (HTTP 200,
//              stop_reason "refusal"). Server-side fallbacks ("default") let
//              the API re-run a declined request on the model Anthropic
//              recommends for that category; the log's servedBy names the
//              model that answered. A request that is still declined throws
//              PresenceAiError("refused") and is never retried as it is.
//   streaming  requests are streamed and collected (finalMessage), so a long
//              answer never trips an idle HTTP timeout.
//   log        every attempt is recorded with its tokens, time and cost
//              (calls, usageTotals): the audit result carries it.
//
// Fetch-based and free of Node-only APIs: it runs on the Worker as it does
// in scripts/presence-audit.mjs.
import Anthropic from "@anthropic-ai/sdk";
import { countedUsd } from "./budget.mjs";
import { toBase64 } from "./image.mjs";
import { redactContacts } from "./redact.mjs";
import { validate } from "./schema.mjs";

/** @typedef {import("./types").AiCallLog} AiCallLog */
/** @typedef {import("./types").JudgeRequest} JudgeRequest */
/** @typedef {"missing_key" | "refused" | "invalid_answer" | "auth" | "rate_limited" | "unreachable" | "over_budget" | "api"} AiErrorCode */

export const AUDIT_MODEL = "claude-fable-5-2";
export const API_KEY_NAME = "ANTHROPIC_API_KEY";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** The most the audit's model, and each model it can fall back to, can write in one answer, thinking included (platform.claude.com/docs/en/models/overview, read 2026-12-22). */
export const MODEL_MAX_OUTPUT = 128_000;
/** The room of an ordinary question. The longest answer of the recorded real audit took 17,187 tokens. */
export const FIRST_MAX_TOKENS = 32_000;
/** The room of the second try after an answer that did not fit the first. */
export const RETRY_MAX_TOKENS = 48_000;
/** One question with its retries ends within this: a Workflow step has 15 minutes (worker/presence-audit.ts), and one that runs out is run, and billed, again. */
export const JUDGE_MAX_MS = 13 * 60_000;
/** With less time than this left, a second try would only be cut off by the clock. */
const MIN_RETRY_MS = 3 * 60_000;
const EFFORT_LEVELS = /** @type {const} */ (["low", "medium", "high", "xhigh", "max"]);

/**
 * US dollars per million tokens (Anthropic's model table as of 2026-11-03;
 * check platform.claude.com/docs/en/about-claude/pricing before relying on
 * it). Cache writes cost 1.25x input; the audit does not cache today. The
 * fallback targets are here so a rescued call is priced by the model that
 * answered.
 * @type {Record<string, { input: number, output: number, cacheRead: number }>}
 */
export const PRICES = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
};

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

/** What a call cost, or null when the answering model has no price here. */
export function callCostUsd(/** @type {string} */ model, /** @type {{ inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number }} */ u) {
  const p = PRICES[model];
  if (!p) return null;
  const usd = (u.inputTokens * p.input + u.outputTokens * p.output + (u.cacheReadTokens ?? 0) * p.cacheRead + (u.cacheWriteTokens ?? 0) * p.input * 1.25) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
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

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** An SDK error as ours, most specific first. */
function asAiError(/** @type {unknown} */ e) {
  if (e instanceof PresenceAiError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new PresenceAiError("auth", `The model API refused the key in ${API_KEY_NAME} (${e.status}).`);
  if (e instanceof Anthropic.RateLimitError) return new PresenceAiError("rate_limited", "The model API is rate limiting us, also after retries.");
  if (e instanceof Anthropic.APIConnectionError) return new PresenceAiError("unreachable", "The model API did not answer in time, also after retries.");
  if (e instanceof Anthropic.APIUserAbortError) return new PresenceAiError("unreachable", "The model did not finish its answer in the time one question has.");
  if (e instanceof Anthropic.APIError)
    return new PresenceAiError("api", `The model API answered with an error (${e.status ?? "no status"}): ${String(e.message).slice(0, 300)}`, `HTTP ${e.status ?? "no status"} ${e.type ?? "no type"} ${e.requestID ?? "no request id"}`);
  return new PresenceAiError("api", `The model call failed: ${String(/** @type {any} */ (e)?.message ?? e).slice(0, 300)}`, `The model call failed: ${/** @type {any} */ (e)?.name ?? "unknown error"}`);
}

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
 *   maxRetries?: number,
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
  maxRetries = 3,
  answerRetries = 1,
  retryWaitMs = 1500,
  fallbacks = true,
  now = Date.now,
} = {}) {
  if (!client && !(typeof apiKey === "string" && apiKey.trim())) {
    throw new PresenceAiError("missing_key", `The presence audit needs a model key: ${API_KEY_NAME} is not set. No audit was started.`);
  }
  // An explicit key always: the SDK would otherwise look for other credentials on its own.
  const sdk = client ?? new Anthropic({ apiKey, maxRetries, timeout: timeoutMs });
  /** @type {AiCallLog[]} */
  const calls = [];

  /** @param {JudgeRequest} req */
  async function judge(req) {
    const content = contentBlocks(req.parts);
    const images = req.parts.filter((p) => p.type === "image").length;
    const system = redactContacts(req.system);
    const callsBefore = calls.length;
    /** @type {PresenceAiError | null} */
    let last = null;
    let room = maxTokens;
    let depth = effort;
    /** @type {number | null} */
    let deadline = null;
    for (let attempt = 1; attempt <= answerRetries + 1; attempt++) {
      if (attempt > 1) {
        const before = calls[calls.length - 1];
        if (before.stopReason === "max_tokens") {
          room = retryMaxTokens;
          depth = EFFORT_LEVELS[Math.max(0, EFFORT_LEVELS.indexOf(depth) - 1)];
        }
        // The same question costs the same to read; the answer costs at most all the room it has.
        const atMost = callCostUsd(model, { ...before, outputTokens: room }) ?? 0;
        if (countedUsd(calls.slice(callsBefore)) + atMost > (req.roomUsd ?? Infinity)) break;
        if (deadline != null && deadline - now() < MIN_RETRY_MS) break;
        await wait(retryWaitMs * 2 ** (attempt - 2));
      }
      const started = now();
      deadline ??= started + maxMs;
      /** @type {AiCallLog} */
      const log = { stage: req.stage, model, servedBy: model, attempt, ms: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, images, usd: 0, stopReason: null, ok: false };
      calls.push(log);
      /** @type {any} */
      let stream = null;
      let ended = false;
      try {
        stream = sdk.beta.messages.stream(
          {
            model,
            max_tokens: room,
            system,
            messages: [{ role: "user", content }],
            output_config: { effort: depth, format: { type: "json_schema", schema: req.schema } },
            ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
          },
          { timeout: timeoutMs, maxRetries, signal: AbortSignal.timeout(Math.max(1, deadline - started)) }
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
        log.usd = callCostUsd(log.servedBy, log);
        if (message.stop_reason === "refusal") {
          throw new PresenceAiError("refused", `The model declined this request (${message.stop_details?.category ?? "no category given"}).`);
        }
        const text = (message.content ?? []).map((/** @type {any} */ b) => (b.type === "text" ? b.text : "")).join("");
        let answer;
        try {
          answer = JSON.parse(text);
        } catch {
          throw new PresenceAiError("invalid_answer", message.stop_reason === "max_tokens" ? "The model's answer was cut off before it finished." : "The model's answer was not JSON.");
        }
        const problems = validate(req.schema, answer);
        if (problems.length) throw new PresenceAiError("invalid_answer", `The model's answer did not fit its schema: ${withoutValues(problems)}`);
        log.ok = true;
        return answer;
      } catch (e) {
        const err = asAiError(e);
        log.ms ||= now() - started;
        // Stopped in the middle of an answer: it is billed, and the API never said for how much. Counted as the most it can be.
        const begun = ended ? null : stream?.currentMessage;
        if (begun?.usage) {
          log.servedBy = begun.model ?? model;
          log.inputTokens = begun.usage.input_tokens ?? 0;
          log.cacheReadTokens = begun.usage.cache_read_input_tokens ?? 0;
          log.cacheWriteTokens = begun.usage.cache_creation_input_tokens ?? 0;
          log.usd = callCostUsd(log.servedBy, { ...log, outputTokens: room });
        }
        log.error = `${err.code}: ${err.message}`;
        last = err;
        // Only a malformed answer is worth asking for again here: the SDK has already retried what a retry can fix.
        if (err.code !== "invalid_answer") throw err;
      }
    }
    throw /** @type {PresenceAiError} */ (last);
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
