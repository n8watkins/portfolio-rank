// @ts-check
// An account's audit as a job that survives its runner (docs/PRESENCE-AUDIT.md
// "Running an audit for an account"). A full audit is ten minutes or more
// (./estimate.mjs has the measured times), so it never runs inside a request:
// it is a row (./jobs.mjs) that a runner moves forward one small step at a
// time with advance(), and everything a step learns is saved before the next
// one starts.
//
//   advance(ctx, id) does exactly one thing and says what comes next:
//     takes a queued audit, and asks for the browser capture when the plan
//       has a site (ctx.startCapture: a GitHub Actions run in production)
//     runs the next stage that does not need the capture (GitHub, resume,
//       LinkedIn), so the model works while the browser does
//     waits for the capture, up to CAPTURE_WAIT_MS, then goes on with or
//       without it (without: the browser-only checks say "not checked")
//     runs the stages that read the capture (site, photo), then "together"
//       and the second-pass critic
//     writes the result
//   and once the audit is over, however it ended, does what is left to do:
//   its files, its email (./ending.mjs)
//
// It reads the row first every time, so a step that is run again (a Workflow
// retry, a restart) picks up exactly where the row says: a finished stage is
// never run twice, and a stage that died half way runs again from the state
// before it. And it holds the audit's lease while it works (./jobs.mjs
// claimAudit), so two runners that reach the same audit at once (a retry
// racing the try it replaces, two processes) take turns: the second is told
// to wait and runs nothing. Who calls advance is the runner's business: a Cloudflare
// Workflow in production, one step per call (worker/presence-audit.ts), and
// a plain loop where there is no Workflow (runToEnd: local development and
// the tests).
import { PresenceAiError } from "./ai.mjs";
import { AUDIT_MAX_USD, countedUsd, openCalls, recordCalls, spentOn } from "./budget.mjs";
import { deleteFiles } from "./artifacts.mjs";
import { afterEnd } from "./ending.mjs";
import { LEASE_RENEW_MS, addStep, claimAudit, dropStepsFrom, failAudit, finishAuditRow, getAudit, getAuditLight, giveUpCapture, newAuditId, releaseLease, renewLease, saveState, setCapture, setStage } from "./jobs.mjs";
import { STAGE_ORDER, createState, finishAudit, planAudit, runStage as engineRunStage } from "./run.mjs";

/** @typedef {import("./types").StageId} StageId */
/** @typedef {import("./types").AuditState} AuditState */
/** @typedef {import("./types").AuditInput} AuditInput */
/** @typedef {import("./types").ProgressStep} ProgressStep */

/** The stages that look at what the browser captured. Everything else can run while the capture is still out. */
export const NEEDS_CAPTURE = /** @type {StageId[]} */ (["site", "photo"]);
/** How long an audit waits for its capture before going on without it. */
export const CAPTURE_WAIT_MS = 9 * 60_000;
/** How long a runner sleeps between looks at a capture that is not in yet. */
export const CAPTURE_POLL_MS = 5_000;
/** How long a runner sleeps when another runner holds the audit (./jobs.mjs claimAudit). */
export const BUSY_POLL_MS = 5_000;

/**
 * The stages of an audit in the order the job runs them: those that need no
 * capture first, then the ones that read it, then "together" and the critic
 * (which read what the others found).
 * @param {AuditInput} input
 * @returns {StageId[]}
 */
export function jobPlan(input) {
  const plan = planAudit(input);
  const last = /** @type {StageId[]} */ (["together", "critic"]);
  const rank = (/** @type {StageId} */ s) => (last.includes(s) ? 2 : NEEDS_CAPTURE.includes(s) ? 1 : 0) * 10 + STAGE_ORDER.indexOf(s);
  return [...plan].sort((a, b) => rank(a) - rank(b));
}

/** Whether a stage has run and needs no second run: it is in `done` (a failed surface stays failed, the audit goes on). */
const finished = (/** @type {AuditState} */ state, /** @type {StageId} */ stage) => state.done.includes(stage);

