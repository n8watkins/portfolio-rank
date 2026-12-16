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
import { allDrafts, applyCritic, runCritic } from "./critic.mjs";
import { SURFACES } from "./criteria.mjs";
import { auditGithub } from "./github.mjs";
import { auditLinkedin } from "./linkedin.mjs";
import { auditPhoto } from "./photo.mjs";
import { auditResume } from "./resume.mjs";
import { lowerPassesWithOpenFixes } from "./common.mjs";
import { MAX_TOP_FIXES, blankChecks, countStatuses, overallScore, rankFindings, surfaceScore } from "./score.mjs";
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
  if (input.resume && (input.resume.pdf?.length || input.resume.text?.trim())) given.push("resume");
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

const failure = (/** @type {unknown} */ e) =>
  e instanceof PresenceAiError ? e.message : `This part of the audit stopped on an error: ${String(/** @type {any} */ (e)?.message ?? e).slice(0, 200)}`;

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
  const ctx = { ...deps, now, emit, state };
  if (stage === "critic") {
    try {
      state.critic = await runCritic(input, ctx);
    } catch (e) {
      state.critic = { ran: false, headline: "", decisions: [], caveats: [`The second-pass review could not run, so these findings have not been through it. ${failure(e)}`] };
      emit({ kind: "log", by: "ai", log: "the second pass could not run" });
    }
    emit({ kind: "done", narration: "Your audit is ready." });
  } else {
    /** @type {SurfaceDraft} */
    let draft;
    try {
      draft = await AUDITORS[stage](input, ctx);
    } catch (e) {
      draft = { id: stage, status: "failed", source: "", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: failure(e) };
    }
    state.surfaces[stage] = draft;
    // A criterion the model passed while a fix is open against it is not a full pass
    // (common.mjs). A "together" fix can be against another surface's criterion.
    const open = SURFACES.flatMap((s) => (state.surfaces[s]?.status === "read" ? /** @type {SurfaceDraft} */ (state.surfaces[s]).findings.flatMap((f) => f.resolves) : []));
    for (const s of SURFACES) {
      const d = state.surfaces[s];
      if (d?.status === "read") state.surfaces[s] = { ...d, checks: lowerPassesWithOpenFixes(d.checks, open) };
    }
    draft = /** @type {SurfaceDraft} */ (state.surfaces[stage]);
    emit({ kind: "surface_done", score: draft.status === "read" ? surfaceScore(draft.checks) : null, log: draft.status === "read" ? `${stage}: ${surfaceScore(draft.checks) ?? "no"} of 100` : `${stage} could not be read: ${draft.error ?? ""}` });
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
  for (const id of SURFACES) {
    const d = state.surfaces[id];
    if (d?.status === "read") {
      checksBySurface[id] = d.checks;
      scores[id] = surfaceScore(d.checks);
      surfaces[id] = {
        id,
        status: "read",
        score: scores[id] ?? null,
        source: d.source,
        summary: d.summary,
        checks: d.checks,
        counts: countStatuses(d.checks),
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
  const { kept, removed, rewritten } = applyCritic(allDrafts(state), state.critic);
  const ranked = rankFindings(kept, checksBySurface);
  const unsupported = SURFACES.flatMap((s) => /** @type {import("./types").AuditResult["critic"]["removed"]} */ (state.surfaces[s]?.facts?.unsupported ?? []));
  const best = SURFACES.filter((s) => typeof scores[s] === "number").sort((a, b) => /** @type {number} */ (scores[b]) - /** @type {number} */ (scores[a]))[0];
  const fallback = overall.score == null ? "Nothing could be read, so there is no audit yet." : `${overall.surfacesRead} of ${overall.surfacesTotal} places read. Your strongest is ${best === "github" ? "GitHub" : best === "linkedin" ? "LinkedIn" : `your ${best}`}; the fixes below are in order of what they are worth for the time they take.`;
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
