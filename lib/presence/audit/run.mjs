// @ts-check
// Runs an audit, one stage at a time.
//
// A full audit is several model calls of a minute or more each, far longer
// than one Worker request should hold (and longer than ctx.waitUntil keeps
// an isolate alive, lib/background.ts). So the audit is cut into stages
// (planAudit), each a function of the input and of a plain-JSON state:
//
//   state = createState()
//   for (const stage of planAudit(input)) state = await runStage(input, state, stage, deps)
//   result = finishAudit(input, state)
//
// The caller decides where a stage runs: all in one process
// (runPresenceAudit, as scripts/presence-audit.mjs does), or one stage per
// Workflow step, queue message or request, with the state stored in between
// and the pictures kept wherever the caller keeps them (they are part of the
// input, never of the state). A stage that fails marks its surface "failed"
// and the audit goes on; running it again replaces that.
//
// Every stage reports what it is doing as ProgressSteps (deps.onProgress and
// state.steps), which the page narrates while it waits.
import { PresenceAiError, usageTotals } from "./ai.mjs";
import { AUDIT_MAX_USD, countedUsd } from "./budget.mjs";
import { applyCritic, runCritic } from "./critic.mjs";
import { SURFACES } from "./criteria.mjs";
import { auditGithub } from "./github.mjs";
import { auditLinkedin } from "./linkedin.mjs";
import { tryNamedLinks } from "./links.mjs";
import { allDrafts, reviewable } from "./merge.mjs";
import { auditPhoto } from "./photo.mjs";
import { linksOf, textsOf } from "./reading.mjs";
import { auditResume } from "./resume.mjs";
import { checksAgreeingWith } from "./common.mjs";
import { MAX_TOP_FIXES, blankChecks, countStatuses, overallScore, rankFindings, surfaceScore } from "./score.mjs";
import { knownOf, settleFindings } from "./settle.mjs";
import { auditSite } from "./site.mjs";
import { auditTogether } from "./together.mjs";

/** @typedef {import("./types").AuditInput} AuditInput */
/** @typedef {import("./types").AuditState} AuditState */
/** @typedef {import("./types").AuditDeps} AuditDeps */
/** @typedef {import("./types").StageId} StageId */
/** @typedef {import("./types").SurfaceId} SurfaceId */
/** @typedef {import("./types").SurfaceDraft} SurfaceDraft */

export const AUDIT_VERSION = 1;

/**
 * The order stages run in. The resume comes before LinkedIn (which is
 * compared with it), the photo after GitHub (whose avatar it looks at), and
 * "together" and the critic last, since they read what the others found.
 * @type {StageId[]}
 */
export const STAGE_ORDER = ["site", "github", "photo", "resume", "linkedin", "together", "critic"];

/** What to hand over for a surface that was not given. */
export const NEEDS = /** @type {Record<SurfaceId, string>} */ ({
  site: "Give us your site's address.",
  github: "Give us your GitHub username.",
  photo: "Upload the photo you use, or add your GitHub username so we can look at your avatar.",
  linkedin: "LinkedIn can't be read from outside. Upload your export (Settings, Data privacy, Get a copy of your data) or the PDF from More, Save to PDF.",
  resume: "Upload your resume as a PDF.",
  together: "This compares your places with each other, so it needs at least two of them.",
});

/** Which surfaces the input gives us something to read for. */
export function givenSurfaces(/** @type {AuditInput} */ input) {
  const li = input.linkedin;
  /** @type {SurfaceId[]} */
  const given = [];
  if (input.site?.url) given.push("site");
  if (input.github?.login) given.push("github");
  if (input.photos?.length || input.github?.login) given.push("photo");
  if (input.resume && (input.resume.pdf?.length || input.resume.text?.trim() || input.resume.uploaded)) given.push("resume");
  if (li && (li.text?.trim() || li.screenshots?.length || Object.values(li.export ?? {}).some((f) => f?.trim()))) given.push("linkedin");
  if (given.length >= 2) given.push("together");
  return given;
}

/** The stages this input needs, in the order to run them. Empty when there is nothing to audit. */
export function planAudit(/** @type {AuditInput} */ input) {
  const given = new Set(givenSurfaces(input));
  return given.size ? STAGE_ORDER.filter((s) => s === "critic" || given.has(/** @type {SurfaceId} */ (s))) : [];
}

