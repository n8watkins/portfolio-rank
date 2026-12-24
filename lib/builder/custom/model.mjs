// The one place the page maker talks to a paid model, and what it may spend.
//
//   key       ANTHROPIC_API_KEY, read by name. Without it nothing starts.
//   money     before a request, the most it can cost is set aside. No room, no
//             request. Afterwards the real cost replaces it; when nobody knows
//             the outcome (a lost connection), the whole amount counts as spent.
//   caps      one per command, and one for everything in the ledger file. They
//             guard against mistakes; the limit in the provider's console is
//             the one that holds whatever this code does.
//   retries   only "too busy" (429, 529), which is free. The SDK's own hidden
//             retries are off, so every paid request is in the ledger.
//   refusals  reported, never handed to another model: a comparison would no
//             longer know who made the page.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

/** US dollars per million tokens (platform.claude.com pricing, read 2026-12-24). */
export const MODELS = {
  opus: { id: "claude-opus-5-6", input: 4, output: 20 },
  fable: { id: "claude-fable-5-2", input: 8, output: 40 },
  sonnet: { id: "claude-sonnet-5-6", input: 2, output: 10 },
};
/**
 * Used unless a command names another. The owner compared both on five
 * invented people on 2026-12-24 and would show off all ten pages, and this
 * one costs half as much per token.
 */
export const DEFAULT_MODEL = "opus";

// On the high side on purpose, as in lib/presence/audit/ai.mjs.
const BYTES_PER_TOKEN = 2;
const IMAGE_TOKENS = 4784;
const FRAME_TOKENS = 2000;

export class OverBudget extends Error {
  name = "OverBudget";
}
export class ModelError extends Error {
  name = "ModelError";
}

const usd = (n) => Math.round(n * 1e6) / 1e6;

/** What a finished request cost. Cache reads and writes are not used, so all input is one price. */
export const costOf = (m, usage) => {
  const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return usd((input * m.input + (usage.output_tokens ?? 0) * m.output) / 1e6);
};

/** The most a request can cost. */
export function mostItCanCost(m, { system, content, schema, maxTokens }) {
  let input = FRAME_TOKENS + Buffer.byteLength(system + JSON.stringify(schema ?? "")) / BYTES_PER_TOKEN;
  for (const part of content) input += part.type === "text" ? Buffer.byteLength(part.text) / BYTES_PER_TOKEN : IMAGE_TOKENS;
  return usd((input * m.input + maxTokens * m.output) / 1e6);
}

/** Money for one command, and for every command that shares the ledger file. */
export class Budget {
  constructor({ cap, totalCap, ledger }) {
    if (!(cap > 0) || !(totalCap > 0)) throw new Error("a budget needs caps above zero");
    Object.assign(this, { cap, totalCap, ledger, spent: 0, held: 0 });
    // A ledger that cannot be read stops the run: guessing "nothing spent" would undo the cap.
    this.before = ledger && fs.existsSync(ledger) ? fs.readFileSync(ledger, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + JSON.parse(line).usd, 0) : 0;
  }
  hold(amount, what) {
    const committed = this.spent + this.held + amount;
    if (committed > this.cap) throw new OverBudget(`${what} could cost up to $${amount.toFixed(2)}, and this run has $${(this.cap - this.spent - this.held).toFixed(2)} of its $${this.cap} left`);
    if (this.before + committed > this.totalCap) throw new OverBudget(`${what} could take the total past its $${this.totalCap} cap ($${(this.before + this.spent).toFixed(2)} spent so far)`);
    this.held += amount;
  }
  release(amount) {
    this.held -= amount;
  }
  settle(held, entry) {
    this.held -= held;
    this.spent += entry.usd;
    if (!this.ledger) return;
    fs.mkdirSync(path.dirname(this.ledger), { recursive: true });
    fs.appendFileSync(this.ledger, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const BUSY_WAITS_MS = [5_000, 20_000, 60_000];

/**
 * ask({ stage, system, content, schema, maxTokens }) for one model: the
 * answer's text, or its parsed JSON when a schema is given.
 */
export function createAsk({ model, budget, env = process.env, client, waits = BUSY_WAITS_MS }) {
  const m = MODELS[model];
  if (!m) throw new Error(`no model called "${model}"; choose from ${Object.keys(MODELS).join(", ")}`);
  if (!client) {
    if (!env.ANTHROPIC_API_KEY) throw new ModelError("ANTHROPIC_API_KEY is not set, so no page can be made");
    client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: 20 * 60_000 });
  }
  return async function ask({ stage, system, content, schema, maxTokens }) {
    const most = mostItCanCost(m, { system, content, schema, maxTokens });
    for (let attempt = 0; ; attempt++) {
      budget.hold(most, stage);
      const started = Date.now();
      let message;
      try {
        message = await client.messages
          .stream({
            model: m.id,
            max_tokens: maxTokens,
            system,
            thinking: { type: "adaptive" },
            output_config: { effort: "high", ...(schema ? { format: { type: "json_schema", schema } } : {}) },
            messages: [{ role: "user", content }],
          })
          .finalMessage();
      } catch (e) {
        const status = e?.status;
        // Turned away before any work: free.
        if (status >= 400 && status < 500 || status === 529) {
          budget.release(most);
          if ((status === 429 || status === 529) && attempt < waits.length) {
            await sleep(waits[attempt]);
            continue;
          }
        } else {
          budget.settle(most, { model, stage, usd: most, note: "outcome unknown, counted at its most" });
        }
        throw new ModelError(`${stage}: the request failed (${status ?? "no answer"}): ${String(e?.message ?? e).slice(0, 300)}`);
      }
      budget.settle(most, { model, stage, usd: costOf(m, message.usage), input: message.usage.input_tokens, output: message.usage.output_tokens, seconds: Math.round((Date.now() - started) / 1000) });
      if (message.stop_reason !== "end_turn") throw new ModelError(`${stage}: the answer stopped early (${message.stop_reason})`);
      const answer = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (!schema) return answer;
      try {
        return JSON.parse(answer);
      } catch {
        throw new ModelError(`${stage}: the answer was not the JSON asked for`);
      }
    }
  };
}
