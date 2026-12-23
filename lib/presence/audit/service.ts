import { db, ensureSchema, onWorkers } from "@/lib/db";
import { runInBackground } from "@/lib/background";
import { publicFetcher } from "@/lib/grader/quick";
import { emailGate, workerEnv } from "@/lib/grader/server";
import { siteUrl } from "@/lib/site";
import { testStandInsAllowed } from "@/lib/test-mode.mjs";
import { AUDIT_ID, envSlug } from "@/lib/presence/keys.mjs";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import type { PresenceAccount } from "@/lib/presence/profile/server";
import { presenceStore } from "@/lib/presence/profile/storage";
import { ensureProfile } from "@/lib/presence/profile/store.mjs";
import { contentTypeOf, manifestImages, type FileStore } from "./artifacts.mjs";
import { AUDIT_EMAIL_KIND, afterEnd, noticeAddress, setNotice, type EndContext } from "./ending.mjs";
import { outlineInput, siteTargets, stageInput } from "./inputs.mjs";
import { jobPlan, runToEnd, type JobContext } from "./job.mjs";
import { AUDITS_PER_DAY, activeAudit, auditHistory, failAudit, getAudit, getAuditLight, latestAudit, latestDone, queueAudit, startedToday, stepsAfter, type AuditRow } from "./jobs.mjs";
import { presenceAuditDeps } from "./server";
import type { StageId } from "./types";
import { auditChanges, ownerResult, runningView } from "./view.mjs";

// An account's audit, as the page and its routes use it
// (docs/PRESENCE-AUDIT.md "Running an audit for an account"): start one, read
// how it is going, read the result. The audit itself never runs in a request:
//
//   on Cloudflare   startAudit queues the row and starts the Workflow
//                   (wrangler.jsonc workflows, binding PRESENCE_AUDIT;
//                   worker/presence-audit.ts), which runs it a step at a time
//   anywhere else   (local development, the test runs) there is no Workflow,
//                   so the same job runs as a loop in this process
//                   (job.mjs runToEnd), started here and picked up again by
//                   the next status read if the process restarted
//
// Either way the page only ever reads rows.

type WorkflowBinding = { create: (options: { id: string; params: { auditId: string } }) => Promise<unknown> };

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

/** A test run's stand-in setting, or undefined where stand-ins are not allowed. */
function seam(name: "PRESENCE_AUDIT_FIXTURE" | "PRESENCE_AUDIT_RECORD" | "PRESENCE_AUDIT_FIXTURE_STEP_MS" | "PRESENCE_TEST_FILES_DIR" | "PRESENCE_AUDIT_CAPTURE"): string | undefined {
  if (!testStandInsAllowed(process.env)) return undefined;
  return process.env[name] || undefined;
}

/** What the end of an audit needs, from this request's surroundings (./ending.mjs). */
async function endContext(): Promise<EndContext> {
  return { db: db(), store: await presenceStore(), gate: await emailGate(db()), siteUrl: siteUrl(), enabled: () => presenceProfileEnabled(), log };
}

// ------------------------------------------------------------ the local runner

/** The audits this process is running (local development and tests only). */
const RUNNING = new Set<string>();

/**
 * The browser capture where there is no GitHub Actions to ask: a recorded
 * one in the end-to-end tests, and otherwise the same script the Actions job
 * runs (scripts/presence-capture.mjs), as a child process that writes into
 * the same local folder and database this process reads.
 */
async function localCapture(row: AuditRow, store: FileStore): ReturnType<JobContext["startCapture"]> {
  const fixture = seam("PRESENCE_AUDIT_FIXTURE");
  if (fixture) {
    const { installCapture } = await import("./fixture.mjs");
    return { status: "ready", manifest: await installCapture(fixture, store, { env: envSlug(process.env.SITE_ENV), auditId: row.id }) };
  }
  const dir = seam("PRESENCE_TEST_FILES_DIR");
  if (!dir || seam("PRESENCE_AUDIT_CAPTURE") === "off") return { status: "none", reason: "this run has no browser" };
  const { spawn } = await import("node:child_process");
  const path = await import("node:path");
  const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "scripts", "presence-capture.mjs");
  const child = spawn(process.execPath, [script, "--audit", row.id], { stdio: "inherit", env: { ...process.env, PRESENCE_TEST_FILES_DIR: dir }, detached: false });
  child.on("error", (e) => log("presence_audit.capture_spawn_failed", { id: row.id, error: String(e.message).slice(0, 200) }));
  return { status: "waiting", via: "local" };
}