/** @returns {AuditState} */
export function createState(now = new Date()) {
  return { version: AUDIT_VERSION, startedAt: now.toISOString(), done: [], surfaces: {}, critic: null, steps: [], calls: [] };
}

/** @type {Record<SurfaceId, (input: AuditInput, deps: any) => Promise<SurfaceDraft>>} */
const AUDITORS = { site: auditSite, github: auditGithub, photo: auditPhoto, resume: auditResume, linkedin: auditLinkedin, together: auditTogether };

const OUR_SIDE = "That is a problem on our side, not with what you gave us.";

/** What the person is told, by what went wrong: no key names, schema paths or provider messages. The real error is logged (failureLog). */
const TOLD = /** @type {Record<import("./ai.mjs").AiErrorCode, string>} */ ({
  invalid_answer: "The AI's answer for this part came back unfinished or unusable, so there was nothing we could show you.",
  refused: "The AI declined to look at this part.",
  rate_limited: `The AI service is taking no more requests from us right now. ${OUR_SIDE}`,
  unreachable: `The AI service did not answer in time. ${OUR_SIDE}`,
  auth: `The AI service did not accept our request. ${OUR_SIDE}`,
  account: `The AI service did not accept our request. ${OUR_SIDE}`,
  api: `The AI service did not accept our request. ${OUR_SIDE}`,
  missing_key: `The AI service is not set up. ${OUR_SIDE}`,
  over_budget: "",
  stopped: "",
});

/** @returns {string} */
const failure = (/** @type {unknown} */ e) => (e instanceof PresenceAiError ? TOLD[e.code] || e.message : `Something went wrong on our side while reading this part. ${OUR_SIDE}`);

/** The same for a place, with what it means for the score. An audit stopped by a cost limit says its own piece. */
const surfaceFailure = (/** @type {unknown} */ e) =>
  e instanceof PresenceAiError && e.code === "over_budget" ? e.message : `${failure(e)} This part is left out of your score, not marked down. Your next audit will try it again.`;

/**
 * A failed stage's real error, for us. Never the person's text: an error
 * that is not ours can quote what it choked on (JSON.parse does), so of those
 * only the kind and the place in the code are kept.
 * @param {StageId} stage
 * @param {unknown} e
 * @param {import("./types").AiCallLog[]} calls the stage's own
 */
function failureLog(stage, e, calls) {
  const err = /** @type {any} */ (e);
  const at = String(err?.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 3).map((l) => l.trim().slice(0, 200)).join(" ");
  return {
    stage,
    code: e instanceof PresenceAiError ? e.code : "code",
    detail: e instanceof PresenceAiError ? e.detail : `${err?.name ?? "Error"} ${at || "at an unknown place"}`,
    attempts: calls.length,
    stops: calls.map((c) => c.stopReason ?? "none").join(","),
    outputTokens: calls.map((c) => c.outputTokens).join(","),
  };
}

const consoleLog = (/** @type {string} */ event, /** @type {Record<string, unknown>} */ data) => console.error(JSON.stringify({ event, ...data }));

/**
 * Runs one stage and returns the state after it. Never throws for a failed
 * stage: the surface is marked failed (or the critic as not run) and says why.
 * @param {AuditInput} input
 * @param {AuditState} prior
 * @param {StageId} stage
 * @param {AuditDeps} deps
 * @returns {Promise<AuditState>}
 */
