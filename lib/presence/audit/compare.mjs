// @ts-check
// What the command line (scripts/presence-audit.mjs) says about finished
// audits: the bill of one, call by call, and two of them side by side, so a
// change of model or of a prompt can be judged on the same person. Text in,
// text out: no files, no network, no model.
import { countedUsd } from "./budget.mjs";
import { SURFACES } from "./criteria.mjs";

/** @typedef {import("./types").AuditResult} AuditResult */
/** @typedef {import("./types").AiCallLog} AiCallLog */
/** @typedef {import("./types").Finding} Finding */

const dollars = (/** @type {number} */ usd, digits = 3) => `$${usd.toFixed(digits)}`;
const count = (/** @type {number} */ n) => n.toLocaleString("en-US");
/** What a call read, from the cache or not. */
const readBy = (/** @type {AiCallLog} */ c) => c.inputTokens + c.cacheReadTokens + c.cacheWriteTokens;

/** What a call cost, in words: a price nobody knows is said as the most it can have been. */
function costOf(/** @type {AiCallLog} */ c) {
  if (c.rejected) return "$0";
  return c.usd == null ? `at most ${dollars(countedUsd([c]))}` : dollars(c.usd);
}

/**
 * The bill of an audit for the console: one line for every call, also the ones
 * that failed and were billed, then the total against what it may cost.
 * @param {AiCallLog[]} calls
 * @param {number} maxUsd
 */
export function costLines(calls, maxUsd) {
  const lines = calls.map((c) => {
    const said = [c.stage.padEnd(9), c.servedBy.padEnd(18), `${count(readBy(c)).padStart(8)} in`, `${count(c.outputTokens).padStart(7)} out`, `${String(Math.round(c.ms / 1000)).padStart(4)}s`, costOf(c)];
    const notes = [c.attempt > 1 ? `try ${c.attempt}` : "", c.servedBy === c.model ? "" : `${c.model} declined`, c.ok ? "" : `failed: ${c.error ?? "no reason given"}`].filter(Boolean);
    return `  ${said.join("  ")}${notes.length ? `  (${notes.join("; ")})` : ""}`;
  });
  const known = calls.every((c) => c.rejected || c.usd != null);
  return ["Cost of each call:", ...lines, `  ${known ? "total" : "total, at most"} ${dollars(countedUsd(calls), 2)} of the ${dollars(maxUsd, 2)} one audit may cost`];
}

/** Text as one cell of a Markdown table: advice can name a tag ("<title>"), which would vanish from the page. */
const cell = (/** @type {unknown} */ x) => String(x ?? "").replace(/\|/g, "/").replace(/</g, "&lt;").replace(/\s*\n\s*/g, " ").trim();
const row = (/** @type {unknown[]} */ cells) => `| ${cells.map(cell).join(" | ")} |`;
const table = (/** @type {string[]} */ head, /** @type {unknown[][]} */ rows) => [row(head), `|${"---|".repeat(head.length)}`, ...rows.map(row)];

const whose = (/** @type {AuditResult} */ r) => [r.subject.name, r.subject.githubLogin, r.subject.siteUrl].filter(Boolean).join(", ");

function models(/** @type {AuditResult} */ r) {
  /** @type {Map<string, number>} */
  const by = new Map();
  for (const c of r.usage.calls) by.set(c.servedBy, (by.get(c.servedBy) ?? 0) + 1);
  return [...by].map(([model, n]) => `${model} (${n} ${n === 1 ? "call" : "calls"})`).join(", ") || "none";
}

/** A fix as one cell: what it is, what it is worth, and the advice itself. */
const fixCell = (/** @type {Finding | undefined} */ f) => (f ? `**${f.title}** (${f.surface}, ${f.effort}, +${f.overallGain}) ${f.fix}` : "");

/**
 * Two finished audits of the same person as one Markdown page.
 * @param {AuditResult} before
 * @param {AuditResult} after
 */
export function renderComparison(before, after) {
  const both = [before, after];
  const HEAD = ["", "Earlier", "This run"];
  const placeOf = (/** @type {AuditResult} */ r, /** @type {import("./types").SurfaceId} */ id) => (r.surfaces[id].status === "read" ? (r.surfaces[id].score ?? "no score") : r.surfaces[id].status);
  const lines = ["# Two audits side by side", ""];
  if (whose(before) && whose(after) && whose(before) !== whose(after)) lines.push(`These may not be about the same person or the same places: ${whose(before)} against ${whose(after)}.`, "");
  lines.push(
    ...table(HEAD, [
      ["Audited", ...both.map((r) => r.auditedAt)],
      ["Model that answered", ...both.map(models)],
      ["Cost", ...both.map((r) => dollars(countedUsd(r.usage.calls), 2))],
      ["Tokens in and out", ...both.map((r) => `${count(r.usage.inputTokens)} and ${count(r.usage.outputTokens)}`)],
      ["Model time", ...both.map((r) => `${Math.round(r.usage.ms / 1000)}s`)],
      ["**Overall**", ...both.map((r) => r.overall.score ?? "no score")],
      ...SURFACES.map((id) => [id, ...both.map((r) => placeOf(r, id))]),
      ["Fixes", ...both.map((r) => r.fixes.length + r.alsoWorthDoing.length)],
      ["Second pass", ...both.map((r) => (r.critic.ran ? `kept ${r.critic.kept}, rewrote ${r.critic.rewritten}, removed ${r.critic.removed.length}` : "did not run"))],
      ["In one line", ...both.map((r) => r.headline)],
    ])
  );

  const shared = SURFACES.filter((id) => both.every((r) => r.surfaces[id].status === "read"));
  const pairs = shared.flatMap((id) => {
    const now = new Map(after.surfaces[id].checks.map((c) => [c.id, c]));
    return before.surfaces[id].checks.flatMap((a) => {
      const b = now.get(a.id);
      return b ? [{ a, b }] : [];
    });
  });
  const changed = pairs.filter(({ a, b }) => a.status !== b.status);
  lines.push("", "## Checks that came out differently", "", `${changed.length} of the ${pairs.length} checks on places both audits read. Where a check by code differs, the place, what was given of it or our own code changed in between, not the model.`);
  if (changed.length) lines.push("", ...table(["Check", "By", "Earlier", "This run"], changed.map(({ a, b }) => [`${a.id}: ${a.criterion}`, a.by, `**${a.status}** ${a.note}`, `**${b.status}** ${b.note}`])));

  const fixes = both.map((r) => [...r.fixes, ...r.alsoWorthDoing]);
  lines.push("", "## Fixes, best first", "");
  lines.push(...table(HEAD, Array.from({ length: Math.max(...fixes.map((f) => f.length)) }, (_, i) => [i + 1, ...fixes.map((f) => fixCell(f[i]))])));

  lines.push("", "## What the second pass removed");
  for (const [i, r] of both.entries()) {
    lines.push("", `### ${HEAD[i + 1]}`, "", ...(r.critic.removed.length ? r.critic.removed.map((x) => `- [${x.reason}] ${x.surface}: ${cell(x.title)}. ${cell(x.note)}`) : ["Nothing."]));
  }
  return `${lines.join("\n")}\n`;
}