async function localContext(store: FileStore): Promise<JobContext> {
  const fixture = seam("PRESENCE_AUDIT_FIXTURE");
  const record = seam("PRESENCE_AUDIT_RECORD");
  let runStage: JobContext["runStage"];
  if (fixture) {
    const { replayStage } = await import("./fixture.mjs");
    runStage = replayStage(fixture, { stepMs: Number(seam("PRESENCE_AUDIT_FIXTURE_STEP_MS") ?? 0) || 0 });
  } else if (record) {
    const { recordStage } = await import("./fixture.mjs");
    const { runStage: real } = await import("./run.mjs");
    runStage = recordStage(record, real);
  }
  // A recorded audit needs no model, so no key, and nothing from the network either (a test run stays on the machine).
  const fetcher: typeof publicFetcher = fixture ? async () => null : publicFetcher;
  return {
    db: db(),
    store,
    gate: await emailGate(db()),
    siteUrl: siteUrl(),
    enabled: () => presenceProfileEnabled(),
    runner: "local",
    deps: fixture ? (onProgress) => ({ ai: { calls: [] } as never, fetcher, onProgress }) : presenceAuditDeps,
    loadInput: (row, stage: StageId) => stageInput({ db: db(), store, fetcher, raterId: row.raterId, capture: row.capture, stage }),
    startCapture: (row) => localCapture(row, store),
    runStage,
    capturePollMs: 1000,
    log,
  };
}

/** Runs the audit in this process, once. Returns at once; the loop goes on behind the request. */
function runLocally(id: string): void {
  if (RUNNING.has(id)) return;
  RUNNING.add(id);
  void (async () => {
    try {
      const store = await presenceStore();
      if (!store) {
        await failAudit(db(), id, "There is nowhere to keep the audit's files on this machine.");
        await afterEnd(await endContext(), id);
        return;
      }
      const ctx = await localContext(store);
      const out = await runToEnd(ctx, id);
      const record = seam("PRESENCE_AUDIT_RECORD");
      if (record && out.status === "done") {
        const { recordCapture } = await import("./fixture.mjs");
        await recordCapture(record, store, (await getAudit(db(), id))?.capture?.manifest);
      }
    } catch (e) {
      log("presence_audit.local_runner_failed", { id, error: String((e as Error)?.message ?? e).slice(0, 300) });
    } finally {
      RUNNING.delete(id);
    }
  })();
}

// ------------------------------------------------------------------ the routes

export type StartOutcome = { id: string } | { error: "nothing_to_audit" | "running" | "daily_limit" | "site_limit" | "no_runner"; id?: string };

/** Starts an audit of the account's profile as it stands now. `notifyEmail` is a checked address to tell when it ends. */
export async function startAudit(account: PresenceAccount, { notifyEmail = null }: { notifyEmail?: string | null } = {}): Promise<StartOutcome> {
  await ensureSchema();
  await ensureProfile(db(), account);
  const outline = await outlineInput(db(), account.raterId);
  const plan = outline ? jobPlan(outline.input) : [];
  if (!outline || !plan.length) return { error: "nothing_to_audit" };
  const targets = siteTargets(outline.profile);
  const env = (await workerEnv()) as Record<string, unknown>;
  // The sites are fixed for the whole audit here, with what the capture job needs to do its part.
  const capture = targets.site ? { status: "wanted", site: targets.site, also: targets.also, name: outline.input.subject.name ?? "", env: envSlug(env.SITE_ENV ?? process.env.SITE_ENV) } : null;
  const queued = await queueAudit(db(), { raterId: account.raterId, plan, capture, notifyEmail });
  if ("error" in queued) return queued;
  const id = queued.id;
  if (onWorkers()) {
    const workflow = env.PRESENCE_AUDIT as WorkflowBinding | undefined;
    try {
      if (!workflow) throw new Error("no PRESENCE_AUDIT binding");
      await workflow.create({ id: `presence-audit-${id}`, params: { auditId: id } });
    } catch (e) {
      log("presence_audit.start_failed", { id, error: String((e as Error)?.message ?? e).slice(0, 200) });
      await failAudit(db(), id, "The audit could not be started. Try again in a minute.");
      // The page says so at once: the address goes, and no email does.
      await afterEnd(await endContext(), id, { tell: false });
      return { error: "no_runner", id };
    }
  } else {
    runLocally(id);
  }
  log("presence_audit.started", { id, plan: plan.join(","), capture: Boolean(capture) });
  return { id };
}

