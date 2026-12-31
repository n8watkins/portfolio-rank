// @ts-check
// The second pass. A fresh model call reads every finding the surface stages
// wrote, with its evidence and the checklists, and decides for each one:
// keep it, rewrite it, or remove it because it is generic, wrong, unkind,
// unsupported or a repeat. It also writes the audit's headline. It can only
// take away and reword: the evidence, the effort and what a fix resolves stay
// as the first pass and code left them, and the scores never pass through it.
import { JUDGE_BRIEF, MATERIAL_BRIEF, subjectLines } from "./common.mjs";
import { checksAgreeingWith } from "./common.mjs";
import { SURFACES } from "./criteria.mjs";
import { reviewable } from "./merge.mjs";
import { PLACEHOLDER_BRIEF, redactContacts } from "./redact.mjs";
import { REMOVE_REASONS, criticSchema } from "./schema.mjs";
import { rankFindings } from "./score.mjs";
import { codeLines, knownOf } from "./settle.mjs";

/** @typedef {import("./types").FindingDraft} FindingDraft */
/** @typedef {import("./types").AuditState} AuditState */

const CRITIC_BRIEF = `You are the second reader of PortfolioRank's presence audit: the editor who decides what the person actually sees.
A first pass looked at their site, GitHub, LinkedIn, resume and photo and wrote findings: changes worth making, each with evidence, a reason and a fix. Code has already thrown out any finding whose evidence it could not find. Your job is to make the list one a careful expert would stand behind, and to write the headline.

${MATERIAL_BRIEF}

For every finding, decide:
- keep: specific to this person, supported by its evidence, kind, and worth their time.
- rewrite: the point is right but the wording is vague, long, full of jargon, or harsher than it needs to be. Give the new title, why it matters, the fix and the text to paste (or null). Keep every fact; add none.
- remove, with the reason:
  - generic: it would apply to almost anyone ("add testimonials", "consider a blog"), or it names no exact words, element or number.
  - wrong: the evidence, the checklists or another finding contradict it, or it misreads what it cites (a screenshot caught mid-animation, a number that counts something else).
  - unkind: it is about the person rather than their work (looks, age, name, follower counts), or it has nothing they can act on.
  - unsupported: the evidence does not show what the finding claims.
  - duplicate: another finding makes the same change. Keep the one with the stronger evidence and the more concrete fix, and remove the rest. When a finding about one place and a finding about consistency across places ask for the same edit, keep one.
For "keep", the reason is "none".
The note says in one sentence why, in words the person could read: for a removal it is shown to them under "what the second pass removed".

"Code's check" under a finding is what code found when it looked the finding up: in the whole text of every place, by opening the links it names, and by reading the repositories it says to pin. Those lines are settled, and the finding has to agree with them. When one says that something is there, take the claim that it is missing out, or remove the finding as wrong when nothing else is left. When one says a link loads or does not load, say that and never "if it still works". When one says what a repository lacks, say it as the first thing to repair.
"Also covers" lists findings about the same thing that code put into this one. The person sees one finding, so make it one: rewrite it when a step of theirs belongs in it, in the order to do them, and leave out what the main fix makes needless.

Removing a weak finding is a service to the person; so is keeping a blunt one that is true and fixable. Do not soften a real problem into nothing, and do not remove findings to look strict.

headline: one or two sentences, the audit's honest read of the whole picture, spoken to the person as "you". Start with what is strongest, then the one change that would matter most: that is the first finding in code's order that you keep, never one from lower down. No scores or numbers of points (code adds those), no em dashes.

caveats: anything about the audit as a whole the person should know before trusting it (a place that could not be read, a comparison resting on a thin sample). Empty when there is nothing.

${PLACEHOLDER_BRIEF}

${JUDGE_BRIEF.split("\n\n").find((p) => p.startsWith("Voice.")) ?? ""}`;