export async function runStage(input, prior, stage, deps) {
  const now = deps.now ?? (() => new Date());
  /** @type {AuditState} */
  const state = { ...prior, done: prior.done.filter((s) => s !== stage), surfaces: { ...prior.surfaces }, steps: [...prior.steps], calls: [...prior.calls] };
  const emit = (/** @type {Partial<import("./types").ProgressStep>} */ step) => {
    /** @type {import("./types").ProgressStep} */
    const full = { kind: "log", by: null, ...step, seq: state.steps.length, at: now().toISOString(), stage };
    state.steps.push(full);
    deps.onProgress?.(full);
  };
  const callsBefore = deps.ai.calls.length;
  // Each question knows what the audit may still spend, so it is only asked, or asked again, when it fits.
  /** @type {import("./types").AuditAi} */
  const ai = {
    model: deps.ai.model,
    calls: deps.ai.calls,
    judge: (req) => deps.ai.judge({ ...req, roomUsd: AUDIT_MAX_USD - countedUsd([...prior.calls, ...deps.ai.calls.slice(callsBefore)]) }),
  };
  const report = (/** @type {unknown} */ e) => (deps.log ?? consoleLog)("presence_audit.stage_failed", failureLog(stage, e, deps.ai.calls.slice(callsBefore)));
  const ctx = { ...deps, ai, now, emit, state };
  if (stage === "critic") {
    // The links the findings name are opened first, so that the second pass, and code after it, can say whether they load.
    const links = await tryNamedLinks(reviewable(state).drafts, { tried: linksOf(state), texts: textsOf(state), fetcher: deps.fetcher }).catch(() => []);
    const withLinks = links.length ? { links } : {};
    if (links.length) emit({ kind: "log", by: "code", log: `${links.length} links the findings name tried: ${links.filter((l) => l.verdict === "broken").length || "none"} dead` });
    state.critic = { ran: false, headline: "", decisions: [], caveats: [], ...withLinks };
    try {
      state.critic = { ...(await runCritic(input, ctx)), ...withLinks };
    } catch (e) {
      report(e);
      state.critic = { ran: false, headline: "", decisions: [], caveats: [`The second-pass review could not run, so these findings have not been through it. ${failure(e)}`], ...withLinks };
      emit({ kind: "log", by: "ai", log: "the second pass could not run" });
    }
    emit({ kind: "done", narration: "Your audit is ready." });
  } else {
    /** @type {SurfaceDraft} */
    let draft;
    try {
      draft = await AUDITORS[stage](input, ctx);
    } catch (e) {
      report(e);
      draft = { id: stage, status: "failed", source: "", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: surfaceFailure(e) };
    }
    state.surfaces[stage] = draft;
    // The score so far: a criterion the model passed while a fix is open against it is
    // not a full pass (common.mjs). The stored checklist stays as judged; the final
    // result is made to agree with the findings the second pass keeps.
    const score = draft.status === "read" ? surfaceScore(checksAgreeingWith(state.surfaces, allDrafts(state))[stage] ?? draft.checks) : null;
    emit({ kind: "surface_done", score, log: draft.status === "read" ? `${stage}: ${score ?? "no"} of 100` : `${stage} could not be read: ${draft.error ?? ""}` });
  }
  state.calls.push(...deps.ai.calls.slice(callsBefore));
  state.done.push(stage);
  return state;
}

/**
 * The finished audit from the state: the scores, the findings after the
 * critic, in order, with what each is worth.
 * @param {AuditInput} input
 * @param {AuditState} state
 * @param {Date} [now]
 * @returns {import("./types").AuditResult}
 */