/**
 * What the runner needs from its surroundings.
 * @typedef {{
 *   db: any,
 *   store: import("./artifacts.mjs").FileStore,
 *   deps: (onProgress: (step: ProgressStep) => void) => import("./types").AuditDeps,
 *   loadInput: (row: import("./jobs.mjs").AuditRow, stage: StageId) => Promise<AuditInput | null>,
 *   startCapture: (row: import("./jobs.mjs").AuditRow) => Promise<{ status: "waiting", via: string, run?: string | null } | { status: "none", reason: string } | { status: "ready", manifest: unknown }>,
 *   runStage?: typeof engineRunStage,
 *   gate?: import("./ending.mjs").EndContext["gate"],
 *   siteUrl?: string,
 *   runner?: string,
 *   now?: () => number,
 *   captureWaitMs?: number,
 *   capturePollMs?: number,
 *   busyPollMs?: number,
 *   log?: (event: string, data?: Record<string, unknown>) => void,
 * }} JobContext
 */

/** @typedef {{ status: "continue" } | { status: "wait", ms: number } | { status: "done" } | { status: "failed", error: string } | { status: "gone" }} Advance */

/**
 * The model client with this audit's ceiling on it (./budget.mjs
 * AUDIT_MAX_USD): past it no further question is asked, so the part that
 * asked is marked as failed and the audit ends with what it has.
 * @param {import("./types").AuditAi} ai
 * @param {number} spentBefore
 * @returns {import("./types").AuditAi}
 */
export function cappedAi(ai, spentBefore, max = AUDIT_MAX_USD) {
  return {
    model: ai.model,
    calls: ai.calls,
    judge: async (req) => {
      if (spentBefore + countedUsd(ai.calls) >= max) throw new PresenceAiError("over_budget", "This audit reached its size limit, so this part was left out.");
      return ai.judge(req);
    },
  };
}

/** Adds a step of the job's own (the capture's narration) to the state, the way the engine adds a stage's. */
function jobStep(/** @type {AuditState} */ state, /** @type {Partial<ProgressStep>} */ step, /** @type {number} */ now) {
  /** @type {ProgressStep} */
  const full = { kind: "log", by: "code", stage: "site", ...step, job: true, seq: state.steps.length, at: new Date(now).toISOString() };
  return { state: { ...state, steps: [...state.steps, full] }, step: full };
}

/** ./ending.mjs afterEnd with what this runner has. */
const ended = (/** @type {JobContext} */ ctx, /** @type {string} */ id) => afterEnd({ db: ctx.db, store: ctx.store, gate: ctx.gate ?? null, siteUrl: ctx.siteUrl ?? "", log: ctx.log }, id);

/**
 * Moves the audit forward by one step. A step that finds it over, or ends
 * it, also sees to what the end leaves to do: run again after a crash in
 * between, it does so then.
 * @param {JobContext} ctx
 * @param {string} id
 * @returns {Promise<Advance>}
 */
export async function advance(ctx, id) {
  const out = await advanceOnce(ctx, id);
  if (out.status === "done" || out.status === "failed") await ended(ctx, id);
  return out;
}

/**
 * @param {JobContext} ctx
 * @param {string} id
 * @returns {Promise<Advance>}
 */
async function advanceOnce(ctx, id) {
  const now = ctx.now ?? Date.now;
  const lease = newAuditId();
  const claim = await claimAudit(ctx.db, id, { lease, runner: ctx.runner ?? "", now: now() });
  // Another runner is on it: this one looks again shortly and does no work of its own.
  if (claim === "busy") return { status: "wait", ms: ctx.busyPollMs ?? BUSY_POLL_MS };
  if (claim === "gone") {
    const row = await getAuditLight(ctx.db, id);
    if (row?.status === "done") return { status: "done" };
    return row?.status === "failed" ? { status: "failed", error: row.error ?? "" } : { status: "gone" };
  }
  // A stage can be minutes of model time: the lease is kept alive while it runs.
  const beat = setInterval(() => void renewLease(ctx.db, id, lease, { now: now() }).catch(() => {}), LEASE_RENEW_MS);
  /** @type {any} */ (beat).unref?.();
  try {
    return await step(ctx, id);
  } finally {
    clearInterval(beat);
    await releaseLease(ctx.db, id, lease).catch(() => {});
  }
}