/** Sets or clears (null) the address to tell when the account's running audit ends. False when that audit is over, or not this account's. */
export async function setAuditEmail(account: PresenceAccount, auditId: string, email: string | null): Promise<boolean> {
  if (!AUDIT_ID.test(auditId)) return false;
  await ensureSchema();
  return setNotice(db(), { id: auditId, raterId: account.raterId, email });
}

/** Whether an email about an audit could go to this address now (lib/email/gate.mjs caps). */
export async function auditEmailOpen(email: string): Promise<boolean> {
  await ensureSchema();
  const refused = await (await emailGate(db())).check({ kind: AUDIT_EMAIL_KIND, to: email });
  if (refused) log("presence_audit.email_refused", { reason: refused });
  return !refused;
}

export type AuditStatus = Awaited<ReturnType<typeof auditStatus>>;

/**
 * Everything the owner's page shows of their audits: the one running now
 * with its steps after `after`, the latest result with what changed since
 * the one before, the latest failure when it is newer than any result, the
 * history of scores and what is left of today's limit.
 */
export async function auditStatus(account: PresenceAccount, { after = -1 }: { after?: number } = {}) {
  await ensureSchema();
  const client = db();
  const active = await activeAudit(client, account.raterId);
  // Off Cloudflare the runner is this process: one that restarted picks its audit up again here.
  if (active && !onWorkers()) runLocally(active.id);
  const [done, last, history, used] = await Promise.all([latestDone(client, account.raterId), latestAudit(client, account.raterId), auditHistory(client, account.raterId), startedToday(client, account.raterId)]);
  const previous = done ? await latestDone(client, account.raterId, { before: done.createdAt }) : null;
  const steps = active ? await stepsAfter(client, active.id, after) : [];
  // A running view built from the steps since `after` alone would forget what earlier steps said of each surface.
  const allSteps = active && after >= 0 ? await stepsAfter(client, active.id, -1) : steps;
  const running = active
    ? { ...runningView(active, allSteps), steps: runningView(active, steps).steps, email: active.notify ? await noticeAddress(client, { id: active.id, raterId: account.raterId }) : null }
    : null;
  // Its runner was gone and this read ended it (activeAudit), or went before it could finish up: that is done here.
  if (!active && last && (last.notify || (last.status === "failed" && last.capture))) runInBackground(endContext().then((ctx) => afterEnd(ctx, last.id)));
  return {
    running,
    result: done?.result ? { id: done.id, hasShots: manifestImages(done.capture?.manifest).size > 0, shots: [...manifestImages(done.capture?.manifest).keys()], ...ownerResult(done.result) } : null,
    changes: done?.result ? auditChanges(done.result, previous) : null,
    failed: last?.status === "failed" && (!done || last.createdAt > done.createdAt) ? { id: last.id, error: last.error ?? "The audit did not finish.", at: last.finishedAt } : null,
    history,
    limit: { used, cap: AUDITS_PER_DAY },
  };
}

/** One picture of one of the account's own audits (a screenshot the capture took), or null. */
export async function auditShot(account: PresenceAccount, auditId: string, imageId: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (!AUDIT_ID.test(auditId) || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(imageId)) return null;
  await ensureSchema();
  const row = await getAuditLight(db(), auditId);
  // Someone else's audit and no audit at all are the same answer.
  if (!row || row.raterId !== account.raterId) return null;
  const image = manifestImages(row.capture?.manifest).get(imageId);
  if (!image) return null;
  const store = await presenceStore();
  const bytes = store ? await store.get(image.key) : null;
  return bytes ? { bytes, contentType: contentTypeOf(image.key) } : null;
}