export function finishAudit(input, state, now = new Date()) {
  /** @type {Partial<Record<SurfaceId, import("./types").Check[]>>} */
  const checksBySurface = {};
  /** @type {Partial<Record<SurfaceId, number | null>>} */
  const scores = {};
  const surfaces = /** @type {Record<SurfaceId, import("./types").SurfaceResult>} */ ({});
  const { drafts, merged } = reviewable(state);
  const reviewed = applyCritic(drafts, state.critic);
  // What the second pass left is held against what code knows once more: it can only lose something false or say what is so about a link.
  const { kept, removed: settled } = settleFindings(reviewed.kept, knownOf(state));
  const removed = [...merged, ...reviewed.removed, ...settled];
  const rewritten = reviewed.rewritten;
  const agreed = checksAgreeingWith(state.surfaces, kept);
  for (const id of SURFACES) {
    const d = state.surfaces[id];
    if (d?.status === "read") {
      const checks = agreed[id] ?? d.checks;
      checksBySurface[id] = checks;
      scores[id] = surfaceScore(checks);
      surfaces[id] = {
        id,
        status: "read",
        score: scores[id] ?? null,
        source: d.source,
        summary: d.summary,
        checks,
        counts: countStatuses(checks),
        ...(d.potentialScore !== undefined ? { potentialScore: d.potentialScore } : {}),
        ...(d.advice ? { advice: d.advice } : {}),
        ...(d.caveats?.length ? { caveats: [...new Set(d.caveats)] } : {}),
      };
    } else {
      const checks = blankChecks(id, d ? "This part of the audit could not be read." : "Not given yet.");
      surfaces[id] = { id, status: d ? "failed" : "missing", score: null, source: d?.source ?? "", summary: "", checks, counts: countStatuses(checks), ...(d ? { error: d.error ?? "It could not be read." } : { needs: NEEDS[id] }) };
    }
  }
  const overall = overallScore(scores);
  const ranked = rankFindings(kept, checksBySurface);
  const unsupported = SURFACES.flatMap((s) => /** @type {import("./types").AuditResult["critic"]["removed"]} */ (state.surfaces[s]?.facts?.unsupported ?? []));
  const best = SURFACES.filter((s) => typeof scores[s] === "number").sort((a, b) => /** @type {number} */ (scores[b]) - /** @type {number} */ (scores[a]))[0];
  const fallback = overall.score == null ? "Nothing could be read, so there is no audit yet." : `${overall.surfacesRead} of ${overall.surfacesTotal} places read. Your strongest is ${best === "github" ? "GitHub" : best === "linkedin" ? "LinkedIn" : `your ${best}`}; the fixes below start with what would change most for someone deciding whether to hire you.`;
  return {
    version: AUDIT_VERSION,
    auditedAt: now.toISOString(),
    subject: { name: input.subject?.name ?? null, githubLogin: input.github?.login ?? null, siteUrl: input.site?.url ?? null, goal: input.subject?.goal ?? null },
    overall: { score: overall.score, surfacesRead: overall.surfacesRead, surfacesTotal: overall.surfacesTotal, weights: overall.weights, formula: overall.formula },
    headline: state.critic?.headline || fallback,
    surfaces,
    fixes: ranked.slice(0, MAX_TOP_FIXES),
    alsoWorthDoing: ranked.slice(MAX_TOP_FIXES),
    critic: { ran: Boolean(state.critic?.ran), kept: kept.length, rewritten, removed: [...removed, ...unsupported] },
    caveats: [...new Set((state.critic?.caveats ?? []).filter(Boolean))],
    steps: state.steps,
    usage: usageTotals(state.calls),
  };
}

/**
 * The whole audit in one go.
 * @param {AuditInput} input
 * @param {AuditDeps} deps
 */
export async function runPresenceAudit(input, deps) {
  const now = deps.now ?? (() => new Date());
  let state = createState(now());
  for (const stage of planAudit(input)) state = await runStage(input, state, stage, deps);
  return finishAudit(input, state, now());
}

/**
 * The whole audit as a stream: each ProgressStep as it happens, then the
 * result. For a streamed response (server-sent events) the page narrates.
 * @param {AuditInput} input
 * @param {AuditDeps} deps
 * @returns {AsyncGenerator<{ type: "step", step: import("./types").ProgressStep } | { type: "result", result: import("./types").AuditResult }>}
 */
export async function* streamPresenceAudit(input, deps) {
  /** @type {import("./types").ProgressStep[]} */
  const queue = [];
  /** @type {(() => void) | null} */
  let wake = null;
  let finished = false;
  /** @type {import("./types").AuditResult | undefined} */
  let result;
  /** @type {unknown} */
  let error;
  const running = runPresenceAudit(input, {
    ...deps,
    onProgress: (step) => {
      deps.onProgress?.(step);
      queue.push(step);
      wake?.();
    },
  })
    .then(
      (r) => void (result = r),
      (e) => void (error = e ?? new Error("audit failed"))
    )
    .finally(() => {
      finished = true;
      wake?.();
    });
  for (;;) {
    while (queue.length) yield { type: "step", step: /** @type {import("./types").ProgressStep} */ (queue.shift()) };
    if (finished) break;
    await new Promise((r) => (wake = () => r(undefined)));
    wake = null;
  }
  await running;
  if (error) throw error;
  yield { type: "result", result: /** @type {import("./types").AuditResult} */ (result) };
}