/**
 * The one step, with the audit's lease held.
 * @param {JobContext} ctx
 * @param {string} id
 * @returns {Promise<Advance>}
 */
async function step(ctx, id) {
  const now = ctx.now ?? Date.now;
  const log = ctx.log ?? (() => {});
  const row = await getAudit(ctx.db, id);
  if (!row) return { status: "gone" };
  let state = row.state ?? createState(new Date(now()));
  const plan = row.plan;

  // The capture is asked for once, before anything else, so the browser works while the model does.
  if (plan.includes("site") && (!row.capture || row.capture.status === "wanted")) {
    const base = row.capture ?? {};
    /** @type {Awaited<ReturnType<JobContext["startCapture"]>>} */
    let started;
    try {
      started = await ctx.startCapture(row);
    } catch (e) {
      started = { status: "none", reason: `the capture could not be started: ${String(/** @type {any} */ (e)?.message ?? e).slice(0, 160)}` };
    }
    log("presence_audit.capture", { id, status: started.status, ...("via" in started ? { via: started.via } : {}), ...("reason" in started ? { reason: started.reason } : {}) });
    const said = jobStep(
      state,
      started.status === "none"
        ? { log: `no browser capture this time (${started.reason}): the checks that need a browser are left out` }
        : { kind: "start", narration: "Opening your site in a real browser, on a desktop and on a phone.", log: "browser capture started" },
      now()
    );
    state = said.state;
    const kept = await setCapture(ctx.db, id, { ...base, ...started, startedAt: new Date(now()).toISOString() }, { now: now() });
    // Deleted with its account while the capture was taken: its files go too.
    if (!kept && started.status === "ready") await deleteFiles(ctx.store, /** @type {any} */ (started.manifest)?.keys ?? []);
    await saveState(ctx.db, id, state, { now: now() });
    await addStep(ctx.db, id, said.step, { now: now() });
    return { status: "continue" };
  }

  const waiting = row.capture?.status === "waiting";
  const next = plan.find((s) => !finished(state, s) && !(waiting && NEEDS_CAPTURE.includes(s)) && !(waiting && (s === "together" || s === "critic")));
  if (!next && waiting) {
    // Everything that can run without the capture has. Has it arrived? (The capture job writes the row itself.)
    const waited = now() - Date.parse(row.capture.startedAt ?? row.createdAt);
    if (waited < (ctx.captureWaitMs ?? CAPTURE_WAIT_MS)) {
      await setStage(ctx.db, id, "capture", { now: now() });
      return { status: "wait", ms: ctx.capturePollMs ?? CAPTURE_POLL_MS };
    }
    // It may have arrived since the row was read: the next step looks again.
    if (!(await giveUpCapture(ctx.db, id, { now: now() }))) return { status: "continue" };
    const said = jobStep(state, { log: "the browser capture did not arrive in time: going on without it, and the checks that need a browser are left out" }, now());
    state = said.state;
    await saveState(ctx.db, id, state, { now: now() });
    await addStep(ctx.db, id, said.step, { now: now() });
    log("presence_audit.capture", { id, status: "timeout" });
    return { status: "continue" };
  }

  if (next) {
    await setStage(ctx.db, id, next, { now: now() });
    // A stage that died half way left steps behind: it narrates itself again.
    await dropStepsFrom(ctx.db, id, state.steps.length);
    if (row.capture?.status === "failed" && next === "site" && !state.steps.some((s) => /capture failed/.test(s.log ?? ""))) {
      const said = jobStep(state, { log: `the browser capture failed${row.capture.error ? ` (${String(row.capture.error).slice(0, 120)})` : ""}: the checks that need a browser are left out` }, now());
      state = said.state;
      await addStep(ctx.db, id, said.step, { now: now() });
    }
    /** @type {import("./types").AuditDeps} */
    let deps;
    /** @type {Promise<unknown>[]} */
    const writes = [];
    try {
      deps = ctx.deps((step) => void writes.push(addStep(ctx.db, id, step, { now: now() }).catch(() => {})));
    } catch (e) {
      // No model key: nothing can be judged, and saying so beats six failed surfaces.
      const error = e instanceof PresenceAiError ? "The audit is not set up on this site yet." : `The audit could not start: ${String(/** @type {any} */ (e)?.message ?? e).slice(0, 160)}`;
      await failAudit(ctx.db, id, error, { now: now() });
      log("presence_audit.failed", { id, error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 200) });
      return { status: "failed", error };
    }
    const input = await ctx.loadInput(row, next);
    if (!input) {
      const error = "Your profile was not found, so there was nothing to audit.";
      await failAudit(ctx.db, id, error, { now: now() });
      return { status: "failed", error };
    }
    const started = now();
    const { ai } = deps;
    deps = { ...deps, ai: cappedAi(ai, await spentOn(ctx.db, id)) };
    await openCalls(ctx.db, id);
    try {
      state = await (ctx.runStage ?? engineRunStage)(input, state, next, deps);
    } finally {
      // Whatever happened to the stage, no write is left in flight behind it.
      await Promise.all(writes);
      // Written down before the stage is saved, and also when it threw: the money is spent either way.
      await recordCalls(ctx.db, id, ai.calls);
    }
    await saveState(ctx.db, id, state, { now: now() });
    log("presence_audit.stage", { id, stage: next, ms: now() - started, read: next === "critic" ? Boolean(state.critic?.ran) : state.surfaces[/** @type {import("./types").SurfaceId} */ (next)]?.status === "read" });
    return { status: "continue" };
  }

  // Every stage has run: the result. The input's pictures play no part in it.
  const input = await ctx.loadInput(row, "critic");
  if (!input) {
    const error = "Your profile was not found, so there was nothing to audit.";
    await failAudit(ctx.db, id, error, { now: now() });
    return { status: "failed", error };
  }
  const result = finishAudit(input, state, new Date(now()));
  const ended = await finishAuditRow(ctx.db, id, result, { now: now() });
  log("presence_audit.finished", { id, status: ended, score: result.overall.score, read: result.overall.surfacesRead, usd: result.usage.usd, modelMs: result.usage.ms });
  if (ended === "failed") return { status: "failed", error: "Nothing could be read, so there is no audit." };
  return { status: "done" };
}

