// An account's presence audit on Cloudflare (docs/PRESENCE-AUDIT.md "Running
// an audit for an account"). The audit is ten minutes or more
// (lib/presence/audit/estimate.mjs), far past what a request may take, so the page's
// request only queues a row and starts this Workflow (wrangler.jsonc
// workflows, binding PRESENCE_AUDIT; lib/presence/audit/service.ts), and the
// page polls the row.
//
//   params { auditId }   a row the API queued (lib/presence/audit/jobs.mjs)
//
// The Workflow owns no state. Each step calls advance()
// (lib/presence/audit/job.mjs), which reads the row, does the one next thing
// (start the capture, run a stage, write the result) and saves it. A step the
// platform runs again (after an error, or when the Worker under it is
// replaced) therefore picks up exactly where the row says: a finished stage
// is never run or billed twice, and a stage that died half way runs again
// from the state before it. A step that keeps failing ends the audit as
// failed, so the account is never left waiting on a run that is gone; its
// count for the day comes back when it cost nothing (jobs.mjs failAudit).
//
// The browser capture cannot run here (the Worker has no browser): the first
// step starts .github/workflows/presence-capture.yml with a
// workflow_dispatch, the stages that need no capture run while it works, and
// the Workflow then sleeps between looks at the row until the capture job
// has written its manifest there, or for nine minutes at most.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { db as database } from "../lib/db";
import { createEmailGate, emailCaps, emailTransport } from "../lib/email/gate.mjs";
import { auditAiFromEnv } from "../lib/presence/audit/ai.mjs";
import { bucketStore } from "../lib/presence/audit/artifacts.mjs";
import { afterEnd, type EndContext } from "../lib/presence/audit/ending.mjs";
import { stageInput } from "../lib/presence/audit/inputs.mjs";
import { MAX_STEPS, RUNNER_ERROR, advance, type Advance, type JobContext } from "../lib/presence/audit/job.mjs";
import { STEP_MAX_MS, failAudit } from "../lib/presence/audit/jobs.mjs";
import { AUDIT_ID } from "../lib/presence/keys.mjs";
import { presenceProfileEnabled } from "../lib/presence/profile/flag";
import { safeFetch } from "../lib/safefetch";
import { dispatchWorkflow } from "../pipeline/github-dispatch.mjs";

type PresenceAuditParams = { auditId?: string };

export type PresenceAuditEnv = CloudflareEnv & {
  // Secrets (wrangler secret put). The database comes from lib/db.ts, like the app's.
  ANTHROPIC_API_KEY?: string;
  GITHUB_API_TOKEN?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  AUTH_SECRET?: string;
  EMAIL_CAPS?: string;
};

/** The Actions workflow that captures an audit's sites in a real browser. */
export const CAPTURE_WORKFLOW = "presence-capture.yml";
/** A stage is minutes of model time; the platform tries a failed step twice more. */
const STEP = { retries: { limit: 2, delay: "10 seconds", backoff: "exponential" as const }, timeout: STEP_MAX_MS };
const ONCE = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" as const }, timeout: "1 minute" };

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

/** What the end of an audit needs (lib/presence/audit/ending.mjs), here and in the hourly sweep (./audit-endings.ts). */
export function endContext(env: PresenceAuditEnv): EndContext {
  const db = database();
  const gate = createEmailGate({ db, transport: emailTransport(env as unknown as Record<string, unknown>, { db }), caps: emailCaps(env.EMAIL_CAPS), secret: env.AUTH_SECRET ?? "" });
  return { db, store: bucketStore(env.PRESENCE_PRIVATE), gate, siteUrl: env.SITE_URL, enabled: () => presenceProfileEnabled(env), log };
}

/** What advance() needs, from this Worker's bindings and secrets. */
export function jobContext(env: PresenceAuditEnv, runner: string): JobContext {
  const db = database();
  const store = bucketStore(env.PRESENCE_PRIVATE);
  const { gate, siteUrl, enabled } = endContext(env);
  const fetcher = (url: string, options: { timeoutMs: number; method?: string }) => safeFetch(url, options);
  return {
    db,
    store,
    gate,
    siteUrl,
    enabled,
    runner,
    // Throws PresenceAiError "missing_key" without the secret: advance ends the audit saying so.
    deps: (onProgress) => ({ ai: auditAiFromEnv(env as unknown as Record<string, unknown>), fetcher, githubToken: env.GITHUB_API_TOKEN || undefined, onProgress }),
    loadInput: (row, stage) => stageInput({ db, store, fetcher, raterId: row.raterId, capture: row.capture, stage }),
    startCapture: async (row) => {
      const started = await dispatchWorkflow({ token: env.GITHUB_DISPATCH_TOKEN, workflow: CAPTURE_WORKFLOW, inputs: { audit: row.id }, log: (line: string) => log("presence_audit.capture_dispatch", { line }) });
      // Our own setup: advance ends the audit before anything is spent, as it does when the request is refused (a throw).
      if ("skipped" in started) return { status: "broken", reason: "GITHUB_DISPATCH_TOKEN is not set" };
      return { status: "waiting", via: "github", run: started.url ?? null };
    },
    capturePollMs: 10_000,
    log,
  };
}

export class PresenceAuditWorkflow extends WorkflowEntrypoint<PresenceAuditEnv, PresenceAuditParams> {
  async run(event: WorkflowEvent<PresenceAuditParams>, step: WorkflowStep) {
    const id = String(event.payload?.auditId ?? "");
    if (!AUDIT_ID.test(id)) return { skipped: "no audit id" };
    const ctx = jobContext(this.env, `workflow:${event.instanceId}`);
    let out: Advance = { status: "continue" };
    try {
      for (let n = 1; n <= MAX_STEPS; n++) {
        out = await step.do(`advance ${n}`, STEP, () => advance(ctx, id));
        // A wait is for the capture, or (rarely) for another runner's hold on the audit to end.
        if (out.status === "wait") await step.sleep(`wait ${n}`, out.ms);
        else if (out.status !== "continue") break;
      }
      if (out.status === "continue" || out.status === "wait") throw new Error(`the audit did not finish in ${MAX_STEPS} steps`);
    } catch (e) {
      // The step failed three times over, or the audit never ended: say so in the row, so the page stops waiting.
      log("presence_audit.workflow_failed", { id, error: String((e as Error)?.message ?? e).slice(0, 300) });
      await step.do("mark the audit failed", ONCE, async () => {
        await failAudit(database(), id, RUNNER_ERROR);
        await afterEnd(endContext(this.env), id);
        return true;
      });
      return { id, status: "failed" };
    }
    log("presence_audit.workflow_done", { id, status: out.status });
    return { id, status: out.status };
  }
}
