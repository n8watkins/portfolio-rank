// The audit from the command line (scripts/presence-audit.mjs) and what it
// says about finished runs (lib/presence/audit/compare.mjs): the cost of every
// call, the money stop, the saved folder, and two runs side by side. The
// script runs whole, with the real SDK, against a stand-in for the API on this
// machine: a made-up key, no other network, no model call.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { AUDIT_MODEL, FALLBACK_MODELS } from "../lib/presence/audit/ai.mjs";
import { AUDIT_MAX_USD } from "../lib/presence/audit/budget.mjs";
import { costLines, renderComparison } from "../lib/presence/audit/compare.mjs";
import { finishAudit } from "../lib/presence/audit/run.mjs";

const RECORDED = "tests/fixtures/presence-audit-run";
const recorded = () => JSON.parse(fs.readFileSync(path.join(RECORDED, "state.json"), "utf8"));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "presence-audit-script-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = (name) => path.join(root, name);

/** Runs the script. Never with a key from this machine: only what `env` gives it. */
function script(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["scripts/presence-audit.mjs", ...args], { env: { PATH: process.env.PATH, HOME: root, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** The smallest answer a schema accepts. */
function smallest(schema) {
  if (schema.anyOf) return smallest(schema.anyOf.at(-1));
  if (schema.enum) return schema.enum[0];
  if (schema.type === "object") return Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, smallest(v)]));
  return { array: [], string: "Fine.", boolean: false, number: 0, integer: 0, null: null }[schema.type];
}

/**
 * The API on this machine: streams the smallest answer that fits, stopped and billed as `replies` says, in turn.
 * `findings` are written into every answer that can hold findings.
 */