/** What a person is told when the runner itself broke, whatever broke it. */
export const RUNNER_ERROR = "The audit stopped on an error on our side.";

/**
 * Runs the audit to its end in this process: the runner where there is no
 * Workflow (local development, the tests). A step that throws is tried
 * again, `tries` times in all, before the audit is marked failed.
 * @param {JobContext} ctx
 * @param {string} id
 * @param {{ tries?: number, sleep?: (ms: number) => Promise<void>, maxSteps?: number }} [options]
 */
export async function runToEnd(ctx, id, { tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxSteps = 400 } = {}) {
  const giveUp = async () => {
    await failAudit(ctx.db, id, RUNNER_ERROR, { now: (ctx.now ?? Date.now)() }).catch(() => {});
    await ended(ctx, id);
    return { status: "failed", error: RUNNER_ERROR };
  };
  let failures = 0;
  for (let i = 0; i < maxSteps; i++) {
    /** @type {Advance} */
    let out;
    try {
      out = await advance(ctx, id);
      failures = 0;
    } catch (e) {
      failures++;
      (ctx.log ?? (() => {}))("presence_audit.step_error", { id, failures, error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 300) });
      if (failures >= tries) return giveUp();
      await sleep(1000 * failures);
      continue;
    }
    if (out.status === "wait") await sleep(out.ms);
    else if (out.status !== "continue") return out;
  }
  return giveUp();
}
