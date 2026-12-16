import { publicFetcher } from "@/lib/grader/quick";
import { auditAiFromEnv, createState, finishAudit, planAudit, runPresenceAudit, runStage, streamPresenceAudit } from "./index.mjs";
import type { AuditDeps, AuditInput, AuditResult, AuditState, ProgressStep, StageId } from "./types";

// The audit as the Worker runs it: the model client from the environment's
// ANTHROPIC_API_KEY (auditAiFromEnv throws PresenceAiError "missing_key"
// when it is not set, before anything is fetched or billed), every address
// the person gave us fetched through safeFetch, and GitHub's API with
// GITHUB_API_TOKEN when there is one. The engine itself is in the .mjs
// files beside this one (docs/PRESENCE-AUDIT.md).

export type { AuditDeps, AuditInput, AuditResult, AuditState, ProgressStep, StageId };
export * from "./types";
export { createState, finishAudit, planAudit, runStage };

/** What a stage needs, from this Worker's environment. Throws when the model key is missing. */
export function presenceAuditDeps(onProgress?: (step: ProgressStep) => void): AuditDeps {
  return {
    ai: auditAiFromEnv(process.env),
    fetcher: publicFetcher,
    githubToken: process.env.GITHUB_API_TOKEN || undefined,
    onProgress,
  };
}

/** The whole audit in one call. Minutes long: for a job outside a request, never a page render. */
export function auditPresence(input: AuditInput, onProgress?: (step: ProgressStep) => void): Promise<AuditResult> {
  return runPresenceAudit(input, presenceAuditDeps(onProgress));
}

/** The whole audit as a stream of steps, then the result, for a streamed response. */
export function auditPresenceStream(input: AuditInput) {
  return streamPresenceAudit(input, presenceAuditDeps());
}