async function standIn(replies, findings = []) {
  const asked = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const params = JSON.parse(body);
    const { stop = "end_turn", usage } = replies[Math.min(asked.length, replies.length - 1)];
    asked.push(params);
    const { schema } = params.output_config.format;
    const answer = { ...smallest(schema), ...(schema.properties.findings ? { findings } : {}) };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: params.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify(answer) } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage });
    send("message_stop", {});
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { asked, env: { ANTHROPIC_API_KEY: "made-up", ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}` }, close: () => new Promise((done) => server.close(done)) };
}

const resume = folder("resume.txt");
fs.writeFileSync(resume, "Ada Lovelace. Engineer. Wrote the first program for the Analytical Engine.");

test("a run says its stop, what every call cost and the total, saves its folder, and lays an earlier run beside it", async () => {
  const api = await standIn([{ stop: "schema_enforcement_failed", usage: { input_tokens: 10_000, output_tokens: 5000 } }, { usage: { input_tokens: 10_000, output_tokens: 8000 } }]);
  const out = folder("run");
  const run = await script(["--resume", resume, "--out", out, "--compare", RECORDED], api.env);
  await api.close();
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, new RegExp(`with ${AUDIT_MODEL}, stopped before it can cost more than \\$${AUDIT_MAX_USD}`));
  // 10,000 in at $2 a million, and 5,000 or 8,000 out at $10: the answer nobody could use is billed and said too.
  assert.match(run.stdout, /resume +claude-sonnet-5-6 +10,000 in +5,000 out +\d+s +\$0\.070 +\(failed: invalid_answer: The model could not fit its answer to the schema\.\)/);
  assert.match(run.stdout, /resume +claude-sonnet-5-6 +10,000 in +8,000 out +\d+s +\$0\.100 +\(try 2\)/);
  const spent = api.asked.length * 0.1 - 0.03;
  assert.ok(run.stdout.includes(`total $${spent.toFixed(2)} of the $2.00 one audit may cost`), run.stdout);

  assert.deepEqual(fs.readdirSync(out).sort(), ["audit.json", "audit.md", "compare.md", "shots", "state.json"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, "audit.json"), "utf8")).surfaces.resume.status, "read");
  const page = fs.readFileSync(path.join(out, "compare.md"), "utf8");
  assert.match(page, /\| Model that answered \| claude-fable-5-2 \(5 calls\) \| claude-sonnet-5-6 \(\d calls\) \|/);
  assert.match(page, /\| Cost \| \$2\.96 \| \$0\.\d\d \|/, "the earlier run keeps the price it was billed at");
});

test("the page of a run says what peers do where that was measured, and nothing where it was not", async () => {
  const finding = (title, peer) => ({ title, evidence: [{ kind: "quote", source: "resume text", text: "Wrote the first program", region: null }], why_it_matters: "It is your best line.", peer, fix: `Do this: ${title}.`, copy_text: null, effort: "5min", then_effort: null, resolves: [] });
  const api = await standIn([{ usage: { input_tokens: 1000, output_tokens: 500 } }], [
    finding("Open with the first program", { measured: true, text: "Four of six peers open with a result." }),
    finding("Name the machine in the title", { measured: false, text: "Peers were not measured for this." }),
  ]);
  const out = folder("peers");
  const run = await script(["--resume", resume, "--out", out], api.env);
  await api.close();
  assert.equal(run.code, 0, run.stderr);
  const page = fs.readFileSync(path.join(out, "audit.md"), "utf8");
  assert.ok(page.includes("Open with the first program") && page.includes("Name the machine in the title"), "both fixes are on the page");
  assert.deepEqual(page.match(/^.*peers.*$/gim), ["Peers: Four of six peers open with a result."]);
});

test("the money stop holds on the command line: a question that might not fit is never sent", async () => {
  // One answer that cost $1.72 leaves $0.28, and the next could cost $0.32 and more.
  const api = await standIn([{ usage: { input_tokens: 10_000, output_tokens: 170_000 } }]);
  const out = folder("stopped");
  const run = await script(["--resume", resume, "--out", out], api.env);
  await api.close();
  assert.equal(run.code, 0, run.stderr);
  assert.equal(api.asked.length, 1);
  assert.match(run.stdout, /total \$1\.72 of the \$2\.00 one audit may cost/);
  assert.match(fs.readFileSync(path.join(out, "audit.md"), "utf8"), /reached its size limit/, "and the result says what is missing");
});

test("two saved runs are compared without a key, and a wrong folder is found out before anything is paid for", async () => {
  const out = folder("later");
  fs.mkdirSync(out);
  fs.copyFileSync(path.join(RECORDED, "state.json"), path.join(out, "state.json"));
  const compared = await script(["--compare", RECORDED, "--out", out]);
  assert.equal(compared.code, 0, compared.stderr);
  assert.match(fs.readFileSync(path.join(out, "compare.md"), "utf8"), /^0 of the \d+ checks on places both audits read\./m);

  const api = await standIn([{ usage: { input_tokens: 1, output_tokens: 1 } }]);
  for (const args of [["--compare", root], ["--compare", out], ["--compare"]]) {
    const run = await script(["--resume", resume, "--out", out, ...args], api.env);
    assert.equal(run.code, 1, args.join(" "));
    assert.match(run.stderr, /^presence-audit: /);
  }
  assert.equal(api.asked.length, 0);
  await api.close();
  assert.equal((await script(["--resume", resume, "--out", folder("no-key")])).code, 2, "an audit still needs the key");
  assert.ok(!fs.existsSync(folder("no-key")));
});

test("the bill: every try, who answered, what was turned away, and a price nobody knows as the most it can be", () => {
  const call = (more) => ({ stage: "site", model: AUDIT_MODEL, servedBy: AUDIT_MODEL, attempt: 1, ms: 61_000, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheWriteTokens: 0, images: 0, usd: 0.25, stopReason: "end_turn", ok: true, ...more });
  const calls = [call({}), call({ servedBy: FALLBACK_MODELS[0], attempt: 2 }), call({ ok: false, usd: 0, rejected: true, atMostUsd: 0.6, error: "api: busy" })];
  const [, one, two, three, total] = costLines(calls, 2);
  assert.match(one, /^ {2}site +claude-sonnet-5-6 +1,200 in +500 out +61s +\$0\.250$/);
  assert.match(two, /claude-sonnet-5-5 .*\$0\.250 +\(try 2; claude-sonnet-5-6 declined\)$/);
  assert.match(three, /\$0 +\(failed: api: busy\)$/);
  assert.equal(total, "  total $0.50 of the $2.00 one audit may cost");
  assert.match(costLines([call({ usd: null, atMostUsd: 0.6 })], 2).join("\n"), /at most \$0\.600\n {2}total, at most \$0\.60 of/);
});

test("side by side: scores, the checks that changed, the fixes with their advice, and what was removed", () => {
  const before = finishAudit({ subject: { name: "Ada" } }, recorded(), new Date("2026-12-16T12:00:00Z"));
  const state = recorded();
  const check = state.surfaces.site.checks.find((c) => c.by === "ai" && c.status === "partial");
  Object.assign(check, { status: "fail", value: 0, note: "No <title> | says\nwho" });
  delete state.surfaces.photo;
  const now = finishAudit({ subject: { name: "Ada" } }, state, new Date("2026-12-30T12:00:00Z"));
  const page = renderComparison(before, now);
  assert.ok(!page.includes("may not be about the same person"));
  assert.ok(page.includes("| photo | ") && /\| photo \| \d+ \| missing \|/.test(page), "a place only one of them read");
  assert.match(page, /\n1 of the \d+ checks on places both audits read\./);
  const line = page.split("\n").find((l) => l.startsWith(`| ${check.id}: `));
  assert.ok(line.includes("| ai | **partial** ") && line.endsWith("| **fail** No &lt;title> / says who |"), line);
  assert.ok(page.includes(`**${before.fixes[0].title}**`));
  for (const l of page.split("\n").filter((x) => x.startsWith("| "))) assert.ok(l.endsWith(" |"), "no text breaks a row");
  assert.match(renderComparison(before, { ...now, subject: { ...now.subject, name: "Grace" } }), /may not be about the same person or the same places: Ada against Grace\./);
});