/** A finding as the critic reads it, with what code found out about it. */
function findingText(/** @type {FindingDraft} */ f, /** @type {string[]} */ checked) {
  return [
    `### ${f.id} (${f.surface})`,
    `Title: ${f.title}`,
    `Evidence:\n${f.evidence.map((e) => `- [${e.kind}, ${e.source}] ${e.text}`).join("\n")}`,
    `Why it matters: ${f.whyItMatters}`,
    f.peerComparison.measured ? `Peers: ${f.peerComparison.text}` : "",
    `Fix (${f.effort}${f.thenEffort ? `, then ${f.thenEffort}` : ""}): ${f.fix}`,
    f.copyText ? `Text to paste: ${f.copyText}` : "",
    f.absorbed?.length ? `Also covers:\n${f.absorbed.map((a) => `- ${a.title}: ${a.fix}${a.copyText ? ` Text to paste: ${a.copyText}` : ""}`).join("\n")}` : "",
    checked.length ? `Code's check:\n${redactContacts(checked.map((l) => `- ${l}`).join("\n"))}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The critic stage: one call over all the findings.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, state: AuditState }} deps
 * @returns {Promise<NonNullable<AuditState["critic"]>>}
 */
export async function runCritic(input, deps) {
  const { drafts } = reviewable(deps.state);
  const checked = codeLines(drafts, knownOf(deps.state));
  // As the result will show them: a pass with a fix open against it is not a full pass.
  const agreed = checksAgreeingWith(deps.state.surfaces, drafts);
  const read = SURFACES.map((s) => deps.state.surfaces[s]).filter((d) => d?.status === "read").map((d) => (d ? { ...d, checks: agreed[d.id] ?? d.checks } : d));
  deps.emit({ kind: "start", by: "ai", narration: "A second reader is checking every finding before you see it.", question: "Is each finding specific, true, kind and worth your time?", log: `reviewing ${drafts.length} findings` });
  const checklists = read
    .map((d) => `## ${d?.id} (${d?.source})\nIn short: ${d?.summary}\n${(d?.checks ?? []).map((c) => `- ${c.id} [${c.status}, by ${c.by}] ${c.note}`).join("\n")}`)
    .join("\n\n");
  // Code's order (score.mjs rankFindings), so the headline names the same first
  // fix the ranked list will show.
  const order = rankFindings(drafts, Object.fromEntries(read.map((d) => [d?.id, d?.checks ?? []])));
  const answer = /** @type {any} */ (
    await deps.ai.judge({
      stage: "critic",
      system: CRITIC_BRIEF,
      parts: [
        { type: "text", text: subjectLines(input.subject) },
        { type: "text", text: `The checklists, for reference:\n\n${checklists}` },
        ...(order.length ? [{ type: /** @type {const} */ ("text"), text: `Code's order, by what changes a hiring decision most (best first): ${order.map((f) => f.id).join(", ")}.` }] : []),
        { type: "text", text: drafts.length ? `The findings to review (${drafts.length}):\n\n${drafts.map((f) => findingText(f, checked.get(f.id) ?? [])).join("\n\n")}` : "The first pass wrote no findings. Write the headline and return an empty list of decisions." },
      ],
      schema: criticSchema(drafts.map((f) => f.id)),
    })
  );
  const decisions = (answer.decisions ?? []).map((/** @type {any} */ d) => ({
    id: String(d.id),
    decision: /** @type {"keep" | "rewrite" | "remove"} */ (d.decision),
    reason: REMOVE_REASONS.includes(d.reason) ? d.reason : "generic",
    note: String(d.note ?? ""),
    rewrite: d.decision === "rewrite" && d.rewrite ? { title: String(d.rewrite.title), whyItMatters: String(d.rewrite.why_it_matters), fix: String(d.rewrite.fix), copyText: typeof d.rewrite.copy_text === "string" && d.rewrite.copy_text.trim() ? d.rewrite.copy_text.trim() : null } : null,
  }));
  const removed = decisions.filter((/** @type {any} */ d) => d.decision === "remove").length;
  deps.emit({ kind: "log", by: "ai", log: `kept ${drafts.length - removed} of ${drafts.length} findings, removed ${removed}` });
  return { ran: true, headline: String(answer.headline ?? "").trim(), decisions, caveats: (answer.caveats ?? []).map(String) };
}

/**
 * The findings after the critic: removed ones out, rewrites applied. A
 * finding the critic said nothing about is kept as it was.
 * @param {FindingDraft[]} drafts
 * @param {AuditState["critic"]} critic
 */
export function applyCritic(drafts, critic) {
  /** @type {FindingDraft[]} */
  const kept = [];
  /** @type {import("./types").AuditResult["critic"]["removed"]} */
  const removed = [];
  let rewritten = 0;
  const byId = new Map((critic?.decisions ?? []).map((d) => [d.id, d]));
  for (const f of drafts) {
    const d = byId.get(f.id);
    if (d?.decision === "remove") removed.push({ title: f.title, surface: f.surface, reason: d.reason, note: d.note });
    else if (d?.decision === "rewrite" && d.rewrite) {
      rewritten++;
      kept.push({ ...f, title: d.rewrite.title || f.title, whyItMatters: d.rewrite.whyItMatters || f.whyItMatters, fix: d.rewrite.fix || f.fix, copyText: d.rewrite.copyText ?? f.copyText });
    } else kept.push(f);
  }
  return { kept, removed, rewritten };
}
