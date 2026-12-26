// The one place the page maker talks to a paid model, and what it may spend.
//
//   key       ANTHROPIC_API_KEY, read by name. Without it nothing starts.
//   money     before a request, the most it can cost is set aside. No room, no
//             request. Afterwards the real cost replaces it; when nobody knows
//             the outcome (a lost connection), the whole amount counts as spent.
//   caps      one per command, and one for everything in the ledger file. They
//             guard against mistakes; the limit in the provider's console is
//             the one that holds whatever this code does. Two commands at once
//             see what the other has paid, not what it is still waiting for.
//   retries   only "too busy" (429, 529), which is free. The SDK's own hidden
//             retries are off, so every paid request is in the ledger.
//   refusals  reported, never handed to another model: a comparison would no
//             longer know who made the page.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { misfits } from "./prompts.mjs";

/** US dollars per million tokens (platform.claude.com pricing, read 2026-12-24). `read` and `write` are the five-minute cache. */
export const MODELS = {
  opus: { id: "claude-opus-5-6", input: 4, output: 20, read: 0.2, write: 5 },
  fable: { id: "claude-fable-5-2", input: 8, output: 40, read: 0.2, write: 10 },
};
/**
 * Used unless a command names another. The owner saw no difference between the
 * two on five invented people, and this one costs half as much per token.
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

/** What a finished request cost. */
export const costOf = (m, u) => usd(((u.input_tokens ?? 0) * m.input + (u.cache_read_input_tokens ?? 0) * m.read + (u.cache_creation_input_tokens ?? 0) * m.write + (u.output_tokens ?? 0) * m.output) / 1e6);

/** The most a piece of content can weigh, tool results and the pictures inside them included. */
const tokensIn = (content) => content.reduce((sum, b) => sum + (b.type === "image" ? IMAGE_TOKENS : b.type === "tool_result" ? tokensIn(b.content) : Buffer.byteLength(b.type === "text" ? b.text : JSON.stringify(b)) / BYTES_PER_TOKEN), 0);

/** The most a request can cost. `before` is what the conversation already weighs. */
export const mostItCanCost = (m, { system, content, schema, tools, before = 0, maxTokens }) =>
  usd(((FRAME_TOKENS + before + Buffer.byteLength(system + JSON.stringify([schema, tools])) / BYTES_PER_TOKEN + tokensIn(content)) * m.write + maxTokens * m.output) / 1e6);

/** Money for one command, and for every command that shares the ledger file. */
export class Budget {
  constructor({ cap, totalCap, ledger }) {
    if (!(cap > 0) || !(totalCap > 0)) throw new Error("a budget needs caps above zero");
    Object.assign(this, { cap, totalCap, ledger, spent: 0, held: 0 });
  }
  /** What every command has paid so far. A ledger that cannot be read stops the run: guessing "nothing" would undo the cap. */
  paid() {
    if (!this.ledger) return this.spent;
    return fs.existsSync(this.ledger) ? fs.readFileSync(this.ledger, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + JSON.parse(line).usd, 0) : 0;
  }
  hold(amount, what) {
    const committed = this.spent + this.held + amount;
    if (committed > this.cap) throw new OverBudget(`${what} could cost up to $${amount.toFixed(2)}, and this run has $${(this.cap - this.spent - this.held).toFixed(2)} of its $${this.cap} left`);
    const paid = this.paid();
    if (paid + this.held + amount > this.totalCap) throw new OverBudget(`${what} could take the total past its $${this.totalCap} cap ($${paid.toFixed(2)} spent so far)`);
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
  /** Stopped by hand: what is still on its way will be paid for, and nobody will hear what it cost. */
  abandon(entry) {
    if (this.held > 0) this.settle(this.held, { ...entry, usd: usd(this.held), note: "stopped by hand, counted at its most" });
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const BUSY_WAITS_MS = [5_000, 20_000, 60_000];

/**
 * One model, as two functions:
 *   ask({ stage, system, content, schema, effort, maxTokens })
 *       one question; the answer's text, or its parsed JSON when a schema is given.
 *   converse({ system, tools, run, effort, maxTokens }) -> say(stage, content, { turns, maxTokens })
 *       a conversation that remembers. The model may use the tools; `run(name,
 *       input)` does the work and returns content blocks, or throws what to
 *       tell it. say() answers with the text that ends its turn.
 */
export function createModel({ model, budget, env = process.env, client, waits = BUSY_WAITS_MS }) {
  const m = MODELS[model];
  if (!m) throw new Error(`no model called "${model}"; choose from ${Object.keys(MODELS).join(", ")}`);
  if (!client) {
    if (!env.ANTHROPIC_API_KEY) throw new ModelError("ANTHROPIC_API_KEY is not set, so no page can be made");
    client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: 20 * 60_000 });
  }

  /** One paid request, accounted for whatever happens to it. */
  async function send(stage, most, request) {
    for (let attempt = 0; ; attempt++) {
      budget.hold(most, stage);
      const started = Date.now();
      try {
        const message = await client.messages.stream({ model: m.id, thinking: { type: "adaptive" }, ...request }).finalMessage();
        const u = message.usage;
        budget.settle(most, { model, stage, usd: costOf(m, u), input: u.input_tokens, cached: u.cache_read_input_tokens ?? 0, kept: u.cache_creation_input_tokens ?? 0, output: u.output_tokens, seconds: Math.round((Date.now() - started) / 1000) });
        return message;
      } catch (e) {
        const status = e?.status;
        // Turned away before any work: free.
        if ((status >= 400 && status < 500) || status === 529) {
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
    }
  }
  const textOf = (message) => message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const stopped = (stage, message) => new ModelError(`${stage}: the answer stopped early (${message.stop_reason})`);

  return {
    async ask({ stage, system, content, schema, effort, maxTokens }) {
      const once = () =>
        send(stage, mostItCanCost(m, { system, content, schema, maxTokens }), {
          max_tokens: maxTokens,
          system,
          output_config: { effort, ...(schema ? { format: { type: "json_schema", schema } } : {}) },
          messages: [{ role: "user", content }],
        });
      let message = await once();
      // The one early stop where asking again can help.
      if (message.stop_reason === "schema_enforcement_failed") message = await once();
      if (message.stop_reason !== "end_turn") throw stopped(stage, message);
      if (!schema) return textOf(message);
      try {
        return JSON.parse(textOf(message));
      } catch {
        throw new ModelError(`${stage}: the answer was not the JSON asked for`);
      }
    },

    converse({ system, tools, run, effort, maxTokens: usual }) {
      // Only ever added to: the provider checks that what was said before is unchanged.
      const messages = [];
      let weight = 0;
      const carryOut = async ({ id, name, input }) => {
        const result = (content, is_error = false) => ({ type: "tool_result", tool_use_id: id, content, is_error });
        const tool = tools.find((t) => t.name === name);
        const wrong = tool ? misfits(tool.input_schema, input, "the input") : [`there is no tool called ${name}`];
        if (wrong.length) return result([{ type: "text", text: wrong.join("; ") }], true);
        try {
          return result(await run(name, input));
        } catch (e) {
          return result([{ type: "text", text: String(e.message) }], true);
        }
      };
      return async function say(stage, content, { turns = 30, maxTokens = usual } = {}) {
        for (let turn = 1; ; turn++) {
          messages.push({ role: "user", content });
          // Tool calls arrive in one piece, checked by the provider: one bad quote
          // in some HTML must not end the run (eager_input_streaming would let it).
          const message = await send(stage, mostItCanCost(m, { system, content, tools, before: weight, maxTokens }), { max_tokens: maxTokens, system, tools, output_config: { effort }, cache_control: { type: "ephemeral" }, messages });
          const u = message.usage;
          weight = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
          messages.push({ role: "assistant", content: message.content });
          if (message.stop_reason === "end_turn") return textOf(message);
          if (message.stop_reason !== "tool_use") throw stopped(stage, message);
          content = [];
          for (const block of message.content) if (block.type === "tool_use") content.push(await carryOut(block));
          if (turn === turns) content.push({ type: "text", text: "That was the last look there is time for. Finish now, in words." });
          if (turn > turns) throw new ModelError(`${stage}: still working after ${turn} turns`);
        }
      };
    },
  };
}
